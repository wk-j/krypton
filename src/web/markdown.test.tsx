import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { decodeEntities, Markdown, safeHref } from './markdown';

function html(text: string): string {
  return renderToStaticMarkup(<Markdown text={text} />);
}

describe('Markdown', () => {
  it('renders headings, lists, code and tables as elements', () => {
    const out = html('## Title\n\n- **bold** and `code`\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```');
    expect(out).toContain('<h2>Title</h2>');
    expect(out).toContain('<strong>bold</strong>');
    expect(out).toContain('<code>code</code>');
    expect(out).toContain('<th style="text-align:right">b</th>');
    expect(out).toContain('<pre><code>const x = 1;</code></pre>');
  });

  it('shows raw HTML as text, never as markup', () => {
    const out = html('hi <script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
    expect(out).not.toContain('<script');
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;script&gt;');
  });

  it('drops unsafe hrefs and never loads images', () => {
    const out = html('[a](javascript:alert(1)) [b](https://example.com) ![pic](https://example.com/p.png)');
    expect(out).not.toContain('javascript:');
    expect(out).toContain('href="https://example.com/"');
    expect(out).not.toContain('<img');
    expect(out).toContain('[image: pic]');
    expect(out).toContain('rel="noopener noreferrer"');
  });

  it('renders task lists with disabled checkboxes', () => {
    const out = html('- [x] done\n- [ ] todo');
    expect(out).toContain('checked=""');
    expect(out).toContain('disabled=""');
  });
});

describe('safeHref', () => {
  it('keeps http(s) and mailto only', () => {
    expect(safeHref('https://a.test/x')).toBe('https://a.test/x');
    expect(safeHref('mailto:a@b.test')).toBe('mailto:a@b.test');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,hi')).toBeNull();
    expect(safeHref('/relative')).toBeNull();
    expect(safeHref(null)).toBeNull();
  });
});

describe('decodeEntities', () => {
  it('decodes the entities marked leaves for an HTML renderer', () => {
    expect(decodeEntities('a &amp; b &lt;c&gt; &#39;d&#x27; &bogus;')).toBe("a & b <c> 'd' &bogus;");
  });
});
