// Spec 411 — lane controls: model (`lane.models` / `lane.model`), permission
// mode (`lane.permission_mode`), restart and close. One kit `Switcher` serves
// every picker (one instance, so its keys bind once). Close, restart and
// `bypass` go through `ConfirmDialog` first (ADR-0033); Esc never confirms.

import { useCallback, useState } from 'react';
import type { JSX } from 'react';

import { Button } from '../loopback/kit/button';
import { useKeymap, useModal } from '../loopback/kit/hooks';
import { Switcher } from '../loopback/kit/switcher';
import type { SwitcherItem } from '../loopback/kit/switcher';

import { op } from './api';
import { PERMISSION_MODES } from './store';
import type { LaneModels, LaneRow } from './store';

export type PickerKind = 'model' | 'mode' | 'actions';

interface Confirm {
  readonly text: string;
  readonly action: string;
  run(): void;
}

export interface ConfirmDialogProps {
  readonly confirm: Confirm | null;
  onClose(): void;
}

export function ConfirmDialog({ confirm, onClose }: ConfirmDialogProps): JSX.Element {
  const open = confirm !== null;
  const accept = (): void => {
    if (!confirm) return;
    onClose();
    confirm.run();
  };
  useModal(open);
  useKeymap([
    { key: 'Enter', inInput: true, modal: true, when: () => open, run: accept },
    { key: 'Escape', inInput: true, modal: true, when: () => open, run: onClose },
  ]);
  return (
    <div className="lb-overlay harness-web__confirm" hidden={!open}>
      <div className="lb-overlay__panel" role="alertdialog" aria-label="Confirm">
        <div className="lb-overlay__body harness-web__confirm-body">
          <p className="harness-web__confirm-text">{confirm?.text ?? ''}</p>
          <div className="harness-web__actions">
            <Button label="Cancel" variant="ghost" kbd="Esc" onClick={onClose} />
            <Button label={confirm?.action ?? 'Confirm'} variant="primary" kbd="Enter" onClick={accept} />
          </div>
        </div>
      </div>
    </div>
  );
}

export interface LaneControlsOptions {
  /** Re-pull `lane.list` after a change. */
  refresh(): void;
  report(error: unknown): void;
  notify(text: string): void;
}

export interface LaneControls {
  readonly element: JSX.Element;
  /** An overlay is open (the page's own keys stand down). */
  readonly busy: boolean;
  open(kind: PickerKind, lane: LaneRow): void;
  /** Show any list in the one shared Switcher (the follow-up picker uses it). */
  pick(items: readonly SwitcherItem[], placeholder: string): void;
}

export function useLaneControls({ refresh, report, notify }: LaneControlsOptions): LaneControls {
  const [items, setItems] = useState<readonly SwitcherItem[] | null>(null);
  const [placeholder, setPlaceholder] = useState('');
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const run = useCallback(
    (operation: string, params: Record<string, unknown>, done: string): void => {
      op(operation, params)
        .then(() => notify(done))
        .catch(report)
        .finally(refresh);
    },
    [notify, report, refresh],
  );

  const show = useCallback((list: readonly SwitcherItem[], prompt: string): void => {
    setPlaceholder(prompt);
    setItems(list);
  }, []);

  const pickMode = useCallback(
    (lane: LaneRow): void => {
      const name = lane.displayName;
      show(
        PERMISSION_MODES.map((entry): SwitcherItem => ({
          id: entry.mode,
          kind: 'surface',
          title: entry.title,
          meta: entry.meta,
          current: entry.mode === lane.permissionMode,
          run: () => {
            const apply = (): void => run('lane.permission_mode', { lane: name, mode: entry.mode }, `${name} → ${entry.mode}`);
            if (entry.mode !== 'bypass') apply();
            else setConfirm({ text: `Switch ${name} to bypass? Its tools will run without asking.`, action: 'Switch to bypass', run: apply });
          },
        })),
        `Permission mode for ${name}…`,
      );
    },
    [run, show],
  );

  const pickModel = useCallback(
    (lane: LaneRow): void => {
      const name = lane.displayName;
      op<LaneModels>('lane.models', { lane: name })
        .then((reply) => {
          const models = reply.models.map((model): SwitcherItem => ({
            id: model.modelId,
            kind: 'surface',
            title: model.name || model.modelId,
            meta: model.description ?? model.modelId,
            current: model.modelId === reply.currentModelId,
            run: () => run('lane.model', { lane: name, modelId: model.modelId }, `${name} → ${model.name || model.modelId}`),
          }));
          show(models, models.length > 0 ? `Model for ${name}…` : `${name} reports no models`);
        })
        .catch(report);
    },
    [report, run, show],
  );

  const pickAction = useCallback(
    (lane: LaneRow): void => {
      const name = lane.displayName;
      show(
        [
          { id: 'model', kind: 'surface', title: 'Change model…', meta: 'm', run: () => pickModel(lane) },
          { id: 'mode', kind: 'surface', title: 'Permission mode…', meta: 'p', run: () => pickMode(lane) },
          {
            id: 'restart',
            kind: 'surface',
            title: 'Restart lane',
            meta: 'stops the running turn',
            run: () => setConfirm({
              text: `Restart ${name}? A running turn stops and the adapter starts again.`,
              action: 'Restart',
              run: () => run('lane.restart', { lane: name }, `Restarting ${name}`),
            }),
          },
          {
            id: 'close',
            kind: 'surface',
            title: 'Close lane',
            meta: 'ends its session',
            run: () => setConfirm({
              text: `Close ${name}? Its session ends.`,
              action: 'Close lane',
              run: () => run('lane.close', { lane: name }, `Closed ${name}`),
            }),
          },
        ],
        `Actions for ${name}…`,
      );
    },
    [pickMode, pickModel, run, show],
  );

  const open = useCallback(
    (kind: PickerKind, lane: LaneRow): void => {
      if (kind === 'model') pickModel(lane);
      else if (kind === 'mode') pickMode(lane);
      else pickAction(lane);
    },
    [pickAction, pickMode, pickModel],
  );

  const element = (
    <>
      <Switcher open={items !== null} items={items ?? []} placeholder={placeholder} onClose={() => setItems(null)} />
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </>
  );
  return { element, busy: items !== null || confirm !== null, open, pick: show };
}
