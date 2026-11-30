// kwf e2e — the subcommands (spec 407). One function per `#e2e` subcommand of
// the harness (src/acp/harness-e2e-controller.ts), plus `check`, which stands in
// for the `e2e_adapter_check` MCP tool.

import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import bootstrapMd from '../../../src-tauri/src/e2e-bootstrap.md?raw';
import contractMd from '../../../src-tauri/src/e2e-contract.md?raw';
import {
  formatE2eCaseDetail, formatE2eRunSummary, formatE2eStatus, githubRepoUrl, renderE2ePrompt,
} from '../../../src/acp/e2e-command';
import type { E2eRunInfo } from '../../../src/acp/e2e-command';
import {
  buildRunArgv, checkResultAt, checkResultRefs, extDirName, launchRunInfo, mergeParams, nowRfc3339, prefixErrors,
  runRel, validateHistory, validateResult,
} from '../../../src/workflows/e2e/contract';
import type { AdapterCheck, Case, FinishLine, StartLine } from '../../../src/workflows/e2e/contract';
import { PORTABLE_WORKFLOW_POLICY, e2eInitPrompt } from '../../../src/workflows/prompts';

import {
  allocateLaunchId, appendLedger, caseHash, caseMaps, confineResultPath, launchFiles, loadManifest, manifestFromText,
  manifestPath, materializeExt, pruneLogs, readLedger, runsDir, writeGuides,
} from './fs';
import { adapterJson, extKey, gather, gitInfo, listCases } from './gather';
import type { Status } from './gather';
import { acquireLock, liveLock, readLock, releaseLock, updateLock } from './lock';
import type { ActiveLaunch } from './lock';
import { CANCEL_KILL_DELAY_MS, GROUPS, LOG_CAP, adapterResolves, gitOutput, killGroup } from './process';

export const PREFIX = 'kwf e2e';
const BUSY = 'busy — another e2e run is active in this project; kwf e2e cancel stops it';
const NOT_INITIALIZED = 'e2e not initialized — kwf e2e init';

/** What a subcommand answers: text for a reader, data for --json, and the exit code. */
export interface Reply {
  text: string;
  data: unknown;
  exitCode: number;
}

/** A failure the reader can act on; exits 1. */
export class E2eError extends Error {}

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ─── status ─────────────────────────────────────────────────────────────────

export async function status(root: string, echo: string, caseId: string | null): Promise<Reply> {
  const gathered = await gather(root, true);
  const s = gathered.status;
  return {
    text: caseId === null ? formatE2eStatus(echo, s, PREFIX) : formatE2eCaseDetail(echo, s, caseId, PREFIX),
    data: s,
    exitCode: s.initialized && s.errors.length === 0 ? 0 : 1,
  };
}

// ─── launches ───────────────────────────────────────────────────────────────

class LogSink {
  private written = 0;
  private fd: number | null;

  constructor(path: string) {
    try {
      this.fd = openSync(path, 'w');
    } catch {
      this.fd = null;
    }
  }

  write(data: Buffer): void {
    if (this.fd === null || this.written >= LOG_CAP) return;
    const room = LOG_CAP - this.written;
    try {
      if (data.length <= room) {
        writeSync(this.fd, data);
        this.written += data.length;
      } else {
        writeSync(this.fd, data.subarray(0, room));
        writeSync(this.fd, '\n[truncated]\n');
        this.written = LOG_CAP;
      }
    } catch {
      this.close();
    }
  }

  close(): void {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
  }
}

/**
 * Launch argv for caseId: take the lock, record the start, stream the output
 * into the run log, record the finish. A SIGINT/SIGTERM/SIGHUP to this process
 * cancels the launch (TERM to the adapter's group, KILL after 5 s).
 */
