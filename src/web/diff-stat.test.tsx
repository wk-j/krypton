import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { DiffStat } from './diff-stat';

const stat = { repoRoot: '/repo', files: 3, added: 48, removed: 25, truncated: false };

describe('DiffStat', () => {
  it('renders the spec 220 counts in the add / remove ink', () => {
    const html = renderToStaticMarkup(<DiffStat stat={stat} />);
    expect(html).toContain('<span class="harness-web__diff-add">+48</span>');
    expect(html).toContain('<span class="harness-web__diff-del">-25</span>');
  });

  it('renders nothing for a clean tree or a Harness without a repo', () => {
    expect(renderToStaticMarkup(<DiffStat stat={{ ...stat, files: 0, added: 0, removed: 0 }} />)).toBe('');
    expect(renderToStaticMarkup(<DiffStat stat={null} />)).toBe('');
  });
});
