import { version } from '../package.json';
import { CliError } from './arguments';
import { E2E_USAGE, runE2e } from './e2e/cli';
import { RUNTIMES, WORKFLOWS, findRuntime, findWorkflow, metadata, renderWorkflow } from './registry';
import type { WorkflowMetadata } from './registry';

type Reply =
  | { command: 'list'; data: WorkflowMetadata[] }
  | { command: 'show'; data: WorkflowMetadata }
  | { command: 'e2e'; data: unknown }
  | { command: 'prompt'; data: Pick<WorkflowMetadata, 'name' | 'prerequisites' | 'adaptations' | 'effects'> & { prompt: string } };

const HELP = `kwf — portable Krypton workflows for AI coding agents

kwf list [--json]
kwf show <workflow> [--json]
kwf prompt <workflow> [arguments/options] [--json]
kwf e2e <subcommand> [--root <dir>] [--json]
kwf --help
kwf --version

list, show and prompt only print instructions; they execute nothing.
kwf e2e is the one runtime: it runs the project's e2e adapter, git and gh, and
writes only under .krypton/e2e/. Run kwf show e2e for its subcommands.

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
      const data = [...WORKFLOWS.map(metadata), ...RUNTIMES];
      reply = { command, data };
      text = data.map((entry) => `${entry.name} — ${entry.summary}\n  Requires: ${entry.prerequisites.join('; ')}`).join('\n');
    } else if (command === 'e2e') {
      const result = await runE2e(args.slice(1), (line): void => {
        if (!json) process.stdout.write(`${line}\n`);
      });
      reply = { command, data: result.data };
      text = result.text;
      process.exitCode = result.exitCode;
    } else if (command === 'show' && name && findRuntime(name)) {
      if (rest.length) throw new CliError('INVALID_ARGUMENT', 'show accepts no workflow arguments');
      const meta = findRuntime(name) as WorkflowMetadata;
      reply = { command, data: meta };
      text = `${meta.name} — ${meta.summary}\n${E2E_USAGE}\n` +
        `Requires: ${meta.prerequisites.join('; ')}\nEffects: ${meta.effects.join(', ')}\n` +
        `Adaptations: ${meta.adaptations.join('; ')}\n` +
        'Unlike kwf prompt, this command runs the project\'s adapter and records each launch under .krypton/e2e/.';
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
      throw new CliError('INVALID_ARGUMENT', 'Expected list, show, prompt or e2e. Run kwf --help.');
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