async function runLaunch(
  root: string,
  caseId: string,
  argv: string[],
  params: Record<string, string>,
  hash: string | null,
): Promise<E2eRunInfo> {
  if (argv.length === 0) throw new E2eError('adapter argv is empty');
  mkdirSync(runsDir(root), { recursive: true });
  const startedAt = nowRfc3339(new Date());
  const launchId = allocateLaunchId(root, new Date());
  const lock: ActiveLaunch = { owner: 'kwf', pid: process.pid, pgid: null, launchId, caseId, startedAt };
  if (acquireLock(root, lock)) throw new E2eError(BUSY);

  let cancelled = false;
  let pgid: number | null = null;
  let killTimer: NodeJS.Timeout | null = null;
  const cancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    killGroup(pgid, 'SIGTERM');
    killTimer = setTimeout(() => killGroup(pgid, 'SIGKILL'), CANCEL_KILL_DELAY_MS);
  };
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, cancel);

  try {
    const runDir = join(runsDir(root), launchId);
    mkdirSync(runDir, { recursive: true });
    pruneLogs(root);
    const start: StartLine = {
      kind: 'start', launchId, startedAt, caseId, argv, params, git: await gitInfo(root), caseHash: hash,
    };
    appendLedger(root, start);

    const sink = new LogSink(join(runDir, 'log'));
    let spawnError: string | null = null;
    const exitCode = await new Promise<number | null>((resolve) => {
      const child = spawn(argv[0], argv.slice(1), {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: GROUPS,
        env: { ...process.env, KRYPTON_E2E_RESULT: join(runDir, 'result.json') },
      });
      child.stdout.on('data', (chunk: Buffer) => sink.write(chunk));
      child.stderr.on('data', (chunk: Buffer) => sink.write(chunk));
      child.on('spawn', () => {
        pgid = child.pid ?? null;
        updateLock(root, { ...lock, pgid });
        if (cancelled) killGroup(pgid, 'SIGTERM');
      });
      child.on('error', (e) => {
        if (spawnError !== null || pgid !== null) return;
        spawnError = `failed to spawn ${argv[0]}: ${e.message}`;
        sink.write(Buffer.from(`${spawnError}\n`));
        resolve(null);
      });
      child.on('close', (code) => resolve(code));
    });
    sink.close();

    const finish: FinishLine = {
      kind: 'finish', launchId, finishedAt: nowRfc3339(new Date()), exitCode, cancelled,
    };
    appendLedger(root, finish);
    if (spawnError !== null) throw new E2eError(spawnError);
    return launchRunInfo(start, finish, launchFiles(root, launchId));
  } finally {
    if (killTimer) clearTimeout(killTimer);
    for (const signal of signals) process.off(signal, cancel);
    releaseLock(root, launchId);
  }
}

function runReply(echo: string, run: E2eRunInfo): Reply {
  return { text: formatE2eRunSummary(echo, run), data: run, exitCode: run.verdict === 'PASS' ? 0 : 1 };
}

async function launchCase(
  root: string,
  c: Case,
  adapter: readonly string[],
  params: Record<string, string>,
  fresh: boolean,
): Promise<E2eRunInfo> {
  const merged = mergeParams(c, params, fresh);
  const run = await runLaunch(root, c.id, buildRunArgv(adapter, c.id, merged), merged, caseHash(root, c.files));
  return { ...run, code: c.code };
}

export async function runCase(
  root: string,
  echo: string,
  caseId: string,
  params: Record<string, string>,
  fresh: boolean,
): Promise<Reply> {
  if (liveLock(root)) throw new E2eError(BUSY);
  const manifest = loadManifestOrFail(root);
  const cases = await listCases(root, manifest).catch((e: unknown) => {
    throw new E2eError(text(e));
  });
  const c = cases.find((entry) => entry.id === caseId);
  if (!c) throw new E2eError(`unknown case "${caseId}"; known: ${cases.map((entry) => entry.id).join(', ')}`);
  return runReply(echo, await launchCase(root, c, manifest.adapter, params, fresh));
}

/** Every listed case in order. A launch failure or a cancel ends the queue; a FAIL or BLOCKED verdict does not. */
export async function runAll(root: string, fresh: boolean, emit: (text: string) => void): Promise<Reply> {
  const echoAll = `${PREFIX} run all${fresh ? ' --fresh' : ''}`;
  const gathered = await gather(root, false);
  if (!gathered.manifest || gathered.cases.length === 0) {
    return { text: formatE2eStatus(echoAll, gathered.status, PREFIX), data: [], exitCode: 1 };
  }
  const runs: E2eRunInfo[] = [];
  let failure: string | null = null;
  for (const c of gathered.cases) {
    const echo = `${PREFIX} run ${c.id}${fresh ? ' --fresh' : ''}`;
    try {
      const run = await launchCase(root, c, gathered.manifest.adapter, {}, fresh);
      runs.push(run);
      emit(formatE2eRunSummary(echo, run));
      if (run.verdict === 'CANCELLED') break;
    } catch (e) {
      failure = `${echo}\n${text(e)}`;
      break;
    }
  }
  const passed = runs.filter((run) => run.verdict === 'PASS').length;
  const lines = failure === null ? [] : [failure];
  lines.push(`${passed}/${gathered.cases.length} passed${runs.length < gathered.cases.length ? `, ${gathered.cases.length - runs.length} not run` : ''}`);
  return {
    text: lines.join('\n'),
    data: runs,
    exitCode: failure === null && passed === gathered.cases.length ? 0 : 1,
  };
}

