// kwf e2e — the launch lock (spec 407). Krypton keeps its active launch in
// memory, which another process cannot see; .krypton/e2e/active.json says the
// same on disk for both, so a project never has two launches at once (valence
// reads any earlier unfinished start as INTERRUPTED).

import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { e2eDir } from './fs';
import { pidAlive } from './process';

export interface ActiveLaunch {
  owner: 'kwf' | 'krypton';
  /** The process that owns the launch. */
  pid: number;
  /** The adapter's process group, known once it is spawned. */
  pgid: number | null;
  launchId: string;
  caseId: string;
  /** RFC 3339. */
  startedAt: string;
}

export const lockPath = (root: string): string => join(e2eDir(root), 'active.json');

function parse(text: string): ActiveLaunch | null {
  try {
    const v = JSON.parse(text) as Partial<ActiveLaunch> | null;
    if (!v || (v.owner !== 'kwf' && v.owner !== 'krypton') || typeof v.pid !== 'number' ||
        typeof v.launchId !== 'string' || typeof v.caseId !== 'string' || typeof v.startedAt !== 'string') return null;
    return {
      owner: v.owner, pid: v.pid, pgid: typeof v.pgid === 'number' ? v.pgid : null,
      launchId: v.launchId, caseId: v.caseId, startedAt: v.startedAt,
    };
  } catch {
    return null;
  }
}

/** The lock file as written, live or stale; null when absent or unreadable. */
export function readLock(root: string): ActiveLaunch | null {
  try {
    return parse(readFileSync(lockPath(root), 'utf8'));
  } catch {
    return null;
  }
}

/** The lock when its owner is still running. */
export function liveLock(root: string): ActiveLaunch | null {
  const lock = readLock(root);
  return lock && pidAlive(lock.pid) ? lock : null;
}

function temp(root: string): string {
  return join(e2eDir(root), `.active.${process.pid}.tmp`);
}

/**
 * Take the lock, or return the live launch that holds it. The file appears
 * with its content in one step (hard link), so a reader never sees it empty.
 */
export function acquireLock(root: string, launch: ActiveLaunch): ActiveLaunch | null {
  mkdirSync(e2eDir(root), { recursive: true });
  const tmp = temp(root);
  writeFileSync(tmp, JSON.stringify(launch));
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        linkSync(tmp, lockPath(root));
        return null;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const holder = liveLock(root);
        if (holder) return holder;
        rmSync(lockPath(root), { force: true }); // stale: its owner is gone
      }
    }
    return readLock(root) ?? launch;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Rewrite the lock this process holds (the adapter's group is now known). */
export function updateLock(root: string, launch: ActiveLaunch): void {
  const tmp = temp(root);
  writeFileSync(tmp, JSON.stringify(launch));
  renameSync(tmp, lockPath(root));
}

/** Remove the lock when it still names this launch. */
export function releaseLock(root: string, launchId: string): void {
  if (readLock(root)?.launchId === launchId) rmSync(lockPath(root), { force: true });
}
