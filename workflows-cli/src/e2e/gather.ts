// kwf e2e — status gathering (spec 407); mirrors `gather` in src-tauri/src/e2e.rs.

import { readFileSync } from 'node:fs';

import type { E2eCaseInfo, E2eIssueInfo, E2eStatus } from '../../../src/acp/e2e-command';
import {
  extRunInfo, filesDirty, kryptonRuns, mergeRuns, porcelainPaths, prefixErrors, reportedRunIds, validateCaseList,
  validateHistory,
} from '../../../src/workflows/e2e/contract';
import type { Case, E2eMapEntry, GitInfo, Manifest } from '../../../src/workflows/e2e/contract';

import {
  caseHash, caseMaps, extMaterialized, launchFiles, manifestFromText, manifestPath, readLedger,
} from './fs';
import { liveLock } from './lock';
import { CaptureFail, LIST_TIMEOUT_MS, gitOutput, runCapture } from './process';

export type CaseInfo = E2eCaseInfo & { map: string | null };
/** E2eStatus as Krypton serializes it, maps included. */
export type Status = Omit<E2eStatus, 'cases'> & { cases: CaseInfo[]; maps: Record<string, E2eMapEntry> };

export interface Gathered {
  status: Status;
  cases: Case[];
  manifest: Manifest | null;
  /** Validated history Results keyed by JSON [caseId, runId]. */
  extRaw: Map<string, unknown>;
}

export const extKey = (caseId: string, runId: string): string => JSON.stringify([caseId, runId]);

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function adapterJson(root: string, manifest: Manifest, sub: string): Promise<unknown> {
  const stdout = await runCapture(root, [...manifest.adapter, sub], sub, LIST_TIMEOUT_MS);
  try {
    return JSON.parse(stdout) as unknown;
  } catch (e) {
    throw new Error(`${sub}: stdout is not JSON: ${text(e)}`);
  }
}

export async function listCases(root: string, manifest: Manifest): Promise<Case[]> {
  const outcome = validateCaseList(await adapterJson(root, manifest, 'list'));
  if (!outcome.ok) throw new Error(prefixErrors('list', outcome.errors).join('; '));
  return outcome.value;
}

export async function gitInfo(root: string): Promise<GitInfo | null> {
  const sha = await gitOutput(root, ['rev-parse', 'HEAD']);
  if (sha === null) return null;
  const branch = (await gitOutput(root, ['rev-parse', '--abbrev-ref', 'HEAD'])) ?? '';
  const status = (await gitOutput(root, ['status', '--porcelain'])) ?? '';
  return { sha: sha.trim(), branch: branch.trim(), dirty: status.trim() !== '' };
}

/** One `git status --porcelain -- <files>` over every case's files. */
async function caseInfos(root: string, cases: readonly Case[]): Promise<CaseInfo[]> {
  const allFiles = cases.flatMap((c) => c.files);
  const dirty = allFiles.length === 0
    ? []
    : porcelainPaths((await gitOutput(root, ['status', '--porcelain', '--untracked-files=all', '--', ...allFiles])) ?? '');
  return cases.map((c) => ({
    id: c.id, title: c.title, code: c.code, issue: c.issue, params: c.params, fresh: c.fresh, files: c.files,
    map: c.map, caseHash: caseHash(root, c.files), uncommitted: filesDirty(c.files, dirty),
  }));
}

async function fetchIssues(root: string, label: string, runIds: readonly string[]): Promise<E2eIssueInfo[]> {
  const argv = ['gh', 'issue', 'list', '--label', label, '--state', 'all', '--limit', '200', '--json',
    'number,title,state,url,comments'];
  let stdout: string;
  try {
    stdout = await runCapture(root, argv, 'gh', LIST_TIMEOUT_MS);
  } catch (e) {
    const stderr = e instanceof CaptureFail ? e.stderr : '';
    throw new Error(stderr.split('\n').map((line) => line.trim()).find(Boolean) ?? text(e));
  }
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch (e) {
    throw new Error(`gh: output is not JSON: ${text(e)}`);
  }
  if (!Array.isArray(value)) throw new Error('gh: expected a JSON array');
  const issues: E2eIssueInfo[] = [];
  for (const item of value as Record<string, unknown>[]) {
    if (typeof item?.number !== 'number') continue;
    const comments = Array.isArray(item.comments) ? (item.comments as { body?: unknown }[]) : [];
    const bodies = comments.map((c) => c?.body).filter((body): body is string => typeof body === 'string');
    const str = (key: string): string => (typeof item[key] === 'string' ? (item[key] as string) : '');
    issues.push({
      number: item.number, title: str('title'), url: str('url'), state: str('state'),
      reportedRunIds: reportedRunIds(bodies, runIds),
    });
  }
  return issues;
}

export async function gather(root: string, includeIssues: boolean): Promise<Gathered> {
  const lock = liveLock(root);
  const activeLaunch = lock ? { launchId: lock.launchId, caseId: lock.caseId, startedAt: lock.startedAt } : null;
  const krypton = kryptonRuns(readLedger(root), activeLaunch?.launchId ?? null, (id) => launchFiles(root, id));
  const status: Status = {
    initialized: false, manifest: null, errors: [], cases: [], runs: [], issues: null, issuesError: null,
    activeLaunch, maps: {},
  };
  const gathered: Gathered = { status, cases: [], manifest: null, extRaw: new Map() };

  let manifestText: string;
  try {
    manifestText = readFileSync(manifestPath(root), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      status.runs = mergeRuns(krypton, []);
      return gathered;
    }
    status.initialized = true;
    status.errors.push(`project.toml: ${text(e)}`);
    status.runs = mergeRuns(krypton, []);
    return gathered;
  }
  status.initialized = true;
  const parsed = manifestFromText(manifestText);
  if (!parsed.ok) {
    status.errors.push(...prefixErrors('project.toml', parsed.errors));
    status.runs = mergeRuns(krypton, []);
    return gathered;
  }
  const manifest = parsed.value;
  gathered.manifest = manifest;
  status.manifest = {
    name: manifest.name, history: manifest.history, issueLabel: manifest.issueLabel,
    createPrompt: manifest.createPrompt, reportPrompt: manifest.reportPrompt,
  };

  try {
    const cases = await listCases(root, manifest);
    status.cases = await caseInfos(root, cases);
    status.maps = caseMaps(root, cases);
    for (const [path, entry] of Object.entries(status.maps)) {
      status.errors.push(...entry.errors.map((error) => `map ${path}: ${error}`));
    }
    gathered.cases = cases;
  } catch (e) {
    status.errors.push(text(e));
  }

  const ext = [];
  if (manifest.history) {
    try {
      const history = validateHistory(await adapterJson(root, manifest, 'history'));
      status.errors.push(...prefixErrors('history', history.errors));
      for (const { result, raw } of history.runs) {
        ext.push(extRunInfo(result, extMaterialized(root, result.caseId, result.runId)));
        gathered.extRaw.set(extKey(result.caseId, result.runId), raw);
      }
    } catch (e) {
      status.errors.push(text(e));
    }
  }
  status.runs = mergeRuns(krypton, ext);

  if (includeIssues && manifest.issueLabel !== null) {
    try {
      status.issues = await fetchIssues(root, manifest.issueLabel, status.runs.map((run) => run.runId));
    } catch (e) {
      status.issuesError = text(e);
    }
  }
  return gathered;
}
