// @vitest-environment happy-dom
// Spec 409 — hiding the workspace status bar: the `[hidden]` rule on the root
// and `[workspaces] status_bar` startup/reload semantics.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./profiler/ipc', () => ({ invoke: vi.fn(async () => null) }));

import type { Compositor } from './compositor';
import type { InputRouter } from './input-router';
import type { ViewBus } from './view-bus';
import { WorkspaceFooter } from './workspace-footer';

function makeFooter(): WorkspaceFooter {
  return new WorkspaceFooter({
    workspace: document.createElement('div'),
    compositor: { getFocusedWorkingDirectory: async () => null } as unknown as Compositor,
    inputRouter: { onModeChange: () => {} } as unknown as InputRouter,
    bus: {} as unknown as ViewBus,
  });
}

describe('workspace footer visibility (spec 409)', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('the stylesheet hides the root when `hidden` is set', () => {
    const css = readFileSync(resolve(__dirname, 'styles/workspace-footer.css'), 'utf8');
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    const root = document.createElement('footer');
    root.className = 'krypton-workspace-footer';
    document.body.append(root);

    expect(getComputedStyle(root).display).toBe('flex');
    root.hidden = true;
    expect(getComputedStyle(root).display).toBe('none');
  });

  it('status_bar = false hides the footer at startup and notifies listeners', () => {
    const footer = makeFooter();
    const seen: boolean[] = [];
    footer.onVisibleChange((v) => seen.push(v));

    footer.applyConfig(false);

    expect(footer.isVisible).toBe(false);
    expect(seen).toEqual([false]);
  });

  it('status_bar = true at startup leaves the footer shown without a change event', () => {
    const footer = makeFooter();
    const seen: boolean[] = [];
    footer.onVisibleChange((v) => seen.push(v));

    footer.applyConfig(true);

    expect(footer.isVisible).toBe(true);
    expect(seen).toEqual([]);
  });

  it('a reload with an unchanged value keeps the runtime toggle', () => {
    const footer = makeFooter();
    footer.applyConfig(true);
    footer.toggleVisible();
    expect(footer.isVisible).toBe(false);

    footer.applyConfig(true);

    expect(footer.isVisible).toBe(false);
  });

  it('a reload that changes the value applies it', () => {
    const footer = makeFooter();
    footer.applyConfig(true);
    footer.toggleVisible();
    footer.toggleVisible();

    footer.applyConfig(false);
    expect(footer.isVisible).toBe(false);

    footer.applyConfig(true);
    expect(footer.isVisible).toBe(true);
  });
});
