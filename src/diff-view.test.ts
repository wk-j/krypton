// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

import {
  DiffContentView,
  nextDiffScrollTarget,
  smoothDiffScrollStep,
} from './diff-view';

describe('ordinary diff rendering', () => {
  it('keeps every hunk visible and navigates between files', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const diff = [
      'diff --git a/first.txt b/first.txt',
      '--- a/first.txt',
      '+++ b/first.txt',
      '@@ -1 +1 @@',
      '-old first',
      '+new first',
      '@@ -20 +20 @@',
      '-old later',
      '+new later',
      'diff --git a/second.txt b/second.txt',
      '--- a/second.txt',
      '+++ b/second.txt',
      '@@ -1 +1 @@',
      '-old second',
      '+new second',
      '',
    ].join('\n');
    const view = new DiffContentView(diff, container);
    try {
      const lines = () => [...container.querySelectorAll('.d2h-code-line-ctn')];
      expect(lines().map((line) => line.textContent)).toEqual(expect.arrayContaining([
        'new first', 'new later',
      ]));
      expect(lines().every((line) => (line.closest('tr') as HTMLElement).style.display !== 'none')).toBe(true);
      expect(view.onKeyDown(new KeyboardEvent('keydown', { key: ']' }))).toBe(true);
      expect(container.querySelector('.krypton-diff__file-path')?.textContent).toBe('second.txt');
      expect(lines().some((line) => line.textContent === 'new second')).toBe(true);
      view.onKeyDown(new KeyboardEvent('keydown', { key: '[' }));
      expect(lines().some((line) => line.textContent === 'new later')).toBe(true);
    } finally {
      view.dispose();
      container.remove();
    }
  });
});

describe('Diff view smooth scrolling (spec 243)', () => {
  it('approaches a lower target monotonically and lands exactly', () => {
    let scrollTop = 0;
    const positions: number[] = [];

    for (let frame = 0; frame < 100; frame++) {
      const next = smoothDiffScrollStep(scrollTop, 180);
      expect(next.scrollTop).toBeGreaterThanOrEqual(scrollTop);
      expect(next.scrollTop).toBeLessThanOrEqual(180);
      scrollTop = next.scrollTop;
      positions.push(scrollTop);
      if (next.done) break;
    }

    expect(positions.length).toBeGreaterThan(1);
    expect(scrollTop).toBe(180);
  });

  it('reverses without overshooting and snaps subpixel remainders', () => {
    let scrollTop = 180;

    for (let frame = 0; frame < 100; frame++) {
      const next = smoothDiffScrollStep(scrollTop, 60);
      expect(next.scrollTop).toBeLessThanOrEqual(scrollTop);
      expect(next.scrollTop).toBeGreaterThanOrEqual(60);
      scrollTop = next.scrollTop;
      if (next.done) break;
    }

    expect(scrollTop).toBe(60);
    expect(smoothDiffScrollStep(59.75, 60)).toEqual({ scrollTop: 60, done: true });
  });

  it('extends repeated input, reverses from the viewport, and clamps bounds', () => {
    expect(nextDiffScrollTarget(20, 60, 40, 500)).toBe(100);
    expect(nextDiffScrollTarget(20, 100, -40, 500)).toBe(0);
    expect(nextDiffScrollTarget(480, null, 40, 500)).toBe(500);
    expect(nextDiffScrollTarget(20, null, -40, 500)).toBe(0);
  });
});
