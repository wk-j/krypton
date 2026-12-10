// Spec 341 — the `/doc` reader's corner overlay, ported from the old docs
// page's inline script:
//
// * artifact export (spec 174): `a` (or the pill) POSTs `/doc-artifact`; the
//   harness's active lane writes the artifact.
// * live reload: a 2.5 s `/doc-state` poll reloads the page when the file's
//   hash moves, and stops for good on a 404 (the file or harness is gone).
//
// The comment picker (spec 172) that shared this corner was removed by spec
// 418. Spec 361: a component the reader page portals to `<body>`. Harness and
// path are read once; key the component on them.

import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';

import { useKeymap, useLatest } from '../hooks';
import { fetchJson, HttpError, postJson } from '../lib/fetch-json';
import { poll } from '../lib/poll';

import './feedback-overlay.css';

type ArtifactState = 'ready' | 'sending' | 'queued' | 'error';

interface ArtifactView {
  readonly state: ArtifactState;
  readonly detail: string;
}

export interface FeedbackOverlayProps {
  readonly harness: string;
  /** The doc's project-relative path, as the `/doc` query carries it. */
  readonly path: string;
  /** `/doc-state` cadence. Default 2500 ms. */
  readonly pollMs?: number;
  /** What a moved `/doc-state` hash does. Default `location.reload()`. */
  readonly reload?: () => void;
}

const FLASH_MS = 2200;

function randomHex(): string {
  return Math.random().toString(16).slice(2);
}

function displayPath(path: string): string {
  return path.split('/').filter((part) => part && part !== '.').join('/') || path || 'document.md';
}

function basename(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || 'document.md';
}

function defaultReload(): void {
  location.reload();
}

export function FeedbackOverlay({ harness, path, pollMs = 2500, reload }: FeedbackOverlayProps): JSX.Element {
  const query = `harness=${encodeURIComponent(harness)}&path=${encodeURIComponent(path)}`;
  const stateUrl = `/doc-state?${query}`;
  const artifactUrl = `/doc-artifact?${query}`;
  const artifactTitle = `Docs artifact · ${basename(displayPath(path))}`;

  const [artifact, setArtifactView] = useState<ArtifactView>({ state: 'ready', detail: 'press a' });
  const lastHash = useRef<string | null>(null);
  const artifactBatch = useRef<string | null>(null);
  const artifactTimer = useRef<number | undefined>(undefined);
  const reloadNow = useLatest(reload ?? defaultReload);

  const setArtifact = (state: ArtifactState, detail: string): void => {
    window.clearTimeout(artifactTimer.current);
    setArtifactView({ state, detail });
  };

  const requestArtifact = (): void => {
    if (artifact.state === 'sending' || artifact.state === 'queued') return;
    artifactBatch.current ??= `da-${Date.now()}-${randomHex()}`;
    setArtifact('sending', artifactTitle);
    postJson<unknown>(artifactUrl, { batchId: artifactBatch.current, title: artifactTitle }).then(
      () => {
        artifactBatch.current = null;
        setArtifact('queued', 'active lane will create it');
        artifactTimer.current = window.setTimeout(() => setArtifact('ready', 'press a'), FLASH_MS);
      },
      (error: unknown) => {
        if (!(error instanceof HttpError)) setArtifact('error', 'press a to retry');
        else if (error.status === 409) setArtifact('error', 'no active lane');
        else if (error.status === 404) setArtifact('error', 'doc unavailable');
        else if (error.status === 413) setArtifact('error', 'title too long');
        else if (error.status === 503) setArtifact('error', 'press a to retry');
        else setArtifact('error', `failed ${error.status}`);
      },
    );
  };

  useKeymap([
    { key: 'a', label: 'Generate an HTML artifact from this doc', group: 'Doc artifact', run: () => requestArtifact() },
  ]);

  useEffect(() => {
    const poller = poll<{ hash?: string } | null>({
      intervalMs: pollMs,
      load: async (signal) => {
        try {
          return await fetchJson<{ hash?: string }>(stateUrl, { signal });
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          if (error.status === 404) poller.dispose();
          return null;
        }
      },
      apply: (state) => {
        if (!state?.hash) return;
        if (lastHash.current === null) {
          lastHash.current = state.hash;
          return;
        }
        if (state.hash === lastHash.current) return;
        lastHash.current = state.hash;
        reloadNow.current();
      },
    });
    return () => poller.dispose();
  }, [stateUrl, pollMs, reloadNow]);

  useEffect(() => () => window.clearTimeout(artifactTimer.current), []);

  const artifactLabel =
    artifact.state === 'queued'
      ? 'queued'
      : artifact.state === 'sending'
        ? 'sending…'
        : artifact.state === 'error'
          ? 'retry'
          : 'artifact';

  return (
    <div className="lb-feedback">
      <button
        className="lb-feedback__pill"
        type="button"
        title="Generate an HTML artifact from this doc"
        data-state={artifact.state}
        onClick={requestArtifact}
      >
        <b className="lb-feedback__main">{artifactLabel}</b>
        <span className="lb-feedback__sub">{artifact.detail}</span>
      </button>
    </div>
  );
}
