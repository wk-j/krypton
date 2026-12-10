import { describe, expect, it } from 'vitest';

import { createPathImage } from '../../harness-images';
import { AssistantRow } from '../assistant-row';
import { ThoughtRow } from '../thought-row';
import type { RowProps } from './index';

describe('TranscriptRow image children', () => {
  it.each([['assistant', AssistantRow], ['thought', ThoughtRow]] as const)(
    'updates sealed %s images without touching body or wrapper',
    (kind, Row) => {
      const image = createPathImage('message', 'agent', '/tmp/result.png', 'explicit');
      const next: RowProps = {
        item: { id: 'message', kind, text: 'Stable response.', images: [image] },
        streaming: true, isNew: false, lane: null, projectDir: null, resolveLocalImages: false,
      };
      const row = new Row(next);
      row.update(next);
      row.seal(next);
      const body = row.el.querySelector('.acp-harness__msg-body')!;
      const first = body.firstChild;
      const observer = new MutationObserver(() => undefined);
      observer.observe(row.el, { subtree: true, childList: true, attributes: true, characterData: true });
      for (const state of ['live', 'released', 'loading'] as const) {
        image.state = state;
        image.objectUrl = state === 'live' ? 'blob:response' : null;
        row.update(next);
        expect(body.firstChild).toBe(first);
        expect(observer.takeRecords().filter((record) => body.contains(record.target) || record.target === row.el)).toHaveLength(0);
        expect(row.el.querySelector(`.acp-harness__image-${state === 'live' ? 'thumb' : `tile--${state}`}`)).not.toBeNull();
      }
      observer.disconnect();
      row.dispose();
    },
  );
});
