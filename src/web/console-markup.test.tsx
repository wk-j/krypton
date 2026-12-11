// Spec 414 — Harness Web copies the desktop harness's markup so the desktop
// sheets style it. This keeps the copies honest: every desktop class the page
// renders must still be declared by a desktop sheet (a rename on the desktop
// fails here, naming the class), and no loopback-kit (Binance) class or sheet
// may come back.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const WEB_DIR = import.meta.dirname;
const SRC_DIR = join(WEB_DIR, '..');

function files(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, keep);
    return keep(entry.name) ? [path] : [];
  });
}

/** The page's own sources (tests excluded). */
const WEB_SOURCES = files(WEB_DIR, (name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name));

/** Every class selector a desktop sheet declares. */
const DESKTOP_CLASSES = new Set(
  [...files(join(SRC_DIR, 'styles'), (name) => name.endsWith('.css')), ...files(join(SRC_DIR, 'acp', 'components'), (name) => name.endsWith('.css'))]
    .flatMap((path) => [...readFileSync(path, 'utf8').matchAll(/\.((?:acp-harness|acp-review-thread|acp-ticket|acp-ticket-dock)__[a-z0-9_-]+)/g)].map((match) => match[1])),
);

const DESKTOP_CLASS = /\b((?:acp-harness|acp-review-thread|acp-ticket|acp-ticket-dock)__[a-z0-9_-]+)/g;

interface Use {
  readonly file: string;
  readonly cls: string;
  /** Followed by `${…}`: a modifier composed at runtime (`--${status}`). */
  readonly prefix: boolean;
}

function uses(): Use[] {
  return WEB_SOURCES.flatMap((path) => {
    const text = readFileSync(path, 'utf8');
    return [...text.matchAll(DESKTOP_CLASS)].map((match) => ({
      file: path.slice(SRC_DIR.length + 1),
      cls: match[1],
      prefix: text.startsWith('${', (match.index ?? 0) + match[0].length),
    }));
  });
}

describe('Harness Web console markup (spec 414)', () => {
  it('renders only desktop classes a desktop sheet still declares', () => {
    const found = uses();
    expect(found.length).toBeGreaterThan(40);
    const missing = found
      .filter((use) => (use.prefix
        ? ![...DESKTOP_CLASSES].some((cls) => cls.startsWith(use.cls))
        : !DESKTOP_CLASSES.has(use.cls)))
      .map((use) => `${use.file}: ${use.cls}${use.prefix ? '…' : ''}`);
    expect([...new Set(missing)]).toEqual([]);
  });

  it('uses no loopback-kit class, component or sheet', () => {
    const offenders = WEB_SOURCES.flatMap((path) => {
      const text = readFileSync(path, 'utf8');
      const hits: string[] = [];
      if (/["'`\s]lb-[a-z]/.test(text)) hits.push('an lb- class');
      for (const match of text.matchAll(/from '\.\.\/loopback\/(kit\/[a-z-]+|styles\/[a-z.-]+)'/g)) {
        // Logic-only kit modules carry no style and stay (spec 414 §Research).
        if (!['kit/hooks', 'kit/island'].includes(match[1])) hits.push(match[1]);
      }
      for (const match of text.matchAll(/import '\.\.\/loopback\/[^']+'/g)) hits.push(match[0]);
      return hits.map((hit) => `${path.slice(SRC_DIR.length + 1)}: ${hit}`);
    });
    expect(offenders).toEqual([]);
  });
});
