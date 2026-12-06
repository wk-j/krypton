// Spec 411 / 414 — the oldest pending permission of the selected lane,
// answered from the browser (`permission.resolve`). Only the oldest is
// answerable (the control rule); the rest show as a count. Since spec 414 it is
// the desktop's decision row (`PERM` readout and key run) in place of the
// composer: the tool, subject and arguments are on the pending permission row
// in the transcript, as on the desktop. `a` / `r` are bound in app.tsx; the
// legends are also pressable.

import type { JSX } from 'react';

import { DecisionRow } from './console';
import type { PendingPermission } from './store';

export interface PermissionDecisionProps {
  readonly pending: PendingPermission;
  readonly waiting: number;
  readonly answering: boolean;
  onAnswer(action: 'accept' | 'reject'): void;
}

export function PermissionDecision({ pending, waiting, answering, onAnswer }: PermissionDecisionProps): JSX.Element {
  return (
    <DecisionRow
      label="perm"
      name="Permission request"
      title={pending.tool}
      hints={[
        { keys: ['a'], label: 'accept', disabled: answering, run: () => onAnswer('accept') },
        { keys: ['r'], label: 'reject', disabled: answering, run: () => onAnswer('reject') },
      ]}
      note={waiting > 0 ? `+${waiting} waiting` : undefined}
    />
  );
}
