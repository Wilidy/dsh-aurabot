import * as React from "react";
import { cardIndex, cardStep, COVER_RADIUS, coverOpacity, coverSlots, nearestCard, sampleCardStep, wheelCards } from "./cover-flow-position.ts";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

export type CoverFlowItem = {
  id: string | number;
  title?: string;
  subtitle?: string;
  image?: string;
  alt?: string;
  cover?: ReactNode;
};

export type CoverFlowProps = {
  items: CoverFlowItem[];
  headerActions?: ReactNode;
  index?: number;
  defaultIndex?: number;
  onTargetChange?: (index: number) => void;
  onIndexChange?: (index: number) => void;
  onSelect?: (item: CoverFlowItem, index: number) => void;
  itemWidth?: number;
  itemHeight?: number;
  visibleWidths?: number;
  sizeRatio?: number;
  loop?: boolean;
  angle?: number;
  reflection?: boolean;
  caption?: boolean;
  renderCaption?: (item: CoverFlowItem, index: number) => ReactNode;
  controls?: boolean;
  ticks?: boolean;
  "aria-label"?: string;
  className?: string;
};

const DRAG_PX = 110;

export function CoverFlow({
  items,
  headerActions,
  index,
  defaultIndex,
  onTargetChange,
  onIndexChange,
  onSelect,
  itemWidth = 280,
  itemHeight = 280,
  visibleWidths = 3.2,
  sizeRatio = 1,
  loop = false,
  angle = 50,
  reflection = true,
  caption = true,
  renderCaption,
  controls = true,
  ticks = true,
  "aria-label": ariaLabel = "Cover flow",
  className,
}: CoverFlowProps) {
  const count = items.length;
  const circular = loop && count > 1;
  const last = Math.max(count - 1, 0);
  const clamp = (v: number) => Math.min(Math.max(v, 0), last);
  const start = clamp(index ?? defaultIndex ?? Math.floor(last / 2));

  const [center, setCenter] = useState(start);
  const active = circular ? cardIndex(center, count) : clamp(center);
  const [dir, setDir] = useState(1);
  const [scale, setScale] = useState(sizeRatio);

  const root = useRef<HTMLDivElement>(null);
  const captionNode = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<number, HTMLDivElement>());
  const m = useRef({ pos: start, target: start, vel: 0, raf: 0, last: 0, active: start, step: null as ReturnType<typeof cardStep> });
  const opts = useRef({ angle, scale, itemWidth, onIndexChange, onTargetChange, count, circular });
  opts.current = { angle, scale, itemWidth, onIndexChange, onTargetChange, count, circular };
  const snapTimer = useRef(0);
  const drag = useRef<{ id: number; x: number; from: number; moved: boolean; hit: number | null; samples: { x: number; t: number }[] } | null>(null);

  const paint = useCallback(() => {
    const { pos } = m.current;
    const { angle: a, scale: s, itemWidth: w, count, circular } = opts.current;
    const gap = w * 0.78 * s;
    const step = w * 0.27 * s;
    const depth = w * 0.7 * s;
    cards.current.forEach((el, i) => {
      if (!el) return;
      const d = i - pos;
      const ad = Math.abs(d);
      const opacity = circular ? coverOpacity(ad, count) : 1;
      if (opacity === 0 || ad > COVER_RADIUS + 1) {
        el.style.visibility = "hidden";
        return;
      }
      const t = Math.min(ad, 1);
      const dir = Math.sign(d);
      // Give the two rotating faces room to pass before the stacking order changes.
      const clearance = circular && ad < 1 ? 0.085 * w * s * Math.sin(t * Math.PI) ** 2 : 0;
      const x = dir * (t * gap + Math.max(ad - 1, 0) * step + clearance);
      el.style.visibility = "";
      el.style.opacity = opacity < 1 ? opacity.toFixed(3) : "";
      const k = 1 - t * 0.08 - Math.min(Math.max(ad - 1, 0), 4) * 0.015;
      el.style.transform = `translate3d(${x}px, 0, ${-t * depth}px) rotateY(${-dir * t * a}deg) scale(${k.toFixed(4)})`;
      el.style.zIndex = String(1000 - Math.round(ad * 10));
      el.style.setProperty("--ui-cf-t", t.toFixed(3));
      el.style.setProperty("--ui-cf-d", Math.min(Math.max(d, -1.5), 1.5).toFixed(3));
      el.dataset.side = d < 0 ? "left" : "right";
    });
    const now = Math.round(circular ? pos : Math.max(0, Math.min(pos, count - 1)));
    if (captionNode.current && circular) {
      const glide = m.current.step;
      const outgoing = glide && Math.round(glide.from) === now;
      captionNode.current.style.opacity = outgoing ? String(1 - (Math.abs(pos - now) * 2) ** 2) : "";
    }
    if (now !== m.current.active) {
      setDir(now > m.current.active ? 1 : -1);
      m.current.active = now;
      setCenter(now);
      opts.current.onIndexChange?.(cardIndex(now, count));
    }
  }, []);

  const run = useCallback(() => {
    const s = m.current;
    if (root.current?.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      cancelAnimationFrame(s.raf);
      s.raf = 0;
      s.step = null;
      s.pos = Math.round(s.target);
      s.vel = 0;
      paint();
      return;
    }
    if (s.raf) return;
    s.last = performance.now();
    const frame = (now: number) => {
      const dt = Math.max(0, Math.min(now - s.last, 32)) / 1000;
      s.last = now;
      if (s.step) {
        s.step.elapsed += dt;
        const next = sampleCardStep(s.step, s.step.elapsed);
        s.pos = next.pos;
        s.vel = next.vel;
        if (next.done) s.step = null;
      } else {
        const k = 190;
        const c = 2 * Math.sqrt(k) * 0.92;
        s.vel += (k * (s.target - s.pos) - c * s.vel) * dt;
        s.pos += s.vel * dt;
      }
      if (Math.abs(s.target - s.pos) < 0.0006 && Math.abs(s.vel) < 0.002) {
        s.pos = s.target;
        s.step = null;
        s.vel = 0;
        s.raf = 0;
        paint();
        return;
      }
      paint();
      s.raf = requestAnimationFrame(frame);
    };
    s.raf = requestAnimationFrame(frame);
  }, [paint]);

  const goTo = useCallback(
    (i: number, discrete = false) => {
      const s = m.current;
      const { count, circular } = opts.current;
      if (!count) return;
      window.clearTimeout(snapTimer.current);
      s.target = circular ? Math.round(i) : Math.min(Math.max(Math.round(i), 0), count - 1);
      s.step = circular && discrete ? cardStep(s.pos, s.target, s.vel) : null;
      if (s.step) s.last = performance.now();
      opts.current.onTargetChange?.(cardIndex(s.target, count));
      run();
    },
    [run],
  );

  const selectIndex = useCallback((index: number) => {
    const { circular, count } = opts.current;
    goTo(circular ? nearestCard(index, m.current.pos, count) : index, true);
  }, [goTo]);

  useEffect(() => () => {
    cancelAnimationFrame(m.current.raf);
    m.current.raf = 0;
  }, []);

  useEffect(() => {
    if (index !== undefined && index !== cardIndex(Math.round(m.current.target), count)) selectIndex(index);
  }, [index, count, selectIndex]);

  useEffect(() => {
    if (!circular && (m.current.target > last || m.current.target < 0)) goTo(active);
    else paint();
  }, [circular, last, goTo, paint]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const fit = () => {
      const width = el.clientWidth;
      if (width) setScale(sizeRatio * Math.min(1, width * .9 / itemWidth,
        Math.max(0.5, width / (itemWidth * visibleWidths))));
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [itemWidth, visibleWidths, sizeRatio]);
  useLayoutEffect(paint);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const { circular, scale, count } = opts.current;
      if (count < 2 || e.ctrlKey || e.metaKey || e.altKey || drag.current || e.defaultPrevented) return;
      const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (!circular && !horizontal && !e.shiftKey) return;
      // Leave the empty margins available for scrolling the settings page with a mouse.
      if (circular && !horizontal && !e.shiftKey && e.target instanceof Element &&
          !e.target.closest("[data-cf-slot]")) return;
      const delta = horizontal ? e.deltaX : e.deltaY;
      if (!delta) return;
      e.preventDefault();
      const s = m.current;
      s.step = null;
      const step = wheelCards(delta, e.deltaMode, horizontal || e.shiftKey ? DRAG_PX * scale * 1.4 : 100);
      if (circular) {
        // Do not replay a long queue of wheel deltas after a fast spin or a reversal.
        if (step * (s.target - s.pos) < 0) {
          s.target = s.pos;
          s.vel = 0;
        }
        s.target = s.pos + Math.max(-5, Math.min(5, s.target - s.pos + step));
      } else {
        s.target = Math.min(Math.max(s.target + step, -0.35), count - 1 + 0.35);
      }
      run();
      window.clearTimeout(snapTimer.current);
      snapTimer.current = window.setTimeout(() => goTo(s.target + Math.sign(delta) * 0.22), 110);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      window.clearTimeout(snapTimer.current);
    };
  }, [run, goTo]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.isPrimary === false || drag.current) return;
    window.clearTimeout(snapTimer.current);
    const state = m.current;
    cancelAnimationFrame(state.raf);
    state.raf = 0;
    state.step = null;
    state.vel = 0;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const hit = (e.target as HTMLElement).closest<HTMLElement>("[data-cf-slot]");
    drag.current = {
      id: e.pointerId,
      x: e.clientX,
      from: m.current.pos,
      moved: false,
      hit: hit ? Number(hit.dataset.cfSlot) : null,
      samples: [{ x: e.clientX, t: performance.now() }],
    };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || count < 2) return;
    const dx = e.clientX - d.x;
    if (!d.moved) {
      if (Math.abs(dx) < 6) return;
      d.moved = true;
      e.currentTarget.dataset.dragging = "";
    }
    const s = m.current;
    cancelAnimationFrame(s.raf);
    s.raf = 0;
    let p = d.from - dx / (DRAG_PX * opts.current.scale);
    const max = opts.current.count - 1;
    if (!circular && p < 0) p = p * 0.3;
    if (!circular && p > max) p = max + (p - max) * 0.3;
    s.pos = s.target = p;
    s.vel = 0;
    d.samples.push({ x: e.clientX, t: performance.now() });
    if (d.samples.length > 6) d.samples.shift();
    paint();
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    delete e.currentTarget.dataset.dragging;
    if (e.type !== "pointerup") {
      goTo(d.moved && !circular ? d.from : m.current.pos);
      return;
    }
    if (!d.moved) {
      if (d.hit === null) return goTo(m.current.target);
      const index = cardIndex(d.hit, count);
      if (d.hit === Math.round(m.current.target) && Math.abs(d.hit - m.current.pos) < 0.06) {
        goTo(d.hit);
        if (items[index]) onSelect?.(items[index], index);
      } else goTo(d.hit, true);
      return;
    }
    const lastS = d.samples[d.samples.length - 1];
    const first = d.samples.find(sample => lastS.t - sample.t <= 100) || lastS;
    const dt = Math.max(lastS.t - first.t, 1);
    const speed = -((lastS.x - first.x) / dt) * 1000 / (DRAG_PX * opts.current.scale);
    const v = performance.now() - lastS.t > 85 ? 0 : Math.max(-16, Math.min(16, speed));
    const s = m.current;
    s.vel = v;
    let to = Math.round(s.pos + v * 0.18);
    if (Math.abs(v) > 0.8 && to === Math.round(d.from)) to += Math.sign(v);
    goTo(to);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const cur = Math.round(m.current.target);
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      goTo(cur + (e.key === "ArrowLeft" ? -1 : 1), true);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      selectIndex(e.key === "Home" ? 0 : last);
    } else if ((e.key === "Enter" || e.key === " ") && onSelect && e.target === e.currentTarget) {
      e.preventDefault();
      if (items[active]) onSelect(items[active], active);
    }
  };

  const current = items[active];
  const w = Math.round(itemWidth * scale);
  const h = Math.round(itemHeight * scale);

  const face = (item: CoverFlowItem, decorative = false) => (
    <div className="ui-cf__media">
      {item.cover ??
        (item.image ? (
          <img
            src={item.image}
            alt={decorative ? "" : (item.alt ?? item.title ?? "")}
            draggable={false}
            loading="lazy"
            decoding="async"
            onError={(e) => (e.currentTarget.style.visibility = "hidden")}
          />
        ) : null)}
    </div>
  );

  const navigation = (caption || controls || ticks) && (
        <div className="ui-cf__footer">
          <div className="ui-cf__row">
          {controls && (
            <button type="button" className="ui-cf__nav" aria-label={"上一张" + ariaLabel} disabled={!circular && active === 0} onClick={() => goTo(Math.round(m.current.target) - 1, true)}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M10 3.5 5.5 8l4.5 4.5" />
              </svg>
            </button>
          )}
          {caption && (
            <div ref={captionNode} className="ui-cf__caption" aria-live="polite">
              <div key={current?.id} className="ui-cf__caption-in" data-dir={dir > 0 ? "next" : "prev"}>
                {current &&
                  (renderCaption ? (
                    renderCaption(current, active)
                  ) : (
                    <>
                      {current.title && (onSelect ? (
                        <button type="button" className="ui-cf__title" aria-current="true"
                          aria-label={"打开" + ariaLabel + " " + current.title}
                          onClick={() => onSelect(current, active)}>{current.title}</button>
                      ) : <div className="ui-cf__title">{current.title}</div>)}
                      {current.subtitle && <div className="ui-cf__subtitle">{current.subtitle}</div>}
                    </>
                  ))}
              </div>
            </div>
          )}
          {controls && (
            <button type="button" className="ui-cf__nav" aria-label={"下一张" + ariaLabel} disabled={!circular && active === last} onClick={() => goTo(Math.round(m.current.target) + 1, true)}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M6 3.5 10.5 8 6 12.5" />
              </svg>
            </button>
          )}
          </div>
          { }
          {ticks && count > 15 && (
            <div className="ui-cf__counter" aria-hidden="true">
              {active + 1} / {count}
            </div>
          )}
          {ticks && count > 1 && count <= 15 && (
            <div className="ui-cf__ticks">
              {items.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  tabIndex={-1}
                  className="ui-cf__tick"
                  data-hint={`查看第 ${i + 1} 张`}
                  aria-label={`查看${item.title ?? `第 ${i + 1}`}`}
                  aria-current={i === active || undefined}
                  onClick={() => selectIndex(i)}
                />
              ))}
            </div>
          )}
        </div>
      );
  return (
    <div
      className={["ui-cf", className].filter(Boolean).join(" ")}
      style={{ "--ui-cf-w": `${w}px`, "--ui-cf-h": `${h}px` } as React.CSSProperties}
      data-reflection={reflection || undefined}
    >

      {headerActions && <>{navigation}{headerActions}</>}
      <div
        ref={root}
        className="ui-cf__viewport"
        role="region"
        aria-roledescription="卡片轮播"
        aria-label={ariaLabel}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onLostPointerCapture={onPointerUp}
        data-selectable={onSelect ? "" : undefined}
      >
        <div className="ui-cf__stage" style={{ perspective: `${Math.round(1000 * scale)}px` }}>
          {coverSlots(center, count, circular).map(slot => {
            const i = cardIndex(slot, count);
            const item = items[i];
            return <div
              key={circular ? slot : item.id}
              ref={(el) => {
                if (el) cards.current.set(slot, el);
                else cards.current.delete(slot);
              }}
              className="ui-cf__item"
              data-cf-slot={slot}
              data-cf-index={i}
              data-active={slot === center || undefined}
              role="group"
              aria-roledescription="卡片"
              aria-label={`${i + 1} / ${count}${item.title ? `: ${item.title}` : ""}`}
              aria-hidden={slot !== center || undefined}
            >
              <div className="ui-cf__ground" aria-hidden="true" />
              <div className="ui-cf__card">{face(item)}</div>
              {reflection && (
                <div className="ui-cf__reflection" aria-hidden="true" inert>
                  <div className="ui-cf__card">{face(item, true)}</div>
                </div>
              )}
            </div>;
          })}
        </div>
      </div>

      {!headerActions && navigation}
    </div>
  );
}
