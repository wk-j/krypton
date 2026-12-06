// Spec 411 / 414 — lane controls: model (`lane.models` / `lane.model`),
// permission mode (`lane.permission_mode`), restart and close. One list
// overlay serves every picker (one instance, so its keys bind once). Close,
// restart and `bypass` go through `ConfirmDialog` first (ADR-0033); Esc never
// confirms. Since spec 414 the list is the desktop model picker's markup
// (`model-picker.css`) with a filter well, and the confirm is the review-thread
// dialog's plate (`review-thread-dialog.css`).

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { JSX, MouseEvent } from 'react';

import '../acp/components/model-picker/model-picker.css';
import '../acp/components/review-thread-dialog/review-thread-dialog.css';

import { useKeymap, useModal } from '../loopback/kit/hooks';
import { matchesQuery } from '../loopback/kit/lib/format';

import { op } from './api';
import { KeyHintRun } from './console';
import { PERMISSION_MODES } from './store';
import type { LaneModels, LaneRow } from './store';

export type PickerKind = 'model' | 'mode' | 'actions';

/** One row of a list overlay. */
export interface PickItem {
  readonly id: string;
  readonly title: string;
  readonly meta: string;
  /** The lane's current value: ticked, and where the cursor starts. */
  readonly current?: boolean;
  run(): void;
}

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
    <aside className="acp-harness__review-thread-overlay harness-web__confirm" hidden={!open}>
      <div className="acp-review-thread__panel" role="alertdialog" aria-label="Confirm">
        <header className="acp-review-thread__head">
          <span className="acp-review-thread__title">Confirm</span>
        </header>
        <p className="harness-web__confirm-text">{confirm?.text ?? ''}</p>
        <div className="acp-review-thread__actions">
          {/* The confirming key comes first: the sheet backlights it. */}
          <button type="button" onClick={accept}>
            {confirm?.action ?? 'Confirm'} <kbd>Enter</kbd>
          </button>
          <button type="button" onClick={onClose}>
            Cancel <kbd>Esc</kbd>
          </button>
        </div>
      </div>
    </aside>
  );
}

function visibleItems(items: readonly PickItem[], query: string): readonly PickItem[] {
  return items.filter((item) => matchesQuery(`${item.title} ${item.meta}`, query));
}

export interface ListOverlayProps {
  readonly open: boolean;
  readonly title: string;
  readonly items: readonly PickItem[];
  onClose(): void;
}

/**
 * The desktop `ModelPicker` plate (engraved head, the list as one well split
 * by grooves, the cursor a full-row tint) with a filter well under the head.
 * The filter holds focus, so the keys are ↑ / ↓, Enter and Esc; rows click.
 */
