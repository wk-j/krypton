// kwf e2e — argument parsing and dispatch (spec 407). The grammar of every
// subcommand shared with the harness is `parseE2eCommand`, unchanged.

import { parseE2eCommand } from '../../../src/acp/e2e-command';

import { CliError } from '../arguments';

import { E2eError, PREFIX, cancel, check, init, report, rerun, runAll, runCase, status, writeCase } from './commands';
import type { Reply } from './commands';
import { rootPath } from './fs';

export const E2E_USAGE = `kwf e2e [status [<case>]] [--json]
kwf e2e run <case|all> [k=v…] [--fresh] [--json]
kwf e2e rerun [--json]
kwf e2e cancel
kwf e2e check [--result <path>] [--json]
kwf e2e init [<hint>]
kwf e2e case <issue-number>
kwf e2e report <case|runId>
Every subcommand takes --root <dir> (default: the current directory).`;

const usage = (message: string): CliError => new CliError('INVALID_ARGUMENT', `${message}\n${E2E_USAGE}`);

/** Remove `--name <value>` from args; null when absent. */
function takeOption(args: string[], name: string): string | null {
  const flag = `--${name}`;
  const index = args.indexOf(flag);
  if (index < 0) return null;
  const value = args[index + 1];
  if (value === undefined || value.trim() === '' || value.includes('\0')) throw usage(`Required: ${flag} <value>`);
  args.splice(index, 2);
  if (args.includes(flag)) throw usage(`Duplicate ${flag}`);
  return value;
}

export async function runE2e(argv: readonly string[], emit: (text: string) => void): Promise<Reply> {
  const args = [...argv];
  const rootArg = takeOption(args, 'root');
  const sub = args[0] ?? 'status';
  const echo = [PREFIX, ...args].join(' ');
  try {
    if (sub === 'open') {
      throw new CliError(
        'UNSUPPORTED_WORKFLOW',
        'e2e open: the explorer page needs Krypton; use kwf e2e status <case> or a valence report',
      );
    }
    let root: string;
    try {
      root = rootPath(rootArg ?? process.cwd());
    } catch (e) {
      throw new E2eError(e instanceof Error ? e.message : String(e));
    }
    if (sub === 'check') {
      const resultPath = takeOption(args, 'result');
      if (args.length !== 1) throw usage('check takes only --result <path>');
      return await check(root, echo, resultPath);
    }
    if (sub === 'init') return init(root, args.slice(1).join(' ').trim());
    if (args.some((arg) => /\s/.test(arg) || arg === '')) throw usage('Arguments must not contain whitespace');
    const command = parseE2eCommand(['#e2e', ...args].join(' '));
    switch (command.kind) {
      case 'usage':
        throw usage(command.error);
      case 'status':
        return await status(root, echo, command.caseId);
      case 'run':
        return await runCase(root, echo, command.caseId, command.params, command.fresh);
      case 'run-all':
        return await runAll(root, command.fresh, emit);
      case 'rerun':
        return await rerun(root, echo);
      case 'cancel':
        return cancel(root);
      case 'case':
        return await writeCase(root, command.issue);
      case 'report':
        return await report(root, command.target);
      default:
        throw usage(`unknown subcommand: ${sub}`);
    }
  } catch (e) {
    if (e instanceof E2eError) throw new CliError('E2E_FAILED', e.message, 1);
    throw e;
  }
}
