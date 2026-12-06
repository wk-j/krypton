// Spec 411 — agent markdown as React elements. `marked.lexer()` turns the text
// into a token tree and this file walks it into elements: no HTML string is ever
// built, so nothing reaches `dangerouslySetInnerHTML` (ADR-0033). Raw HTML in the
// markdown renders as text, links keep only http(s)/mailto hrefs, and images are
// never loaded — they render as links.

import { memo } from 'react';
import type { JSX, ReactNode } from 'react';
import { Lexer } from 'marked';
import type { Token, Tokens } from 'marked';

import '../loopback/kit/prose';

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** The href to keep, or null when the link must not navigate anywhere. */
export function safeHref(href: string | null | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href);
    return SAFE_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null; // relative or malformed: this origin has nothing to link to
  }
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** marked leaves entities for the HTML renderer to decode; React would show them literally. */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function inline(tokens: readonly Token[] | undefined): ReactNode[] {
  return (tokens ?? []).map((token, index) => inlineToken(token, index));
}

function inlineToken(token: Token, key: number): ReactNode {
  switch (token.type) {
    case 'text': {
      const text = token as Tokens.Text;
      return text.tokens ? <span key={key}>{inline(text.tokens)}</span> : decodeEntities(text.text);
    }
    case 'escape':
      return (token as Tokens.Escape).text;
    case 'strong':
      return <strong key={key}>{inline((token as Tokens.Strong).tokens)}</strong>;
    case 'em':
      return <em key={key}>{inline((token as Tokens.Em).tokens)}</em>;
    case 'del':
      return <del key={key}>{inline((token as Tokens.Del).tokens)}</del>;
    case 'codespan':
      return <code key={key}>{(token as Tokens.Codespan).text}</code>;
    case 'br':
      return <br key={key} />;
    case 'link': {
      const link = token as Tokens.Link;
      const href = safeHref(link.href);
      const body = inline(link.tokens);
      return href
        ? <a key={key} href={href} target="_blank" rel="noopener noreferrer" title={link.title ?? undefined}>{body}</a>
        : <span key={key} className="harness-web__link">{body}</span>;
    }
    case 'image': {
      const image = token as Tokens.Image;
      const href = safeHref(image.href);
      const label = `[image: ${image.text || 'untitled'}]`;
      return href
        ? <a key={key} href={href} target="_blank" rel="noopener noreferrer">{label}</a>
        : <span key={key} className="harness-web__link">{label}</span>;
    }
    case 'html':
      return (token as Tokens.HTML).raw;
    default:
      return 'raw' in token ? token.raw : null;
  }
}

function blocks(tokens: readonly Token[]): ReactNode[] {
  return tokens.map((token, index) => blockToken(token, index));
}

function blockToken(token: Token, key: number): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'paragraph':
      return <p key={key}>{inline((token as Tokens.Paragraph).tokens)}</p>;
    case 'heading': {
      const heading = token as Tokens.Heading;
      const Tag = `h${Math.min(6, Math.max(1, heading.depth))}` as 'h1';
      return <Tag key={key}>{inline(heading.tokens)}</Tag>;
    }
    case 'code':
      return <pre key={key}><code>{(token as Tokens.Code).text}</code></pre>;
    case 'blockquote':
      return <blockquote key={key}>{blocks((token as Tokens.Blockquote).tokens)}</blockquote>;
    case 'hr':
      return <hr key={key} />;
    case 'list': {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => <li key={index}>{listItem(item)}</li>);
      if (!list.ordered) return <ul key={key}>{items}</ul>;
      const start = typeof list.start === 'number' && list.start !== 1 ? list.start : undefined;
      return <ol key={key} start={start}>{items}</ol>;
    }
    case 'table': {
      const table = token as Tokens.Table;
      const align = (index: number): 'left' | 'center' | 'right' | undefined => table.align[index] ?? undefined;
      return (
        <div key={key} className="harness-web__table">
          <table>
            <thead>
              <tr>{table.header.map((cell, index) => <th key={index} style={{ textAlign: align(index) }}>{inline(cell.tokens)}</th>)}</tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, index) => <td key={index} style={{ textAlign: align(index) }}>{inline(cell.tokens)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case 'html':
      return <p key={key}>{(token as Tokens.HTML).raw.trimEnd()}</p>;
    case 'text': {
      const text = token as Tokens.Text;
      return <p key={key}>{text.tokens ? inline(text.tokens) : decodeEntities(text.text)}</p>;
    }
    default:
      return 'raw' in token ? <p key={key}>{token.raw}</p> : null;
  }
}

/** A tight item holds bare `text` tokens (no paragraph margins); a loose one holds paragraphs. */
function listItem(item: Tokens.ListItem): ReactNode[] {
  return item.tokens.map((token, index) => {
    if (token.type === 'checkbox') {
      return <input key={index} type="checkbox" checked={(token as Tokens.Checkbox).checked} disabled readOnly />;
    }
    if (token.type === 'text') {
      const text = token as Tokens.Text;
      return <span key={index}>{text.tokens ? inline(text.tokens) : decodeEntities(text.text)}</span>;
    }
    return blockToken(token, index);
  });
}

/** Parse `text` and walk it into elements. Exported for tests. */
export function renderMarkdown(text: string): ReactNode[] {
  return blocks(Lexer.lex(text, { gfm: true, breaks: false }));
}

/** One rendered message body; memoized by text so a sealed row never re-parses. */
export const Markdown = memo(function Markdown({ text }: { text: string }): JSX.Element {
  return <div className="lb-prose lb-prose--wide harness-web__md">{renderMarkdown(text)}</div>;
});
