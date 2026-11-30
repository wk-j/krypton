// Krypton E2E Adapter Contract v1 — pure TypeScript port (spec 407).
//
// The rules and every error string mirror src-tauri/src/e2e.rs function for
// function; valence carries a third port in Go. conformance.json holds the
// inputs and messages that the Rust and TypeScript tests both assert, so a rule
// changed on one side fails the other. No node: imports: callers hand in parsed
// TOML / JSON values and file contents.

import type { E2eFailedCheck, E2eRunInfo, E2eVerdict } from '../../acp/e2e-command';

type Obj = Record<string, unknown>;

const VERDICTS = ['PASS', 'FAIL', 'ERROR', 'BLOCKED'];
const CHECK_STATUSES = ['pass', 'fail', 'skip', 'blocked', 'info'];
const CHECK_KINDS = ['precondition', 'step', 'expect'];
const TARGET_TYPES = ['http', 'db', 'log', 'file', 'ui', 'cli', 'process', 'other'];
const TARGET_NAME_CHARS = 200;

export const MAP_MAX_BYTES = 64 * 1024;
const MAP_MAX_NODES = 60;
const MAP_MAX_EDGES = 120;
const MAP_MAX_GROUPS = 20;
const MAP_LABEL_LINES = 3;
const MAP_LABEL_CHARS = 60;
const MAP_SOURCE_CHARS = 200;
const MAP_ID_PATTERN = '^[a-z0-9][a-z0-9._-]{0,47}$';
const MAP_ID = new RegExp(MAP_ID_PATTERN);
const MAP_DIRECTIONS = ['LR', 'TB'];
const MAP_SHAPES = ['box', 'gate', 'store', 'actor'];
const MAP_EDGE_KINDS = ['flow', 'reply', 'refused'];

export type Outcome<T> = { ok: true; value: T; warnings: string[] } | { ok: false; errors: string[] };

const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const has = (obj: Obj, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const get = (obj: Obj, key: string): unknown => (has(obj, key) ? obj[key] : undefined);
/** Rust iterates both JSON and TOML tables in key order. */
const keys = (obj: Obj): string[] => Object.keys(obj).sort();
const chars = (text: string): number => [...text].length;
/** TOML integer 1. Callers parse TOML with integers as bigint, so the float 1.0 (a number) is not it. */
const isOne = (value: unknown): boolean => value === 1n;

export function prefixErrors(prefix: string, errors: readonly string[]): string[] {
  return errors.map((error) => `${prefix}: ${error}`);
}

// ─── Paths ──────────────────────────────────────────────────────────────────

export function isRelativeClean(path: string): boolean {
  return path !== '' && !path.startsWith('/') && !path.startsWith('\\') &&
    !path.split(/[/\\]/).some((part) => part === '..');
}

export function sanitizeComponent(value: string): string {
  return [...value].map((c) => (/^[A-Za-z0-9._-]$/.test(c) ? c : '_')).join('');
}

export function extDirName(caseId: string, runId: string): string {
  return `ext-${sanitizeComponent(caseId)}-${sanitizeComponent(runId)}`;
}

/** Root-relative display path of a file inside a run dir. */
export function runRel(dirName: string, file: string): string {
  return `.krypton/e2e/runs/${dirName}/${file}`;
}

// ─── Manifest ───────────────────────────────────────────────────────────────

export interface Manifest {
  name: string;
  adapter: string[];
  history: boolean;
  issueLabel: string | null;
  createPrompt: string | null;
  reportPrompt: string | null;
}

/** Validate a parsed project.toml table. */
export function parseManifest(table: unknown): Outcome<Manifest> {
  const t: Obj = isObj(table) ? table : {};
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isOne(get(t, 'version'))) errors.push('version: must be 1');
  const rawName = get(t, 'name');
  let name = '';
  if (typeof rawName === 'string' && rawName.trim() !== '') name = rawName;
  else errors.push('name: must be a non-empty string');
  const adapter: string[] = [];
  const rawAdapter = get(t, 'adapter');
  if (Array.isArray(rawAdapter) && rawAdapter.length > 0) {
    rawAdapter.forEach((item, i) => {
      if (typeof item === 'string' && item !== '') adapter.push(item);
      else errors.push(`adapter[${i}]: must be a non-empty string`);
    });
  } else {
    errors.push('adapter: must be a non-empty array of non-empty strings');
  }
  let history = false;
  const rawHistory = get(t, 'history');
  if (typeof rawHistory === 'boolean') history = rawHistory;
  else if (rawHistory !== undefined) errors.push('history: must be a boolean');
  const optional = (key: string): string | null => {
    const value = get(t, key);
    if (value === undefined) return null;
    if (typeof value === 'string' && value.trim() !== '') return value;
    errors.push(`${key}: must be a non-empty string`);
    return null;
  };
  const issueLabel = optional('issue_label');
  const createPrompt = optional('create_prompt');
  const reportPrompt = optional('report_prompt');
  const known = ['version', 'name', 'adapter', 'history', 'issue_label', 'create_prompt', 'report_prompt'];
  for (const key of keys(t)) if (!known.includes(key)) warnings.push(`unknown key "${key}"`);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name, adapter, history, issueLabel, createPrompt, reportPrompt }, warnings };
}

