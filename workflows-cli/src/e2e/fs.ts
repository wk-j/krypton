// kwf e2e — files under <root>/.krypton/e2e/ (spec 407). Mirrors the path,
// ledger, hash and map-loading rules of src-tauri/src/e2e.rs.

import { createHash } from 'node:crypto';
import {
  appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';

import { parse } from 'smol-toml';

import {
  MAP_MAX_BYTES, extDirName, isRelativeClean, launchIdBase, ledgerText, parseLedger, parseManifest, parseMap,
} from '../../../src/workflows/e2e/contract';
import type {
  Case, E2eMapEntry, LaunchFiles, LedgerLine, Manifest, Outcome,
} from '../../../src/workflows/e2e/contract';
import type { E2eMap } from '../../../src/workflows/e2e/contract';

export const LOG_RETENTION = 100;

export const e2eDir = (root: string): string => join(root, '.krypton', 'e2e');
export const runsDir = (root: string): string => join(e2eDir(root), 'runs');
export const ledgerPath = (root: string): string => join(e2eDir(root), 'launches.jsonl');
export const manifestPath = (root: string): string => join(e2eDir(root), 'project.toml');

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The canonical project root, or an error naming it. */
export function rootPath(root: string): string {
  let canonical: string;
  try {
    canonical = realpathSync(root);
  } catch (e) {
    throw new Error(`project root ${root}: ${message(e)}`);
  }
  if (!statSync(canonical).isDirectory()) throw new Error(`project root ${root} is not a directory`);
  return canonical;
}

/** TOML as plain values; integers arrive as bigint so 1 and 1.0 stay distinct. */
export function parseToml(text: string): Outcome<unknown> {
  try {
    return { ok: true, value: parse(text, { integersAsBigInt: true }), warnings: [] };
  } catch (e) {
    const lines = message(e).split('\n').map((line) => line.trim()).filter(Boolean);
    return { ok: false, errors: [`toml: ${lines[0] ?? 'invalid document'}`] };
  }
}

export function manifestFromText(text: string): Outcome<Manifest> {
  const table = parseToml(text);
  return table.ok ? parseManifest(table.value) : table;
}

export function loadManifest(root: string): Manifest {
  let text: string;
  try {
    text = readFileSync(manifestPath(root), 'utf8');
  } catch (e) {
    throw new Error(`project.toml: ${message(e)}`);
  }
  const outcome = manifestFromText(text);
  if (!outcome.ok) throw new Error(outcome.errors.map((error) => `project.toml: ${error}`).join('; '));
  return outcome.value;
}

// ─── Ledger and run folders ─────────────────────────────────────────────────

export function readLedger(root: string): LedgerLine[] {
  try {
    return parseLedger(readFileSync(ledgerPath(root), 'utf8'));
  } catch {
    return [];
  }
}

/** One O_APPEND write per line. */
export function appendLedger(root: string, line: LedgerLine): void {
  appendFileSync(ledgerPath(root), ledgerText(line), { flag: 'a' });
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export function launchFiles(root: string, launchId: string): LaunchFiles {
  const dir = join(runsDir(root), launchId);
  let result: string | null = null;
  try {
    if (isFile(join(dir, 'result.json'))) result = readFileSync(join(dir, 'result.json'), 'utf8');
  } catch {
    result = null;
  }
  return { result, hasLog: isFile(join(dir, 'log')) };
}

export function extMaterialized(root: string, caseId: string, runId: string): boolean {
  return isFile(join(runsDir(root), extDirName(caseId, runId), 'result.json'));
}

/** UTC timestamp id; when runs/<id> exists append -2, -3, …. */
export function allocateLaunchId(root: string, now: Date): string {
  const base = launchIdBase(now);
  if (!existsSync(join(runsDir(root), base))) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!existsSync(join(runsDir(root), candidate))) return candidate;
  }
}

/** Delete the log of every run dir except the newest keep; ext-* dirs are history copies. */
export function pruneLogs(root: string, keep: number = LOG_RETENTION): void {
  let names: string[];
  try {
    names = readdirSync(runsDir(root), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('ext-'))
      .map((entry) => entry.name);
  } catch {
    return;
  }
  names.sort().reverse();
  for (const name of names.slice(keep)) {
    const log = join(runsDir(root), name, 'log');
    if (isFile(log)) rmSync(log, { force: true });
  }
}

