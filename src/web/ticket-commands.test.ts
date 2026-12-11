import { describe, expect, it } from 'vitest';

import { parseWebTicketCommand } from './ticket-commands';

describe('parseWebTicketCommand (spec 419)', () => {
  it('parses bare #ticket as open-picker', () => {
    expect(parseWebTicketCommand('#ticket')).toEqual({ kind: 'open-picker' });
    expect(parseWebTicketCommand('  #ticket  ')).toEqual({ kind: 'open-picker' });
  });

  it('parses #ticket panel as toggle-dock', () => {
    expect(parseWebTicketCommand('#ticket panel')).toEqual({ kind: 'toggle-dock' });
  });

  it('parses #ticket subcommands and direct issue references', () => {
    expect(parseWebTicketCommand('#ticket new Fix auth timeout')).toEqual({
      kind: 'ticket-command',
      args: ['new', 'Fix', 'auth', 'timeout'],
    });
    expect(parseWebTicketCommand('#ticket clear')).toEqual({
      kind: 'ticket-command',
      args: ['clear'],
    });
    expect(parseWebTicketCommand('#ticket wk/krypton#42')).toEqual({
      kind: 'ticket-command',
      args: ['wk/krypton#42'],
    });
  });

  it('parses no-arg GitHub issue verbs as ticket-action', () => {
    expect(parseWebTicketCommand('#analyze-github-issue')).toEqual({
      kind: 'ticket-action',
      verb: 'analyze-github-issue',
    });
    expect(parseWebTicketCommand('#fix-github-issue')).toEqual({
      kind: 'ticket-action',
      verb: 'fix-github-issue',
    });
    expect(parseWebTicketCommand('#post-github-comment')).toEqual({
      kind: 'ticket-action',
      verb: 'post-github-comment',
    });
  });

  it('leaves issue verbs with args, other # commands, and normal prompts alone', () => {
    expect(parseWebTicketCommand('#analyze-github-issue wk/krypton#42')).toBeNull();
    expect(parseWebTicketCommand('#review')).toBeNull();
    expect(parseWebTicketCommand('fix the ticket bug')).toBeNull();
  });
});
