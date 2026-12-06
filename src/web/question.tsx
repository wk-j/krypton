// Spec 413 — the head ask-user question (spec 229) or form elicitation (spec 279)
// of the selected lane, answered from the browser with `question.answer`.
//
// The card's own pure state machine (`applyAskUserKey`) does the picking,
// toggling and paging, so the web flow is the desktop flow. Only the Other /
// text draft differs: a real <input>, because the per-key draft of the desktop
// card drops IME composition (Thai). Keys are bound in app.tsx; this file owns
// the card state and the markup. Since spec 414 the markup is the desktop
// question row's (`question-row.css`) and the composer below it is the
// desktop's `ASK` decision row.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';

import {
  applyAskUserKey,
  createAskUserCardState,
  isValidTextAnswer,
  optionHotkey,
  questionActionsHint,
} from '../acp/ask-user-question';
import type { AskUserCardState, AskUserQuestion, QuestionPayload } from '../acp/ask-user-question';
import { DecisionRow } from './console';
import type { WebKeyHint } from './console';

/** What `question.answer` takes as `reply`. */
export type QuestionReply = { kind: 'accept'; answers: string[][] } | { kind: 'skip' };

/** Digits only: `a`–`f` (the desktop's hotkeys past 9) are page keys here. */
export const QUESTION_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

export interface QuestionCard {
  readonly payload: QuestionPayload;
  readonly state: AskUserCardState;
  /** A key as the desktop card reads it (`1`, `Enter`, ` `, `z`, `x`, arrows). */
  press(key: string): void;
  /** Click on option `index` (past the hotkeys too): pick, or toggle when multi-select. */
  pick(index: number): void;
  /** Skip (Grok) / decline (elicitation), also from inside the Other field. */
  skip(): void;
  setDraft(text: string): void;
}

/**
 * The card state for `payload`, reset whenever the request changes (a new
 * question, or Grok replacing its active one). `onReply` gets the complete
 * answer when the last question commits, or the skip.
 */
export function useQuestionCard(
  payload: QuestionPayload | null,
  onReply: (requestId: number, reply: QuestionReply) => void,
): QuestionCard | null {
  const [card, setCard] = useState<{ requestId: number; state: AskUserCardState } | null>(null);
  const state = payload
    ? (card && card.requestId === payload.requestId ? card.state : createAskUserCardState(payload.questions))
    : null;
  // Read by callbacks fired from the keymap, which may hold an older render.
  const latest = useRef({ payload, state, onReply });
  latest.current = { payload, state, onReply };

  const apply = useCallback((next: (questions: AskUserQuestion[], current: AskUserCardState) => AskUserCardState | null, key: string): void => {
    const { payload: shown, state: current, onReply: reply } = latest.current;
    if (!shown || !current) return;
    const start = next(shown.questions, current);
    if (!start) return;
    const result = applyAskUserKey(shown.questions, start, key);
    latest.current = { ...latest.current, state: result.state };
    setCard({ requestId: shown.requestId, state: result.state });
    if (result.action.type === 'skip') reply(shown.requestId, { kind: 'skip' });
    if (result.action.type === 'submit' && result.action.decision.outcome === 'accepted') {
      reply(shown.requestId, {
        kind: 'accept',
        answers: result.action.decision.answers.map((answer) => [...answer.selected_labels]),
      });
    }
  }, []);

  const press = useCallback((key: string): void => apply((_, current) => current, key), [apply]);

  const pick = useCallback((index: number): void => {
    apply((questions, current) => {
      const question = questions[current.questionIndex];
      if (!question || index < 0 || index >= question.options.length) return null;
      return { ...current, optionIndex: index, otherFocused: false };
    }, latest.current.payload?.questions[latest.current.state?.questionIndex ?? 0]?.multiSelect ? ' ' : 'Enter');
  }, [apply]);

  const skip = useCallback((): void => apply((_, current) => ({ ...current, otherFocused: false }), 'x'), [apply]);

  const setDraft = useCallback((text: string): void => {
    const { payload: shown, state: current } = latest.current;
    if (!shown || !current) return;
    const next = { ...current, otherDraft: text };
    latest.current = { ...latest.current, state: next };
    setCard({ requestId: shown.requestId, state: next });
  }, []);

  return payload && state ? { payload, state, press, pick, skip, setDraft } : null;
}


export interface QuestionPromptProps {
  readonly card: QuestionCard;
  readonly answering: boolean;
}

/** The typed answer's problem, or null when Enter may commit it. */
function draftProblem(question: AskUserQuestion, draft: string): string | null {
  if (draft.trim() === '') return question.optional ? null : 'Type an answer';
  if (!isValidTextAnswer(draft.trim(), question.textKind)) return question.textKind === 'integer' ? 'Needs a whole number' : 'Needs a number';
  return null;
}

