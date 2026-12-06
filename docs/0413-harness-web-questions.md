# Harness Web Questions — Implementation Spec

> Status: Implemented
> Date: 2026-12-06
> Milestone: M-harness-web — Harness Web
> Extends: spec 411, spec 412 · Amends: ADR-0033 (by ADR-0035)
> Restyled by [spec 414](./0414-harness-web-console-style.md): the prompt is the desktop question row's markup on the command-centre plate, and Skip / Next / Submit are pressable legends on the desktop `ASK` decision row. Flow and keys are unchanged.

## Problem

When an agent asks the user something (a Grok `ask_user_question`, spec 229, or an ACP form elicitation, spec 279), Harness Web draws the question row but cannot answer it. The lane sits in `needs_permission` until someone goes back to Krypton. Spec 411 left questions out of scope, so the web shows numbered options that do nothing when pressed or clicked.

## Solution

Add one control operation, `question.answer`, that answers the head question of a lane with a complete answer: the selected labels per question, or a skip. The browser builds that answer in a React **question prompt** above the composer, the same place the permission prompt sits. The prompt reuses the desktop card's pure state machine (`applyAskUserKey`) for picking, toggling and paging, and a real `<input>` for "Other" and text fields so IME input (Thai) works. Krypton validates the answer against the questions it holds and resolves it through the existing `resolveAskUser`. Two new events, `question_request` and `question_resolved`, tell the page when to re-read. The proxy allowlist gains `question.answer`; ADR-0035 records that decision.

## Research

- **Desktop flow.**
  - `addAskUser` / `addElicitation` queue a `HarnessAskUser` on `lane.pendingQuestions`. `mountHeadQuestion` puts only the head on the transcript as a `question` row. `queueQuestion` sets the lane to `needs_permission`.
  - Answering calls `resolveAskUser(lane, reply)`, where `reply: AskUserReply` is `accept` with an `AskUserDecision`, `decline` or `cancel`. That function marks the row's decision, mounts the next head, restores `busy` and then calls `client.respondQuestion`. On failure it re-queues the question and marks the row `failed`.
  - The wire mapping is already in place. Grok takes `AskUserDecision` as is (skip → `skip_interview`). Elicitation maps `selected_labels` per field through `elicitationResponse(fields, reply)`.
  - The browser therefore never needs the elicitation `fields`: labels are the whole answer on both wires.
- **The row is already on the web.** `question` is in `PROJECTED_FIELDS` (spec 412). The `QuestionPayload` carries `requestId`, `wire`, `decision` and the full `questions` (options, `multiSelect`, `allowOther`, `textOnly`, `textKind`, `optional`, `defaultText`, `defaultOption`, `detail`). No new read op is needed.
- **No event exists for questions today.** The page only learns about one through `status → needs_permission`, and that never fires when the lane is already in `needs_permission` (a second question, or a question behind a permission).
- **Pure state machine.** `applyAskUserKey(questions, state, key)` in `ask-user-question.ts` already handles keys: digits pick or toggle, Space toggles, Enter commits, `z` opens Other, ←/→ page, and a commit on the last question returns `submit` with the decision. The prompt drives it with synthetic keys from buttons and keydown. Only the Other/text draft is replaced, by a controlled `<input>`: the per-key draft loses IME composition.
- **Alternatives ruled out.**
  - *Make the transcript `QuestionRow` itself interactive.* It cannot host an `<input>` (IME). Its keys (`j`/`k`/`x`/`a`–`f`) collide with the page's lane keys. And it would give a row live controls, which constraint 10 reserves for GenUI.
  - *Forward keystrokes to the desktop card (`question.key`).* This is chatty, races with someone typing in Krypton, and still loses IME.
  - *A `question.list` read op.* It duplicates the projected row. The events plus `lane.items` are enough.

## Prior Art

