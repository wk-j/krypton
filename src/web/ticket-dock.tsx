// Spec 419 — Harness Web Ticket Dock: mounts the real desktop `TicketDock`
// component inside `.acp-harness__dock > .acp-harness__ticket-dock` (spec 414
// Rule 1). All styling comes from `harness-shared.css`, `ticket-dock.css`, and
// `dock-action.css`. External GitHub links are intercepted and gated through
// `agentLinkOpenAction` so Harness Web never navigates away.

import { useEffect, useLayoutEffect, useRef } from 'react';
import type { JSX } from 'react';

import { TicketDock } from '../acp/components/ticket-dock';
import { ensureHarnessSymbolDefs } from '../acp/harness-icons';
import { agentLinkOpenAction } from '../acp/harness-markdown';
import {
  ticketDockActionFromData,
  ticketWorkActionDisabledReason,
} from '../acp/harness-ticket-helpers';
import type { TicketDockAction } from '../acp/harness-ticket-helpers';
import type { ActiveTicketSnapshot, LocalTicketDetail } from '../acp/harness-view-types';
import { useLatest } from '../loopback/kit/hooks';

export type WebActiveTicket = NonNullable<ActiveTicketSnapshot['ticket']>;

export interface WebTicketDockProps {
  readonly ticket: WebActiveTicket | null;
  readonly shown: boolean;
  readonly laneName: string | null;
  readonly laneStatus: string | null;
  readonly laneRemote: boolean;
  readonly keysOff: boolean;
  readonly acting: boolean;
  onHide(): void;
  onAction(verb: TicketDockAction): void;
}

function parseIssueKey(issueKey: string): { repo: string; number: number } {
  const hash = issueKey.lastIndexOf('#');
  if (hash <= 0) return { repo: issueKey, number: 0 };
  const parsed = Number(issueKey.slice(hash + 1));
  return {
    repo: issueKey.slice(0, hash),
    number: Number.isFinite(parsed) ? parsed : 0,
  };
}

/** Adapt the bounded, path-free `ActiveTicketSnapshot['ticket']` into the
 *  `LocalTicketDetail` shape `TicketDock` reads. No local filesystem paths ever
 *  cross the wire; resource keys use `index:name`. */
export function ticketSnapshotToDetail(ticket: WebActiveTicket): LocalTicketDetail {
  const github = ticket.github
    ? (() => {
        const fallback = parseIssueKey(ticket.github.issueKey);
        return {
          issueKey: ticket.github.issueKey,
          issueUrl: ticket.github.issueUrl,
          repo: ticket.github.repo ?? fallback.repo,
          number: ticket.github.number ?? fallback.number,
          title: ticket.title,
          state: ticket.github.state === 'closed' ? ('closed' as const) : ('open' as const),
          fetchedAt: 0,
        };
      })()
    : undefined;
  return {
    schemaVersion: 1,
    id: ticket.id,
    title: ticket.title,
    status: ticket.status,
    createdAt: 0,
    updatedAt: 0,
    contextRevision: 0,
    relativePath: '',
    contextExcerpt: ticket.contextExcerpt ?? undefined,
    contextMarkdown: '',
    resourceCount: ticket.resourceCount,
    resources: ticket.resources.map((resource, index) => ({
      name: resource.name,
      relativePath: `${index}:${resource.name}`,
      sizeBytes: resource.sizeBytes,
      modifiedAt: 0,
    })),
    analysis: ticket.analysis
      ? {
          relativePath: '',
          markdownCount: ticket.analysis.markdownCount,
          attachmentCount: ticket.analysis.attachmentCount,
          updatedAt: 0,
        }
      : undefined,
    lastProgressSummary: ticket.lastProgressSummary ?? undefined,
    github,
  };
}

function workDisabledReasonFor(props: WebTicketDockProps): string | null {
  if (props.keysOff) return 'Session ended';
  if (props.laneRemote) return 'Tickets are unavailable in a remote Harness';
  if (props.acting && props.laneName) return `${props.laneName} is starting an action`;
  return ticketWorkActionDisabledReason(
    props.laneName !== null && props.laneStatus !== null
      ? { displayName: props.laneName, status: props.laneStatus, hasClient: props.laneStatus !== 'stopped' }
      : null,
  );
}

export function WebTicketDock(props: WebTicketDockProps): JSX.Element {
  const hostRef = useRef<HTMLElement>(null);
  const dockRef = useRef<TicketDock | null>(null);
  const onHideRef = useLatest(props.onHide);
  const onActionRef = useLatest(props.onAction);

  useLayoutEffect(() => {
    const node = hostRef.current;
    if (!node) return undefined;
    ensureHarnessSymbolDefs();
    const dock = new TicketDock(node);
    dockRef.current = dock;

    const onClick = (event: MouseEvent): void => {
      if (!(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>('a.acp-ticket-dock__issue-link');
      if (link && node.contains(link)) {
        event.preventDefault();
        const href = link.getAttribute('href') ?? '';
        if (agentLinkOpenAction(href) === 'external') {
          window.open(href, '_blank', 'noopener,noreferrer');
        }
        return;
      }
      const button = event.target.closest<HTMLButtonElement>('[data-ticket-dock-action]');
      if (!button || !node.contains(button) || button.disabled) return;
      const value = button.dataset.ticketDockAction;
      if (value === 'hide') {
        onHideRef.current();
        return;
      }
      const action = ticketDockActionFromData(value);
      if (action) onActionRef.current(action);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onHideRef.current();
    };

    node.addEventListener('click', onClick);
    node.addEventListener('keydown', onKeyDown);
    return () => {
      node.removeEventListener('click', onClick);
      node.removeEventListener('keydown', onKeyDown);
      dockRef.current = null;
      dock.dispose();
    };
  }, [onActionRef, onHideRef]);

  const visible = props.shown && props.ticket !== null;
  useEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    if (!props.ticket) {
      dock.update({
        ticket: null,
        workerName: null,
        laneName: props.laneName,
        laneStatus: props.laneStatus,
        workDisabledReason: null,
        actions: null,
      });
      return;
    }
    dock.update({
      ticket: ticketSnapshotToDetail(props.ticket),
      workerName: props.ticket.worker?.laneDisplayName ?? null,
      laneName: props.laneName,
      laneStatus: props.laneStatus,
      workDisabledReason: workDisabledReasonFor(props),
      actions: props.ticket.actions ?? null,
    });
  }, [props]);

  return (
    <div className="acp-harness__dock" hidden={!visible}>
      <aside
        ref={hostRef}
        className="acp-harness__ticket-dock"
        tabIndex={-1}
        aria-label="Active ticket"
        hidden={!visible}
      />
    </div>
  );
}
