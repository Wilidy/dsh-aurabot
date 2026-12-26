import * as React from 'react';
import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from "react";
import { Check, Minus, Pause, Play, Plus, RotateCw, Rows3, Wrench, X } from '../icons';
import { faNum } from "./digits";
import {
  type QueueJob, type AgentQueueProps, KIND, PRIORITY, STATUS, fmtDur, clamp, runMs, progressOf,
  prioRank, type Ghost, HOLD, KINDS_ICON,
} from './queue-jobs.ts';
import { useClock, useEased, layoutRect, useFlip, DepthChart } from './QueueDepth.tsx';

export function AgentQueue({
  jobs, workers, now: nowProp, rateLimits = [], paused, onPausedChange, onConcurrencyChange,
  minConcurrency = 1, maxConcurrency = 8, backpressure, window: win = 120000, totals,
  openId, defaultOpenId = null, onOpenChange, onPromote, onCancel,
  title = "صف", name, className,
}: AgentQueueProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const doneTile = useRef<HTMLDivElement>(null);
  const failTile = useRef<HTMLDivElement>(null);
  const [dir, setDir] = useState<"rtl" | "ltr">("rtl");
  useLayoutEffect(() => {
    if (rootRef.current) setDir(getComputedStyle(rootRef.current).direction === "ltr" ? "ltr" : "rtl");
  });
  const rtl = dir === "rtl";

  const [prevJobs, setPrevJobs] = useState(jobs);
  const [ghosts, setGhosts] = useState<Ghost[]>([]);
  const [flights, setFlights] = useState({ done: 0, failed: 0 });
  if (prevJobs !== jobs) {
    setPrevJobs(jobs);
    const nu = new Map(jobs.map((j) => [j.id, j]));
    const add: Ghost[] = [];
    for (const o of prevJobs) {
      if (o.status !== "running") continue;
      const n = nu.get(o.id);
      if (!n) continue;
      if (n.status === "done") add.push({ id: o.id, job: { ...o, status: "done", endedAt: n.endedAt }, outcome: "done", worker: o.worker });
      else if (n.status === "failed") add.push({ id: o.id, job: { ...o, status: "failed", error: n.error }, outcome: "failed", worker: o.worker });
      else if (n.status === "queued" && (n.attempt ?? 1) > (o.attempt ?? 1)) add.push({ id: o.id, job: { ...o, status: "failed" }, outcome: "retry", worker: o.worker });
    }
    if (add.length) setGhosts((g) => [...g.filter((x) => !add.some((a) => a.id === x.id)), ...add]);
  }

  const limits = rateLimits;
  const queuedAll = jobs.some((j) => j.status === "queued" || j.status === "running");
  const clockActive = queuedAll || ghosts.length > 0 || limits.some((l) => l.until > (nowProp ?? Date.now()));
  const now = useClock(nowProp, clockActive, rootRef);
  const rl = limits.find((l) => l.from <= now && now < l.until);
  const limited = !!rl;

  const timers = useRef(new Map<string, number>());
  useEffect(() => {
    for (const g of ghosts) {
      if (timers.current.has(g.id)) continue;
      const tid = window.setTimeout(() => {
        timers.current.delete(g.id);
        if (g.outcome !== "retry") launchFlyer(g);
        setGhosts((cur) => cur.filter((x) => x !== g));
      }, HOLD[g.outcome]);
      timers.current.set(g.id, tid);
    }
  }, [ghosts]);
  useEffect(() => () => { timers.current.forEach((t) => clearTimeout(t)); }, []);

  const launchFlyer = (g: Ghost) => {
    const root = rootRef.current;
    const src = root?.querySelector<HTMLElement>(`[data-flip="${CSS.escape(g.id)}"]`);
    const tile = g.outcome === "done" ? doneTile.current : failTile.current;
    if (!root || !src || !tile) return;
    const s = layoutRect(src, root);
    const t = layoutRect(tile, root);
    const fly = document.createElement("div");
    fly.className = `ui-agq__fly ui-agq__fly--${g.outcome}`;
    fly.style.cssText = `left:${s.l}px;top:${s.t}px;width:${s.w}px;height:${s.h}px`;
    root.appendChild(fly);
    const tx = t.l + t.w / 2 - (s.l + s.w / 2);
    const ty = t.t + 26 - (s.t + s.h / 2);
    const key = g.outcome === "done" ? "done" : "failed";
    setFlights((f) => ({ ...f, [key]: f[key] + 1 }));
    const a = fly.animate(
      [
        { transform: "translate(0,0) scale(1,1)", opacity: 0.95 },
        { transform: `translate(${tx * 0.7}px, ${ty * 0.7}px) scale(0.72, 0.8)`, opacity: 0.9, offset: 0.65 },
        { transform: `translate(${tx}px, ${ty}px) scale(0.2, 0.55)`, opacity: 0 },
      ],
      { duration: 360, easing: "cubic-bezier(0.5, 0, 0.75, 0.4)", fill: "forwards" },
    );
    a.onfinish = () => {
      fly.remove();
      setFlights((f) => ({ ...f, [key]: Math.max(0, f[key] - 1) }));
      tile.querySelector<HTMLElement>(".ui-agq__tile-ic")?.animate(
        [{ boxShadow: `0 0 0 0 color-mix(in srgb, var(--ui-agq-${key === "done" ? "ok" : "bad"}) 40%, transparent)` }, { boxShadow: `0 0 0 8px transparent` }],
        { duration: 520, easing: "ease-out" },
      );
    };
  };

  const seenAt = useRef(new Map<string, number>());
  const retryIds = new Set(ghosts.filter((g) => g.outcome === "retry").map((g) => g.id));
  const queued = useMemo(() => {
    const t = performance.now();
    const list = jobs.filter((j) => j.status === "queued" && !retryIds.has(j.id));
    for (const j of list) if (!seenAt.current.has(j.id)) seenAt.current.set(j.id, t);
    const eff = (j: QueueJob) => (t - (seenAt.current.get(j.id) ?? 0) > 520 ? prioRank(j.priority) : 1);
    return list.sort((a, b) => eff(a) - eff(b) || a.enqueuedAt - b.enqueuedAt);
  }, [jobs, ghosts, now]);

  const slots = useMemo(() => {
    const map = new Map<string, { job: QueueJob; ghost?: Ghost }>();
    const running = jobs.filter((j) => j.status === "running");
    for (const g of ghosts) if (g.worker) map.set(g.worker, { job: g.job, ghost: g });
    const loose: QueueJob[] = [];
    for (const j of running) {
      if (j.worker && workers.some((w) => w.id === j.worker) && !map.has(j.worker)) map.set(j.worker, { job: j });
      else if (!ghosts.some((g) => g.id === j.id)) loose.push(j);
    }
    for (const j of loose) {
      const free = workers.find((w) => !map.has(w.id));
      if (free) map.set(free.id, { job: j });
    }
    return map;
  }, [jobs, ghosts, workers]);

  const runningNow = [...slots.values()].filter((s) => !s.ghost).length;
  const doneJobs = jobs.filter((j) => j.status === "done");
  const failedJobs = jobs.filter((j) => j.status === "failed");
  const ghostDone = ghosts.filter((g) => g.outcome === "done").length;
  const ghostFail = ghosts.filter((g) => g.outcome === "failed").length;
  const doneShown = Math.max(0, (totals?.done ?? 0) + doneJobs.length - ghostDone - flights.done);
  const failShown = Math.max(0, (totals?.failed ?? 0) + failedJobs.length - ghostFail - flights.failed);

  const stats = useMemo(() => {
    const spanMin = Math.min(60000, win);
    const doneRecent = doneJobs.filter((j) => (j.endedAt ?? 0) >= now - spanMin).length;
    const waits: number[] = [];
    for (const j of jobs) {
      if (j.startedAt != null && j.startedAt >= now - win) waits.push(j.startedAt - j.enqueuedAt);
      else if (j.status === "queued") waits.push(now - j.enqueuedAt);
    }
    waits.sort((a, b) => a - b);
    const p95 = waits.length ? waits[Math.min(waits.length - 1, Math.floor(waits.length * 0.95))] : 0;
    return { throughput: (doneRecent * 60000) / spanMin, p95 };
  }, [jobs, doneJobs, now, win]);

  const waitingN = queued.length;
  const hot = backpressure != null && waitingN > backpressure;
  const eWait = useEased(waitingN, 380);
  const eRun = useEased(runningNow, 380);
  const eTp = useEased(stats.throughput, 600);
  const eP95 = useEased(stats.p95 / 1000, 600);
  const eDone = useEased(doneShown, 300);
  const eFail = useEased(failShown, 300);

  const [openLocal, setOpenLocal] = useState<string | null>(defaultOpenId);
  const pinned = openId !== undefined ? openId : openLocal;
  const [hoverId, setHoverId] = useState<string | null>(null);
  const hoverT = useRef(0);
  const byId = useMemo(() => {
    const m = new Map<string, QueueJob>();
    for (const j of jobs) m.set(j.id, j);
    for (const g of ghosts) m.set(g.id, g.job);
    return m;
  }, [jobs, ghosts]);
  const setPinned = useCallback((id: string | null) => {
    if (openId === undefined) setOpenLocal(id);
    onOpenChange?.(id, id ? byId.get(id) : undefined);
  }, [openId, onOpenChange, byId]);
  const cardId = pinned ?? hoverId;
  const cardJob = cardId ? byId.get(cardId) : undefined;

  const hover = (id: string | null, e?: { pointerType?: string }) => {
    if (e?.pointerType && e.pointerType !== "mouse") return;
    window.clearTimeout(hoverT.current);
    if (id) setHoverId(id);
    else hoverT.current = window.setTimeout(() => setHoverId(null), 140);
  };

  useLayoutEffect(() => {
    const root = rootRef.current, pop = popRef.current;
    if (!root || !pop || !cardId) return;
    const anchor = root.querySelector<HTMLElement>(`[data-flip="${CSS.escape(cardId)}"]`);
    if (!anchor) return;
    const r = layoutRect(anchor, root);
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    const rw = root.clientWidth, rh = root.clientHeight;
    let left = rtl ? r.l + r.w - pw : r.l;
    left = clamp(left, 8, Math.max(8, rw - pw - 8));
    let top = r.t + r.h + 6;
    if (top + ph > rh - 8) top = Math.max(8, r.t - ph - 6);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  });

  const navIds = useMemo(() => {
    const ids: string[] = [];
    for (const w of workers) { const s = slots.get(w.id); if (s) ids.push(s.job.id); }
    for (const j of queued) ids.push(j.id);
    return ids;
  }, [workers, slots, queued]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const activeId = focusId && navIds.includes(focusId) ? focusId : navIds[0];
  const focusJob = (id: string) => {
    setFocusId(id);
    rootRef.current?.querySelector<HTMLElement>(`[data-flip="${CSS.escape(id)}"]`)?.focus();
  };
  const onKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-flip]");
    if (!t) return;
    const i = navIds.indexOf(t.dataset.flip!);
    if (i < 0) return;
    const next = rtl ? "ArrowLeft" : "ArrowRight", back = rtl ? "ArrowRight" : "ArrowLeft";
    let to = -1;
    if (e.key === "ArrowDown" || e.key === next) to = Math.min(navIds.length - 1, i + 1);
    else if (e.key === "ArrowUp" || e.key === back) to = Math.max(0, i - 1);
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = navIds.length - 1;
    else if (e.key === "Escape" && pinned) {
      e.preventDefault();
      const id = pinned;
      setPinned(null);
      focusJob(id);
      return;
    }
    if (to >= 0) { e.preventDefault(); focusJob(navIds[to]); }
  };

  const [say, setSay] = useState("");
  const was = useRef({ rl: false, fail: new Set<string>(), attempt: new Map<string, number>(), hot: false });
  useEffect(() => {
    const w = was.current;
    const msgs: string[] = [];
    if (limited && !w.rl) msgs.push(`محدودیت نرخ آغاز شد${rl?.label ? ` (${rl.label})` : ""}؛ کارگرها مکث کردند`);
    if (!limited && w.rl) msgs.push("محدودیت نرخ تمام شد؛ کارگرها ادامه دادند");
    for (const j of jobs) {
      if (j.status === "failed" && !w.fail.has(j.id)) msgs.push(`«${j.name}» ناموفق بود`);
      const a = j.attempt ?? 1;
      if (j.status === "queued" && a > (w.attempt.get(j.id) ?? 1)) msgs.push(`«${j.name}» دوباره در صف رفت، تلاش ${faNum(a)}`);
      w.attempt.set(j.id, Math.max(a, w.attempt.get(j.id) ?? 1));
    }
    if (hot && !w.hot) msgs.push(`صف از خط فشار گذشت: ${faNum(waitingN)} کار در انتظار`);
    w.rl = limited; w.hot = hot; w.fail = new Set(failedJobs.map((j) => j.id));
    if (msgs.length) setSay(msgs.join("؛ "));
  }, [limited, hot, jobs]);

  useFlip(rootRef, rtl);

  const kindIcon = (j: QueueJob) => j.icon ?? (() => { const I = KINDS_ICON[j.kind]; return <I size={12} strokeWidth={1.9} aria-hidden="true" />; })();
  const waitLabel = (j: QueueJob) => fmtDur(now - j.enqueuedAt);
  const labelFor = (j: QueueJob, place?: string) => {
    const parts = [j.name, KIND[j.kind].label];
    if (j.status === "queued") parts.push(`${faNum(Math.floor((now - j.enqueuedAt) / 1000))} ثانیه منتظر`, place ?? "");
    else if (j.status === "running") parts.push(limited ? "مکث به‌خاطر محدودیت نرخ" : `${faNum(Math.floor(runMs(j, now, limits) / 1000))} ثانیه در حال اجرا`);
    else parts.push(STATUS[j.status]);
    if (j.priority && j.priority !== "normal") parts.push(`اولویت ${PRIORITY[j.priority]}`);
    if ((j.attempt ?? 1) > 1) parts.push(`تلاش ${faNum(j.attempt!)}`);
    return parts.filter(Boolean).join("، ");
  };
  const common = (j: QueueJob, place?: string) => ({
    type: "button" as const,
    "data-flip": j.id,
    "data-kind": j.kind,
    tabIndex: activeId === j.id ? 0 : -1,
    "aria-label": labelFor(j, place),
    "aria-expanded": cardId === j.id ? true : undefined,
    onClick: () => { setFocusId(j.id); setPinned(pinned === j.id ? null : j.id); },
    onFocus: () => { setFocusId(j.id); hover(j.id); },
    onBlur: () => hover(null),
    onPointerEnter: (e: ReactPointerEvent) => hover(j.id, e),
    onPointerLeave: (e: ReactPointerEvent) => hover(null, e),
  });

  const card = (j: QueueJob, state: "wait" | "run" | "paused" | "done" | "fail", place?: string) => {
    const p = state === "wait" ? 0 : progressOf(j, now, limits);
    const att = j.attempt ?? 1;
    let right: ReactNode;
    if (state === "wait") right = waitLabel(j);
    else if (state === "run") right = fmtDur(runMs(j, now, limits));
    else if (state === "paused") right = "مکث";
    else if (state === "done") right = "تمام";
    else right = "ناموفق";
    return (
      <button
        key={j.id}
        {...common(j, place)}
        className="ui-agq__job"
        data-state={state}
        data-enter={state === "wait" ? "1" : undefined}
        data-flip-t={state === "wait" ? "q" : "s"}
        style={{ "--p": p } as CSSProperties}
      >
        {state !== "wait" ? <span className="ui-agq__fill" aria-hidden="true" /> : null}
        <span className="ui-agq__job-ic" aria-hidden="true">{state === "done" ? <Check size={12} strokeWidth={2.2} /> : kindIcon(j)}</span>
        <span className="ui-agq__job-name">{j.name}</span>
        {att > 1 && state === "wait" ? <span className="ui-agq__retry" title={`تلاش ${faNum(att)}`}><RotateCw size={10} strokeWidth={2.2} aria-hidden="true" />{faNum(att)}</span> : null}
        {j.priority === "high" && state === "wait" ? <span className="ui-agq__hi" aria-hidden="true" /> : null}
        <span className="ui-agq__job-time">{right}</span>
      </button>
    );
  };

  const cards = queued.slice(0, 3);
  const chips = queued.slice(3);
  const MAXCHIPS = 36;

  const rlSecs = rl ? Math.max(0, Math.ceil((rl.until - now) / 1000)) : 0;
  const pill = limited
    ? { cls: "warn", text: `${rl?.label ?? "محدودیت نرخ"} · ${faNum(rlSecs)} ث` }
    : paused
      ? { cls: "idle", text: "متوقف" }
      : { cls: "live", text: "زنده" };

  const pos = cardJob && cardJob.status === "queued" ? queued.findIndex((j) => j.id === cardJob.id) + 1 : 0;
  const maxA = cardJob?.maxAttempts;
  const nWorkers = workers.length;
  const runTime = cardJob ? fmtDur(runMs(cardJob, now, limits)) : "";
  const waitedFor = cardJob
    ? fmtDur((cardJob.startedAt ?? (cardJob.status === "queued" ? now : cardJob.endedAt ?? now)) - cardJob.enqueuedAt)
    : "";

  return (
    <div
      ref={rootRef}
      className={`ui-agq${className ? ` ${className}` : ""}`}
      data-dir={dir}
      data-limited={limited || undefined}
      data-paused={paused || undefined}
      onKeyDown={onKey}
    >
      <header className="ui-agq__head">
        <Rows3 size={16} strokeWidth={1.9} className="ui-agq__logo" aria-hidden="true" />
        <h3 className="ui-agq__title">{title}</h3>
        {name ? <span className="ui-agq__name">{name}</span> : null}
        <span className={`ui-agq__pill ui-agq__pill--${pill.cls}`}><i aria-hidden="true" />{pill.text}</span>
        <div className="ui-agq__ctl">
          {onPausedChange ? (
            <button type="button" className="ui-agq__btn" aria-pressed={!!paused} onClick={() => onPausedChange(!paused)} data-on={paused || undefined}>
              {paused ? <Play size={14} strokeWidth={1.9} aria-hidden="true" /> : <Pause size={14} strokeWidth={1.9} aria-hidden="true" />}
              {paused ? "ادامه" : "مکث"}
            </button>
          ) : null}
          {onConcurrencyChange ? (
            <div className="ui-agq__step" role="group" aria-label="تعداد کارگرها">
              <button type="button" aria-label="کم کردن یک کارگر" disabled={nWorkers <= minConcurrency} onClick={() => onConcurrencyChange(nWorkers - 1)}>
                <Minus size={14} strokeWidth={1.9} aria-hidden="true" />
              </button>
              <output aria-live="polite" aria-label={`${faNum(nWorkers)} کارگر`}>{faNum(nWorkers)}</output>
              <button type="button" aria-label="اضافه کردن یک کارگر" disabled={nWorkers >= maxConcurrency} onClick={() => onConcurrencyChange(nWorkers + 1)}>
                <Plus size={14} strokeWidth={1.9} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      </header>

      <dl className="ui-agq__stats">
        <div className={hot ? "is-hot" : undefined}><dt>در انتظار</dt><dd>{faNum(Math.round(eWait))}</dd></div>
        <div><dt>در حال اجرا</dt><dd>{faNum(Math.round(eRun))}<small>/{faNum(nWorkers)}</small></dd></div>
        <div><dt>توان عملیاتی</dt><dd>{faNum(Math.round(eTp))}<small>/دقیقه</small></dd></div>
        <div><dt>انتظار P95</dt><dd>{faNum(Math.round(eP95))}<small> ث</small></dd></div>
      </dl>

      <div className="ui-agq__flow">
        <section className="ui-agq__col ui-agq__col--queue" aria-label="صف انتظار">
          <h4 className="ui-agq__h">صف <b>{faNum(waitingN)}</b></h4>
          <div className="ui-agq__qbody">
            {waitingN === 0 ? <p className="ui-agq__empty">چیزی در انتظار نیست</p> : null}
            <div className="ui-agq__cards">
              {cards.map((j, i) => card(j, "wait", `جایگاه ${faNum(i + 1)} از ${faNum(waitingN)}`))}
            </div>
            {chips.length > 0 ? (
              <div className="ui-agq__chips">
                {chips.slice(0, MAXCHIPS).map((j, i) => (
                  <button key={j.id} {...common(j, `جایگاه ${faNum(i + 4)} از ${faNum(waitingN)}`)} className="ui-agq__chip" data-enter="1" data-flip-t="c" />
                ))}
                {chips.length > MAXCHIPS ? <span className="ui-agq__more">+{faNum(chips.length - MAXCHIPS)}</span> : null}
              </div>
            ) : null}
          </div>
        </section>

        <section className="ui-agq__col ui-agq__col--workers" aria-label="کارگرها">
          <h4 className="ui-agq__h">کارگرها <b>{faNum(runningNow)}/{faNum(nWorkers)}</b></h4>
          <div className="ui-agq__rows">
            {workers.map((w) => {
              const s = slots.get(w.id);
              const st = s?.ghost ? (s.ghost.outcome === "done" ? "done" : "fail") : s ? (limited ? "paused" : "run") : null;
              return (
                <div key={w.id} className="ui-agq__row">
                  <span className="ui-agq__mark" aria-hidden="true">{w.icon ?? <Wrench size={14} strokeWidth={1.8} />}</span>
                  <span className="ui-agq__wname" title={w.detail ? `${w.name} · ${w.detail}` : w.name}>{w.name}</span>
                  <div className="ui-agq__slot" data-idle={s ? undefined : ""}>
                    {s && st ? card(s.job, st) : <span className="ui-agq__idle">{paused ? "مکث" : "بیکار"}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <div className="ui-agq__tiles">
          <div className="ui-agq__tile ui-agq__tile--oa-ok" ref={doneTile}>
            <span className="ui-agq__tile-ic"><Check size={13} strokeWidth={2.2} aria-hidden="true" /></span>
            <span className="ui-agq__tile-l">انجام‌شده</span>
            <span className="ui-agq__tile-n" aria-label={`${faNum(doneShown)} انجام‌شده`}>{faNum(Math.round(eDone))}</span>
          </div>
          <div className="ui-agq__tile ui-agq__tile--oa-bad" ref={failTile}>
            <span className="ui-agq__tile-ic"><X size={13} strokeWidth={2.2} aria-hidden="true" /></span>
            <span className="ui-agq__tile-l">ناموفق</span>
            <span className="ui-agq__tile-n" aria-label={`${faNum(failShown)} ناموفق`}>{faNum(Math.round(eFail))}</span>
          </div>
        </div>
      </div>

      <section className="ui-agq__depth" aria-label="عمق صف">
        <h4 className="ui-agq__h">عمق صف</h4>
        <DepthChart jobs={jobs} now={now} win={win} backpressure={backpressure} limits={limits} />
      </section>

      {cardJob ? (
        <div
          ref={popRef}
          className="ui-agq__pop"
          role={pinned ? "dialog" : "tooltip"}
          aria-label={pinned ? cardJob.name : undefined}
          onPointerEnter={(e) => hover(cardJob.id, e)}
          onPointerLeave={(e) => hover(null, e)}
          data-kind={cardJob.kind}
        >
          <div className="ui-agq__pop-top">
            <span className="ui-agq__pop-ic" aria-hidden="true">{kindIcon(cardJob)}</span>
            <div className="ui-agq__pop-t">
              <strong>{cardJob.name}</strong>
              <span>{KIND[cardJob.kind].label}{cardJob.detail ? ` · ${cardJob.detail}` : ""}</span>
            </div>
            <span className={`ui-agq__badge ui-agq__badge--${cardJob.status}`}>{STATUS[cardJob.status]}</span>
            {pinned ? (
              <button type="button" className="ui-agq__x" aria-label="بستن کارت" onClick={() => { const id = pinned; setPinned(null); focusJob(id); }}>
                <X size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <dl className="ui-agq__facts">
            <div><dt>انتظار</dt><dd>{waitedFor}</dd></div>
            {cardJob.status === "queued"
              ? <div><dt>جایگاه</dt><dd>{faNum(pos)} از {faNum(waitingN)}</dd></div>
              : <div><dt>اجرا</dt><dd>{cardJob.startedAt != null ? runTime : "—"}</dd></div>}
            <div><dt>اولویت</dt><dd>{PRIORITY[cardJob.priority ?? "normal"]}</dd></div>
            <div><dt>تلاش</dt><dd>{faNum(cardJob.attempt ?? 1)}{maxA ? ` از ${faNum(maxA)}` : ""}</dd></div>
          </dl>
          {cardJob.error ? <p className="ui-agq__err">{cardJob.error}</p> : null}
          {pinned && (cardJob.status === "queued" || cardJob.status === "running") && (onPromote || onCancel) ? (
            <div className="ui-agq__acts">
              {onPromote && cardJob.status === "queued" ? (
                <button type="button" className="ui-agq__btn" onClick={() => { onPromote(cardJob); setPinned(null); }}>بردن به ابتدا</button>
              ) : null}
              {onCancel ? (
                <button type="button" className="ui-agq__btn ui-agq__btn--oa-bad" onClick={() => { onCancel(cardJob); setPinned(null); }}>
                  <X size={13} aria-hidden="true" />لغو
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="ui-agq__sr" role="status" aria-live="polite">{say}</div>
    </div>
  );
}

export default AgentQueue;

export {
  type QueueKind, type QueueStatus, type QueuePriority, type QueueJob, type QueueWorker,
  type QueueRateLimit, type QueueItem, type AgentQueueProps,
} from './queue-jobs.ts';