// ─── Validation helpers ─────────────────────────────────────────────────────

function requiredStr(obj: Obj, key: string, path: string, errors: string[]): string | null {
  const value = get(obj, key);
  if (value === undefined || value === null) {
    errors.push(`${path}${key}: required`);
    return null;
  }
  if (typeof value === 'string' && value !== '') return value;
  errors.push(`${path}${key}: must be a non-empty string`);
  return null;
}

function optionalStr(obj: Obj, key: string, path: string, errors: string[]): string | null {
  const value = get(obj, key);
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  errors.push(`${path}${key}: must be a string`);
  return null;
}

function checkVersion(obj: Obj, path: string, errors: string[]): void {
  if (get(obj, 'version') !== 1) errors.push(`${path}version: must be 1`);
}

function optionalObject(obj: Obj, key: string, path: string, errors: string[]): Obj | null {
  const value = get(obj, key);
  if (value === undefined || value === null) return null;
  if (isObj(value)) return value;
  errors.push(`${path}${key}: must be an object`);
  return null;
}

function checkScalarParams(params: Obj, path: string, errors: string[]): void {
  for (const k of keys(params)) {
    const v = params[k];
    if (!(typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
      errors.push(`${path}params.${k}: must be a string, number or boolean`);
    }
  }
}

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/;

/** Milliseconds of an RFC 3339 timestamp, or null when it is not one. */
export function rfc3339Millis(text: string): number | null {
  const m = RFC3339.exec(text);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const daysIn = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysIn || hour > 23 || minute > 59 || second > 60) return null;
  if (m[9] !== undefined && (Number(m[9]) > 23 || Number(m[10]) > 59)) return null;
  const zone = m[8].toUpperCase() === 'Z' ? 'Z' : m[8];
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${second === 60 ? '59' : m[6]}${m[7] ?? ''}${zone}`);
  return Number.isNaN(ms) ? null : ms;
}

function timestamp(obj: Obj, key: string, path: string, errors: string[]): string {
  const s = requiredStr(obj, key, path, errors);
  if (s === null) return '';
  if (rfc3339Millis(s) !== null) return s;
  errors.push(`${path}${key}: "${s}" is not an RFC3339 timestamp`);
  return '';
}

// ─── Case list ──────────────────────────────────────────────────────────────

export interface Case {
  id: string;
  title: string;
  code: string | null;
  issue: number | null;
  params: Record<string, string | number>;
  fresh: Record<string, string>;
  files: string[];
  map: string | null;
}

/** Validate adapter list stdout: {"version":1,"cases":[Case]}. */
export function validateCaseList(value: unknown): Outcome<Case[]> {
  if (!isObj(value)) return { ok: false, errors: ['$: must be an object'] };
  const errors: string[] = [];
  checkVersion(value, '', errors);
  const items = get(value, 'cases');
  if (!Array.isArray(items)) {
    errors.push('cases: must be an array');
    return { ok: false, errors };
  }
  const seen = new Set<string>();
  const cases: Case[] = [];
  items.forEach((item: unknown, i) => {
    const p = `cases[${i}].`;
    if (!isObj(item)) {
      errors.push(`cases[${i}]: must be an object`);
      return;
    }
    const before = errors.length;
    const id = requiredStr(item, 'id', p, errors);
    if (id !== null) {
      if (id.startsWith('-')) errors.push(`${p}id: "${id}" must not start with '-'`);
      else if (seen.has(id)) errors.push(`${p}id: duplicate "${id}"`);
      else seen.add(id);
    }
    const title = requiredStr(item, 'title', p, errors);
    const code = optionalStr(item, 'code', p, errors);
    let issue: number | null = null;
    const rawIssue = get(item, 'issue');
    if (rawIssue !== undefined && rawIssue !== null) {
      if (typeof rawIssue === 'number' && Number.isInteger(rawIssue) && rawIssue > 0) issue = rawIssue;
      else errors.push(`${p}issue: ${JSON.stringify(rawIssue)} is not a positive integer`);
    }
    const params: Record<string, string | number> = {};
    const rawParams = optionalObject(item, 'params', p, errors);
    if (rawParams) {
      for (const k of keys(rawParams)) {
        const v = rawParams[k];
        if (typeof v === 'string' || typeof v === 'number') params[k] = v;
        else errors.push(`${p}params.${k}: must be a string or number`);
      }
    }
    const fresh: Record<string, string> = {};
    const rawFresh = optionalObject(item, 'fresh', p, errors);
    if (rawFresh) {
      for (const k of keys(rawFresh)) {
        const v = rawFresh[k];
        if (typeof v === 'string') fresh[k] = v;
        else errors.push(`${p}fresh.${k}: must be a string`);
      }
    }
    const files: string[] = [];
    const rawFiles = get(item, 'files');
    if (Array.isArray(rawFiles)) {
      rawFiles.forEach((file: unknown, j) => {
        if (typeof file !== 'string') errors.push(`${p}files[${j}]: must be a string`);
        else if (isRelativeClean(file)) files.push(file);
        else errors.push(`${p}files[${j}]: "${file}" must be a relative path without ".."`);
      });
    } else if (rawFiles !== undefined && rawFiles !== null) {
      errors.push(`${p}files: must be an array`);
    }
    let map: string | null = null;
    const rawMap = get(item, 'map');
    if (typeof rawMap === 'string') {
      if (isRelativeClean(rawMap)) map = rawMap;
      else errors.push(`${p}map: "${rawMap}" must be a relative path without ".."`);
    } else if (rawMap !== undefined && rawMap !== null) {
      errors.push(`${p}map: must be a string`);
    }
    if (errors.length === before && id !== null && title !== null) {
      cases.push({ id, title, code, issue, params, fresh, files, map });
    }
  });
  return errors.length === 0 ? { ok: true, value: cases, warnings: [] } : { ok: false, errors };
}

// ─── Result ─────────────────────────────────────────────────────────────────

export interface Check {
  group: string | null;
  label: string;
  status: string;
  detail: string | null;
  at: string | null;
  kind: string | null;
  step: string | null;
  evidenceArtifact: string | null;
}

export interface RunResult {
  caseId: string;
  runId: string;
  verdict: string;
  startedAt: string;
  finishedAt: string;
  versions: Record<string, string>;
  params: Obj | null;
  checks: Check[];
  message: string | null;
  artifactLabels: string[];
}

function checkKind(o: Obj, p: string, errors: string[]): string | null {
  const kind = optionalStr(o, 'kind', p, errors);
  if (kind === null || CHECK_KINDS.includes(kind)) return kind;
  errors.push(`${p}kind: "${kind}" is not one of ${CHECK_KINDS.join('|')}`);
  return null;
}

function checkStep(o: Obj, p: string, errors: string[]): string | null {
  const step = optionalStr(o, 'step', p, errors);
  if (step === null || MAP_ID.test(step)) return step;
  errors.push(`${p}step: "${step}" must match ${MAP_ID_PATTERN}`);
  return null;
}

function checkTarget(o: Obj, p: string, errors: string[]): void {
  const target = optionalObject(o, 'target', p, errors);
  if (!target) return;
  const tp = `${p}target.`;
  const type = requiredStr(target, 'type', tp, errors);
  if (type !== null && !TARGET_TYPES.includes(type)) {
    errors.push(`${tp}type: "${type}" is not one of ${TARGET_TYPES.join('|')}`);
  }
  const name = requiredStr(target, 'name', tp, errors);
  if (name !== null) {
    if (/[\n\r]/.test(name)) errors.push(`${tp}name: must be a single line`);
    else if (chars(name) > TARGET_NAME_CHARS) errors.push(`${tp}name: longer than ${TARGET_NAME_CHARS} characters`);
  }
}

function checkEvidence(o: Obj, p: string, errors: string[]): string | null {
  const evidence = optionalObject(o, 'evidence', p, errors);
  if (!evidence) return null;
  const ep = `${p}evidence.`;
  const pointer = optionalStr(evidence, 'pointer', ep, errors);
  if (pointer !== null && !(pointer === '' || pointer.startsWith('/'))) {
    errors.push(`${ep}pointer: "${pointer}" must be empty or start with "/"`);
  }
  return requiredStr(evidence, 'artifact', ep, errors);
}

/** Validate one Result object. path prefixes error locations (e.g. "runs[3]."). */
export function validateResult(value: unknown, path: string): Outcome<RunResult> {
  if (!isObj(value)) {
    const at = path.replace(/\.+$/, '') || '$';
    return { ok: false, errors: [`${at}: must be an object`] };
  }
  const errors: string[] = [];
  checkVersion(value, path, errors);
  const caseId = requiredStr(value, 'caseId', path, errors) ?? '';
  const runId = requiredStr(value, 'runId', path, errors) ?? '';
  let verdict = requiredStr(value, 'verdict', path, errors) ?? '';
  if (verdict !== '' && !VERDICTS.includes(verdict)) {
    errors.push(`${path}verdict: "${verdict}" is not one of ${VERDICTS.join('|')}`);
    verdict = '';
  }
  const startedAt = timestamp(value, 'startedAt', path, errors);
  const finishedAt = timestamp(value, 'finishedAt', path, errors);
  optionalStr(value, 'env', path, errors);
  const message = optionalStr(value, 'message', path, errors);
  const versions: Record<string, string> = {};
  const rawVersions = optionalObject(value, 'versions', path, errors);
  if (rawVersions) {
    for (const k of keys(rawVersions)) {
      const v = rawVersions[k];
      if (typeof v === 'string') versions[k] = v;
      else errors.push(`${path}versions.${k}: must be a string`);
    }
  }
  const params = optionalObject(value, 'params', path, errors);
  if (params) checkScalarParams(params, path, errors);
  const checks: Check[] = [];
  const rawChecks = get(value, 'checks');
  if (Array.isArray(rawChecks)) {
    rawChecks.forEach((item: unknown, i) => {
      const p = `${path}checks[${i}].`;
      if (!isObj(item)) {
        errors.push(`${path}checks[${i}]: must be an object`);
        return;
      }
      const group = optionalStr(item, 'group', p, errors);
      const detail = optionalStr(item, 'detail', p, errors);
      const at = optionalStr(item, 'at', p, errors);
      const kind = checkKind(item, p, errors);
      const step = checkStep(item, p, errors);
      checkTarget(item, p, errors);
      const checkParams = optionalObject(item, 'params', p, errors);
      if (checkParams) checkScalarParams(checkParams, p, errors);
      const evidenceArtifact = checkEvidence(item, p, errors);
      optionalStr(item, 'expected', p, errors);
      optionalStr(item, 'actual', p, errors);
      const label = requiredStr(item, 'label', p, errors);
      let status = requiredStr(item, 'status', p, errors);
      if (status !== null && !CHECK_STATUSES.includes(status)) {
        errors.push(`${p}status: "${status}" is not one of ${CHECK_STATUSES.join('|')}`);
        status = null;
      }
      if (label !== null && status !== null) {
        checks.push({ group, label, status, detail, at, kind, step, evidenceArtifact });
      }
    });
  } else {
    errors.push(`${path}checks: must be an array`);
  }
  const artifactLabels: string[] = [];
  const rawArtifacts = get(value, 'artifacts');
  if (Array.isArray(rawArtifacts)) {
    rawArtifacts.forEach((item: unknown, i) => {
      const p = `${path}artifacts[${i}].`;
      if (!isObj(item)) {
        errors.push(`${path}artifacts[${i}]: must be an object`);
        return;
      }
      const label = requiredStr(item, 'label', p, errors);
      if (label !== null) artifactLabels.push(label);
      requiredStr(item, 'path', p, errors);
    });
  } else if (rawArtifacts !== undefined && rawArtifacts !== null) {
    errors.push(`${path}artifacts: must be an array`);
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    warnings: [],
    value: { caseId, runId, verdict, startedAt, finishedAt, versions, params, checks, message, artifactLabels },
  };
}

/** Valid runs (with their raw JSON) and one error per invalid item. */
export function validateHistory(value: unknown): { runs: { result: RunResult; raw: unknown }[]; errors: string[] } {
  if (!isObj(value)) return { runs: [], errors: ['$: must be an object'] };
  const errors: string[] = [];
  checkVersion(value, '', errors);
  const items = get(value, 'runs');
  if (!Array.isArray(items)) {
    errors.push('runs: must be an array');
    return { runs: [], errors };
  }
  const runs: { result: RunResult; raw: unknown }[] = [];
  items.forEach((item: unknown, i) => {
    const outcome = validateResult(item, `runs[${i}].`);
    if (outcome.ok) runs.push({ result: outcome.value, raw: item });
    else errors.push(outcome.errors.join('; '));
  });
  return { runs, errors };
}

// ─── System map (spec 0355) ─────────────────────────────────────────────────

export interface E2eMap {
  direction: string;
  groups: { id: string; label: string }[];
  nodes: { id: string; label: string; group: string | null; shape: string; source: string | null }[];
  edges: { from: string; to: string; label: string | null; kind: string }[];
}

export interface E2eMapEntry {
  map: E2eMap | null;
  errors: string[];
  warnings: string[];
}

function tomlStr(table: Obj, key: string, p: string, errors: string[]): string | null {
  const value = get(table, key);
  if (value === undefined) return null;
  if (typeof value === 'string') return value;
  errors.push(`${p}${key}: must be a string`);
  return null;
}

function tomlRequiredStr(table: Obj, key: string, p: string, errors: string[]): string | null {
  if (!has(table, key)) {
    errors.push(`${p}${key}: required`);
    return null;
  }
  return tomlStr(table, key, p, errors);
}

function tomlEnum(table: Obj, key: string, p: string, allowed: string[], fallback: string, errors: string[]): string {
  const s = tomlStr(table, key, p, errors);
  if (s === null) return fallback;
  if (allowed.includes(s)) return s;
  errors.push(`${p}${key}: "${s}" is not one of ${allowed.join('|')}`);
  return fallback;
}

function tomlTables(table: Obj, key: string, path: string, limit: number, errors: string[]): [string, Obj][] {
  const value = get(table, key);
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push(`${path}: must be an array of tables`);
    return [];
  }
  if (value.length > limit) errors.push(`${path}: ${value.length} is over the limit of ${limit}`);
  const out: [string, Obj][] = [];
  value.forEach((item: unknown, i) => {
    if (isObj(item)) out.push([`${path}[${i}]`, item]);
    else errors.push(`${path}[${i}]: must be a table`);
  });
  return out;
}

function warnUnknownKeys(table: Obj, known: string[], at: string, warnings: string[]): void {
  for (const key of keys(table)) {
    if (known.includes(key)) continue;
    warnings.push(at === '' ? `unknown key "${key}"` : `${at}: unknown key "${key}"`);
  }
}

function checkMapLabel(label: string, at: string, errors: string[]): void {
  const lines = label.split('\n');
  if (lines.length > MAP_LABEL_LINES) {
    errors.push(`${at}: more than ${MAP_LABEL_LINES} lines`);
    return;
  }
  lines.forEach((line, i) => {
    if (chars(line) > MAP_LABEL_CHARS) errors.push(`${at}: line ${i + 1} is longer than ${MAP_LABEL_CHARS} characters`);
  });
}

function mapLabel(table: Obj, p: string, errors: string[]): string {
  const s = tomlRequiredStr(table, 'label', p, errors);
  if (s === null) return '';
  if (s.trim() === '') {
    errors.push(`${p}label: must not be empty`);
    return '';
  }
  checkMapLabel(s, `${p}label`, errors);
  return s;
}

function mapId(table: Obj, p: string, seen: Set<string>, errors: string[]): string {
  const id = tomlRequiredStr(table, 'id', p, errors);
  if (id === null) return '';
  if (!MAP_ID.test(id)) errors.push(`${p}id: "${id}" must match ${MAP_ID_PATTERN}`);
  if (seen.has(id)) errors.push(`${p}id: duplicate "${id}"`);
  seen.add(id);
  return id;
}

function mapEndpoint(table: Obj, key: string, p: string, nodes: Set<string>, errors: string[]): string {
  const id = tomlRequiredStr(table, key, p, errors);
  if (id === null) return '';
  if (!nodes.has(id)) errors.push(`${p}${key}: unknown node "${id}"`);
  return id;
}

/** Validate a parsed map table (TOML), filling every default. */
export function parseMap(table: unknown): Outcome<E2eMap> {
  const t: Obj = isObj(table) ? table : {};
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isOne(get(t, 'version'))) errors.push('version: must be 1');
  const direction = tomlEnum(t, 'direction', '', MAP_DIRECTIONS, 'LR', errors);
  warnUnknownKeys(t, ['version', 'direction', 'group', 'node', 'edge'], '', warnings);

  const groups: E2eMap['groups'] = [];
  const groupIds = new Set<string>();
  for (const [at, g] of tomlTables(t, 'group', 'group', MAP_MAX_GROUPS, errors)) {
    const p = `${at}.`;
    const id = mapId(g, p, groupIds, errors);
    const label = mapLabel(g, p, errors);
    warnUnknownKeys(g, ['id', 'label'], at, warnings);
    groups.push({ id, label });
  }

  const nodes: E2eMap['nodes'] = [];
  const nodeIds = new Set<string>();
  for (const [at, n] of tomlTables(t, 'node', 'nodes', MAP_MAX_NODES, errors)) {
    const p = `${at}.`;
    const id = mapId(n, p, nodeIds, errors);
    const label = mapLabel(n, p, errors);
    const group = tomlStr(n, 'group', p, errors);
    if (group !== null && !groupIds.has(group)) errors.push(`${p}group: unknown group "${group}"`);
    const shape = tomlEnum(n, 'shape', p, MAP_SHAPES, 'box', errors);
    const source = tomlStr(n, 'source', p, errors);
    if (source !== null) {
      if (source.includes('\n')) errors.push(`${p}source: must be a single line`);
      else if (chars(source) > MAP_SOURCE_CHARS) errors.push(`${p}source: longer than ${MAP_SOURCE_CHARS} characters`);
    }
    warnUnknownKeys(n, ['id', 'label', 'group', 'shape', 'source'], at, warnings);
    nodes.push({ id, label, group, shape, source });
  }

  const edges: E2eMap['edges'] = [];
  for (const [at, e] of tomlTables(t, 'edge', 'edges', MAP_MAX_EDGES, errors)) {
    const p = `${at}.`;
    const from = mapEndpoint(e, 'from', p, nodeIds, errors);
    const to = mapEndpoint(e, 'to', p, nodeIds, errors);
    const label = tomlStr(e, 'label', p, errors) || null;
    if (label !== null) checkMapLabel(label, `${p}label`, errors);
    const kind = tomlEnum(e, 'kind', p, MAP_EDGE_KINDS, 'flow', errors);
    warnUnknownKeys(e, ['from', 'to', 'label', 'kind'], at, warnings);
    edges.push({ from, to, label, kind });
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { direction, groups, nodes, edges }, warnings };
}

// ─── Run records ────────────────────────────────────────────────────────────

export interface GitInfo {
  sha: string;
  branch: string;
  dirty: boolean;
}

export interface StartLine {
  kind: 'start';
  launchId: string;
  startedAt: string;
  caseId: string;
  argv: string[];
  params: Record<string, string>;
  git: GitInfo | null;
  caseHash: string | null;
}

export interface FinishLine {
  kind: 'finish';
  launchId: string;
  finishedAt: string;
  exitCode: number | null;
  cancelled: boolean;
}

export type LedgerLine = StartLine | FinishLine;

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string');

function ledgerLine(value: unknown): LedgerLine | null {
  if (!isObj(value) || typeof value.launchId !== 'string') return null;
  if (value.kind === 'start') {
    if (typeof value.startedAt !== 'string' || typeof value.caseId !== 'string' || !strings(value.argv)) return null;
    const params: Record<string, string> = {};
    if (value.params !== undefined && value.params !== null) {
      if (!isObj(value.params)) return null;
      for (const [k, v] of Object.entries(value.params)) {
        if (typeof v !== 'string') return null;
        params[k] = v;
      }
    }
    let git: GitInfo | null = null;
    if (value.git !== undefined && value.git !== null) {
      const g = value.git;
      if (!isObj(g) || typeof g.sha !== 'string' || typeof g.branch !== 'string' || typeof g.dirty !== 'boolean') return null;
      git = { sha: g.sha, branch: g.branch, dirty: g.dirty };
    }
    if (value.caseHash !== undefined && value.caseHash !== null && typeof value.caseHash !== 'string') return null;
    return {
      kind: 'start', launchId: value.launchId, startedAt: value.startedAt, caseId: value.caseId,
      argv: value.argv, params, git, caseHash: (value.caseHash as string | undefined) ?? null,
    };
  }
  if (value.kind === 'finish') {
    if (typeof value.finishedAt !== 'string') return null;
    const exit = value.exitCode;
    if (exit !== undefined && exit !== null && !(typeof exit === 'number' && Number.isInteger(exit))) return null;
    if (value.cancelled !== undefined && typeof value.cancelled !== 'boolean') return null;
    return {
      kind: 'finish', launchId: value.launchId, finishedAt: value.finishedAt,
      exitCode: (exit as number | undefined) ?? null, cancelled: value.cancelled === true,
    };
  }
  return null;
}

/** Parse launches.jsonl; malformed lines are skipped. */
export function parseLedger(text: string): LedgerLine[] {
  const out: LedgerLine[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const entry = ledgerLine(JSON.parse(line));
      if (entry) out.push(entry);
    } catch {
      // Skipped, as Krypton does.
    }
  }
  return out;
}

/** One ledger line as Krypton writes it (key order included). */
export function ledgerText(line: LedgerLine): string {
  return JSON.stringify(line.kind === 'start'
    ? {
      kind: 'start', launchId: line.launchId, startedAt: line.startedAt, caseId: line.caseId, argv: line.argv,
      params: line.params, git: line.git, caseHash: line.caseHash,
    }
    : {
      kind: 'finish', launchId: line.launchId, finishedAt: line.finishedAt, exitCode: line.exitCode,
      cancelled: line.cancelled,
    }) + '\n';
}

type Counts = E2eRunInfo['counts'];

export function summarizeChecks(checks: readonly Check[]): { counts: Counts; failed: E2eFailedCheck[] } {
  const counts: Counts = { pass: 0, fail: 0, skip: 0, blocked: 0, info: 0 };
  const failed: E2eFailedCheck[] = [];
  for (const check of checks) {
    if (check.status === 'pass') counts.pass += 1;
    else if (check.status === 'fail') counts.fail += 1;
    else if (check.status === 'skip') counts.skip += 1;
    else if (check.status === 'blocked') counts.blocked += 1;
    else counts.info += 1;
    if (check.status === 'fail' || check.status === 'blocked') {
      failed.push({ group: check.group, label: check.label, status: check.status, detail: check.detail });
    }
  }
  return { counts, failed };
}

export function stringifyParams(params: Obj): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys(params)) {
    const v = params[k];
    out[k] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return out;
}

/** What a launch left in runs/<launchId>/. */
export interface LaunchFiles {
  /** result.json text, or null when the file is absent. */
  result: string | null;
  hasLog: boolean;
}

/** Join one ledger start with its finish and its result.json. */
export function launchRunInfo(start: StartLine, finish: FinishLine | null, files: LaunchFiles): E2eRunInfo {
  let parsed: Outcome<RunResult> | null = null;
  if (files.result !== null) {
    try {
      parsed = validateResult(JSON.parse(files.result), '');
    } catch (e) {
      parsed = { ok: false, errors: [`result.json: ${e instanceof Error ? e.message : String(e)}`] };
    }
  }
  let verdict: E2eVerdict;
  let message: string | null = null;
  if (parsed === null) verdict = 'NO RESULT';
  else if (!parsed.ok) {
    verdict = 'INVALID RESULT';
    message = parsed.errors.join('; ');
  } else {
    verdict = parsed.value.verdict as E2eVerdict;
    message = parsed.value.message;
  }
  if (finish === null) verdict = 'INTERRUPTED';
  else if (finish.cancelled) {
    verdict = 'CANCELLED';
    message = 'cancelled';
  }
  const summary = parsed?.ok ? summarizeChecks(parsed.value.checks) : summarizeChecks([]);
  return {
    caseId: start.caseId,
    code: null,
    runId: parsed?.ok ? parsed.value.runId : start.launchId,
    origin: 'krypton',
    launchId: start.launchId,
    verdict,
    startedAt: start.startedAt,
    finishedAt: finish ? finish.finishedAt : null,
    counts: summary.counts,
    failed: summary.failed,
    versions: parsed?.ok ? parsed.value.versions : {},
    params: start.params,
    git: start.git,
    caseHash: start.caseHash,
    exitCode: finish ? finish.exitCode : null,
    resultPath: files.result !== null ? runRel(start.launchId, 'result.json') : null,
    logPath: files.hasLog ? runRel(start.launchId, 'log') : null,
    message,
    argv: start.argv,
  };
}

/** Every launch in the ledger except the active one (start without finish). */
export function kryptonRuns(
  ledger: readonly LedgerLine[],
  activeLaunch: string | null,
  files: (launchId: string) => LaunchFiles,
): E2eRunInfo[] {
  const finishes = new Map<string, FinishLine>();
  for (const line of ledger) if (line.kind === 'finish') finishes.set(line.launchId, line);
  const runs: E2eRunInfo[] = [];
  for (const line of ledger) {
    if (line.kind !== 'start') continue;
    const finish = finishes.get(line.launchId) ?? null;
    if (finish === null && activeLaunch === line.launchId) continue;
    runs.push(launchRunInfo(line, finish, files(line.launchId)));
  }
  return runs;
}

export function extRunInfo(result: RunResult, materialized: boolean): E2eRunInfo {
  const summary = summarizeChecks(result.checks);
  return {
    caseId: result.caseId,
    code: null,
    runId: result.runId,
    origin: 'ext',
    launchId: null,
    verdict: result.verdict as E2eVerdict,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    counts: summary.counts,
    failed: summary.failed,
    versions: result.versions,
    params: result.params ? stringifyParams(result.params) : null,
    git: null,
    caseHash: null,
    exitCode: null,
    resultPath: materialized ? runRel(extDirName(result.caseId, result.runId), 'result.json') : null,
    logPath: null,
    message: result.message,
    argv: null,
  };
}

/** Krypton runs ∪ history runs, deduped by (caseId, runId) preferring Krypton's, newest first. */
export function mergeRuns(krypton: readonly E2eRunInfo[], ext: readonly E2eRunInfo[]): E2eRunInfo[] {
  const seen = new Set<string>();
  const runs: E2eRunInfo[] = [];
  for (const run of [...krypton, ...ext]) {
    const key = JSON.stringify([run.caseId, run.runId]);
    if (seen.has(key)) continue;
    seen.add(key);
    runs.push(run);
  }
  const time = (run: E2eRunInfo): number => (run.startedAt === null ? null : rfc3339Millis(run.startedAt)) ?? -Infinity;
  const id = (run: E2eRunInfo): string => run.launchId ?? run.runId;
  return runs
    .map((run, index) => ({ run, index }))
    .sort((a, b) => time(b.run) - time(a.run) || (id(b.run) < id(a.run) ? -1 : id(b.run) > id(a.run) ? 1 : a.index - b.index))
    .map((entry) => entry.run);
}

/** Known runIds that occur in any of the comment bodies (run order kept). */
export function reportedRunIds(bodies: readonly string[], runIds: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of runIds) {
    if (id === '' || out.includes(id)) continue;
    if (bodies.some((body) => body.includes(id))) out.push(id);
  }
  return out;
}

// ─── Params, argv, launch ids ───────────────────────────────────────────────

/** fresh starts from case.fresh, then explicit params overlay (explicit wins). */
export function mergeParams(c: Case, explicit: Record<string, string>, fresh: boolean): Record<string, string> {
  return { ...(fresh ? c.fresh : {}), ...explicit };
}

/** <adapter…> run <caseId> --param k=v… with params sorted by key. */
export function buildRunArgv(adapter: readonly string[], caseId: string, params: Record<string, string>): string[] {
  const argv = [...adapter, 'run', caseId];
  for (const k of keys(params)) argv.push('--param', `${k}=${params[k]}`);
  return argv;
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** UTC YYYYMMDDTHHMMSSZ. */
export function launchIdBase(now: Date): string {
  return `${pad(now.getUTCFullYear(), 4)}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
}