export async function rerun(root: string, echo: string): Promise<Reply> {
  const start = readLedger(root).reverse().find((line): line is StartLine => line.kind === 'start');
  if (!start) throw new E2eError('no previous launch');
  if (liveLock(root)) throw new E2eError(BUSY);
  // Best effort: the hash and code need the case's list entry.
  let c: Case | undefined;
  try {
    c = (await listCases(root, loadManifest(root))).find((entry) => entry.id === start.caseId);
  } catch {
    c = undefined;
  }
  const run = await runLaunch(root, start.caseId, start.argv, start.params, c ? caseHash(root, c.files) : null);
  return runReply(echo, { ...run, code: c?.code ?? null });
}

export function cancel(root: string): Reply {
  if (!GROUPS) throw new E2eError('cancel is not supported on this platform');
  const lock = readLock(root);
  const live = liveLock(root);
  if (!lock || !live) {
    // A stale lock: its owner died. Stop what it left running and clear it.
    const orphaned = lock ? killGroup(lock.pgid, 'SIGTERM') : false;
    if (lock) releaseLock(root, lock.launchId);
    return {
      text: orphaned ? `stopped the orphaned adapter of ${lock?.launchId}` : 'no e2e run is active',
      data: { signalled: orphaned, launchId: lock?.launchId ?? null },
      exitCode: 0,
    };
  }
  if (live.owner === 'krypton') throw new E2eError(`launch ${live.launchId} is owned by Krypton — use #e2e cancel`);
  process.kill(live.pid, 'SIGTERM');
  return { text: `cancelling ${live.launchId}`, data: { signalled: true, launchId: live.launchId }, exitCode: 0 };
}

// ─── check ──────────────────────────────────────────────────────────────────

function loadManifestOrFail(root: string): ReturnType<typeof loadManifest> {
  try {
    return loadManifest(root);
  } catch (e) {
    throw new E2eError(text(e));
  }
}

/** The body of Krypton's `e2e_adapter_check`. */
export async function adapterCheck(root: string, resultPath: string | null): Promise<AdapterCheck> {
  const report: AdapterCheck = { ok: false, name: '', cases: 0, errors: [], warnings: [] };
  let manifestText: string;
  try {
    manifestText = readFileSync(manifestPath(root), 'utf8');
  } catch (e) {
    report.errors.push(`project.toml: .krypton/e2e/project.toml: ${text(e)}`);
    return report;
  }
  const parsed = manifestFromText(manifestText);
  if (!parsed.ok) {
    report.errors.push(...prefixErrors('project.toml', parsed.errors));
    return report;
  }
  const manifest = parsed.value;
  report.warnings.push(...prefixErrors('project.toml', parsed.warnings));
  report.name = manifest.name;
  if (!adapterResolves(root, manifest.adapter[0])) {
    report.errors.push(
      `adapter[0]: "${manifest.adapter[0]}" not found (relative paths resolve from the project root; bare names on PATH)`,
    );
  }
  let cases: Case[] | null = null;
  try {
    cases = await listCases(root, manifest);
    report.cases = cases.length;
    if (cases.length === 0) report.warnings.push('list: no cases');
  } catch (e) {
    report.errors.push(text(e));
  }
  const maps = cases ? caseMaps(root, cases) : {};
  for (const [path, entry] of Object.entries(maps)) {
    report.errors.push(...entry.errors.map((error) => `map ${path}: ${error}`));
    report.warnings.push(...entry.warnings.map((warning) => `map ${path}: ${warning}`));
  }
  if (resultPath !== null) {
    try {
      const file = confineResultPath(root, resultPath);
      let value: unknown;
      try {
        value = JSON.parse(readFileSync(file, 'utf8'));
      } catch (e) {
        throw new Error(`result: ${text(e)}`);
      }
      const outcome = validateResult(value, '');
      if (!outcome.ok) {
        report.errors.push(...prefixErrors('result', outcome.errors));
      } else {
        checkResultRefs(outcome.value, report);
        if (cases) {
          const c = cases.find((entry) => entry.id === outcome.value.caseId);
          if (c) checkResultAt(c, maps, outcome.value.checks, report);
          else report.errors.push(`result: caseId "${outcome.value.caseId}" is not a listed case`);
        }
      }
    } catch (e) {
      report.errors.push(text(e));
    }
  }
  if (manifest.history) {
    try {
      const history = validateHistory(await adapterJson(root, manifest, 'history'));
      report.errors.push(...prefixErrors('history', history.errors));
    } catch (e) {
      report.errors.push(text(e));
    }
  }
  report.ok = report.errors.length === 0;
  return report;
}

