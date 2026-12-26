import * as React from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { faNum } from "./digits";
import { type QueueJob, type QueueRateLimit, clamp } from './queue-jobs.ts';

function useVisible(ref: RefObject<HTMLElement | null>): boolean {
  const [v, setV] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setV(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return v;
}

export function useClock(nowProp: number | undefined, active: boolean, ref: RefObject<HTMLElement | null>): number {
  const [t, setT] = useState(() => nowProp ?? Date.now());
  const visible = useVisible(ref);
  useEffect(() => {
    if (nowProp != null || !active || !visible) return;
    let raf = 0, last = 0;
    const loop = (ts: number) => {
      if (ts - last >= 60) { last = ts; setT(Date.now()); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [nowProp, active, visible]);
  return nowProp ?? t;
}

export function useEased(target: number, ms = 480): number {
  const [v, setV] = useState(target);
  const cur = useRef(target);
  useEffect(() => {
    const from = cur.current;
    if (from === target) return;
    const t0 = performance.now();
    let raf = 0;
    const step = (ts: number) => {
      const k = clamp((ts - t0) / ms, 0, 1);
      const e = 1 - Math.pow(1 - k, 3);
      cur.current = from + (target - from) * e;
      setV(cur.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

type Rect = { l: number; t: number; w: number; h: number };
export function layoutRect(el: HTMLElement, root: HTMLElement): Rect {
  let l = 0, t = 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== root) {
    l += cur.offsetLeft; t += cur.offsetTop;
    const p = cur.offsetParent as HTMLElement | null;
    cur = p;
  }
  return { l, t, w: el.offsetWidth, h: el.offsetHeight };
}

type FlipRec = { a: number; t: number; w: number; type: string; at: number };

export function useFlip(rootRef: RefObject<HTMLDivElement | null>, rtl: boolean) {
  const prev = useRef(new Map<string, FlipRec>());
  const first = useRef(true);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const nowT = performance.now();
    const rr = root.getBoundingClientRect();
    root.querySelectorAll<HTMLElement>("[data-flip]").forEach((el) => {
      const id = el.dataset.flip!;
      const type = el.dataset.flipT || "";
      const r = layoutRect(el, root);
      const p = prev.current.get(id);
      const running = el.getAnimations().length > 0;
      const a = rtl ? r.l + r.w : r.l;
      const w = running && p ? p.w : r.w;
      if (!first.current) {
        if (p && nowT - p.at < 2500 && (p.type !== type || Math.abs(p.a - a) > 0.5 || Math.abs(p.t - r.t) > 0.5 || (!running && Math.abs(p.w - r.w) > 0.5))) {
          let fromA = p.a, fromT = p.t, fromW = p.w;
          if (running) {
            const bb = el.getBoundingClientRect();
            fromT = bb.top - rr.top; fromW = bb.width;
            fromA = rtl ? bb.right - rr.left : bb.left - rr.left;
          }
          el.getAnimations().forEach((x) => x.cancel());
          const toW = el.offsetWidth;
          const dx = fromA - a;
          const dy = fromT - r.t;
          const cross = p.type !== type;
          const fromChip = p.type === "c";
          const wide = !fromChip && Math.abs(fromW - toW) > 1;
          el.animate(
            [
              { transform: `translate(${dx}px, ${dy}px)`, ...(wide ? { width: `${fromW}px` } : {}), ...(fromChip ? { opacity: 0 } : {}) },
              { transform: "translate(0, 0)", ...(wide ? { width: `${toW}px` } : {}), opacity: 1 },
            ],
            { duration: fromChip ? 380 : cross ? 460 : 340, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        } else if (!p && el.dataset.enter && !running) {
          el.animate(
            [{ opacity: 0, transform: "translateY(-12px) scale(0.94)" }, { opacity: 1, transform: "none" }],
            { duration: 380, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        }
      }
      prev.current.set(id, { a, t: r.t, w, type, at: nowT });
    });
    first.current = false;
  });
}

const NICE = [4, 8, 12, 16, 20, 24, 30, 40, 50, 60, 80, 100, 150, 200, 300, 500, 1000];
const niceMax = (v: number) => NICE.find((n) => n >= v * 1.05) ?? Math.ceil(v * 1.05);

type Series = { pts: number[]; peak: number; avg: number };
function buildSeries(jobs: QueueJob[], now: number, win: number, n: number): Series {
  const from = now - win;
  const ev: [number, number][] = [];
  for (const j of jobs) {
    const leave = j.startedAt ?? (j.status === "done" || j.status === "failed" ? j.endedAt : undefined) ?? Infinity;
    if (leave <= from) continue;
    ev.push([j.enqueuedAt, 1]);
    if (leave !== Infinity) ev.push([leave, -1]);
  }
  ev.sort((a, b) => a[0] - b[0]);
  let d = 0, k = 0;
  const pts: number[] = [];
  let peak = 0, sum = 0;
  for (let i = 0; i <= n; i++) {
    const ts = from + (win * i) / n;
    while (k < ev.length && ev[k][0] <= ts) d += ev[k++][1];
    const v = Math.max(0, d);
    pts.push(v); peak = Math.max(peak, v); sum += v;
  }
  return { pts, peak, avg: sum / pts.length };
}

export function DepthChart({ jobs, now, win, backpressure, limits }: {
  jobs: QueueJob[]; now: number; win: number; backpressure?: number; limits: QueueRateLimit[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setW(el.clientWidth || 600);
    const ro = new ResizeObserver(() => setW(el.clientWidth || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 112;
  const series = useMemo(() => buildSeries(jobs, now, win, clamp(Math.round(w / 4), 40, 240)), [jobs, now, win, w]);
  const target = niceMax(Math.max(series.peak, backpressure ?? 0, 4));
  const scale = useRef(target);
  scale.current = scale.current + (target - scale.current) * 0.22;
  if (Math.abs(scale.current - target) < 0.02) scale.current = target;
  const S = scale.current;
  const y = (v: number) => H - (clamp(v, 0, S) / S) * H;
  const n = series.pts.length - 1;
  const xs = (i: number) => (i / n) * w;
  const line = series.pts.map((v, i) => `${i ? "L" : "M"}${xs(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  const area = `${line}L${w} ${H}L0 ${H}Z`;
  const from = now - win;
  const bands = limits
    .map((l) => ({ a: clamp(((l.from - from) / win) * w, 0, w), b: clamp(((l.until - from) / win) * w, 0, w) }))
    .filter((b) => b.b - b.a > 0.5);
  const last = series.pts[n];
  const summary = `نمودار عمق صف: اکنون ${faNum(last)} کار در انتظار است، اوج ${faNum(series.peak)}، میانگین ${faNum(Math.round(series.avg * 10) / 10)}${bands.length ? `، ${faNum(bands.length)} بازه‌ی محدودیت نرخ` : ""}.`;
  return (
    <div className="ui-agq__chart">
      <div className="ui-agq__axis" aria-hidden="true">
        <span style={{ insetBlockStart: 0 }}>{faNum(target)}</span>
        <span style={{ insetBlockStart: "50%" }}>{faNum(target / 2)}</span>
        <span style={{ insetBlockStart: "100%" }}>{faNum(0)}</span>
      </div>
      <div className="ui-agq__plot" ref={box}>
        <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label={summary} overflow="visible">
          <line x1="0" x2={w} y1="0.5" y2="0.5" className="ui-agq__grid" />
          <line x1="0" x2={w} y1={H - 0.5} y2={H - 0.5} className="ui-agq__grid" />
          {backpressure != null ? <line x1="0" x2={w} y1={y(backpressure)} y2={y(backpressure)} className="ui-agq__bp" /> : null}
          <path d={area} className="ui-agq__area" />
          {bands.map((b, i) => <rect key={i} x={b.a} y="0" width={b.b - b.a} height={H} className="ui-agq__band" />)}
          <path d={line} className="ui-agq__line" fill="none" />
          <circle cx={w} cy={y(last)} r="8" className="ui-agq__halo" />
          <circle cx={w} cy={y(last)} r="3.5" className="ui-agq__dot" />
        </svg>
        <div className="ui-agq__xs" aria-hidden="true">
          <span>{faNum(Math.round(win / 1000))} ث پیش</span>
          <span>اکنون</span>
        </div>
      </div>
    </div>
  );
}
