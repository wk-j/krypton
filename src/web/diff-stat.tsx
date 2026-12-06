// Spec 411 — the project's uncommitted `+added -removed` beside the lane, the
// same readout and formatting as Krypton's status bar (spec 220,
// `diffStatBadge`). A clean tree or a Harness without a repo renders nothing.

import type { JSX } from 'react';

import { diffStatBadge } from '../window-footer-diff-stat';
import type { WorkingDiffStat } from '../window-footer-diff-stat';

export function DiffStat({ stat }: { stat: WorkingDiffStat | null | undefined }): JSX.Element | null {
  const badge = diffStatBadge(stat);
  if (!badge) return null;
  return (
    <span className="harness-web__diff-stat" title={badge.title} aria-label={badge.title}>
      <span className="harness-web__diff-add">{badge.added}</span>
      <span className="harness-web__diff-del">{badge.removed}</span>
    </span>
  );
}
