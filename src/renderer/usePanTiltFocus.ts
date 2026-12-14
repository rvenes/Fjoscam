import { useCallback, useLayoutEffect, useRef, useState } from 'react';

// This is a local viewing preference. Never change the camera's autofocus mode.
export function usePanTiltFocus(cameraId: string | undefined, available: boolean, focus: () => void, warn: (message: string) => void) {
  const key = cameraId && `fjoscam.focusAfterMove.${cameraId}`;
  const [enabled, setEnabled] = useState(false);
  const pending = useRef<{ timer?: number } | undefined>(undefined);
  const latest = useRef(focus);
  useLayoutEffect(() => { latest.current = focus; });

  const cancel = useCallback(() => {
    window.clearTimeout(pending.current?.timer);
    pending.current = undefined;
  }, []);

  useLayoutEffect(() => {
    try { setEnabled(!!key && localStorage.getItem(key) === '1'); }
    catch { setEnabled(false); }
  }, [key]);
  useLayoutEffect(() => cancel, [key, available, enabled, cancel]);

  function toggle(value: boolean) {
    if (!key) return;
    cancel();
    setEnabled(value);
    try {
      if (value) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch {
      warn('Could not save the autofocus preference. This change applies to the current view only.');
    }
  }

  // Capture the intent at press time. A late Stop acknowledgement must not
  // restart an old timer after a new movement, manual adjustment or view change.
  function beginMove() {
    if (!enabled || !available) return;
    const move: { timer?: number } = {};
    pending.current = move;
    return () => {
      if (pending.current !== move) return;
      move.timer = window.setTimeout(() => {
        if (pending.current !== move) return;
        pending.current = undefined;
        if (!document.hidden) latest.current();
      }, 1000);
    };
  }

  return { enabled, toggle, beginMove, cancel };
}
