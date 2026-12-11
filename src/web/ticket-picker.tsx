// Spec 419 — Harness Web Ticket Picker: renders desktop `TicketPicker`'s DOM
// (`ticket-picker.css`) with a real `<input>` inside `.acp-ticket__filter` so
// browser IME (Thai/CJK) works cleanly (spec 414 Rule 2). Loads local ticket
// bundles immediately, then merges GitHub issues while keeping the cursor on
// the same row.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JSX, MouseEvent } from 'react';

import '../acp/components/ticket-picker/ticket-picker.css';

import { formatAge } from '../acp/harness-format';
import { ensureHarnessSymbolDefs } from '../acp/harness-icons';
import {
  filterTicketPickerRows,
  orderTicketPickerRows,
  ticketPickerTabCounts,
  ticketWorkActionDisabledReason,
} from '../acp/harness-ticket-helpers';
import type { TicketPickerAction, TicketPickerTab } from '../acp/harness-ticket-helpers';
import type { TicketListReply, TicketPickerRow } from '../acp/harness-view-types';
import { useKeymap, useLatest, useModal } from '../loopback/kit/hooks';

import { op } from './api';
import { KeyHintRun } from './console';
import type { WebKeyHint } from './console';
import type { LaneRow } from './store';

const FOOT_HINTS: readonly WebKeyHint[] = [
  { keys: ['Tab'], label: 'open/closed' },
  { keys: ['↑↓', '⌃n', '⌃p'], label: 'select', keySeparator: '/' },
  { keys: ['Esc'], label: 'dismiss' },
];

type TicketIcon = 'github' | 'local' | 'unavailable';

const ICON_ID: Readonly<Record<TicketIcon, string>> = {
  github: 'krypton-icon-github',
  local: 'krypton-icon-panel-ticket',
  unavailable: 'krypton-icon-warn',
};

function rowKey(row: TicketPickerRow): string {
  return row.ticketId ?? row.url ?? `${row.kind}:${row.title}`;
}

function rowIcon(row: TicketPickerRow): TicketIcon {
  if (row.kind === 'unavailable') return 'unavailable';
  return row.kind === 'github' || row.number !== undefined ? 'github' : 'local';
}

function rowNum(row: TicketPickerRow, icon: TicketIcon): string {
  if (row.kind === 'unavailable') return 'gh';
  return icon === 'github' ? `#${row.number ?? '?'}` : (row.ticketId ?? 'local');
}

function rowAge(row: TicketPickerRow, now: number): string {
  const updated = Date.parse(row.updatedAt ?? '');
  const age = Number.isNaN(updated) ? '' : formatAge(now - updated);
  const state = row.kind === 'unavailable' ? '' : ` · ${row.state}`;
  return `${age}${state}`;
}

export interface TicketSelection {
  readonly row: TicketPickerRow;
  readonly action: TicketPickerAction;
}

export interface WebTicketPickerProps {
  readonly open: boolean;
  readonly lane: LaneRow | null;
  readonly laneCount: number;
  readonly busy?: boolean;
  onClose(): void;
  onSelect(selection: TicketSelection): void;
  onError(error: unknown): void;
}

