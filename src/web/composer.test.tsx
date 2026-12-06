import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { Composer } from './composer';
import type { ComposerProps } from './composer';

function props(overrides: Partial<ComposerProps> = {}): ComposerProps {
  return {
    lane: 'Claude-1',
    draft: '',
    disabled: false,
    disabledReason: '',
    sending: false,
    busy: false,
    inputRef: null,
    onDraft: () => undefined,
    onSend: () => undefined,
    onCancel: () => undefined,
    ...overrides,
  };
}

describe('Composer', () => {
  it('shows only the Enter send cap while idle', () => {
    const html = renderToStaticMarkup(<Composer {...props()} />);
    expect(html).toContain('<kbd>Enter</kbd> send');
    expect(html).not.toContain('Ctrl+C');
    expect(html).not.toContain('harness-web__input--busy');
  });

  it('puts the cancel cap inside the box while a turn runs', () => {
    const html = renderToStaticMarkup(<Composer {...props({ busy: true })} />);
    expect(html).toContain('harness-web__input--busy');
    expect(html).toMatch(/<button[^>]*harness-web__hint-btn[^>]*><kbd>Ctrl\+C<\/kbd> cancel<\/button>/);
    expect(html).toContain('<kbd>Enter</kbd> queue');
    expect(html).not.toContain('lb-btn');
  });
});
