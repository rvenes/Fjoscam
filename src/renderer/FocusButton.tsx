import { useLayoutEffect, useRef } from 'react';
import { Eye, Focus } from 'lucide-react';

export function FocusButton({ direction, disabled, start, stop }: {
  direction: 'near' | 'far'; disabled: boolean; start: () => void; stop: () => void;
}) {
  const held = useRef(false);
  useLayoutEffect(() => { if (disabled) held.current = false; }, [disabled]);
  const press = () => { if (!held.current && !disabled) { held.current = true; start(); } };
  const release = () => { if (held.current) { held.current = false; stop(); } };
  return (
    <button title={'Focus ' + direction} disabled={disabled} style={{ touchAction: 'none' }}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        try { event.currentTarget.setPointerCapture?.(event.pointerId); }
        catch { return; } // The pointer has already been released.
        press();
      }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onBlur={release}
      onKeyDown={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) press();
      }}
      onKeyUp={(event) => { if (event.key === ' ' || event.key === 'Enter') release(); }}>
      {direction === 'near' ? <Focus size={18} /> : <Eye size={18} />}
    </button>
  );
}
