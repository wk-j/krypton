// Spec 410 / 414 — the prompt box, in the desktop composer's markup
// (`Composer` → `ComposerMeta` + `DraftLine`): a chrome row with the lane's
// status readout and the key legends, then the draft line well with the lane
// tag, the prompt glyph and the draft. The draft is a real <textarea> (IME,
// paste, selection), not the desktop's key-driven fake field.
//
// `Enter` sends, `Shift+Enter` adds a line, `Esc` hands the keyboard back to
// the page. There is no Send button: a key legend says `Enter` sends, and while
// a turn runs a `Ctrl+C cancel` legend is pressable for mouse users.

import type { ChangeEvent, ClipboardEvent, JSX, KeyboardEvent, Ref } from 'react';

import { SPINNER_FRAMES, Spinner } from '../acp/components/spinner';
import type { SpinnerProps } from '../acp/components/spinner';
import { clipboardFiles, fileBadgeText, formatAttachmentBytes } from './attachments';
import type { WebStagedAttachment } from './attachments';
import { DesktopPart, KeyHintRun, laneStatusLabel } from './console';
import type { WebKeyHint } from './console';

export interface ComposerProps {
  readonly lane: string;
  readonly status: string;
  readonly queueDepth: number;
  readonly draft: string;
  readonly disabled: boolean;
  readonly disabledReason: string;
  readonly sending: boolean;
  /** A turn is in flight or queued: the box queues, and Ctrl+C cancels. */
  readonly busy: boolean;
  /** The lane is working right now and the stream is live: the readout lamp
   *  is lit and the prompt glyph spins (the processing indicator). */
  readonly running: boolean;
  readonly inputRef: Ref<HTMLTextAreaElement>;
  /** spec 415: images and files staged for the next send. */
  readonly attachments?: readonly WebStagedAttachment[];
  readonly attachDisabled?: boolean;
  readonly fileInputRef?: Ref<HTMLInputElement>;
  onDraft(text: string): void;
  onSend(): void;
  onCancel(): void;
  onAttachFiles?(files: readonly File[]): void;
  onOpenAttachPicker?(): void;
  onRemoveAttachment?(id: string): void;
  onClearAttachments?(): void;
}

export function Composer(props: ComposerProps): JSX.Element {
  const {
    lane,
    status,
    queueDepth,
    draft,
    disabled,
    disabledReason,
    sending,
    busy,
    running,
    inputRef,
    attachments = [],
    attachDisabled = false,
    fileInputRef,
  } = props;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      props.onSend();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      // Match desktop (`acp-harness-view.ts:4924`): first Esc clears staged
      // attachments, second Esc hands focus back to the page.
      if (attachments.length > 0 && props.onClearAttachments) {
        props.onClearAttachments();
      } else {
        event.currentTarget.blur();
      }
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!props.onAttachFiles) return;
    const files = clipboardFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    props.onAttachFiles(files);
  };

  const onFilePick = (event: ChangeEvent<HTMLInputElement>): void => {
    const picked = event.currentTarget.files;
    if (picked && picked.length > 0 && props.onAttachFiles) {
      props.onAttachFiles(Array.from(picked));
    }
    // Reset so picking the same file twice still fires onChange.
    event.currentTarget.value = '';
  };

  const keys: WebKeyHint[] = [];
  if (busy) keys.push({ keys: ['Ctrl+C'], label: 'cancel', title: `Cancel ${lane}'s turn`, run: () => props.onCancel() });
  if (!disabled && !attachDisabled && props.onOpenAttachPicker) {
    keys.push({
      keys: ['u'],
      label: 'attach',
      title: `Attach images or files for ${lane}`,
      run: () => props.onOpenAttachPicker?.(),
    });
  }
  if (!disabled) keys.push({ keys: ['Enter'], label: sending ? 'sending…' : busy ? 'queue' : 'send' });
  const prompt: SpinnerProps = { running, terminalGlyph: SPINNER_FRAMES[0] };
  const count = attachments.length;

  return (
    <div className="acp-harness__composer">
      <div className="acp-harness__composer-chrome">
        <div className="acp-harness__composer-meta">
          <span className={running ? 'acp-harness__memory-chip acp-harness__memory-chip--running' : 'acp-harness__memory-chip'} role="status">
            <span className="acp-harness__meta-seg" data-seg="status">{laneStatusLabel(status)}</span>
            {queueDepth > 0 ? <span className="acp-harness__meta-seg" data-seg="queue">{`queue ${queueDepth}`}</span> : null}
          </span>
          {disabled ? <span className="acp-harness__meta-seg" data-seg="text">{disabledReason}</span> : null}
        </div>
        <div className="acp-harness__composer-tools">
          <span className="acp-harness__help-hint">
            <KeyHintRun hints={keys} />
          </span>
        </div>
      </div>
      {props.onAttachFiles ? (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          aria-label={`Attach files for ${lane}`}
          onChange={onFilePick}
        />
      ) : null}
      <div className="acp-harness__staging" hidden={count === 0} aria-label="Staged attachments">
        {attachments.map((item) => (
          <div
            key={item.id}
            className="acp-harness__staged-image"
            title={`${item.name} · ${formatAttachmentBytes(item.bytes)}`}
          >
            {item.kind === 'image' ? (
              <img className="acp-harness__staged-thumb" src={item.previewUrl} alt="" />
            ) : (
              <span className="acp-harness__staged-badge">{fileBadgeText(item.name)}</span>
            )}
            <span className="acp-harness__staged-label">
              {`${item.name} · ${formatAttachmentBytes(item.bytes)}`}
            </span>
            <button
              type="button"
              className="acp-harness__staged-remove"
              title={`Remove ${item.name}`}
              aria-label={`Remove ${item.name}`}
              onClick={(): void => props.onRemoveAttachment?.(item.id)}
            >
              x
            </button>
          </div>
        ))}
        <span className="acp-harness__staging-hint">
          <KeyHintRun
            hints={[
              { keys: [], label: `${count} attached` },
              { keys: ['Esc'], label: 'to clear', run: props.onClearAttachments },
            ]}
          />
        </span>
      </div>
      <div className="acp-harness__input-line">
        <span className="acp-harness__lane-tag">{lane}</span>
        <span className="acp-harness__prompt">
          <DesktopPart create={(): Spinner => new Spinner()} props={prompt} />
        </span>
        <textarea
          ref={inputRef}
          className="acp-harness__input"
          value={draft}
          disabled={disabled}
          readOnly={sending}
          placeholder={disabled ? disabledReason : busy ? `Queue a prompt for ${lane}…` : `Prompt ${lane}…`}
          aria-label={`Prompt for ${lane}`}
          aria-keyshortcuts="Enter"
          rows={2}
          onChange={(event): void => props.onDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
      </div>
    </div>
  );
}