/** UTC YYYY-MM-DDTHH:MM:SSZ, as the ledger records times. */
export function nowRfc3339(now: Date): string {
  return now.toISOString().replace(/\.\d+Z$/, 'Z');
}

// ─── Git marks ──────────────────────────────────────────────────────────────

/** Paths from git status --porcelain (v1) output. */
export function porcelainPaths(text: string): string[] {
  return text.split('\n').filter((line) => line.length > 3).map((line) => {
    const path = line.slice(3);
    const renamed = path.split(' -> ');
    return renamed[renamed.length - 1].replace(/^"+|"+$/g, '');
  });
}

export function filesDirty(files: readonly string[], dirty: readonly string[]): boolean {
  const trim = (path: string): string => path.replace(/\/+$/, '');
  return files.some((file) => {
    const f = trim(file);
    return dirty.some((path) => {
      const p = trim(path);
      return p === f || p.startsWith(`${f}/`) || f.startsWith(`${p}/`);
    });
  });
}

export function tailLines(text: string, n: number): string {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.slice(Math.max(0, lines.length - n)).map((line) => line.replace(/\r$/, '')).join('\n');
}

// ─── Adapter check ──────────────────────────────────────────────────────────

export interface AdapterCheck {
  ok: boolean;
  name: string;
  cases: number;
  errors: string[];
  warnings: string[];
}

