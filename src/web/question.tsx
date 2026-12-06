// Spec 413 — the head ask-user question (spec 229) or form elicitation (spec 279)
// of the selected lane, answered from the browser with `question.answer`.
//
// The card's own pure state machine (`applyAskUserKey`) does the picking,
// toggling and paging, so the web flow is the desktop flow. Only the Other /
// text draft differs: a real <input>, because the per-key draft of the desktop
// card drops IME composition (Thai). Keys are bound in app.tsx; this file owns
// the card state and the markup.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';

import { Button } from '../loopback/kit/button';

import {
  applyAskUserKey,
  createAskUserCardState,
  isValidTextAnswer,
  optionHotkey,
} from '../acp/ask-user-question';
import type { AskUserCardState, AskUserQuestion, QuestionPayload } from '../acp/ask-user-question';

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

/** Lines past this scroll inside the option list. */
const LIST_ROWS = 8;

export function QuestionPrompt({ card, answering }: QuestionPromptProps): JSX.Element {
  const { payload, state, press, pick, skip, setDraft } = card;
  const question = payload.questions[state.questionIndex];
  const elicitation = payload.wire === 'elicitation';
  const section = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const selected = state.selected[state.questionIndex] ?? [];
  const otherAllowed = question ? question.allowOther !== false : false;
  const otherIndex = question?.options.length ?? 0;
  const problem = question && state.otherFocused ? draftProblem(question, state.otherDraft) : null;
  const last = state.questionIndex === payload.questions.length - 1;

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

  if (!question) return <section className="harness-web__question" aria-label="Question" />;

  return (
    <section className="harness-web__question" aria-label="Question" ref={section} data-request={payload.requestId}>
      <div className="harness-web__question-head">
        <span className="harness-web__label">{elicitation ? 'form' : 'ask'}</span>
        <span className="harness-web__question-text">{question.question}</span>
        {payload.questions.length > 1 ? (
          <span className="harness-web__more">{`${state.questionIndex + 1}/${payload.questions.length}`}</span>
        ) : null}
        {payload.decision === 'failed' ? <span className="harness-web__question-failed">last answer failed — try again</span> : null}
      </div>
      {question.detail ? <div className="harness-web__question-detail">{question.detail}</div> : null}
      {question.options.length > 0 ? (
        <div
          className="harness-web__question-options"
          role="listbox"
          aria-multiselectable={question.multiSelect ? true : undefined}
          style={{ maxHeight: `calc(${LIST_ROWS} * 2.4em)` }}
        >
          {question.options.map((option, index) => {
            const on = selected.includes(option.label);
            const cursor = !state.otherFocused && index === state.optionIndex;
            return (
              <button
                key={`${index}:${option.label}`}
                type="button"
                role="option"
                className={`harness-web__question-option${cursor ? ' harness-web__question-option--cursor' : ''}${on ? ' harness-web__question-option--on' : ''}`}
                aria-selected={question.multiSelect ? on : cursor}
                aria-current={cursor ? 'true' : undefined}
                disabled={answering}
                onClick={(): void => pick(index)}
              >
                <span className="harness-web__question-key">{index < QUESTION_DIGITS.length ? optionHotkey(index) : ''}</span>
                <span className="harness-web__question-label">{option.label}</span>
                {option.description ? <span className="harness-web__question-desc">{option.description}</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {otherAllowed ? (
        state.otherFocused ? (
          <div className="harness-web__question-other">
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
            className={`harness-web__question-option${state.optionIndex >= otherIndex ? ' harness-web__question-option--cursor' : ''}`}
            aria-current={state.optionIndex >= otherIndex ? 'true' : undefined}
            disabled={answering}
            onClick={(): void => press('z')}
          >
            <span className="harness-web__question-key">z</span>
            <span className="harness-web__question-label">{question.textOnly ? 'Type the answer' : 'Other…'}</span>
          </button>
        )
      ) : null}
      <div className="harness-web__actions">
        <Button
          label={elicitation ? 'Decline' : 'Skip'}
          variant="ghost"
          kbd="x"
          disabled={answering}
          onClick={skip}
        />
        <Button
          label={last ? 'Submit' : 'Next'}
          variant="primary"
          kbd="Enter"
          disabled={answering || problem !== null}
          onClick={(): void => press('Enter')}
        />
      </div>
    </section>
  );
}
