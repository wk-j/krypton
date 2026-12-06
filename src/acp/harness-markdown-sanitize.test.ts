// @vitest-environment happy-dom
// Spec 412 Phase 0 / ADR-0034 — the one sanitised marked path.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

import { markdownToSafeHtml, sanitizeMarkdownTree } from './harness-markdown';

function render(text: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = markdownToSafeHtml(text);
  return host;
}

describe('markdownToSafeHtml', () => {
  it('keeps ordinary markdown', () => {
    const host = render('# Title\n\nSome **bold** and `code` with [a link](https://example.com).\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n');
    expect(host.querySelector('h1')?.textContent).toBe('Title');
    expect(host.querySelector('strong')?.textContent).toBe('bold');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(host.querySelectorAll('td')).toHaveLength(2);
    const box = host.querySelector('input');
    expect(box?.getAttribute('type')).toBe('checkbox');
    expect(box?.hasAttribute('checked')).toBe(true);
  });

  it('keeps highlight.js classes on fenced code', () => {
    const host = render('```js\nconst a = 1;\n```\n');
    expect(host.querySelector('code')?.className).toContain('hljs');
    expect(host.querySelector('span[class^="hljs-"]')).not.toBeNull();
  });

  it('strips event handlers, scripts, styles and meta refresh from raw HTML', () => {
    const host = render([
      'hello <img src="x.png" onerror="alert(1)"> world',
      '',
      '<script>alert(1)</script>',
      '',
      '<style>body{display:none}</style>',
      '',
      '<meta http-equiv="refresh" content="0;url=https://example.com">',
      '',
      '<iframe src="https://example.com"></iframe>',
      '',
      '<div onclick="x()" style="position:fixed">inside</div>',
    ].join('\n'));
    const html = host.innerHTML;
    expect(html).not.toMatch(/onerror|onclick|<script|<style|<meta|<iframe|<div|style=/i);
    expect(host.querySelector('img')?.getAttribute('src')).toBe('x.png');
    expect(host.textContent).toContain('inside');
    expect(host.textContent).not.toContain('alert(1)');
    expect(host.textContent).not.toContain('display:none');
  });

  it('neutralises javascript: links and images', () => {
    const host = render('[x](javascript:alert(1)) <a href="JaVaScRiPt:alert(2)">y</a> ![i](javascript:alert(3))');
    for (const anchor of Array.from(host.querySelectorAll('a'))) {
      expect(anchor.getAttribute('href')).toBe('#');
    }
    expect(host.querySelector('img')?.hasAttribute('src')).toBe(false);
  });

  it('drops a non-checkbox input and form controls', () => {
    const host = render('<input type="text" value="x"> <form action="https://example.com"><button>go</button></form>');
    expect(host.querySelector('input, form, button')).toBeNull();
    expect(host.textContent).toContain('go');
  });
});

describe('sanitizeMarkdownTree', () => {
  it('turns an unknown element into its text, nested ones included', () => {
    const host = document.createElement('div');
    host.innerHTML = '<p>a <svg><a href="javascript:x"><text>b</text></a></svg> c</p>';
    sanitizeMarkdownTree(host);
    expect(host.querySelector('svg')).toBeNull();
    expect(host.textContent).toBe('a b c');
  });
});

describe('ADR-0034 rail', () => {
  it('no harness code calls md.parse outside harness-markdown.ts', () => {
    const root = join(__dirname);
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== 'harness-markdown.ts') {
          if (/\bmd\.parse\(/.test(readFileSync(path, 'utf8'))) offenders.push(relative(root, path));
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
