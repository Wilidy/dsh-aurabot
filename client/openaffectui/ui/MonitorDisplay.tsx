import * as React from 'react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Brain, Globe, Pencil, Search, SquareTerminal, FileText, Circle } from '../icons';
import { faNum } from './digits';

export type MonitorState = 'idle' | 'running' | 'waiting' | 'paused' | 'finished' | 'failed' | 'cancelled';
export type StepKind = 'read' | 'search' | 'edit' | 'run' | 'think' | 'web';

export type AgentRunStep = {
  id: string;
  label: string;
  kind?: StepKind;
  icon?: ReactNode;
  state: 'queued' | 'running' | 'done' | 'failed';
  since?: number;
  took?: number;
  tool?: string;
  detail?: string;
  output?: string;
};

export type MonitorStep = AgentRunStep;

export type AgentMonitorProps = {
  state?: MonitorState;
  agent?: { name: string; role?: string; mark?: ReactNode };
  steps?: AgentRunStep[];
  current?: { label: string; kind?: StepKind; icon?: ReactNode };
  since?: number;
  until?: number;
  pausedFor?: number;
  cost?: number;
  ask?: { title: string; command?: string; icon?: ReactNode };
  outcome?: { added?: number; removed?: number; files?: number; note?: string };
  error?: string;
  onAllow?: () => void;
  onDecline?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onCancel?: () => void;
  onRetry?: () => void;
  onOpenLog?: () => void;
  defaultFolded?: boolean;
  clock?: boolean;
  defaultOpenId?: string;
  labels?: Partial<typeof FA>;
  className?: string;
};

export const FA = {
  region: 'پایشگر عامل',
  idle: 'آماده',
  running: 'در حال اجرا',
  waiting: 'نیاز به شما',
  paused: 'متوقف',
  finished: 'تمام شد',
  failed: 'ناموفق',
  cancelled: 'لغو شد',
  noTask: 'هنوز کاری نیست',
  preparing: 'در حال آماده‌سازی',
  pausedWord: 'متوقف',
  pause: 'مکث',
  resume: 'ادامه',
  cancel: 'لغو',
  allow: 'اجازه',
  decline: 'رد',
  retry: 'تلاش دوباره',
  log: 'گزارش',
  fold: 'جمع کردن',
  unfold: 'باز کردن',
  esc: 'Esc',
  stepFailed: 'ناموفق',
  couldNotFinish: 'اجرا ناموفق بود',
  seconds: 'ثانیه',
  minutes: 'دقیقه',
  and: 'و',
  finishedIn: (d: string) => `در ${d} تمام شد`,
  cancelledAfter: (d: string) => `پس از ${d} لغو شد`,
  lines: 'خط',
  filesWord: 'فایل',
  cost: 'هزینه تا اینجا',
  dollars: 'دلار',
  elapsed: 'زمان گذشته',
  timeline: 'خط زمانی مرحله‌ها',
  doneSteps: 'مرحله‌های انجام‌شده',
  started: 'شروع',
  tookWord: 'مدت',
  share: 'سهم',
  state: 'وضعیت',
  stepDone: 'انجام شد',
  stepRunning: 'در حال اجرا',
  stepFailedWord: 'ناموفق',
  stepQueued: 'در صف',
  close: 'بستن',
  moreTools: 'ابزار دیگر',
};

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ');

const KIND_ICON: Record<StepKind, typeof Circle> = {
  read: FileText, search: Search, edit: Pencil, run: SquareTerminal, think: Brain, web: Globe,
};

export function stepIcon(s: { icon?: ReactNode; kind?: StepKind }): ReactNode {
  if (s.icon) return s.icon;
  const K = s.kind ? KIND_ICON[s.kind] : Circle;
  return <K strokeWidth={1.75} aria-hidden="true" />;
}

const fa1 = (n: number) => n.toLocaleString('fa-IR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${faNum(Math.floor(s / 60))}:${faNum(s % 60).padStart(2, '۰')}`;
}

export function span(ms: number, L: typeof FA): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${faNum(s)} ${L.seconds}`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${faNum(m)} ${L.minutes} ${L.and} ${faNum(r)} ${L.seconds}` : `${faNum(m)} ${L.minutes}`;
}

