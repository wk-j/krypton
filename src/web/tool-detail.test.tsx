import { describe, expect, it } from 'vitest';

import { unifiedLines } from './tool-detail';

describe('unifiedLines', () => {
  it('marks added, removed and kept lines', () => {
    const { lines, cut } = unifiedLines('a\nb\nc\n', 'a\nB\nc\n');
    expect(cut).toBe(false);
    expect(lines).toEqual([
      { sign: ' ', text: 'a' },
      { sign: '-', text: 'b' },
      { sign: '+', text: 'B' },
      { sign: ' ', text: 'c' },
    ]);
  });

  it('stops at the line cap', () => {
    const big = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n');
    const { lines, cut } = unifiedLines('', big);
    expect(cut).toBe(true);
    expect(lines.length).toBe(1500);
  });
});