// ─── Case hash ──────────────────────────────────────────────────────────────

function collectFiles(root: string, rel: string, out: string[]): void {
  let stat;
  try {
    stat = statSync(join(root, rel));
  } catch {
    return;
  }
  if (stat.isFile()) {
    out.push(rel);
  } else if (stat.isDirectory()) {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      collectFiles(root, `${rel.replace(/\/+$/, '')}/${entry.name}`, out);
    }
  }
}

/** sha256 hex over files (recursive, sorted rel paths + bytes); null when the case lists none. */
export function caseHash(root: string, files: readonly string[]): string | null {
  if (files.length === 0) return null;
  const all: string[] = [];
  for (const file of files) collectFiles(root, file, all);
  // Byte order, as Rust sorts strings.
  const sorted = [...new Set(all)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const hash = createHash('sha256');
  const nul = Buffer.from([0]);
  for (const rel of sorted) {
    hash.update(rel).update(nul);
    try {
      hash.update(readFileSync(join(root, rel)));
    } catch {
      // An unreadable file hashes as empty, as Krypton does.
    }
    hash.update(nul);
  }
  return hash.digest('hex');
}

// ─── Maps ───────────────────────────────────────────────────────────────────

function loadMap(root: string, rel: string): Outcome<E2eMap> {
  if (!isRelativeClean(rel)) return { ok: false, errors: ['must be a relative path without ".."'] };
  let file: string;
  try {
    file = realpathSync(join(root, rel));
  } catch {
    return { ok: false, errors: ['not found'] };
  }
  if (file !== root && !file.startsWith(root + sep)) return { ok: false, errors: ['outside the project'] };
  const stat = statSync(file);
  if (!stat.isFile()) return { ok: false, errors: ['not a regular file'] };
  if (stat.size > MAP_MAX_BYTES) return { ok: false, errors: ['larger than 64 KiB'] };
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, errors: [`cannot read: ${message(e)}`] };
  }
  const table = parseToml(text);
  return table.ok ? parseMap(table.value) : table;
}

/** Every distinct Case.map path loaded once, keyed as written, in key order. */
export function caseMaps(root: string, cases: readonly Case[]): Record<string, E2eMapEntry> {
  const maps: Record<string, E2eMapEntry> = {};
  const paths = [...new Set(cases.map((c) => c.map).filter((path): path is string => path !== null))].sort();
  for (const rel of paths) {
    const outcome = loadMap(root, rel);
    maps[rel] = outcome.ok
      ? { map: outcome.value, errors: [], warnings: outcome.warnings }
      : { map: null, errors: outcome.errors, warnings: [] };
  }
  return maps;
}

// ─── Result path, guides ────────────────────────────────────────────────────

/** Resolve path (root-relative or absolute) and require it under <root>/.krypton/e2e/. */
export function confineResultPath(root: string, path: string): string {
  let resolved: string;
  try {
    resolved = realpathSync(isAbsolute(path) ? path : resolve(root, path));
  } catch (e) {
    throw new Error(`result_path ${path}: ${message(e)}`);
  }
  let base: string;
  try {
    base = realpathSync(e2eDir(root));
  } catch (e) {
    throw new Error(`.krypton/e2e: ${message(e)}`);
  }
  if (resolved !== base && !resolved.startsWith(base + sep)) {
    throw new Error(`result_path ${path}: must be under ${base}`);
  }
  return resolved;
}

/** Write a history Result into runs/ext-…/result.json so a prompt can name a file. */
export function materializeExt(root: string, caseId: string, runId: string, raw: unknown): void {
  const dir = join(runsDir(root), extDirName(caseId, runId));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'result.json'), JSON.stringify(raw, null, 2));
}

/** Write CONTRACT.md and BOOTSTRAP.md; return the current manifest text, if any. */
export function writeGuides(root: string, contract: string, bootstrap: string): string | null {
  mkdirSync(e2eDir(root), { recursive: true });
  writeFileSync(join(e2eDir(root), 'CONTRACT.md'), contract);
  writeFileSync(join(e2eDir(root), 'BOOTSTRAP.md'), bootstrap);
  try {
    return readFileSync(manifestPath(root), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`project.toml: ${message(e)}`);
  }
}
