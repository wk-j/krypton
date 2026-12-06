// Spec 414 — transient notices (operation errors, confirmations), drawn as the
// floating toast plate in app.tsx. Replaces the loopback kit's `useBanner`,
// whose module also imports the Binance banner sheet.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type NoticeTone = 'info' | 'ok' | 'error';

export interface Notice {
  readonly text: string;
  readonly tone: NoticeTone;
}

export interface NoticeHandle {
  /** The notice on screen, or null. */
  readonly notice: Notice | null;
  /** Show `text`; `ms` > 0 clears it again after that long. Stable across renders. */
  show(text: string, tone?: NoticeTone, ms?: number): void;
  hide(): void;
}

export function useNotice(): NoticeHandle {
  const [notice, setNotice] = useState<Notice | null>(null);
  const timer = useRef<number | null>(null);

  const clear = useCallback((): void => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const hide = useCallback((): void => {
    clear();
    setNotice(null);
  }, [clear]);

  const show = useCallback(
    (text: string, tone: NoticeTone = 'info', ms = 0): void => {
      clear();
      setNotice({ text, tone });
      if (ms > 0) timer.current = window.setTimeout(hide, ms);
    },
    [clear, hide],
  );

  useEffect(() => clear, [clear]);

  return useMemo(() => ({ notice, show, hide }), [notice, show, hide]);
}