/** The question card (`QuestionRow` markup): head line, detail, one well of options. */
export function QuestionPrompt({ card, answering }: QuestionPromptProps): JSX.Element {
  const { payload, state, press, pick, setDraft } = card;
  const question = payload.questions[state.questionIndex];
  const section = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const selected = state.selected[state.questionIndex] ?? [];
  const otherAllowed = question ? question.allowOther !== false : false;
  const otherIndex = question?.options.length ?? 0;
  const problem = question && state.otherFocused ? draftProblem(question, state.otherDraft) : null;

  // The Other field takes the keyboard when it opens, unless the user is
  // writing somewhere else (a half-written prompt keeps its focus).
  useEffect(() => {
    if (!state.otherFocused) return;
    const active = document.activeElement;
    if (active === null || active === document.body || section.current?.contains(active)) input.current?.focus();
  }, [state.otherFocused, state.questionIndex, payload.requestId]);

  // Keep the cursor row in view inside a long list.
  useEffect(() => {
    const row = section.current?.querySelector<HTMLElement>('[aria-current="true"]');
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [state.optionIndex, state.questionIndex]);

  const body = 'acp-harness__msg-body acp-harness__question harness-web__question';
  if (!question) return <div className={body} role="group" aria-label="Question" data-decision="pending" />;

  const otherCursor = state.otherFocused || state.optionIndex >= otherIndex;
  return (
    <div className={body} role="group" aria-label="Question" ref={section} data-request={payload.requestId} data-decision="pending">
      <div className="acp-harness__question-row">
        <span className="acp-harness__question-subject">{question.question}</span>
        {payload.questions.length > 1 ? (
          <span className="acp-harness__question-pos">{`${state.questionIndex + 1}/${payload.questions.length}`}</span>
        ) : null}
        {payload.decision === 'failed' ? (
          <span className="acp-harness__question-decision">
            <span className="acp-harness__question-glyph acp-harness__question-glyph--failed">✗</span>
            last answer failed — try again
          </span>
        ) : null}
      </div>
      {question.detail ? <div className="acp-harness__question-detail">{question.detail}</div> : null}
      {question.options.length > 0 || otherAllowed ? (
        <div className="acp-harness__question-options" role="listbox" aria-multiselectable={question.multiSelect ? true : undefined}>
          {question.options.map((option, index) => {
            const on = selected.includes(option.label);
            const cursor = !state.otherFocused && index === state.optionIndex;
            const className = [
              'acp-harness__question-option',
              cursor ? 'acp-harness__question-option--focus' : null,
              on ? 'acp-harness__question-option--on' : null,
            ].filter(Boolean).join(' ');
            return (
              <button
                key={`${index}:${option.label}`}
                type="button"
                role="option"
                className={className}
                aria-selected={question.multiSelect ? on : cursor}
                aria-current={cursor ? 'true' : undefined}
                disabled={answering}
                onClick={(): void => pick(index)}
              >
                {index < QUESTION_DIGITS.length ? <span className="acp-harness__question-key">{optionHotkey(index)}</span> : null}
                <span className="acp-harness__question-label">{option.label}</span>
                {option.description ? <span className="acp-harness__question-desc">{option.description}</span> : null}
              </button>
            );
          })}
          {otherAllowed ? (
            state.otherFocused ? (
              <div className="acp-harness__question-option acp-harness__question-option--focus" aria-current="true">
                <span className="acp-harness__question-key">z</span>
                <input
                  ref={input}
                  className="harness-web__question-input"
                  aria-label={question.textOnly ? 'Answer' : 'Other answer'}
                  inputMode={question.textKind === 'number' || question.textKind === 'integer' ? 'decimal' : undefined}
                  value={state.otherDraft}
                  placeholder={question.textOnly ? 'Type the answer…' : 'Type another answer…'}
                  disabled={answering}
                  onChange={(event): void => setDraft(event.target.value)}
                  onKeyDown={(event): void => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      if (!problem) press('Enter');
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      press('Escape');
                    }
                  }}
                />
                {problem && state.otherDraft !== '' ? <span className="harness-web__question-problem">{problem}</span> : null}
              </div>
            ) : (
              <button
                type="button"
                className={otherCursor ? 'acp-harness__question-option acp-harness__question-option--focus' : 'acp-harness__question-option'}
                aria-current={otherCursor ? 'true' : undefined}
                disabled={answering}
                onClick={(): void => press('z')}
              >
                <span className="acp-harness__question-key">z</span>
                <span className="acp-harness__question-label">{question.textOnly ? 'Type the answer' : 'Other…'}</span>
              </button>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The composer while the question waits: the desktop's `ASK` decision row,
 * with the same key run (`questionActionsHint`). The keys that are one action
 * (`Enter`, `x`, `z`) are pressable.
 */
export function QuestionDecision({ card, answering }: QuestionPromptProps): JSX.Element {
  const { payload, state, press, skip } = card;
  const question = payload.questions[state.questionIndex];
  const problem = question && state.otherFocused ? draftProblem(question, state.otherDraft) : null;
  const last = state.questionIndex === payload.questions.length - 1;
  const run = questionActionsHint(question, payload.wire, state.otherFocused);
  // Spec 413 keeps skip one press away while the Other field is open. The
  // desktop run has no skip legend then (`x` would type); `Esc x` is the same
  // sequence on this page (Esc leaves the field, x skips), so print it.
  const skipLabel = payload.wire === 'elicitation' ? 'decline' : 'skip';
  const withSkip = state.otherFocused && !run.some((hint) => hint.keys.includes('x'))
    ? [...run, { keys: ['Esc', 'x'], label: skipLabel }]
    : run;
  const hints = withSkip.map((hint): WebKeyHint => {
    const only = hint.keys.length === 1 ? hint.keys[0] : null;
    const sequence = hint.keys.join(' ') === 'Esc x';
    if (only === 'x' || sequence) return { ...hint, disabled: answering, run: skip };
    if (only === 'z') return { ...hint, disabled: answering, run: () => press('z') };
    if (only === 'Enter') {
      return { ...hint, label: hint.label || (last ? 'submit' : 'next'), disabled: answering || problem !== null, run: () => press('Enter') };
    }
    return hint;
  });
  return <DecisionRow label="ask" name={payload.wire === 'elicitation' ? 'Form' : 'Question'} hints={hints} />;
}
