# Harness Web may answer agent questions

> Status: accepted
> Date: 2026-12-06
> Amends: ADR-0033

## Context

ADR-0033 let Harness Web answer permission prompts but left ask-user questions
(spec 229) and form elicitations (spec 279) to Krypton. The page drew the
question row (spec 412) with options that did nothing, and the lane stayed in
`needs_permission` until the user went back to Krypton. Spec 413 asks for the
page to answer them.

## Decision

`WEB_OPERATIONS` (and `ADVERTISED_OPERATIONS`) add `question.answer`. It
answers only the head question of a lane, with a complete answer (labels per
question, or a skip). Krypton validates the answer against the questions it
holds before anything reaches the agent. There is no new read operation: the
question row is already projected by `lane.items`.

**What a leaked session can now do.** It can choose an agent's option for the
user, type a free-text answer, or fill an elicitation form. That is no more than
the session can already do: `lane.send` puts arbitrary text in front of the
agent, and `permission.resolve` / `lane.permission_mode` approve its actions.
Elicitations carry data the agent's MCP server asked for. The MCP spec forbids
servers from asking for secrets this way, and the page never shows anything the
desktop card does not.

**Why that is acceptable.** The threat model of ADR-0033 is unchanged: the
session token lives on a single-purpose origin with `script-src 'self'`, behind
the Host, Origin and bearer checks. Answers are validated in Krypton
(`replyFromAnswers`): count, single versus multi choice, closed options, number
fields and a 4 KiB per-label limit. So the page cannot send a reply the desktop
card could not.

## Considered Options

- **Keep questions in Krypton.** Rejected by the user: the web shows the card
  and then cannot use it.
- **Forward keystrokes to the desktop card.** Rejected: it races with someone
  typing in Krypton, sends one call per key, and loses IME text.
- **Make the transcript row interactive.** Rejected: a row would own live
  controls, which constraint 10 reserves for GenUI, and its keys collide with
  the page's own.

## Consequences

- One mutating control operation and two events (`question_request`,
  `question_resolved`). API stays 1.x.
- The page's `x` skips while a question waits; lane actions stay on their
  button.

## Rails

Applies to: `src-tauri/src/bin/krypton-web.rs`, `src/acp/acp-harness-view.ts`, `src/web/**`

- `question.answer` validates with `replyFromAnswers` and resolves only through
  `resolveAskUser`. Never answer a question that is not the head of the queue.
- The page never renders question text as HTML; it is React text only.
- ADR-0033's rails stand.