export const tookText = (ms: number, L: typeof FA) => `${fa1(ms / 1000)} ${L.seconds}`;

export const usd = (n: number) =>
  `$${n.toLocaleString('fa-IR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}`;

export function useNow(live: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [live]);
  return now;
}

const SWAP_MS = 300;

type Layer = { k: string; node: ReactNode; out?: boolean };

export function Swap({ k, children, mode = 'fade', glide = false, className, block = false }: {
  k: string;
  children: ReactNode;
  mode?: 'roll' | 'fade';
  glide?: boolean;
  block?: boolean;
  className?: string;
}) {
  const [layers, setLayers] = useState<Layer[]>([{ k, node: children }]);
  const lastNode = useRef<{ k: string; node: ReactNode }>({ k, node: children });
  const box = useRef<HTMLSpanElement>(null);
  const prevW = useRef<number | null>(null);

  let ls = layers;
  if (!ls.some((l) => l.k === k && !l.out)) {
    ls = [
      ...ls.filter((l) => l.out),
      ...ls.filter((l) => !l.out).map((l) => ({ k: l.k, node: lastNode.current.node, out: true })),
      { k, node: children },
    ];
    setLayers(ls);
  }
  if (lastNode.current.k !== k || lastNode.current.node !== children) lastNode.current = { k, node: children };

  const leaving = ls.some((l) => l.out);
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(() => setLayers((cur) => cur.filter((l) => !l.out)), SWAP_MS + 40);
    return () => clearTimeout(id);
  }, [leaving, k]);

  const lastKey = useRef(k);
  useEffect(() => {
    const el = box.current;
    if (!el || !glide || typeof ResizeObserver === 'undefined') return;
    prevW.current = el.getBoundingClientRect().width;
    const ro = new ResizeObserver((e) => { prevW.current = e[0].borderBoxSize?.[0]?.inlineSize ?? el.getBoundingClientRect().width; });
    ro.observe(el);
    return () => ro.disconnect();
  }, [glide]);
  useLayoutEffect(() => {
    if (lastKey.current === k) return;
    lastKey.current = k;
    const el = box.current;
    if (!el || !glide || prevW.current == null) return;
    const w = el.getBoundingClientRect().width;
    if (Math.abs(prevW.current - w) > 0.5) {
      el.animate(
        [{ inlineSize: `${prevW.current}px` }, { inlineSize: `${w}px` }],
        { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    }
  }, [k]);

  const animated = ls.length > 1;
  return (
    <span ref={box} className={cx('mon-sw', block && 'mon-sw-block', className)} data-mode={mode} data-glide={glide || undefined}>
      {ls.map((l) => (
        <span
          key={l.k + (l.out ? ':out' : '')}
          className="mon-sw-l"
          data-phase={l.out ? 'out' : animated ? 'in' : undefined}
          aria-hidden={l.out || undefined}
        >
          {l.out ? l.node : children}
        </span>
      ))}
    </span>
  );
}

export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  const keep = useRef(children);
  if (open) keep.current = children;
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  const [settled, setSettled] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setSettled(false);
      let r2 = 0;
      const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setShown(true)); });
      return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
    }
    setShown(false);
    setSettled(false);
    const id = setTimeout(() => setMounted(false), 460);
    return () => clearTimeout(id);
  }, [open]);

  if (!open && !mounted) return null;
  return (
    <div
      className={cx('mon-co', className)}
      data-shown={shown || undefined}
      data-settled={settled || undefined}
      onTransitionEnd={(e) => { if (e.target === e.currentTarget && e.propertyName === 'grid-template-rows' && shown) setSettled(true); }}
    >
      <div>{keep.current}</div>
    </div>
  );
}

export function Tile({ size, children, className, style }: { size: number; children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <span className={cx('mon-tile', className)} style={{ '--mon-t': `${size}px`, ...style } as CSSProperties} aria-hidden="true">
      {children}
    </span>
  );
}

export type Seg = { id: string; ms: number; kind: 'done' | 'failed' | 'run' | 'wait' | 'hold' };
