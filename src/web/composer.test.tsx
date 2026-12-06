import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { Composer } from './composer';
import type { ComposerProps } from './composer';

function props(overrides: Partial<ComposerProps> = {}): ComposerProps {
  return {
    lane: 'Claude-1',
    status: 'idle',
    queueDepth: 0,
    draft: '',
    disabled: false,
    disabledReason: '',
    sending: false,
    busy: false,
    running: false,
    inputRef: null,
    onDraft: () => undefined,
    onSend: () => undefined,
    onCancel: () => undefined,
    ...overrides,
  };
}

describe('Composer', () => {
  it('is the desktop composer: status readout, legend and the draft line well', () => {
    const html = renderToStaticMarkup(<Composer {...props()} />);
    expect(html).toContain('class="acp-harness__composer"');
    expect(html).toContain('<span class="acp-harness__memory-chip" role="status"><span class="acp-harness__meta-seg" data-seg="status">idle</span></span>');
    expect(html).toContain('<span class="acp-harness__lane-tag">Claude-1</span>');
    expect(html).toMatch(/<div class="acp-harness__input-line">.*<textarea class="acp-harness__input"/);
    expect(html).not.toContain('lb-');
  });

  it('shows only the Enter send cap while idle', () => {
    const html = renderToStaticMarkup(<Composer {...props()} />);
    expect(html).toContain('<kbd>Enter</kbd> send');
    expect(html).not.toContain('Ctrl+C');
    expect(html).not.toContain('acp-harness__memory-chip--running');
  });

  it('lights the status readout and offers a pressable cancel while a turn runs', () => {
    const html = renderToStaticMarkup(<Composer {...props({ busy: true, running: true, status: 'busy', queueDepth: 2 })} />);
    expect(html).toContain('acp-harness__memory-chip acp-harness__memory-chip--running');
    expect(html).toContain('<span class="acp-harness__meta-seg" data-seg="queue">queue 2</span>');
    expect(html).toMatch(/<button[^>]*class="krypton-key-hint harness-web__hint"[^>]*><kbd>Ctrl\+C<\/kbd> cancel<\/button>/);
    expect(html).toContain('<kbd>Enter</kbd> queue');
  });

  it('says why the box is off', () => {
    const html = renderToStaticMarkup(<Composer {...props({ disabled: true, disabledReason: 'Claude-1 is stopped', status: 'stopped' })} />);
    expect(html).toContain('<span class="acp-harness__meta-seg" data-seg="text">Claude-1 is stopped</span>');
    expect(html).not.toContain('<kbd>Enter</kbd>');
  });
});
