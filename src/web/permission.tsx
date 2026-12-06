// Spec 411 — the oldest pending permission of the selected lane, answered from
// the browser (`permission.resolve`). Only the oldest is answerable (the control
// rule); the rest show as a count. `a` / `r` are bound in app.tsx.

import type { JSX } from 'react';

import { Button } from '../loopback/kit/button';

import type { PendingPermission, PermissionContext } from './store';

export interface PermissionPromptProps {
  readonly pending: PendingPermission;
  readonly context: PermissionContext | null;
  readonly waiting: number;
  readonly answering: boolean;
  onAnswer(action: 'accept' | 'reject'): void;
}

/** Lines of the argument preview shown before it is cut. */
const PREVIEW_LINES = 12;

function preview(text: string): string {
  const lines = text.split('\n');
  return lines.length <= PREVIEW_LINES ? text : `${lines.slice(0, PREVIEW_LINES).join('\n')}\n…`;
}

export function PermissionPrompt({ pending, context, waiting, answering, onAnswer }: PermissionPromptProps): JSX.Element {
  const tool = context?.toolName || pending.tool;
  return (
    <section className="harness-web__permission" aria-label="Permission request">
      <div className="harness-web__permission-head">
        <span className="harness-web__label">permission</span>
        <span className="harness-web__permission-tool">{tool}</span>
        {waiting > 0 ? <span className="harness-web__more">{`+${waiting} more waiting`}</span> : null}
      </div>
      {context?.subject ? <div className="harness-web__permission-subject">{context.subject}</div> : null}
      {context?.argsPreview ? <pre className="harness-web__permission-args">{preview(context.argsPreview)}</pre> : null}
      <div className="harness-web__actions">
        <Button label="Reject" variant="ghost" kbd="r" disabled={answering} onClick={(): void => onAnswer('reject')} />
        <Button label="Accept" variant="primary" kbd="a" disabled={answering} onClick={(): void => onAnswer('accept')} />
      </div>
    </section>
  );
}
