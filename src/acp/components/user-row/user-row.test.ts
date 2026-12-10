import { describe, expect, it } from 'vitest';

import { createPathImage } from '../../harness-images';
import type { HarnessTranscriptItem } from '../../harness-view-types';
import type { RowProps } from '../transcript-row';
import { UserRow } from './index';

function user(over: Partial<HarnessTranscriptItem> = {}): HarnessTranscriptItem {
  return { id: 'u1', kind: 'user', text: 'refactor the harness view', ...over };
}

function props(item: HarnessTranscriptItem, streaming: boolean, isNew = false): RowProps {
  return { item, isNew, streaming, lane: null, projectDir: null, resolveLocalImages: false };
}

function mount(item: HarnessTranscriptItem, streaming: boolean): { row: UserRow; next: RowProps } {
  const next = props(item, streaming);
  const row = new UserRow(next);
  row.update(next);
  return { row, next };
}

describe('UserRow', () => {
  it('emits the default user label and one body text node', () => {
    const { row } = mount(user(), false);

    expect(row.el.className).toBe('acp-harness__msg acp-harness__msg--user');
    const label = row.el.querySelector('.acp-harness__msg-label');
    expect(label?.className).toBe('acp-harness__msg-label');
    expect(label?.textContent).toBe('user');
    const body = row.el.querySelector('.acp-harness__msg-body');
    expect(body?.className).toBe('acp-harness__msg-body');
    expect(body?.childNodes).toHaveLength(1);
    expect(body?.textContent).toBe('refactor the harness view');
  });

  it('reads `steer…` while the steer is pending and `steer` once it is taken', () => {
    const item = user({ steer: 'pending' });
    const { row, next } = mount(item, false);
    const label = row.el.querySelector('.acp-harness__msg-label');

    expect(label?.textContent).toBe('steer…');
    expect(label?.className).toBe(
      'acp-harness__msg-label acp-harness__msg-label--steer acp-harness__msg-label--steer-pending',
    );

    item.steer = 'injected';
    row.update(next);

    expect(label?.textContent).toBe('steer');
    expect(label?.className).toBe('acp-harness__msg-label acp-harness__msg-label--steer');
  });

  it('appends the voice marker to whichever label the row carries', () => {
    const { row } = mount(user({ voice: true }), false);
    const steered = mount(user({ steer: 'injected', voice: true }), false);

    expect(row.el.querySelector('.acp-harness__msg-label')?.textContent).toBe('user · voice');
    expect(row.el.querySelector('.acp-harness__msg-label')?.className).toBe(
      'acp-harness__msg-label acp-harness__msg-label--voice',
    );
    expect(steered.row.el.querySelector('.acp-harness__msg-label')?.textContent).toBe('steer · voice');
  });

  it('grows one text node across chunks while live', () => {
    const item = user({ text: 'open ' });
    const { row, next } = mount(item, true);
    const body = row.el.querySelector('.acp-harness__msg-body');
    const node = body?.firstChild;
    expect(body?.className).toBe('acp-harness__msg-body acp-harness__msg-body--stream-plain');

    item.text = 'open the model ';
    row.update(next);
    item.text = 'open the model picker';
    row.update(next);

    expect(body?.childNodes).toHaveLength(1);
    expect(body?.firstChild).toBe(node);
    expect(body?.textContent).toBe('open the model picker');
    expect(item.streamPlainLength).toBe('open the model picker'.length);
  });

  it('rewrites the node when the stream backtracks', () => {
    const item = user({ text: 'abcdef' });
    const { row, next } = mount(item, true);
    const node = row.el.querySelector('.acp-harness__msg-body')?.firstChild;

    item.text = 'abc';
    row.update(next);

    expect(row.el.querySelector('.acp-harness__msg-body')?.firstChild).toBe(node);
    expect(row.el.textContent).toContain('abc');
    expect(item.streamPlainLength).toBe(3);
  });

  it('seals into the same node, drops --streaming, and then writes nothing', () => {
    const item = user({ text: 'ship it' });
    const { row, next } = mount(item, true);
    const node = row.el.querySelector('.acp-harness__msg-body')?.firstChild;

    row.seal(next);

    expect(row.el.className).toBe('acp-harness__msg acp-harness__msg--user');
    expect(row.el.querySelector('.acp-harness__msg-body')?.className).toBe('acp-harness__msg-body');
    expect(row.el.querySelector('.acp-harness__msg-body')?.firstChild).toBe(node);
    expect(item.streamPlainLength).toBeUndefined();

    const observer = new MutationObserver(() => undefined);
    observer.observe(row.el, { childList: true, subtree: true, attributes: true, characterData: true });
    row.update(next);
    expect(observer.takeRecords()).toHaveLength(0);
    observer.disconnect();
  });

  it('drops the entrance listener on dispose', () => {
    const next = props(user(), false, true);
    const row = new UserRow(next);
    row.update(next);
    expect(row.el.classList.contains('acp-harness__msg--enter')).toBe(true);

    row.dispose();
    row.el.dispatchEvent(new AnimationEvent('animationend', { animationName: 'acp-harness-msg-enter' }));

    expect(row.el.classList.contains('acp-harness__msg--enter')).toBe(true);
  });

  it('renders path-free attachment chips and omits duplicate image chips when desktop ImageStrip is present (spec 415)', () => {
    const webItem = user({
      text: '',
      attachments: [
        { kind: 'image', name: 'shot.png', mimeType: 'image/png', bytes: 2048 },
        { kind: 'file', name: 'error.log', mimeType: 'text/plain', bytes: 512 },
      ],
    });
    const webRow = new UserRow(props(webItem, false));
    webRow.update(props(webItem, false));
    expect(webRow.el.querySelectorAll('.acp-harness__user-attachment')).toHaveLength(2);
    expect(webRow.el.textContent).toContain('shot.png');
    expect(webRow.el.textContent).toContain('error.log');

    const desktopItem = user({
      text: 'look',
      images: [Object.assign(createPathImage('u1', 'user', '/tmp/a.png', 'explicit'), {
        state: 'live' as const, objectUrl: 'blob:1', bytes: 2048,
      })],
      attachments: [
        { kind: 'image', name: 'shot.png', mimeType: 'image/png', bytes: 2048 },
        { kind: 'file', name: 'error.log', mimeType: 'text/plain', bytes: 512 },
      ],
    });
    const desktopRow = new UserRow(props(desktopItem, false));
    desktopRow.update(props(desktopItem, false));
    const chips = desktopRow.el.querySelectorAll('.acp-harness__user-attachment');
    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toContain('error.log');
  });

  it('synchronizes image and attachment children without mutating sealed text or wrapper', () => {
    const image = createPathImage('u1', 'user', '/tmp/shot.png', 'explicit');
    const item = user({
      images: [image],
      attachments: [
        { kind: 'image', name: 'shot.png', mimeType: 'image/png', bytes: 2048 },
        { kind: 'file', name: 'error.log', mimeType: 'text/plain', bytes: 512 },
      ],
    });
    const { row, next } = mount(item, true);
    row.seal(next);
    const body = row.el.querySelector('.acp-harness__msg-body')!;
    const text = body.firstChild;
    const observer = new MutationObserver(() => undefined);
    observer.observe(row.el, { subtree: true, childList: true, attributes: true, characterData: true });
    for (const state of ['live', 'released', 'loading'] as const) {
      image.state = state;
      image.objectUrl = state === 'live' ? 'blob:preview' : null;
      row.update(next);
      expect(row.el.querySelectorAll('.acp-harness__user-attachment')).toHaveLength(1);
      expect(body.firstChild).toBe(text);
      const changes = observer.takeRecords();
      expect(changes.filter((record) => record.target === row.el || body.contains(record.target))).toHaveLength(0);
      expect(changes.filter((record) => (record.target as Element).closest?.('.acp-harness__user-attachments'))).toHaveLength(0);
    }
    item.images = [];
    row.update(next);
    expect(row.el.querySelectorAll('.acp-harness__user-attachment')).toHaveLength(2);
    expect(observer.takeRecords().filter((record) => body.contains(record.target) || (record.target === row.el && record.type === 'attributes'))).toHaveLength(0);
    item.images = [image];
    row.update(next);
    expect(row.el.querySelectorAll('.acp-harness__user-attachment')).toHaveLength(1);
    expect(body.firstChild).toBe(text);
    expect(observer.takeRecords().filter((record) => body.contains(record.target) || (record.target === row.el && record.type === 'attributes'))).toHaveLength(0);
    observer.disconnect();
    row.dispose();
  });
});
