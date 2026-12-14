import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ZoomFocusState } from '../shared/types';
import { coalescedWriter } from './coalescedWriter';
import { FocusButton } from './FocusButton';
import type { useCameraWork } from './useCameraWork';

type Direction = 'near' | 'far';
type Target = { position: number | Direction; repeatId?: string };

export function PreciseFocus({ cameraId, owner, reading, confirmed, failed, autoFocus, focusing, onManualFocus }: {
  cameraId: string;
  owner: ReturnType<typeof useCameraWork>;
  reading?: ZoomFocusState;
  confirmed: (value: ZoomFocusState) => void;
  failed: (error: unknown) => void;
  autoFocus?: () => void;
  focusing: boolean;
  onManualFocus: () => void;
}) {
  const [drag, setDrag] = useState<number>();
  const [busy, setBusy] = useState(false);
  const held = useRef<Direction | undefined>(undefined);
  const repeat = useRef<number | undefined>(undefined);
  const pendingRepeat = useRef<string | undefined>(undefined);
  const writer = useMemo(() => coalescedWriter<Target, ZoomFocusState>(async ({ position, repeatId }) => {
    const result = await window.fjoscam.sendPtz(cameraId, repeatId
      ? { kind: 'focusPosition', position, repeatId }
      : { kind: 'focusPosition', position });
    if (!result || result === 'moveConfirmed' || result.focus === undefined) throw new Error('Focus adjustment cancelled.');
    return result;
  }), [cameraId, owner]);

  function release() {
    held.current = undefined;
    window.clearTimeout(repeat.current);
    const id = pendingRepeat.current;
    pendingRepeat.current = undefined;
    if (id) void window.fjoscam.cancelFocusRepeat(cameraId, id).catch(failed);
  }

  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) release(); };
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', hide);
    return () => {
      release();
      writer.cancel();
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [writer]);

  function start(direction: Direction) {
    release();
    held.current = direction;
    adjust(direction);
  }

  function adjust(position: Direction | number, repeatId?: string) {
    onManualFocus();
    const current = owner.capture('focus-write');
    pendingRepeat.current = repeatId;
    setBusy(true);
    setDrag(typeof position === 'number' ? position : undefined);
    writer.push({ position, repeatId }, {
      current,
      success(actual) {
        pendingRepeat.current = undefined;
        setBusy(false);
        setDrag(undefined);
        confirmed(actual);
        const range = actual.focusRange;
        // Never queue repeat steps while the lens is still moving.
        if (typeof position !== 'number' && held.current === position && range &&
            actual.focus !== (position === 'near' ? range.min : range.max)) {
          repeat.current = window.setTimeout(() => {
            // Only repeats can be withdrawn. A tap always gets its first step.
            if (current() && held.current === position) adjust(position, crypto.randomUUID());
          }, 350);
        }
      },
      error(error) {
        release();
        setBusy(false);
        setDrag(undefined);
        failed(error);
      },
    }, typeof position === 'number' ? 180 : 0);
  }

  const range = reading?.focusRange;
  const value = reading?.focus;
  if (!range || value === undefined || value < range.min || value > range.max) {
    return <p className="control-hint">Waiting for the camera's focus position and range.</p>;
  }
  return <>
    <label className="slider-label">
      <span>Focus position</span>
      <strong>{drag ?? value} / {range.max}</strong>
      <input type="range" min={range.min} max={range.max} step="1" value={drag ?? value} disabled={focusing}
        onChange={event => { release(); adjust(Number(event.target.value)); }} />
    </label>
    <div className={autoFocus ? 'quick-row focus-steps with-auto' : 'quick-row focus-steps'}>
      <FocusButton direction="near" disabled={focusing || value === range.min}
        start={() => start('near')} stop={release} />
      {autoFocus && <button type="button" title="Autofocus" disabled={busy || focusing} aria-busy={focusing}
        onClick={() => { release(); autoFocus(); }}>Autofocus</button>}
      <FocusButton direction="far" disabled={focusing || value === range.max}
        start={() => start('far')} stop={release} />
    </div>
    <small className="control-hint" role="status">
      {focusing ? 'Focusing…' : busy ? 'Adjusting focus…' : 'Tap for one step. Hold to repeat.'}
    </small>
  </>;
}
