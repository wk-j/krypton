// Spec 410 — the prompt box. `Enter` sends, `Shift+Enter` adds a line, `Esc`
// hands the keyboard back to the lane list. There is no Send button: `Enter` is
// the one way to send, and a key cap inside the box says so. A Cancel button
// shows while a turn runs.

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
      <div className="harness-web__field">
        <textarea
          ref={inputRef}
          className="harness-web__input"
          value={draft}
          disabled={disabled}
          readOnly={sending}
          placeholder={disabled ? disabledReason : busy ? `Queue a prompt for ${lane}…` : `Prompt ${lane}…`}
          aria-label={`Prompt for ${lane}`}
          aria-keyshortcuts="Enter"
          rows={2}
          onChange={(event): void => props.onDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {disabled ? null : (
          <span className="harness-web__enter" aria-hidden="true">
            <kbd>Enter</kbd>
            {sending ? ' sending…' : busy ? ' queue' : ' send'}
          </span>
        )}
      </div>
      {busy ? (
        <div className="harness-web__actions">
          <Button label="Cancel" variant="ghost" kbd="Ctrl+C" onClick={(): void => props.onCancel()} />
        </div>
      ) : null}
    </div>
  );
}