export function ListOverlay({ open, title, items, onClose }: ListOverlayProps): JSX.Element {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const returnFocus = useRef<Element | null>(null);
  const scrollPending = useRef(false);
  const visible = visibleItems(items, query);

  // Opening: empty filter, cursor on the current entry, focus the filter and
  // remember where focus came from.
  useLayoutEffect(() => {
    if (!open) return undefined;
    returnFocus.current = document.activeElement;
    setQuery('');
    setCursor(Math.max(0, items.findIndex((item) => item.current === true)));
    input.current?.focus();
    return () => {
      const back = returnFocus.current;
      returnFocus.current = null;
      if (back instanceof HTMLElement) back.focus();
    };
  }, [open, items]);

  useLayoutEffect(() => {
    if (!scrollPending.current) return;
    scrollPending.current = false;
    list.current?.children[cursor]?.scrollIntoView?.({ block: 'nearest' });
  }, [cursor]);

  const move = (delta: number): void => {
    const n = visible.length;
    if (n === 0) return;
    scrollPending.current = true;
    setCursor((cursor + delta + n) % n);
  };

  const pick = (item: PickItem | undefined): void => {
    if (!item) return;
    onClose();
    item.run();
  };

  useModal(open);
  useKeymap([
    { key: 'ArrowDown', inInput: true, modal: true, when: () => open, run: () => move(1) },
    { key: 'ArrowUp', inInput: true, modal: true, when: () => open, run: () => move(-1) },
    { key: 'Enter', inInput: true, modal: true, when: () => open, run: () => pick(visible[cursor]) },
    { key: 'Escape', inInput: true, modal: true, when: () => open, run: onClose },
  ]);

  const onBackdrop = (event: MouseEvent<HTMLElement>): void => {
    if (event.target === event.currentTarget) onClose();
  };

  return (
    <aside className="acp-harness__model-picker harness-web__picker" hidden={!open} role="dialog" aria-label={title} onMouseDown={onBackdrop}>
      <header className="acp-harness__model-head">
        <span>{`// ${title}`}</span>
        <span>
          <KeyHintRun
            hints={[
              { keys: ['↑', '↓'], label: 'move', keySeparator: '/' },
              { keys: ['Enter'], label: 'choose' },
              { keys: ['Esc'], label: 'cancel' },
            ]}
          />
        </span>
      </header>
      <div className="harness-web__filter">
        <input
          ref={input}
          className="harness-web__filter-input"
          type="search"
          autoComplete="off"
          spellCheck={false}
          placeholder="filter"
          aria-label={`Filter ${title}`}
          value={query}
          onChange={(event): void => {
            setQuery(event.target.value);
            setCursor(0);
          }}
        />
      </div>
      <ul ref={list} className="acp-harness__model-list" role="listbox" aria-label={title}>
        {visible.map((item, index) => (
          <li
            key={item.id}
            className={index === cursor ? 'acp-harness__model-row acp-harness__model-row--active' : 'acp-harness__model-row'}
            role="option"
            aria-selected={index === cursor}
            onClick={(): void => pick(item)}
          >
            <span className="acp-harness__model-name">
              {item.title}
              {item.current ? <span className="acp-harness__model-current">✓</span> : null}
            </span>
            {item.meta ? <span className="acp-harness__model-desc">{item.meta}</span> : null}
          </li>
        ))}
        {visible.length === 0 ? <li className="acp-harness__model-row harness-web__picker-empty">Nothing matches</li> : null}
      </ul>
    </aside>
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
  /** Show any list in the one shared overlay (the follow-up picker uses it). */
  pick(items: readonly PickItem[], title: string): void;
}

export function useLaneControls({ refresh, report, notify }: LaneControlsOptions): LaneControls {
  const [items, setItems] = useState<readonly PickItem[] | null>(null);
  const [title, setTitle] = useState('');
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

  const show = useCallback((list: readonly PickItem[], heading: string): void => {
    setTitle(heading);
    setItems(list);
  }, []);

  const pickMode = useCallback(
    (lane: LaneRow): void => {
      const name = lane.displayName;
      show(
        PERMISSION_MODES.map((entry): PickItem => ({
          id: entry.mode,
          title: entry.title,
          meta: entry.meta,
          current: entry.mode === lane.permissionMode,
          run: () => {
            const apply = (): void => run('lane.permission_mode', { lane: name, mode: entry.mode }, `${name} → ${entry.mode}`);
            if (entry.mode !== 'bypass') apply();
            else setConfirm({ text: `Switch ${name} to bypass? Its tools will run without asking.`, action: 'Switch to bypass', run: apply });
          },
        })),
        `permission mode · ${name}`,
      );
    },
    [run, show],
  );

  const pickModel = useCallback(
    (lane: LaneRow): void => {
      const name = lane.displayName;
      op<LaneModels>('lane.models', { lane: name })
        .then((reply) => {
          const models = reply.models.map((model): PickItem => ({
            id: model.modelId,
            title: model.name || model.modelId,
            meta: model.description ?? model.modelId,
            current: model.modelId === reply.currentModelId,
            run: () => run('lane.model', { lane: name, modelId: model.modelId }, `${name} → ${model.name || model.modelId}`),
          }));
          show(models, models.length > 0 ? `model · ${name}` : `${name} reports no models`);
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
          { id: 'model', title: 'Change model…', meta: 'm', run: () => pickModel(lane) },
          { id: 'mode', title: 'Permission mode…', meta: 'p', run: () => pickMode(lane) },
          {
            id: 'restart',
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
            title: 'Close lane',
            meta: 'ends its session',
            run: () => setConfirm({
              text: `Close ${name}? Its session ends.`,
              action: 'Close lane',
              run: () => run('lane.close', { lane: name }, `Closed ${name}`),
            }),
          },
        ],
        `lane · ${name}`,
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
      <ListOverlay open={items !== null} title={title} items={items ?? []} onClose={() => setItems(null)} />
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </>
  );
  return { element, busy: items !== null || confirm !== null, open, pick: show };
}
