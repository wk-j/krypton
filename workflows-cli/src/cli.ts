import { version } from '../package.json';
import { CliError } from './arguments';
import { WORKFLOWS, findWorkflow, metadata, renderWorkflow } from './registry';
import type { WorkflowMetadata } from './registry';

type Reply =
  | { command: 'list'; data: WorkflowMetadata[] }
  | { command: 'show'; data: WorkflowMetadata }
  | { command: 'prompt'; data: Pick<WorkflowMetadata, 'name' | 'prerequisites' | 'adaptations' | 'effects'> & { prompt: string } };

const HELP = `kwf — portable Krypton workflow instructions (does not execute tasks)

kwf list [--json]
kwf show <workflow> [--json]
kwf prompt <workflow> [arguments/options] [--json]
kwf --help
kwf --version

Quote text arguments containing spaces. Use -- to end option parsing.
Run kwf show <workflow> for its arguments, effects and prerequisites.
`;

async function main(argv: string[]): Promise<void> {
  // Only the CLI output flag is global. Preserve every other token for strict
  // command-specific validation, and never consume --json after the delimiter.
  const delimiter = argv.indexOf('--');
  const before = delimiter < 0 ? argv : argv.slice(0, delimiter);
  const json = before.includes('--json');
  try {
    if (before.filter((arg) => arg === '--json').length > 1) throw new CliError('INVALID_ARGUMENT', 'Duplicate --json');
    const args = argv.filter((arg, index) => !(arg === '--json' && (delimiter < 0 || index < delimiter)));
    if (args.length === 0 || (args.length === 1 && args[0] === '--help')) {
      process.stdout.write(HELP);
      return;
    }
    if (args.length === 1 && args[0] === '--version') {
      process.stdout.write(`${version}\n`);
      return;
    }
    const [command, name, ...rest] = args;
    let reply: Reply;
    let text: string;
    if (command === 'list') {
      if (args.length !== 1) throw new CliError('INVALID_ARGUMENT', 'Expected kwf list [--json]');
      const data = WORKFLOWS.map(metadata);
      reply = { command, data };
      text = data.map((entry) => `${entry.name} — ${entry.summary}\n  Requires: ${entry.prerequisites.join('; ')}`).join('\n');
    } else if (command === 'show' || command === 'prompt') {
      if (!name) throw new CliError('INVALID_ARGUMENT', `Expected kwf ${command} <workflow>`);
      const workflow = findWorkflow(name);
      const meta = metadata(workflow);
      if (command === 'show') {
        if (rest.length) throw new CliError('INVALID_ARGUMENT', 'show accepts no workflow arguments');
        reply = { command, data: meta };
        text = `${meta.name} — ${meta.summary}\nUsage: kwf prompt ${meta.name} ${meta.args}\n` +
          `Requires: ${meta.prerequisites.join('; ')}\nEffects: ${meta.effects.join(', ')}\n` +
          `Adaptations: ${meta.adaptations.join('; ') || 'None'}\n` +
          'The CLI only prints instructions; the host agent performs the work with its normal approvals.';
      } else {
        const prompt = await renderWorkflow(workflow, rest);
        reply = { command, data: {
          name: meta.name, prompt, prerequisites: meta.prerequisites,
          adaptations: meta.adaptations, effects: meta.effects,
        } };
        text = prompt;
      }
    } else {
      throw new CliError('INVALID_ARGUMENT', 'Expected list, show or prompt. Run kwf --help.');
    }
    process.stdout.write((json ? JSON.stringify({ schemaVersion: 1, cliVersion: version, ...reply }) : text) + '\n');
  } catch (error) {
    const failure = error instanceof CliError ? error : new CliError('INTERNAL_ERROR', 'Unexpected workflow rendering failure', 1);
    process.stderr.write((json
      ? JSON.stringify({ schemaVersion: 1, error: { code: failure.code, message: failure.message } })
      : `kwf: ${failure.message}`) + '\n');
    process.exitCode = failure.exitCode;
  }
}

process.stdout.on('error', (error: NodeJS.ErrnoException): void => {
  if (error.code === 'EPIPE') process.exitCode = 0;
  else {
    process.stderr.write('kwf: Cannot write stdout\n');
    process.exitCode = 1;
  }
});

await main(process.argv.slice(2));
