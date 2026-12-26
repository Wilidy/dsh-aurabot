import { isValidElement, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';

export type ToastKind = 'default' | 'success' | 'error' | 'info' | 'loading';
export type ToastId = string | number;

export interface ToastAction {
  label: ReactNode;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}

export interface ToastOptions {
  id?: ToastId;
  description?: ReactNode;
  action?: ToastAction;
  duration?: number;
  icon?: ReactNode | false;
  toaster?: string;
  onDismiss?: (id: ToastId) => void;
}

type PromiseMsg<T> = ReactNode | { title: ReactNode; description?: ReactNode } | ((value: T) => ReactNode | { title: ReactNode; description?: ReactNode });

export interface ToastPromiseMessages<T> {
  loading: ReactNode;
  success?: PromiseMsg<T>;
  error?: PromiseMsg<unknown>;
}

export interface Rec {
  id: ToastId;
  kind: ToastKind;
  title: ReactNode;
  description?: ReactNode;
  action?: ToastAction;
  duration?: number;
  icon?: ReactNode | false;
  toaster?: string;
  onDismiss?: (id: ToastId) => void;
  epoch: number;
  seq: number;
  leaving: boolean;
}

const EXIT_MS = 340;

let recs: Rec[] = [];
let seqN = 0;
let autoId = 0;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());
export const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};
export const getSnapshot = () => recs;

function upsert(kind: ToastKind, title: ReactNode, opts: ToastOptions = {}): ToastId {
  const id = opts.id ?? `tsc-${++autoId}`;
  const live = recs.find((r) => r.id === id && !r.leaving);
  if (live) {
    recs = recs.map((r) => (r === live ? {
      ...r, kind, title,
      description: opts.description, action: opts.action, duration: opts.duration, icon: opts.icon,
      toaster: opts.toaster ?? r.toaster, onDismiss: opts.onDismiss ?? r.onDismiss,
      epoch: r.epoch + 1,
    } : r));
  } else {
    recs = [...recs.filter((r) => r.id !== id), {
      id, kind, title, description: opts.description, action: opts.action, duration: opts.duration,
      icon: opts.icon, toaster: opts.toaster, onDismiss: opts.onDismiss, epoch: 0, seq: ++seqN, leaving: false,
    }];
  }
  emit();
  return id;
}

export function dismiss(id?: ToastId) {
  const targets = recs.filter((r) => !r.leaving && (id === undefined || r.id === id));
  if (!targets.length) return;
  recs = recs.map((r) => (targets.includes(r) ? { ...r, leaving: true } : r));
  emit();
  targets.forEach((t) => {
    try { t.onDismiss?.(t.id); } catch {  }
    window.setTimeout(() => {
      const cur = recs.find((r) => r.id === t.id);
      if (!cur || !cur.leaving) return;
      recs = recs.filter((r) => r !== cur);
      emit();
    }, EXIT_MS);
  });
}

function norm<T>(m: PromiseMsg<T> | undefined, v: T, fallback: ReactNode): { title: ReactNode; description?: ReactNode } {
  const r = typeof m === 'function' ? (m as (x: T) => ReactNode | { title: ReactNode; description?: ReactNode })(v) : m;
  if (r === undefined || r === null || r === false) return { title: fallback };
  if (typeof r === 'object' && !isValidElement(r) && 'title' in (r as object)) {
    return r as { title: ReactNode; description?: ReactNode };
  }
  return { title: r as ReactNode };
}

function promise<T>(p: Promise<T> | (() => Promise<T>), msgs: ToastPromiseMessages<T>, opts: Omit<ToastOptions, 'description'> = {}): ToastId {
  const id = upsert('loading', msgs.loading, { ...opts });
  const run = typeof p === 'function' ? p() : p;
  run.then(
    (v) => {
      const m = norm(msgs.success, v, 'Done');
      upsert('success', m.title, { ...opts, id, description: m.description });
    },
    (e) => {
      const m = norm(msgs.error, e, e instanceof Error ? e.message : 'Error');
      upsert('error', m.title, { ...opts, id, description: m.description });
    },
  );
  return id;
}

const base = (title: ReactNode, opts?: ToastOptions) => upsert('default', title, opts);

export const toast = Object.assign(base, {
  success: (title: ReactNode, opts?: ToastOptions) => upsert('success', title, opts),
  error: (title: ReactNode, opts?: ToastOptions) => upsert('error', title, opts),
  info: (title: ReactNode, opts?: ToastOptions) => upsert('info', title, opts),
  loading: (title: ReactNode, opts?: ToastOptions) => upsert('loading', title, { duration: Infinity, ...opts }),
  promise,
  dismiss,
});