export function WebTicketPicker({
  open,
  lane,
  laneCount,
  busy = false,
  onClose,
  onSelect,
  onError,
}: WebTicketPickerProps): JSX.Element {
  const [rows, setRows] = useState<TicketPickerRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<TicketPickerTab>('open');
  const [filter, setFilter] = useState('');
  const [cursor, setCursor] = useState(0);
  const [openedAt, setOpenedAt] = useState(() => Date.now());

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<Element | null>(null);
  const generationRef = useRef(0);
  const scrollPendingRef = useRef(false);

  const onErrorRef = useLatest(onError);
  const laneName = lane?.displayName ?? null;
  const laneStatus = lane?.status ?? null;

  const matches = useMemo(() => filterTicketPickerRows(rows, filter, tab), [rows, filter, tab]);
  const counts = useMemo(() => ticketPickerTabCounts(rows), [rows]);
  const clampedCursor = matches.length === 0 ? 0 : Math.max(0, Math.min(cursor, matches.length - 1));
  const selected = matches.length === 0 ? null : matches[clampedCursor];
  const selectedKeyRef = useRef<string | null>(null);
  selectedKeyRef.current = selected ? rowKey(selected) : null;
  const tabRef = useLatest(tab);
  const filterRef = useLatest(filter);

  useLayoutEffect(() => {
    if (!open) return undefined;
    ensureHarnessSymbolDefs();
    returnFocusRef.current = document.activeElement;
    setTab('open');
    setFilter('');
    setCursor(0);
    setOpenedAt(Date.now());
    inputRef.current?.focus();
    return () => {
      const back = returnFocusRef.current;
      returnFocusRef.current = null;
      if (back instanceof HTMLElement) back.focus();
    };
  }, [open]);

  // Two-phase load: local bundles immediately, then GitHub issues merged in
  // while preserving the highlighted row across re-sorting.
  useEffect(() => {
    if (!open || !laneName) {
      generationRef.current += 1;
      setRows([]);
      setLoading(false);
      return;
    }
    const gen = ++generationRef.current;
    setRows([]);
    setLoading(true);
    let localLoaded = false;

    const loadLocal = op<TicketListReply>('ticket.list', { lane: laneName, source: 'local' })
      .then((reply) => {
        if (generationRef.current !== gen) return;
        localLoaded = true;
        setLoading(false);
        setRows((current) => {
          const seen = new Set(reply.rows.map(rowKey));
          const merged = [...reply.rows];
          for (const row of current) {
            const key = rowKey(row);
            if (!seen.has(key)) {
              seen.add(key);
              merged.push(row);
            }
          }
          return orderTicketPickerRows(merged);
        });
      })
      .catch((error: unknown) => {
        if (generationRef.current !== gen) return;
        setLoading(false);
        onErrorRef.current(error);
      });

    void loadLocal.then(() => {
      if (generationRef.current !== gen || !localLoaded) return;
      return op<TicketListReply>('ticket.list', { lane: laneName, source: 'github' })
        .then((reply) => {
          if (generationRef.current !== gen) return;
          const prevSelectedKey = selectedKeyRef.current;
          setRows((current) => {
            const seen = new Set(current.map(rowKey));
            const merged = [...current];
            for (const row of reply.rows) {
              const key = rowKey(row);
              if (seen.has(key)) continue;
              seen.add(key);
              merged.push(row);
            }
            const ordered = orderTicketPickerRows(merged);
            if (prevSelectedKey !== null) {
              const nextMatches = filterTicketPickerRows(ordered, filterRef.current, tabRef.current);
              const nextIdx = nextMatches.findIndex((row) => rowKey(row) === prevSelectedKey);
              if (nextIdx >= 0) setCursor(nextIdx);
            }
            return ordered;
          });
        })
        .catch(() => {
          // GitHub enrichment failure is non-fatal; local tickets stay usable.
        });
    });
  }, [open, laneName, onErrorRef, filterRef, tabRef]);

  useLayoutEffect(() => {
    if (!scrollPendingRef.current) return;
    scrollPendingRef.current = false;
    listRef.current?.children[clampedCursor]?.scrollIntoView?.({ block: 'nearest' });
  }, [clampedCursor]);

  const workDisabledReason = useMemo(
    () =>
      busy
        ? 'Starting ticket action…'
        : ticketWorkActionDisabledReason(
            lane
              ? { displayName: lane.displayName, status: lane.status, hasClient: lane.status !== 'stopped' }
              : null,
          ),
    [busy, lane],
  );

  const usable = selected !== null && selected.kind !== 'unavailable' && !busy;
  const workDisabled = !usable || !selected?.url || workDisabledReason !== null;

  const move = (delta: number): void => {
    const n = matches.length;
    if (n === 0) return;
    scrollPendingRef.current = true;
    setCursor((clampedCursor + delta + n) % n);
  };

  const trigger = (action: TicketPickerAction): void => {
    if (!selected || selected.kind === 'unavailable' || busy) return;
    if (action !== 'set-ticket' && (!selected.url || workDisabledReason !== null)) return;
    onSelect({ row: selected, action });
  };

  useModal(open);
  useKeymap([
    {
      key: 'Escape',
      inInput: true,
      modal: true,
      when: () => open,
      run: () => onClose(),
    },
    {
      key: 'Tab',
      inInput: true,
      modal: true,
      when: () => open,
      run: () => {
        setTab((current) => (current === 'open' ? 'closed' : 'open'));
        setCursor(0);
      },
    },
    {
      key: 'ArrowDown',
      inInput: true,
      modal: true,
      when: () => open,
      run: () => move(1),
    },
    {
      key: 'ArrowUp',
      inInput: true,
      modal: true,
      when: () => open,
      run: () => move(-1),
    },
    {
      key: ['n', 'N'],
      mod: true,
      inInput: true,
      modal: true,
      when: () => open,
      run: (event) => {
        if (!event.ctrlKey || event.metaKey) return false;
        move(1);
        return true;
      },
    },
    {
      key: ['p', 'P'],
      mod: true,
      inInput: true,
      modal: true,
      when: () => open,
      run: (event) => {
        if (!event.ctrlKey || event.metaKey) return false;
        move(-1);
        return true;
      },
    },
    {
      key: 'Enter',
      inInput: true,
      modal: true,
      when: () => open,
      run: (event) => {
        if (event.isComposing || event.metaKey || event.ctrlKey) return false;
        trigger('set-ticket');
        return true;
      },
    },
    {
      key: '1',
      mod: true,
      inInput: true,
      modal: true,
      when: () => open,
      run: () => trigger('analyze-github-issue'),
    },
    {
      key: '2',
      mod: true,
      inInput: true,
      modal: true,
      when: () => open,
      run: () => trigger('post-github-comment'),
    },
    {
      key: '3',
      mod: true,
      inInput: true,
      modal: true,
      when: () => open,
      run: () => trigger('fix-github-issue'),
    },
  ]);

  const onBackdrop = (event: MouseEvent<HTMLElement>): void => {
    if (event.target === event.currentTarget) onClose();
  };

  const emptyMessage = loading
    ? 'loading tickets…'
    : filter.trim()
      ? 'no matching tickets'
      : tab === 'closed'
        ? 'no closed tickets'
        : 'no open tickets';

  return (
    <aside className="acp-harness__ticket-overlay" hidden={!open} onMouseDown={onBackdrop}>
      <div className="acp-ticket__panel" role="dialog" aria-modal="true" aria-label="Working ticket">
        <header className="acp-ticket__head">
          GitHub + local tickets
          <span className="acp-ticket__sub">
            {laneName === null ? 'target: no active lane' : `target: ${laneName} · ${laneStatus ?? ''}`}
          </span>
        </header>

        <div className="acp-ticket__tabs" role="tablist" aria-label="Ticket status">
          <button
            type="button"
            role="tab"
            className={tab === 'open' ? 'acp-ticket__tab acp-ticket__tab--active' : 'acp-ticket__tab'}
            aria-selected={tab === 'open'}
            data-tab-id="open"
            onClick={(): void => {
              setTab('open');
              setCursor(0);
            }}
          >
            Open
            <span className="acp-ticket__tab-count">{counts.open}</span>
          </button>
          <button
            type="button"
            role="tab"
            className={tab === 'closed' ? 'acp-ticket__tab acp-ticket__tab--active' : 'acp-ticket__tab'}
            aria-selected={tab === 'closed'}
            data-tab-id="closed"
            onClick={(): void => {
              setTab('closed');
              setCursor(0);
            }}
          >
            Closed
            <span className="acp-ticket__tab-count">{counts.closed}</span>
          </button>
        </div>

        <div className="acp-ticket__filter">
          <input
            ref={inputRef}
            className="harness-web__filter-input"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="type to filter"
            aria-label="Filter tickets"
            value={filter}
            onChange={(event): void => {
              setFilter(event.target.value);
              setCursor(0);
            }}
          />
        </div>

        <div
          ref={listRef}
          className="acp-ticket__rows"
          role="listbox"
          aria-label="Tickets"
          data-count={String(matches.length)}
        >
          {matches.length === 0 ? (
            <div className="acp-ticket__empty">{emptyMessage}</div>
          ) : (
            matches.map((row, index) => {
              const icon = rowIcon(row);
              const num = rowNum(row, icon);
              const badge = row.kind === 'local' ? 'LOCAL' : row.kind === 'github' ? 'IMPORT' : null;
              const labels = row.labels.length > 0 ? row.labels.join(', ') : null;
              const age = rowAge(row, openedAt);
              const active = index === clampedCursor;
              const className = [
                'acp-ticket__row',
                active ? 'acp-ticket__row--selected' : null,
                row.kind === 'unavailable' ? 'acp-ticket__row--unavailable' : null,
              ]
                .filter(Boolean)
                .join(' ');
              const content = (
                <>
                  <span className="acp-ticket__title">
                    <svg className={`acp-ticket__icon acp-ticket__icon--${icon}`} aria-hidden="true">
                      <use href={`#${ICON_ID[icon]}`} />
                    </svg>
                    {row.title}
                  </span>
                  <span className="acp-ticket__identity">
                    <span className="acp-ticket__num">{num}</span>
                    {badge ? <span className="acp-ticket__badge">{badge}</span> : null}
                  </span>
                  {labels ? <span className="acp-ticket__labels">{labels}</span> : null}
                  <span className="acp-ticket__age">{age}</span>
                </>
              );
              if (row.kind === 'unavailable') {
                return (
                  <div
                    key={rowKey(row)}
                    className={className}
                    role="option"
                    aria-selected={active}
                    aria-disabled="true"
                  >
                    {content}
                  </div>
                );
              }
              return (
                <button
                  key={rowKey(row)}
                  type="button"
                  className={className}
                  role="option"
                  aria-selected={active}
                  data-ticket-index={String(index)}
                  onClick={(): void => setCursor(index)}
                  onDoubleClick={(): void => onSelect({ row, action: 'set-ticket' })}
                >
                  {content}
                </button>
              );
            })
          )}
        </div>

        <div className="acp-ticket__actions" aria-label="Selected ticket actions">
          <button
            type="button"
            className="acp-ticket__action"
            disabled={!usable}
            data-ticket-action="set-ticket"
            onClick={(): void => trigger('set-ticket')}
          >
            <span className="acp-ticket__action-key">Enter</span> Set ticket
          </button>
          <button
            type="button"
            className="acp-ticket__action"
            disabled={workDisabled}
            title={workDisabled ? (workDisabledReason ?? 'Select a GitHub-linked ticket') : undefined}
            data-ticket-action="analyze-github-issue"
            onClick={(): void => trigger('analyze-github-issue')}
          >
            <span className="acp-ticket__action-key">⌘1</span> Analyze
          </button>
          <button
            type="button"
            className="acp-ticket__action"
            disabled={workDisabled}
            title={workDisabled ? (workDisabledReason ?? 'Select a GitHub-linked ticket') : undefined}
            data-ticket-action="post-github-comment"
            onClick={(): void => trigger('post-github-comment')}
          >
            <span className="acp-ticket__action-key">⌘2</span> Post comment
          </button>
          <button
            type="button"
            className="acp-ticket__action acp-ticket__action--fix"
            disabled={workDisabled}
            title={workDisabled ? (workDisabledReason ?? 'Select a GitHub-linked ticket') : undefined}
            data-ticket-action="fix-github-issue"
            onClick={(): void => trigger('fix-github-issue')}
          >
            <span className="acp-ticket__action-key">⌘3</span> Fix here
          </button>
        </div>

        <footer className="acp-ticket__foot">
          <span>
            <KeyHintRun hints={FOOT_HINTS} />
          </span>
          <span>{`shared with all ${laneCount} lanes · work runs in ${laneName ?? 'no lane'}`}</span>
        </footer>
      </div>
    </aside>
  );
}