| App | Implementation | Notes |
|-----|---------------|-------|
| Claude Code `AskUserQuestion` | 1–4 questions with 2–4 options each, an automatic "Other" free-text choice, and `multiSelect`. Answers come back as a question → answer mapping. | The same shape as the Grok wire: labels per question, Other as text. |
| VS Code (1.102+) | MCP elicitation: the client renders the server's flat schema as an input request. Accept, decline and cancel are the three outcomes. | Matches spec 279. Decline/cancel map to our skip. |
| Krypton desktop (spec 229/279) | An inline card with number keys, Space/Enter, `z` Other, `x` skip/decline, and ←/→ across questions. | The web keeps these keys wherever they do not collide (see Keybindings). |

**Krypton delta.** It matches the desktop card's keys and flow. It differs where the page already owns a key (`j`/`k` switch lanes, so ↑/↓ move the cursor). Options past 9 are reachable by click or arrows only, because `a`–`f` are page keys.

## Affected Files

| File | Change |
|------|--------|
| `src/acp/ask-user-question.ts` | `replyFromAnswers(questions, answers \| 'skip')`: a pure validator → `AskUserReply` or an error string |
| `src/acp/ask-user-question.test.ts` | Validator cases |
| `src/acp/acp-harness-view.ts` | `question.answer` case; publish `question_request` / `question_resolved` |
| `src/acp/control-publish.ts` | Two `ControlEventKind`s |
| `src-tauri/src/control.rs` | Advertise `question.answer` |
| `src-tauri/src/bin/krypton-web.rs` | Allow `question.answer`; update the allowlist test |
| `src/web/question.tsx` (new) | `QuestionPrompt` component |
| `src/web/question.test.tsx` (new) | Prompt tests |
| `src/web/desktop-transcript.ts`, `transcript.tsx` | `pendingQuestion()`: the newest row whose `question.decision === 'pending'` |
| `src/web/app.tsx` | Mount the prompt, keys, events, composer focus (shared with permissions) |
| `src/web/app.test.tsx` | End-to-end answer and skip |
| `src/web/web.css` | `.harness-web__question*` |
| `docs/0175-harness-web-control-api.md`, `0410`, `0411`, `0412`, `adr/0035-…md`, `README.md` | Op, events, scope, ADR |

## Design

### API / Commands

```ts
// control op (per lane, like permission.resolve)
'question.answer' params: {
  lane: string;
  requestId: number;
  reply: { kind: 'accept'; answers: string[][] } | { kind: 'skip' };
}
→ { answered: true, requestId: number, decision: 'accepted' | 'skipped' }
```

Errors:
- `question_not_found`: no pending question with that id; already answered or replaced.
- `conflict`: not the head question.
- `invalid_request`: the validator's message.

`skip` becomes `decline` on the elicitation wire and `skip_interview` on Grok. That is the same mapping as the desktop's `x`.

`replyFromAnswers(questions, answers)` rejects:
- an answer count that differs from the question count;
- a single-select answer with more than one label;
- an empty answer for a required question (`optional === false`). That is the desktop card's own rule: Grok leaves `optional` unset, and the card can submit an earlier question left empty;
- a label outside `options` when `allowOther === false`;
- text failing `isValidTextAnswer(textKind)`;
- any label over 4 KiB.

Events (`ControlEventKind`), payload `{ requestId }`:
- `question_request`: published from `mountHeadQuestion` when a head is mounted.
- `question_resolved`: published from `resolveAskUser`, `markQuestionClosed` (Grok replacement), and `abandonPendingQuestions` (cancel or restart).

### Data Flow

```
1. Agent asks → desktop queueQuestion → mountHeadQuestion → publish question_request
2. Page: event → refreshTail (lane.items) → transcript.pendingQuestion() → QuestionPrompt
3. User picks: buttons/keys feed applyAskUserKey on local state; Other/text uses the <input>
4. Last commit → op question.answer { reply: { kind: 'accept', answers } } (or skip)
5. Krypton: find head by requestId → replyFromAnswers → resolveAskUser → publish question_resolved
6. Page: event → refreshTail → row shows its decision chip; prompt closes; composer focus restored
```

If Krypton answers first, step 5 happens there. The page's event clears the prompt, and a late web answer gets `question_not_found` and is swallowed quietly (as `QUIET_RESOLVE_CODES` does for permissions).

### Keybindings

