// Spec 419 — Built-in `#ticket` and no-arg GitHub issue-verb parser for the
// Harness Web composer. Mirrors the desktop `#ticket` and `#<verb>` grammar so
// users can run `#ticket`, `#ticket new <title>`, `#ticket clear`, `#ticket note`,
// `#ticket status`, `#ticket work`, `#ticket panel`, `#ticket link/unlink`,
// `#ticket refresh`, `#ticket <ref>`, and `#analyze-github-issue` etc. directly
// from the web prompt box.

import { ticketDockActionFromData } from '../acp/harness-ticket-helpers';
import type { TicketDockAction } from '../acp/harness-ticket-helpers';

export type WebTicketCommand =
  | { readonly kind: 'open-picker' }
  | { readonly kind: 'toggle-dock' }
  | { readonly kind: 'ticket-command'; readonly args: readonly string[] }
  | { readonly kind: 'ticket-action'; readonly verb: TicketDockAction };

export function parseWebTicketCommand(text: string): WebTicketCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('#')) return null;
  const parts = trimmed.split(/\s+/);
  const head = parts[0];
  if (head === '#ticket') {
    const args = parts.slice(1);
    if (args.length === 0) return { kind: 'open-picker' };
    if (args[0] === 'panel') return { kind: 'toggle-dock' };
    return { kind: 'ticket-command', args };
  }
  if (parts.length === 1) {
    const verb = ticketDockActionFromData(head.slice(1));
    if (verb) return { kind: 'ticket-action', verb };
  }
  return null;
}
