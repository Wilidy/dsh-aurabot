import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type AgentRunStep } from './MonitorDisplay.tsx';

export function useMonitorDetails(steps: AgentRunStep[], defaultOpenId: string | undefined, folded: boolean, rowCount: number) {
  const root = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const infoRef = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [info, setInfo] = useState<{ id: string; top: number } | null>(null);
  const [more, setMore] = useState<{ start: boolean; end: boolean }>({ start: false, end: false });
  const measureList = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const start = el.scrollTop > 1;
    const end = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setMore((m) => (m.start === start && m.end === end ? m : { start, end }));
  }, []);
  useLayoutEffect(() => { measureList(); }, [rowCount, measureList]);
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measureList());
    ro.observe(el);
    return () => ro.disconnect();
  }, [rowCount > 0, measureList]);

  const rowEl = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`) ?? null;

  const revealRow = (id: string, smooth: boolean) => {
    const list = listRef.current;
    const row = rowEl(id);
    if (!list || !row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTo({ top: bottom - list.clientHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  const place = (id: string): number => {
    const host = root.current;
    const row = rowEl(id);
    if (!host) return 0;
    const h = host.getBoundingClientRect();
    if (row) return row.getBoundingClientRect().bottom - h.top + 8;
    const l = listRef.current?.getBoundingClientRect();
    return (l ? l.bottom - h.top : h.height) + 8;
  };

  const openInfo = (id: string, from: HTMLElement | null) => {
    revealRow(id, false);
    returnTo.current = from;
    focusInfo.current = true;
    setInfo({ id, top: place(id) });
  };
  const closeInfo = (focusBack: boolean) => {
    setInfo(null);
    if (focusBack) {
      const el = returnTo.current && returnTo.current.isConnected ? returnTo.current : null;
      requestAnimationFrame(() => el?.focus());
    }
  };
  const toggleInfo = (id: string, from: HTMLElement | null) => (info?.id === id ? closeInfo(false) : openInfo(id, from));

  const focusInfo = useRef(false);
  const didDefault = useRef(false);
  useLayoutEffect(() => {
    if (didDefault.current || !defaultOpenId || folded) return;
    didDefault.current = true;
    if (steps.some((s) => s.id === defaultOpenId)) setInfo({ id: defaultOpenId, top: place(defaultOpenId) });
  });

  useLayoutEffect(() => {
    if (!info) return;
    const top = place(info.id);
    if (Math.abs(top - info.top) > 0.5) setInfo({ id: info.id, top });
  });

  useEffect(() => {
    if (!info) return;
    if (focusInfo.current) closeBtn.current?.focus({ preventScroll: true });
    focusInfo.current = false;
    const down = (e: PointerEvent) => {
      const tg = e.target as Element | null;
      if (!tg) return;
      if (infoRef.current?.contains(tg)) return;
      if (tg.closest('[data-step-id]')) return;
      setInfo(null);
    };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [info?.id]);

  useEffect(() => { if (info && !steps.some((s) => s.id === info.id)) setInfo(null); }, [steps, info]);

  const onSegEnter = (id: string) => { setHover(id); revealRow(id, true); };

  return {
    root, listRef, infoRef, closeBtn, hover, setHover, info, setInfo, more, measureList,
    rowEl, closeInfo, toggleInfo, onSegEnter,
  };
}
