import { describe, expect, it } from 'vitest';

import fixtures from '../../../src/workflows/e2e/conformance.json';
import {
  checkResultRefs, parseManifest, parseMap, validateCaseList, validateHistory, validateResult,
} from '../../../src/workflows/e2e/contract';
import type { AdapterCheck } from '../../../src/workflows/e2e/contract';

import { parseToml } from './fs';

interface Fixture {
  name: string;
  kind: string;
  input: unknown;
  errors: string[];
  warnings: string[];
}

function run(kind: string, input: unknown): { errors: string[]; warnings: string[] } {
  const outcome = (o: { ok: true; warnings: string[] } | { ok: false; errors: string[] }): { errors: string[]; warnings: string[] } =>
    (o.ok ? { errors: [], warnings: o.warnings } : { errors: o.errors, warnings: [] });
  switch (kind) {
    case 'manifest':
    case 'map': {
      const table = parseToml(input as string);
      if (!table.ok) throw new Error(table.errors.join('; '));
      return outcome(kind === 'manifest' ? parseManifest(table.value) : parseMap(table.value));
    }
    case 'caseList':
      return outcome(validateCaseList(input));
    case 'result':
      return outcome(validateResult(input, ''));
    case 'history':
      return { errors: validateHistory(input).errors, warnings: [] };
    case 'refs': {
      const result = validateResult(input, '');
      if (!result.ok) throw new Error(result.errors.join('; '));
      const report: AdapterCheck = { ok: false, name: '', cases: 0, errors: [], warnings: [] };
      checkResultRefs(result.value, report);
      return report;
    }
    default:
      throw new Error(`unknown fixture kind ${kind}`);
  }
}

// The same file is asserted by `e2e_contract_conformance_fixtures` in
// src-tauri/src/e2e.rs: messages are compared exactly, in sorted order.
describe('Adapter Contract v1 conformance fixtures', () => {
  it.each(fixtures as Fixture[])('$name', ({ kind, input, errors, warnings }) => {
    const got = run(kind, input);
    expect([...got.errors].sort()).toEqual([...errors].sort());
    expect([...got.warnings].sort()).toEqual([...warnings].sort());
  });
});