Active while the prompt is shown. The prompt arms after 400 ms, the same rule as permissions. The composer is blurred only when it is empty.

| Key | Context | Action |
|-----|---------|--------|
| `1`–`9` | Prompt | Pick an option (single) or toggle it (multi) |
| `↑` / `↓` | Prompt | Move the option cursor |
| `Space` | Multi-select | Toggle the focused option |
| `Enter` | Prompt | Commit the focused option or toggles; the last question submits |
| `←` / `→` | Several questions | Previous / next question |
| `z` | `allowOther` | Focus the Other input (text-only questions open focused) |
| `Enter` / `Esc` | Other input | Commit the text / back to the options |
| `x` | Prompt | Skip (Grok) / Decline (elicitation) |

`x` opens lane actions only when no prompt is shown; the **lane** button still works. If a permission and a question are both pending, the permission prompt shows first, as on the desktop.

### UI Changes

`<section class="harness-web__question" aria-label="Question">` sits where `.harness-web__permission` sits and is styled like it (one surface, full 1px border):
- **Head:** the `ask` label (`form` for an elicitation), the question text, `n/m` when there are several questions, and "last answer failed — try again" after a failed reply.
- **Detail line**, when the question has one.
- **Options:** `<button role="option">` rows with a hotkey cap, label and description. `aria-selected` marks the cursor; `aria-checked` marks multi toggles. The list scrolls past 8 rows.
- **Other:** an `<input>` (`inputmode="decimal"` for numbers) with inline validation text.
- **Actions:** **Skip** (`x`) and **Submit** (`Enter`). Submit stays disabled until the answer validates.

The status line reads "waiting for an answer" when the head pending item is a question. The footer swaps in `QUESTION_HINTS`.

## Edge Cases

- **Grok replaces its active question:** `question_resolved` then `question_request`. The prompt resets its local state when `requestId` changes.
- **Krypton answers first:** see Data Flow; there is no error toast.
- **Lane restart or cancel:** `abandonPendingQuestions` publishes `question_resolved` and the prompt closes.
- **`respondQuestion` fails in Krypton:** the row shows `failed`, the question is re-queued, `question_request` fires again and the prompt reappears.
- **More than 9 options** (branch or commit pickers): clicking and ↑/↓ reach every row; digits reach the first 9.
- **IME:** Enter while `isComposing` does not commit.
- **A stale snapshot** (the row is pending in the web cache but answered in Krypton): the op returns `question_not_found`, and the page refreshes the tail quietly.
- **Selected lane changes:** the prompt belongs to the selected lane, and its local state is dropped.

## Out of Scope

- URL-mode elicitation; the desktop does not support it either.
- Answering a question that is not the head of the queue.
- A `question.list` op, and question support in `kryptonctl`, Raycast or Live Assist (spec 208).
- Accept-all/always rules for permissions (still spec 411's out of scope).

## Resources

- [MCP elicitation, 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/client/elicitation): accept/decline/cancel, flat primitive schemas, servers must not request sensitive data.
- [MCP elicitation, latest](https://modelcontextprotocol.io/specification/latest/client/elicitation): URL mode was added later (out of scope here); for form mode, clients should let users review answers before sending.
- [Claude Code Agent SDK, user input](https://code.claude.com/docs/en/agent-sdk/user-input): the AskUserQuestion shape (1–4 questions, 2–4 options, automatic Other, multiSelect).
- [VS Code 1.102 release notes](https://code.visualstudio.com/updates/v1_102): MCP elicitation support in a mainstream client.

## Implementation Notes

- **No "+k more waiting".** The rows only show the head question, and the page has no queue count without a new read op, so the head line leaves the count out.
- **Empty answers** follow the desktop card (see the validator above), not the stricter "only when `optional`" rule this spec first had.
- **A failed reply.** `pendingQuestion()` also offers a `failed` row: Krypton re-queues it as the head and publishes `question_request` again.
- **Keys.** The keymap's `x` (lane actions) is gated off while a prompt shows. The question keys are gated on the arm delay, so they never fire while the Other field has focus; the field handles Enter and Esc itself.
