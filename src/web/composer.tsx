// Spec 410 — the prompt box. `Enter` sends, `Shift+Enter` adds a line, `Esc`
// hands the keyboard back to the lane list. There is no Send button: `Enter` is
// the one way to send, and a key cap inside the box says so. While a turn runs
// the box also carries a `Ctrl+C cancel` cap, clickable for mouse users.

import type { JSX, KeyboardEvent, Ref } from 'react';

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
          className={busy ? 'harness-web__input harness-web__input--busy' : 'harness-web__input'}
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
        <span className="harness-web__enter">
          {busy ? (
            <button
              type="button"
              className="harness-web__hint-btn"
              title={`Cancel ${lane}'s turn`}
              onClick={(): void => props.onCancel()}
            >
              <kbd>Ctrl+C</kbd>
              {' cancel'}
            </button>
          ) : null}
          {disabled ? null : (
            <span aria-hidden="true">
              <kbd>Enter</kbd>
              {sending ? ' sending…' : busy ? ' queue' : ' send'}
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
