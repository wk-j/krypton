// kwf e2e — child processes (spec 407): stdin closed, own process group,
// capped output, group signals. Mirrors src-tauri/src/child_process.rs, except
// that the environment is this process's own: kwf already runs in the user's
// shell, so no login shell is spawned.

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

import { tailLines } from '../../../src/workflows/e2e/contract';

export const LIST_TIMEOUT_MS = 60_000;
export const CANCEL_KILL_DELAY_MS = 5_000;
export const LOG_CAP = 5 * 1024 * 1024;
const STDOUT_CAP = 32 * 1024 * 1024;
const STDERR_CAP = 1024 * 1024;
const STDERR_TAIL_LINES = 20;

export const GROUPS = process.platform !== 'win32';

/** Signal a whole process group (negative pid); false when it is gone. */
export function killGroup(pgid: number | null, signal: NodeJS.Signals): boolean {
  if (!GROUPS || pgid === null || pgid <= 0) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class CaptureFail extends Error {
  constructor(message: string, public readonly stderr: string = '') {
    super(message);
  }
}

class Capped {
  private readonly chunks: Buffer[] = [];
  private size = 0;

  constructor(private readonly cap: number) {}

  push(chunk: Buffer): void {
    const room = this.cap - this.size;
    if (room <= 0) return;
    const part = chunk.length <= room ? chunk : chunk.subarray(0, room);
    this.chunks.push(part);
    this.size += part.length;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

/** Run argv to completion capturing stdout; the timeout SIGKILLs the process group. */
export function runCapture(root: string, argv: readonly string[], sub: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: GROUPS });
    const out = new Capped(STDOUT_CAP);
    const err = new Capped(STDERR_CAP);
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      if (!killGroup(child.pid ?? null, 'SIGKILL')) child.kill('SIGKILL');
      finish(() => reject(new CaptureFail(`${sub} timed out after ${Math.round(timeoutMs / 1000)}s`)));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', (e) => finish(() => reject(new CaptureFail(`${sub}: failed to spawn ${argv[0]}: ${e.message}`))));
    child.on('close', (code) => finish(() => {
      if (code === 0) {
        resolve(out.text());
        return;
      }
      const stderr = err.text();
      const tail = tailLines(stderr, STDERR_TAIL_LINES);
      const exit = code === null ? 'signal' : String(code);
      reject(new CaptureFail(tail.trim() === '' ? `${sub} exited with ${exit}` : `${sub} exited with ${exit}:\n${tail}`, stderr));
    }));
  });
}

/** stdout of a git command in root, or null when git fails or is absent. */
export async function gitOutput(root: string, args: readonly string[]): Promise<string | null> {
  try {
    return await runCapture(root, ['git', ...args], 'git', LIST_TIMEOUT_MS);
  } catch {
    return null;
  }
}

function isExecutable(path: string): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && (process.platform === 'win32' || (stat.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

/** adapter[0]: a path with "/" resolves from the root; a bare name on PATH. */
export function adapterResolves(root: string, program: string): boolean {
  if (program.includes('/')) {
    try {
      return statSync(isAbsolute(program) ? program : join(root, program)).isFile();
    } catch {
      return false;
    }
  }
  const extensions = process.platform === 'win32' ? ['', ...(process.env.PATHEXT ?? '').split(';')] : [''];
  return (process.env.PATH ?? '').split(delimiter).filter(Boolean)
    .some((dir) => extensions.some((ext) => isExecutable(join(dir, program + ext))));
}
