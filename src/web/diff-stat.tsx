// Spec 411 / 414 — the project's uncommitted `+added -removed`, the same
// figures and formatting as Krypton's status bar (spec 220, `diffStatBadge`),
// in the window footer's add / remove ink. The caller's readout (the rail
// metric, the lane head's readout window) carries the title. A clean tree or a
// Harness without a repo renders nothing.

import type { JSX } from 'react';

import { diffStatBadge } from '../window-footer-diff-stat';
import type { WorkingDiffStat } from '../window-footer-diff-stat';

export function DiffStat({ stat }: { stat: WorkingDiffStat | null | undefined }): JSX.Element | null {
  const badge = diffStatBadge(stat);
  if (!badge) return null;
  return (
    <>
      <span className="harness-web__diff-add">{badge.added}</span> <span className="harness-web__diff-del">{badge.removed}</span>
    </>
  );
}
