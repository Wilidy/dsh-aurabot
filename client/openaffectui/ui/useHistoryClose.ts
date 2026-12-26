import { useEffect, useRef } from 'react';

let spare = 0;

export function useHistoryClose(open: boolean, onClose: () => void) {
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    let popped = false;
    if (spare > 0) spare -= 1;
    else { try { window.history.pushState({ ...(window.history.state ?? {}), layer: true }, ''); } catch {  } }
    const pop = () => { popped = true; cb.current(); };
    window.addEventListener('popstate', pop);
    return () => {
      window.removeEventListener('popstate', pop);
      if (popped) return;
      spare += 1;
      window.setTimeout(() => {
        if (spare > 0) { spare -= 1; try { window.history.back(); } catch {  } }
      }, 0);
    };
  }, [open]);
}
