// Spec 410 — the prompt box. `Enter` sends, `Shift+Enter` adds a line, `Esc`
// hands the keyboard back to the lane list.

import type { JSX, KeyboardEvent, Ref } from 'react';

import { Button } from '../loopback/kit/button';

export interface ComposerProps {
  readonly lane: string;
  readonly draft: string;
  readonly disabled: boolean;
  readonly disabledReason: string;
  readonly sending: boolean;
  readonly busy: boolean;
  readonly inputRef: Ref<HTMLTextAreaElement>;
  onDraft(text: string): void;
  onSend(): void;
  onCancel(): void;
}

export function Composer(props: ComposerProps): JSX.Element {
  const { lane, draft, disabled, disabledReason, sending, busy, inputRef } = props;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      props.onSend();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };

  return (
    <div className="harness-web__composer">
      <textarea
        ref={inputRef}
        className="harness-web__input"
        value={draft}
        disabled={disabled}
        placeholder={disabled ? disabledReason : busy ? `Queue a prompt for ${lane}…` : `Prompt ${lane}…`}
        aria-label={`Prompt for ${lane}`}
        rows={2}
        onChange={(event): void => props.onDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="harness-web__actions">
        {busy ? <Button label="Cancel" variant="ghost" kbd="Ctrl+C" onClick={(): void => props.onCancel()} /> : null}
        <Button
          label={sending ? 'Sending…' : busy ? 'Queue' : 'Send'}
          variant="primary"
          kbd="Enter"
          disabled={disabled || sending || draft.trim().length === 0}
          onClick={(): void => props.onSend()}
        />
      </div>
    </div>
  );
}
