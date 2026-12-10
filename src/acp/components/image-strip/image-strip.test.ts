import { describe, expect, it } from 'vitest';

import { createPathImage } from '../../harness-images';
import type { HarnessTranscriptItem } from '../../harness-view-types';
import { ImageStrip } from './index';

describe('ImageStrip activation controls', () => {
  it('exposes live images and path-free released retries as named keyboard controls', () => {
    const image = createPathImage('u1', 'user', '/tmp/shot.png', 'explicit');
    image.path = null;
    const item: HarnessTranscriptItem = { id: 'u1', kind: 'user', text: '', images: [image] };
    const strip = new ImageStrip();
    for (const state of ['live', 'released'] as const) {
      image.state = state;
      image.objectUrl = state === 'live' ? 'blob:preview' : null;
      strip.update({ item });
      const control = strip.el.querySelector('[data-image-id]');
      expect(control?.getAttribute('data-image-id')).toBe(image.imageId);
      expect(control?.getAttribute('role')).toBe('button');
      expect(control?.getAttribute('tabindex')).toBe('0');
      expect(control?.getAttribute('aria-label')).toBe(`${state === 'live' ? 'Open' : 'Reload'} image ${image.label}`);
    }
    for (const state of ['loading', 'missing', 'rejected'] as const) {
      image.state = state;
      strip.update({ item });
      expect(strip.el.querySelector('[role="button"], [tabindex], [data-image-id]')).toBeNull();
    }
    image.origin = 'bytes';
    image.state = 'released';
    strip.update({ item });
    expect(strip.el.querySelector('[role="button"], [tabindex], [data-image-id]')).toBeNull();
    strip.dispose();
  });
});