/** A smoke Result's checks[].at against its case's map (spec 0355). */
export function checkResultAt(
  c: Case,
  maps: Readonly<Record<string, E2eMapEntry>>,
  checks: readonly Check[],
  report: AdapterCheck,
): void {
  if (c.map === null) {
    if (checks.some((check) => check.at !== null)) {
      report.warnings.push(`result: checks carry "at" but case "${c.id}" has no map`);
    }
    return;
  }
  const map = has(maps, c.map) ? maps[c.map].map : null;
  if (!map) return;
  const nodes = new Set(map.nodes.map((node) => node.id));
  checks.forEach((check, i) => {
    if (check.at !== null && !nodes.has(check.at)) {
      report.errors.push(`result: checks[${i}].at: "${check.at}" is not a node of ${c.map}`);
    }
  });
}

/** A smoke Result's rev 5 references (spec 0328): step keys and evidence labels. */
export function checkResultRefs(result: RunResult, report: AdapterCheck): void {
  const declared = new Map<string, number>();
  result.checks.forEach((check, i) => {
    if (check.kind === 'step' && check.step !== null && !declared.has(check.step)) declared.set(check.step, i);
  });
  const labels = new Set(result.artifactLabels);
  result.checks.forEach((check, j) => {
    const isStep = check.kind === 'step';
    if (check.step !== null) {
      const i = declared.get(check.step);
      if (i !== undefined && isStep && i !== j) {
        report.errors.push(`result: checks[${j}].step: "${check.step}" is already declared by checks[${i}]`);
      } else if (i === undefined && !isStep) {
        report.errors.push(`result: checks[${j}].step: "${check.step}" is not a declared step`);
      }
    }
    if (check.evidenceArtifact !== null && !labels.has(check.evidenceArtifact)) {
      report.errors.push(`result: checks[${j}].evidence.artifact: "${check.evidenceArtifact}" is not an artifact label`);
    }
    if (check.kind === 'precondition' && check.status === 'fail') {
      report.warnings.push(`result: checks[${j}]: a failed precondition is "blocked"`);
    }
  });
}
