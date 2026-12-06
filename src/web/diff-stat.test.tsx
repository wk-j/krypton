import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { DiffStat } from './diff-stat';

const stat = { repoRoot: '/repo', files: 3, added: 48, removed: 25, truncated: false };

describe('DiffStat', () => {
  it('renders the spec 220 counts with the file count in the title', () => {
    const html = renderToStaticMarkup(<DiffStat stat={stat} />);
    expect(html).toContain('>+48<');
    expect(html).toContain('>-25<');
    expect(html).toContain('across 3 files');
  });

  it('renders nothing for a clean tree or a Harness without a repo', () => {
    expect(renderToStaticMarkup(<DiffStat stat={{ ...stat, files: 0, added: 0, removed: 0 }} />)).toBe('');
    expect(renderToStaticMarkup(<DiffStat stat={null} />)).toBe('');
  });
});
