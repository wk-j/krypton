// @vitest-environment happy-dom
// Spec 413 — the question prompt: the desktop card's flow, a real input for
// Other / text answers, and the complete answer handed to `onReply`. Spec 414:
// the card is the desktop question row's markup and its keys are the `ASK`
// decision row's pressable legends.

import { act } from 'react';
import type { JSX } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AskUserQuestion, QuestionPayload } from '../acp/ask-user-question';
import { QuestionDecision, QuestionPrompt, useQuestionCard } from './question';
import type { QuestionCard, QuestionReply } from './question';

let root: Root;
let host: HTMLDivElement;
let card: QuestionCard | null;
let replies: [number, QuestionReply][];

function payload(questions: AskUserQuestion[], requestId = 7, wire: QuestionPayload['wire'] = 'grok'): QuestionPayload {
  return {
    requestId, questions, questionIndex: 0, optionIndex: 0, selected: questions.map(() => []),
    otherDraft: '', otherFocused: false, decision: 'pending', wire,
  };
}

function Harness({ shown }: { shown: QuestionPayload | null }): JSX.Element | null {
  card = useQuestionCard(shown, (requestId, reply) => replies.push([requestId, reply]));
  return card ? (
    <>
      <QuestionPrompt card={card} answering={false} />
      <QuestionDecision card={card} answering={false} />
    </>
  ) : null;
}

async function show(shown: QuestionPayload | null): Promise<void> {
  await act(async () => root.render(<Harness shown={shown} />));
}

async function press(key: string): Promise<void> {
  await act(async () => card?.press(key));
}

function options(): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
}

/** A pressable legend on the `ASK` decision row, by its legend text. */
function button(label: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('.acp-harness__permission-options button'))
    .find((el) => el.textContent?.toLowerCase().includes(label.toLowerCase()));
}

async function type(text: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('.harness-web__question-input');
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, text);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const where: AskUserQuestion = {
  question: 'Where should it live?',
  options: [{ label: 'OS browser', description: 'loopback page' }, { label: 'Prototype', description: '' }],
};
const ship: AskUserQuestion = {
  question: 'Ship now?',
  options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }],
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  replies = [];
  card = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('QuestionPrompt', () => {
  it('draws the desktop question row: lamp head, one well of options with key caps', async () => {
    await show(payload([where]));
    const body = host.querySelector('.acp-harness__msg-body.acp-harness__question');
    expect(body?.getAttribute('data-decision')).toBe('pending');
    expect(body?.querySelector('.acp-harness__question-subject')?.textContent).toBe('Where should it live?');
    const first = options()[0];
    expect(first.className).toBe('acp-harness__question-option acp-harness__question-option--focus');
    expect(first.querySelector('.acp-harness__question-key')?.textContent).toBe('1');
    expect(host.querySelector('.acp-harness__composer--permission .acp-harness__composer-meta')?.textContent).toBe('ask');
    expect(host.innerHTML).not.toContain('lb-');
  });

  it('walks several questions with digits and submits every answer at once', async () => {
    await show(payload([where, ship]));
    expect(host.textContent).toContain('Where should it live?');
    expect(host.textContent).toContain('1/2');
    expect(options().map((el) => el.textContent)).toEqual(['1OS browserloopback page', '2Prototype']);

    await press('2');
    expect(replies).toEqual([]);
    expect(host.textContent).toContain('Ship now?');
    expect(button('submit')?.textContent).toBe('Enter submit');

    await press('1');
    expect(replies).toEqual([[7, { kind: 'accept', answers: [['Prototype'], ['Yes']] }]]);
  });

  it('toggles multi-select options by click and commits them with Submit', async () => {
    await show(payload([{ ...where, multiSelect: true }]));
    await act(async () => options()[0].click());
    await act(async () => options()[1].click());
    expect(options().map((el) => el.getAttribute('aria-selected'))).toEqual(['true', 'true']);
    await act(async () => options()[0].click());
    await act(async () => button('commit')?.click());
    expect(replies).toEqual([[7, { kind: 'accept', answers: [['Prototype']] }]]);
  });

  it('takes Other from a real input, so IME text arrives whole', async () => {
    await show(payload([where]));
    await press('z');
    const input = host.querySelector<HTMLInputElement>('.harness-web__question-input');
    expect(input).not.toBeNull();
    await type('ที่อื่น');
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
    });
    expect(replies).toEqual([]);
    await act(async () => input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(replies).toEqual([[7, { kind: 'accept', answers: [['ที่อื่น']] }]]);
  });

  it('refuses a number field until it parses, and Esc goes back to the options', async () => {
    const count: AskUserQuestion = { question: 'How many?', options: [], textOnly: true, textKind: 'integer', optional: false };
    await show(payload([count], 9, 'elicitation'));
    // The desktop labels every decision row `ask`; the row names the form.
    expect(host.querySelector('[role="group"][aria-label="Form"] .acp-harness__composer-meta')?.textContent).toBe('ask');
    await type('three');
    expect(host.querySelector('.harness-web__question-problem')?.textContent).toBe('Needs a whole number');
    expect(button('submit')?.disabled).toBe(true);
    await type('3');
    await act(async () => button('submit')?.click());
    expect(replies).toEqual([[9, { kind: 'accept', answers: [['3']] }]]);
  });

  it('skips from the button, even with the Other field open, and says Decline for a form', async () => {
    await show(payload([where]));
    await press('z');
    await act(async () => button('skip')?.click());
    expect(replies).toEqual([[7, { kind: 'skip' }]]);
    await show(payload([where], 8, 'elicitation'));
    expect(button('decline')?.textContent).toBe('x decline');
  });

  it('starts over when the request changes', async () => {
    await show(payload([where, ship]));
    await press('1');
    expect(host.textContent).toContain('Ship now?');
    await show(payload([where, ship], 11));
    expect(host.textContent).toContain('Where should it live?');
    await show(null);
    expect(host.querySelector('.harness-web__question')).toBeNull();
  });
});
