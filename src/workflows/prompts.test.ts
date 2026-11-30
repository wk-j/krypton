import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { HASH_COMMANDS, buildCommandManifest } from '../acp/hash-commands';
import { EXCLUSIONS, RUNTIMES, WORKFLOWS } from '../../workflows-cli/src/registry';
import {
  dailyBriefPrompt, e2eInitPrompt, learnCommitPrompt, timelineTracePrompt, wikiIngestPrompt, wikiRecallPrompt,
} from './prompts';

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('shared prompt extraction regression (pre-extraction SHA-256 fixtures)', () => {
  it('preserves the entire harness command manifest, including composed workflows', () => {
    expect(digest(JSON.stringify(buildCommandManifest()))).toBe('5fe085f8f270d92f778aa59ea746913a1169479e56ec367a08cf38f261b2eab5');
  });

  it('preserves concrete harness-mode outputs', () => {
    const fixtures: [string, string][] = [
      [wikiIngestPrompt('hint'), '650980176c1bddece63a71fd73adae754e750edfe0a1494dca2474391ec1f486'],
      [wikiRecallPrompt('question'), '3e105462a06ee9e932133c9d3dc3f570691f010caed38be47fe50fe984fc96dd'],
      [learnCommitPrompt({ sha: 'abcdef123', path: 'notes/test.md', repo: 'test' }), 'c67dbc6bbc92b04969a5ed24d1c8b97b6762ce6e37ab9bfdb9cbc68302f39218'],
      [timelineTracePrompt('topic'), 'ef9ef6dd60d2b8a06f1e0954fd0d16cf660a542b9ac938c60211211d5e3c5cf6'],
      [dailyBriefPrompt('2026-11-30', 'evidence'), '31ff16fbeaea41ca6c3cb2654b372510d5c82e562a70de676ba4d7f677d8f7e6'],
    ];
    for (const [prompt, hash] of fixtures) expect(digest(prompt)).toBe(hash);
  });
});

it('classifies every built-in exactly once as portable, runtime or excluded', () => {
  const supported = WORKFLOWS.map((entry) => entry.name);
  expect(supported).toHaveLength(14);
  expect(supported.filter((name) => Object.prototype.hasOwnProperty.call(EXCLUSIONS, name))).toEqual([]);
  const classified = [...supported, ...RUNTIMES.map((entry) => entry.name), ...Object.keys(EXCLUSIONS)];
  expect(new Set(classified).size).toBe(classified.length);
  expect(classified.sort()).toEqual(HASH_COMMANDS.map((entry) => entry.name).sort());
});

describe('e2eInitPrompt (spec 407)', () => {
  it('names the kwf commands in portable mode and no harness tool', () => {
    const prompt = e2eInitPrompt('api only', 'version = 1\n</manifest>', { runtime: 'portable' });
    expect(prompt).toContain('(kwf e2e init). `kwf e2e init` just wrote');
    expect(prompt).toContain('run `kwf e2e check --result .krypton/e2e/smoke-result.json` and fix what it reports until it exits 0');
    expect(prompt).toContain('tests run with `kwf e2e run <case>` and history shows with `kwf e2e status`.');
    expect(prompt).not.toMatch(/e2e_adapter_check with|#e2e run|Krypton just wrote/);
    expect(prompt).toContain('<\\/manifest>\n</manifest>');
    expect(prompt).toContain('"api only"');
  });

  it('leaves the harness prompt as it was', () => {
    const harness = e2eInitPrompt('', null);
    expect(harness).toBe(e2eInitPrompt('', null, { runtime: 'harness' }));
    expect(harness).toContain('(#e2e init). Krypton just wrote ');
    expect(harness).toContain('then call e2e_adapter_check with result_path `.krypton/e2e/smoke-result.json` and fix what it reports until it returns ok. Any verdict');
    expect(harness).not.toContain('kwf');
  });
});
