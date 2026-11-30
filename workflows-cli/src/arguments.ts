import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { parseArgs } from 'node:util';

import type { GithubIssueVerbInput } from '../../src/workflows/prompts';

export class CliError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly exitCode: number = 2,
  ) {
    super(message);
  }
}

export interface WorkflowArguments {
  positional: string[];
  values: Partial<Record<string, string>>;
}

export function parseWorkflowArgs(args: string[], flags: readonly string[]): WorkflowArguments {
  try {
    const options = Object.fromEntries(flags.map((name) => [name, {
      type: 'string' as const,
      ...(name === 'repo' ? { short: 'R' } : {}),
    }]));
    const parsed = parseArgs({ args, options, allowPositionals: true, strict: true, tokens: true });
    const seen = new Set<string>();
    for (const token of parsed.tokens) {
      if (token.kind !== 'option') continue;
      if (seen.has(token.name)) throw new CliError('INVALID_ARGUMENT', `Duplicate --${token.name}`);
      seen.add(token.name);
      if (!token.value?.trim()) throw new CliError('INVALID_ARGUMENT', `Empty --${token.name}`);
    }
    return { positional: parsed.positionals, values: parsed.values as WorkflowArguments['values'] };
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('INVALID_ARGUMENT', error instanceof Error ? error.message : 'Invalid arguments');
  }
}

export function requireCount(args: string[], min: number, max: number, grammar: string): void {
  if (args.length < min || args.length > max || args.some((arg) => !arg.trim())) {
    throw new CliError('INVALID_ARGUMENT', `Expected: ${grammar}`);
  }
}

export function requiredFlag(args: WorkflowArguments, name: string): string {
  const value = args.values[name];
  if (!value || value.includes('\0')) throw new CliError('INVALID_ARGUMENT', `Required: --${name} <value>`);
  return value;
}

const SEGMENT = '[A-Za-z0-9_][A-Za-z0-9_.-]*';
const REPO = new RegExp(`^${SEGMENT}/${SEGMENT}$`);

export function parseRepo(value: string): string {
  if (!REPO.test(value)) throw new CliError('INVALID_ARGUMENT', 'Expected owner/repo without shell or path metacharacters');
  return value;
}

export function parseIssueRef(value: string): GithubIssueVerbInput {
  const short = value.match(new RegExp(`^(${SEGMENT}/${SEGMENT})#([0-9]+)$`));
  const full = value.match(new RegExp(`^https://github\\.com/(${SEGMENT}/${SEGMENT})/issues/([0-9]+)/?$`));
  const match = short ?? full;
  const number = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(number) || number <= 0) {
    throw new CliError('INVALID_ARGUMENT', 'Expected owner/repo#123 or https://github.com/owner/repo/issues/123');
  }
  const repo = parseRepo(match[1]);
  return { repo, number, issueKey: `${repo}#${number}`, url: `https://github.com/${repo}/issues/${number}` };
}

export function parseDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) {
    throw new CliError('INVALID_ARGUMENT', 'Expected a real YYYY-MM-DD calendar date');
  }
  return value;
}

/** Bounded descriptor read, not a stat/read race or an unbounded readFile. */
export async function readInputFile(path: string): Promise<string> {
  const limit = 1024 * 1024;
  try {
    // Nonblocking open avoids hanging on a FIFO before we can reject its type.
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error('Expected a regular file <=1 MiB');
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > limit) throw new Error('File exceeds 1 MiB');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
      if (!text.trim()) throw new Error('File is empty');
      return text;
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw new CliError('INPUT_FILE', `Cannot read ${JSON.stringify(path)}: ${error instanceof Error ? error.message : 'input error'}`, 1);
  }
}
