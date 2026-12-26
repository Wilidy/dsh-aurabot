import * as React from 'react';
import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode,
} from 'react';
import {
  ArrowUpLeft, Check, ChevronsDownUp, CornerDownLeft, Pause, Play, RotateCcw, TriangleAlert, X,
} from '../icons';
import { faNum } from './digits';
import {
  type AgentRunStep, type AgentMonitorProps, FA, cx, stepIcon, clock, span, tookText, usd, useNow, Swap,
  Collapse, Tile, type Seg,
} from './MonitorDisplay.tsx';
import { useMonitorDetails } from './use-monitor-details.ts';

export function AgentMonitor({
  state = 'idle',
  agent = { name: 'Agent' },
  steps = [],
  current,
  since,
  until,
  pausedFor = 0,
  cost,
  ask,
  outcome,
  error,
  onAllow, onDecline, onPause, onResume, onCancel, onRetry, onOpenLog,
  defaultFolded = false,
  clock: showClock = true,
  defaultOpenId,
  labels,
  className,
}: AgentMonitorProps) {
  const L = useMemo(() => ({ ...FA, ...labels }), [labels]);
  const uid = useId();

  const stripRef = useRef<HTMLDivElement>(null);
  const foldBtn = useRef<HTMLButtonElement>(null);
  const barBtn = useRef<HTMLButtonElement>(null);
  const focusAfterFold = useRef<'fold' | 'bar' | null>(null);

  const [folded, setFolded] = useState(defaultFolded);
  const [armed, setArmed] = useState(false);

  useEffect(() => { setArmed(true); }, []);

  const live = state === 'running' || state === 'waiting';
  const now = useNow(live);
  const lastLive = useRef(now);
  if (live) lastLive.current = now;
  const t = live ? now : (until ?? lastLive.current);
  const elapsed = Math.max(0, t - (since ?? t) - pausedFor);

  const running = steps.find((s) => s.state === 'running');
  const settledSteps = steps.filter((s) => s.state === 'done' || s.state === 'failed');
  const rows = useMemo(() => [...settledSteps].reverse(), [settledSteps.map((s) => s.id + s.state + (s.took ?? '')).join('|')]);
  const total = steps.length;
  const doneCount = settledSteps.length;
  const currentLabel = current?.label ?? running?.label ?? '';
  const currentIcon = current ? stepIcon(current) : running ? stepIcon(running) : null;
  const runSince = useRef<number>(t);
  if (running?.since != null) runSince.current = running.since;
  else if (!running) runSince.current = t;

  const segs = useMemo<Seg[]>(() => {
    const out: Seg[] = settledSteps.map((s) => ({ id: s.id, ms: Math.max(120, s.took ?? 1000), kind: s.state === 'failed' ? 'failed' : 'done' }));
    if (running) {
      if (state === 'waiting') out.push({ id: running.id, ms: 0, kind: 'wait' });
      else if (state === 'paused') out.push({ id: running.id, ms: Math.max(120, t - runSince.current), kind: 'hold' });
      else out.push({ id: running.id, ms: 0, kind: 'run' });
    }
    return out;
  }, [settledSteps.map((s) => s.id + s.state + (s.took ?? '')).join('|'), running?.id, state, state === 'paused' ? t : 0]);

  useEffect(() => {
    if (state !== 'running' || folded) return;
    let raf = 0;
    const tick = () => {
      const seg = stripRef.current?.querySelector<HTMLElement>('[data-run]');
      if (seg) seg.style.flexGrow = String(Math.max(120, Date.now() - runSince.current));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state, folded, running?.id]);

  const {
    root, listRef, infoRef, closeBtn, hover, setHover, info, setInfo, more, measureList,
    rowEl, closeInfo, toggleInfo, onSegEnter,
  } = useMonitorDetails(steps, defaultOpenId, folded, rows.length);

  const sizeRef = useRef<{ w: number; h: number } | null>(null);
  const foldedPrev = useRef(folded);
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((e) => {
      const b = e[0].borderBoxSize?.[0];
      if (b && !el.classList.contains('mon-morph')) sizeRef.current = { w: b.inlineSize, h: b.blockSize };
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [folded]);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const prev = sizeRef.current;
    if (foldedPrev.current !== folded) {
      foldedPrev.current = folded;
      if (prev) {
        const r = el.getBoundingClientRect();
        el.classList.add('mon-morph');
        const a = el.animate(
          [{ inlineSize: `${prev.w}px`, blockSize: `${prev.h}px` }, { inlineSize: `${r.width}px`, blockSize: `${r.height}px` }],
          { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        );
        const done = () => { el.classList.remove('mon-morph'); sizeRef.current = { w: r.width, h: r.height }; };
        a.onfinish = done;
        a.oncancel = done;
      }
    }
  }, [folded]);
  useEffect(() => {
    if (focusAfterFold.current === 'fold') foldBtn.current?.focus();
    if (focusAfterFold.current === 'bar') barBtn.current?.focus();
    focusAfterFold.current = null;
  }, [folded]);

  const setFold = (v: boolean) => {
    setInfo(null);
    setHover(null);
    focusAfterFold.current = v ? 'bar' : 'fold';
    setFolded(v);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape') {
      if (info) { e.preventDefault(); closeInfo(true); return; }
      if (state === 'waiting' && onDecline && !folded) { e.preventDefault(); onDecline(); }
    } else if (e.key === 'Enter' && state === 'waiting' && onAllow && !folded) {
      const tg = e.target as HTMLElement;
      if (!tg.closest('button, a, input, textarea, [role="button"]')) { e.preventDefault(); onAllow(); }
    }
  };

  const stateText = L[state];
  const hot = hover ?? info?.id ?? null;
  const busy = state === 'running';
  const headName = agent.name;
  const a11yName = `${headName}، ${stateText}${currentLabel && (state === 'running' || state === 'waiting' || state === 'paused') ? `، ${currentLabel}` : ''}`;

  const timelineLabel = `${L.timeline}: ${segs.map((s) => {
    const st = steps.find((x) => x.id === s.id);
    return `${st?.label ?? ''}${st?.took != null ? ` ${tookText(st.took, L)}` : ''}`;
  }).join('، ')}`;

  const totalMs = useMemo(
    () => settledSteps.reduce((a, s) => a + (s.took ?? 0), 0) + (running ? Math.max(0, t - runSince.current) : 0),
    [settledSteps.map((s) => s.took ?? 0).join('|'), running?.id, state === 'running' ? 0 : t],
  );

  const tools = useMemo(() => {
    const order: string[] = [];
    const map = new Map<string, { key: string; icon: ReactNode; last: AgentRunStep }>();
    for (const s of steps) {
      if (s.state === 'queued') continue;
      const key = s.tool ?? s.kind ?? s.id;
      if (!map.has(key)) order.push(key);
      map.set(key, { key, icon: stepIcon(s), last: s });
    }
    return order.map((k) => map.get(k)!);
  }, [steps]);
  const activeTool = running ? (running.tool ?? running.kind ?? running.id) : null;
  const shownTools = tools.slice(-4);
  const hiddenTools = tools.length - shownTools.length;

  if (folded) {
    const tag: { k: string; node: ReactNode } = (() => {
      switch (state) {
        case 'waiting': return { k: 'waiting', node: <span className="mon-tag" data-tone="warn"><TriangleAlert size={14} strokeWidth={1.75} aria-hidden="true" />{L.waiting}</span> };
        case 'finished': return { k: 'finished', node: <span className="mon-tag" data-tone="ok" aria-label={L.finished}><Check size={14} strokeWidth={2} aria-hidden="true" /></span> };
        case 'failed': return { k: 'failed', node: <span className="mon-tag" data-tone="bad"><X size={14} strokeWidth={2} aria-hidden="true" />{L.failed}</span> };
        case 'cancelled': return { k: 'cancelled', node: <span className="mon-tag" data-tone="mute">{L.cancelled}</span> };
        case 'idle': return { k: 'idle', node: <span className="mon-tag" data-tone="mute">{L.idle}</span> };
        default: if (!showClock) return { k: 'state', node: <span className="mon-tag" data-tone="mute">{stateText}</span> };
          return { k: 'clock', node: busy ? <span className="mon-shm mon-clock" dir="ltr">{clock(elapsed)}</span> : <span className="mon-clock" dir="ltr" data-still>{clock(elapsed)}</span> };
      }
    })();
    return (
      <div ref={root} className={cx('mon', className)} data-folded="" data-state={state} role="region" aria-label={a11yName}>
        <button
          ref={barBtn}
          type="button"
          className="mon-bar"
          aria-label={`${a11yName}، ${L.unfold}`}
          onClick={() => setFold(false)}
        >
          <Tile size={27} className="mon-avatar">{agent.mark ?? <span className="mon-letter">{headName.slice(0, 1)}</span>}</Tile>
          <span className="mon-name mon-name-bar">{headName}</span>
          {tools.length ? (
            <span className="mon-stack" aria-hidden="true">
              {hiddenTools > 0 ? <span className="mon-more">+{faNum(hiddenTools)}</span> : null}
              {shownTools.map((tl, i) => {
                const isLive = activeTool === tl.key;
                const last = tl.last;
                return (
                  <span key={tl.key} className="mon-stack-i" data-live={isLive || undefined} data-warn={(isLive && state === 'waiting') || undefined} style={{ zIndex: i + 1 }}>
                    <Tile size={23}>{tl.icon}</Tile>
                    <span className="mon-pop" role="presentation">
                      {last.label}{last.took != null ? ` · ${tookText(last.took, L)}` : ''}
                    </span>
                  </span>
                );
              })}
            </span>
          ) : null}
          <Swap k={tag.k} glide className="mon-bar-end">{tag.node}</Swap>
        </button>
      </div>
    );
  }

  const pillTone = state === 'running' ? 'info' : state === 'waiting' ? 'warn' : state === 'finished' ? 'ok' : state === 'failed' ? 'bad' : 'mute';
  const hasCost = cost != null && state !== 'idle';

  const wellKey = `${state}:${state === 'running' || state === 'paused' ? running?.id ?? '' : ''}`;
  const wellTone = state === 'waiting' ? 'warn' : state === 'idle' || state === 'paused' || state === 'cancelled' ? 'quiet' : 'base';

  const wellBody: ReactNode = (() => {
    switch (state) {
      case 'idle':
        return <span className="mon-well-text" data-quiet>{L.noTask}</span>;
      case 'running':
        return (
          <>
            {currentIcon ? <Tile size={24}>{currentIcon}</Tile> : null}
            <span className="mon-well-text mon-shm">{currentLabel || L.preparing}</span>
          </>
        );
      case 'waiting':
        return (
          <>
            {(ask?.icon ?? currentIcon) ? <Tile size={24}>{ask?.icon ?? currentIcon}</Tile> : null}
            <span className="mon-well-title">{ask?.title ?? currentLabel}</span>
            {ask?.command ? <code className="mon-cmd" dir="ltr" title={ask.command}>{ask.command}</code> : <span className="mon-grow" />}
          </>
        );
      case 'paused':
        return (
          <>
            <span className="mon-well-text mon-well-flat" data-quiet>{L.pausedWord}{currentLabel ? ` · ${currentLabel}` : ''}</span>
          </>
        );
      case 'finished': {
        const bits: string[] = [];
        if (outcome?.added != null || outcome?.removed != null) bits.push(`+${faNum(outcome?.added ?? 0)} −${faNum(outcome?.removed ?? 0)} ${L.lines}`);
        if (outcome?.files != null) bits.push(`${faNum(outcome.files)} ${L.filesWord}`);
        if (outcome?.note) bits.unshift(outcome.note);
        return (
          <span className="mon-well-text mon-well-flat">
            <b>{L.finishedIn(span(elapsed, L))}</b>
            {bits.length ? <span className="mon-well-note">{bits.join(' · ')}</span> : null}
          </span>
        );
      }
      case 'failed':
        return (
          <>
            <span className="mon-fdot" aria-hidden="true" />
            <span className="mon-well-text">{error ?? L.couldNotFinish}</span>
          </>
        );
      case 'cancelled':
        return <span className="mon-well-text mon-well-flat" data-quiet>{L.cancelledAfter(span(elapsed, L))}</span>;
    }
  })();

  const hasClock = showClock && (state === 'running' || state === 'waiting' || state === 'paused' || state === 'failed');

  const controls: { k: string; node: ReactNode } = (() => {
    if (state === 'running') {
      return { k: 'run', node: (
        <>
          {onPause ? <button type="button" className="mon-btn" onClick={onPause}><Pause size={10} strokeWidth={2.25} aria-hidden="true" />{L.pause}</button> : null}
          {onCancel ? <button type="button" className="mon-btn" onClick={onCancel}><X size={10} strokeWidth={2.25} aria-hidden="true" />{L.cancel}</button> : null}
        </>
      ) };
    }
    if (state === 'paused') {
      return { k: 'paused', node: (
        <>
          {onResume ? <button type="button" className="mon-btn" onClick={onResume}><Play size={10} strokeWidth={2.25} aria-hidden="true" />{L.resume}</button> : null}
          {onCancel ? <button type="button" className="mon-btn" onClick={onCancel}><X size={10} strokeWidth={2.25} aria-hidden="true" />{L.cancel}</button> : null}
        </>
      ) };
    }
    if (state === 'waiting') {
      return { k: 'wait', node: (
        <>
          {onDecline ? <button type="button" className="mon-btn mon-btn-quiet" onClick={onDecline}>{L.decline}<kbd className="mon-kbd" aria-hidden="true">{L.esc}</kbd></button> : null}
          {onAllow ? <button type="button" className="mon-btn mon-btn-solid" onClick={onAllow}>{L.allow}<kbd className="mon-kbd" aria-hidden="true"><CornerDownLeft size={11} strokeWidth={2} /></kbd></button> : null}
        </>
      ) };
    }
    if (state === 'failed' && onRetry) {
      return { k: 'failed', node: <button type="button" className="mon-btn mon-btn-solid" onClick={onRetry}><RotateCcw size={12} strokeWidth={2} aria-hidden="true" />{L.retry}</button> };
    }
    return { k: 'none', node: null };
  })();

  const hasList = rows.length > 0 && state !== 'idle';
  const hasStrip = segs.length > 0 && state !== 'idle';
  const stripTone = state === 'finished' ? 'ok' : state === 'failed' || state === 'cancelled' ? 'end' : 'live';
  const showCount = total > 0 && state !== 'idle';
  const shownCount = Math.min(total, doneCount + (running ? 1 : 0));
  const infoStep = info ? steps.find((s) => s.id === info.id) : undefined;
  const infoId = `${uid}-info`;

  const infoNums = (() => {
    if (!infoStep) return null;
    let start = 0;
    if (infoStep.since != null && since != null) start = Math.max(0, infoStep.since - since - pausedFor);
    else {
      for (const s of steps) { if (s.id === infoStep.id) break; if (s.state === 'done' || s.state === 'failed') start += s.took ?? 0; }
    }
    const took = infoStep.took ?? (infoStep.state === 'running' ? Math.max(0, t - runSince.current) : 0);
    const share = totalMs > 0 ? Math.round((took / totalMs) * 100) : 0;
    const st = infoStep.state === 'done' ? L.stepDone : infoStep.state === 'failed' ? L.stepFailedWord : infoStep.state === 'running' ? L.stepRunning : L.stepQueued;
    return { start, took, share, st };
  })();

  return (
    <div
      ref={root}
      className={cx('mon', className)}
      data-state={state}
      role="region"
      aria-label={a11yName}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onMouseLeave={() => setHover(null)}
    >
      { }
      <div className="mon-head">
        <Tile size={26} className="mon-avatar">{agent.mark ?? <span className="mon-letter">{headName.slice(0, 1)}</span>}</Tile>
        <div className="mon-who">
          <span className="mon-name">{headName}</span>
          {agent.role ? <span className="mon-role">{agent.role}</span> : null}
        </div>
        {hasCost ? (
          <span className={cx('mon-cost', busy && 'mon-shm')} dir="ltr" role="img" aria-label={`${L.cost}: ${(cost as number).toLocaleString('fa-IR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} ${L.dollars}`}>
            {usd(cost as number)}
          </span>
        ) : null}
        <Swap k={state} mode="roll" glide className="mon-pill-box">
          <span className="mon-pill" data-tone={pillTone}><i aria-hidden="true" />{stateText}</span>
        </Swap>
        <button ref={foldBtn} type="button" className="mon-fold" aria-label={L.fold} title={L.fold} onClick={() => setFold(true)}>
          <ChevronsDownUp size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      { }
      <div className="mon-well" data-tone={wellTone} aria-live="polite">
        <Swap k={wellKey} mode="roll" block className="mon-well-sw">
          <span className="mon-well-in">{wellBody}</span>
        </Swap>
        <Swap k={hasClock ? 'on' : 'off'} mode="fade" className="mon-well-clock">
          {hasClock ? <span className="mon-well-time" dir="ltr">{clock(elapsed)}</span> : null}
        </Swap>
      </div>

      { }
      <Collapse open={hasStrip}>
        <div
          ref={stripRef}
          className="mon-strip"
          data-tone={stripTone}
          data-hot={hot ? '' : undefined}
          role="img"
          aria-label={timelineLabel}
        >
          {segs.map((s) => (
            <span
              key={s.id}
              className="mon-seg"
              data-kind={s.kind}
              data-id={s.id}
              data-lit={hot === s.id || undefined}
              data-run={s.kind === 'run' ? '' : undefined}
              data-step-id={s.kind === 'done' || s.kind === 'failed' ? s.id : undefined}
              style={s.kind === 'wait' ? undefined : s.kind === 'run' ? undefined : { flexGrow: s.ms }}
              onMouseEnter={s.kind === 'done' || s.kind === 'failed' ? () => onSegEnter(s.id) : undefined}
              onMouseLeave={s.kind === 'done' || s.kind === 'failed' ? () => setHover(null) : undefined}
              onClick={s.kind === 'done' || s.kind === 'failed' ? () => {
                toggleInfo(s.id, rowEl(s.id)?.querySelector('button') ?? null);
              } : undefined}
            />
          ))}
        </div>
      </Collapse>

      { }
      <Collapse open={hasList}>
        <ul
          ref={listRef}
          className="mon-list"
          data-more={more.start && more.end ? 'both' : more.start ? 'start' : more.end ? 'end' : undefined}
          data-hot={hot ? '' : undefined}
          aria-label={L.doneSteps}
          tabIndex={more.start || more.end ? 0 : undefined}
          onScroll={measureList}
        >
          {rows.map((s) => (
            <li key={s.id} className="mon-li" data-row={s.id} data-fresh={armed || undefined}>
              <button
                type="button"
                className="mon-row"
                data-step-id={s.id}
                data-lit={hot === s.id || undefined}
                data-failed={s.state === 'failed' || undefined}
                aria-expanded={info?.id === s.id}
                aria-controls={info?.id === s.id ? infoId : undefined}
                onMouseEnter={() => setHover(s.id)}
                onMouseLeave={() => setHover(null)}
                onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setHover(s.id); }}
                onBlur={() => setHover(null)}
                onClick={(e) => toggleInfo(s.id, e.currentTarget)}
              >
                <Tile size={18}>{stepIcon(s)}</Tile>
                <span className="mon-row-label">{s.label}</span>
                <span className="mon-row-time">{s.state === 'failed' ? L.stepFailed : s.took != null ? tookText(s.took, L) : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      </Collapse>

      { }
      {controls.node || showCount || onOpenLog ? (
        <div className="mon-foot">
          <Swap k={controls.k} glide className="mon-controls">
            <span className="mon-controls-in">{controls.node}</span>
          </Swap>
          {showCount ? <span className="mon-count" dir="ltr" aria-label={`${faNum(shownCount)} / ${faNum(total)}`}>{faNum(shownCount)}/{faNum(total)}</span> : null}
          {onOpenLog ? (
            <button type="button" className="mon-log" onClick={onOpenLog}>
              {L.log}
              <ArrowUpLeft size={12} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      { }
      {info && infoStep && infoNums ? (
        <div
          ref={infoRef}
          id={infoId}
          className="mon-info"
          role="dialog"
          aria-label={infoStep.label}
          style={{ insetBlockStart: info.top }}
        >
          <div className="mon-info-head">
            <Tile size={26}>{stepIcon(infoStep)}</Tile>
            <div className="mon-info-who">
              <span className="mon-info-title">{infoStep.label}</span>
              {infoStep.tool ? <span className="mon-info-tool">{infoStep.tool}</span> : null}
            </div>
            <button ref={closeBtn} type="button" className="mon-info-x" aria-label={L.close} onClick={() => closeInfo(true)}>
              <X size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <dl className="mon-stats">
            <div><dt>{L.started}</dt><dd dir="ltr">+{clock(infoNums.start)}</dd></div>
            <div><dt>{L.tookWord}</dt><dd>{infoStep.took != null || infoStep.state === 'running' ? tookText(infoNums.took, L) : '—'}</dd></div>
            <div><dt>{L.share}</dt><dd>{faNum(infoNums.share)}٪</dd></div>
            <div><dt>{L.state}</dt><dd>{infoNums.st}</dd></div>
          </dl>
          {infoStep.detail ? <p className="mon-info-detail">{infoStep.detail}</p> : null}
          {infoStep.output ? <code className="mon-info-out" dir="ltr">{infoStep.output}</code> : null}
        </div>
      ) : null}
    </div>
  );
}

export {
  type MonitorState, type StepKind, type AgentRunStep, type MonitorStep, type AgentMonitorProps,
} from './MonitorDisplay.tsx';