export async function check(root: string, echo: string, resultPath: string | null): Promise<Reply> {
  const report = await adapterCheck(root, resultPath);
  const lines = [echo, `${report.ok ? 'ok' : 'not ok'}${report.name ? `  ${report.name}` : ''}  ${report.cases} case(s)`];
  lines.push(...report.errors.map((error) => `error: ${error}`), ...report.warnings.map((warning) => `warning: ${warning}`));
  return { text: lines.join('\n'), data: report, exitCode: report.ok ? 0 : 1 };
}

// ─── prompts: init, case, report ────────────────────────────────────────────

function promptReply(subcommand: string, prompt: string): Reply {
  const full = PORTABLE_WORKFLOW_POLICY + prompt;
  return { text: full, data: { subcommand, prompt: full }, exitCode: 0 };
}

export function init(root: string, hint: string): Reply {
  let manifest: string | null;
  try {
    manifest = writeGuides(root, contractMd, bootstrapMd);
  } catch (e) {
    throw new E2eError(`e2e init failed: ${text(e)}`);
  }
  return promptReply('init', e2eInitPrompt(hint, manifest, { runtime: 'portable' }));
}

/** The labelled issue's URL, else one built from the GitHub origin, else #N. */
async function issueUrl(root: string, s: Status, issue: number): Promise<string> {
  const listed = s.issues?.find((entry) => entry.number === issue);
  if (listed) return listed.url;
  const remote = await gitOutput(root, ['remote', 'get-url', 'origin']);
  const repo = remote === null ? null : githubRepoUrl(remote);
  return repo ? `${repo}/issues/${issue}` : `#${issue}`;
}

async function statusForPrompt(root: string): Promise<Awaited<ReturnType<typeof gather>>> {
  const gathered = await gather(root, true);
  if (!gathered.status.initialized || !gathered.status.manifest) throw new E2eError(NOT_INITIALIZED);
  return gathered;
}

export async function writeCase(root: string, issue: number): Promise<Reply> {
  const { status: s } = await statusForPrompt(root);
  const template = s.manifest?.createPrompt;
  if (!template) throw new E2eError('create_prompt is not set in .krypton/e2e/project.toml');
  return promptReply('case', renderE2ePrompt(template, { issue, issueUrl: await issueUrl(root, s, issue) }));
}

export async function report(root: string, target: string): Promise<Reply> {
  const gathered = await statusForPrompt(root);
  const s = gathered.status;
  const template = s.manifest?.reportPrompt;
  if (!template) throw new E2eError('report_prompt is not set in .krypton/e2e/project.toml');
  const run = s.runs.find((r) => r.runId === target || r.launchId === target) ??
    s.runs.find((r) => r.caseId === target && (r.verdict === 'PASS' || r.verdict === 'FAIL'));
  if (!run) throw new E2eError(`e2e report: no run matches "${target}"`);
  let resultPath = run.resultPath;
  if (run.origin === 'krypton') {
    if (resultPath === null) throw new E2eError(`e2e report: run ${run.runId} has no result file`);
  } else {
    const raw = gathered.extRaw.get(extKey(run.caseId, run.runId));
    if (raw === undefined) throw new E2eError(`e2e report: run ${run.runId} has no result`);
    materializeExt(root, run.caseId, run.runId, raw);
    resultPath = runRel(extDirName(run.caseId, run.runId), 'result.json');
  }
  const issue = gathered.cases.find((c) => c.id === run.caseId)?.issue ?? null;
  if (issue === null) throw new E2eError(`e2e report: case ${run.caseId} has no linked issue`);
  return promptReply('report', renderE2ePrompt(template, {
    issue, issueUrl: await issueUrl(root, s, issue), runId: run.runId, resultPath,
  }));
}
