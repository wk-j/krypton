// Spec 411 — one step of an activity group. A tool step loads its full call
// (`lane.tool_detail`) only when opened, and loads it again when the call's
// status changes while it is open. Everything is React text: command, output
// and diffs are never parsed as markup.

import { memo, useEffect, useState } from 'react';
import type { JSX } from 'react';
import { diffLines } from 'diff';

import type { ToolDetail } from '../acp/control-tool-detail';
import { op, OperationError } from './api';
import { stepLabel } from './store';
import type { StepRow } from './store';

/** Diff lines drawn per file before the rest is left to Krypton. */
const DIFF_LINE_LIMIT = 1500;

type Load =
  | { readonly state: 'idle' }
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly detail: ToolDetail }
  | { readonly state: 'gone' }
  | { readonly state: 'failed'; readonly message: string };

interface DiffLine {
  readonly sign: '+' | '-' | ' ';
  readonly text: string;
}

/** `oldText` / `newText` → unified lines, capped at `DIFF_LINE_LIMIT`. */
export function unifiedLines(oldText: string, newText: string): { lines: DiffLine[]; cut: boolean } {
  const lines: DiffLine[] = [];
  for (const part of diffLines(oldText, newText)) {
    const sign = part.added ? '+' : part.removed ? '-' : ' ';
    const body = part.value.endsWith('\n') ? part.value.slice(0, -1) : part.value;
    for (const text of body.split('\n')) {
      if (lines.length >= DIFF_LINE_LIMIT) return { lines, cut: true };
      lines.push({ sign, text });
    }
  }
  return { lines, cut: false };
}

function Diff({ path, oldText, newText }: { path: string; oldText: string; newText: string }): JSX.Element {
  const { lines, cut } = unifiedLines(oldText, newText);
  return (
    <div className="harness-web__diff">
      <div className="harness-web__diff-path">{path}</div>
      <pre className="harness-web__pre">
        {lines.map((line, index) => (
          <span
            key={index}
            className={line.sign === '+' ? 'harness-web__diff-line--add' : line.sign === '-' ? 'harness-web__diff-line--del' : undefined}
          >
            {`${line.sign} ${line.text}\n`}
          </span>
        ))}
      </pre>
      {cut ? <p className="harness-web__more">{`Diff cut at ${DIFF_LINE_LIMIT} lines — the rest is in Krypton.`}</p> : null}
    </div>
  );
}

function DetailBody({ detail }: { detail: ToolDetail }): JSX.Element {
  return (
    <div className="harness-web__tool">
      {detail.command ? <pre className="harness-web__pre harness-web__command">{`$ ${detail.command}`}</pre> : null}
      {detail.exitCode !== null ? <span className="harness-web__more">{`exit ${detail.exitCode}`}</span> : null}
      {detail.result ? <pre className="harness-web__pre">{detail.result}</pre> : null}
      {detail.sections.map((section, index) => (
        <div key={index} className="harness-web__tool-section">
          <span className="harness-web__label">{section.label}</span>
          <pre className="harness-web__pre">{section.text}</pre>
        </div>
      ))}
      {detail.diffs.map((diff, index) => <Diff key={`${diff.path}:${index}`} {...diff} />)}
      {detail.artifact ? (
        <p className="harness-web__more">
          {`Artifact write: ${detail.artifact.tail}${detail.artifact.size !== null ? ` (${detail.artifact.size} bytes)` : ''} — content stays in Krypton.`}
        </p>
      ) : null}
      {detail.clipped ? <p className="harness-web__more">Clipped — the full output is in Krypton.</p> : null}
      {!detail.command && !detail.result && detail.sections.length === 0 && detail.diffs.length === 0 && !detail.artifact ? (
        <p className="harness-web__more">No output.</p>
      ) : null}
    </div>
  );
}

export const ToolStep = memo(function ToolStep({ lane, step }: { lane: string; step: StepRow }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: 'idle' });

  useEffect(() => {
    if (!open || !step.tool) return undefined;
    let live = true;
    setLoad((current) => (current.state === 'ready' ? current : { state: 'loading' }));
    op<ToolDetail>('lane.tool_detail', { lane, id: step.id })
      .then((detail) => {
        if (live) setLoad({ state: 'ready', detail });
      })
      .catch((error: unknown) => {
        if (!live) return;
        if (error instanceof OperationError && error.code === 'not_found') setLoad({ state: 'gone' });
        else setLoad({ state: 'failed', message: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      live = false;
    };
  }, [open, lane, step.id, step.status, step.tool]);

  if (!step.tool) {
    return (
      <div className="harness-web__step">
        <span className="harness-web__label">{step.kind.replaceAll('_', ' ')}</span>
        <span className="harness-web__step-text">{step.text}</span>
      </div>
    );
  }

  return (
    <details className="harness-web__step" open={open} onToggle={(event): void => setOpen(event.currentTarget.open)}>
      <summary className="harness-web__step-summary">
        <span className="harness-web__label">tool</span>
        <span className="harness-web__step-text">{stepLabel(step)}</span>
      </summary>
      {load.state === 'ready' ? <DetailBody detail={load.detail} /> : null}
      {load.state === 'loading' ? <p className="harness-web__more">Loading…</p> : null}
      {load.state === 'gone' ? <p className="harness-web__more">Detail no longer available.</p> : null}
      {load.state === 'failed' ? <p className="harness-web__more">{`Could not load: ${load.message}`}</p> : null}
    </details>
  );
});
