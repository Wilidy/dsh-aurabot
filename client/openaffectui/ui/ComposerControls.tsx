import * as React from 'react';
import {
  useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from '../layer';
import { Check } from '../icons';
import { type ChatModel } from './composer-labels.ts';

const TRACE_BARS = 16;
const TRACE_STEP_MS = 100;

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), Math.max(lo, hi));

export function useGlide<T extends HTMLElement>() {
  const rootRef = useRef<T>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const active = useRef<HTMLElement | null>(null);

  const hide = useCallback(() => {
    active.current = null;
    const f = fillRef.current;
    if (f) f.dataset.on = "0";
  }, []);

  const onPointerMove = useCallback(
    (e: ReactPointerEvent) => {
      if (e.pointerType === "touch") return;
      const root = rootRef.current;
      const fill = fillRef.current;
      if (!root || !fill) return;
      const t = (e.target as Element).closest<HTMLElement>("[data-glide]");
      if (!t || !root.contains(t) || (t as HTMLButtonElement).disabled) {
        hide();
        return;
      }
      if (active.current === t) return;
      active.current = t;
      const rr = root.getBoundingClientRect();
      const tr = t.getBoundingClientRect();
      const first = fill.dataset.on !== "1";
      if (first) fill.dataset.snap = "1";
      fill.style.width = `${tr.width}px`;
      fill.style.height = `${tr.height}px`;
      fill.style.borderRadius = getComputedStyle(t).borderRadius;
      fill.style.transform = `translate(${tr.left - rr.left - root.clientLeft}px, ${tr.top - rr.top - root.clientTop}px)`;
      if (first) {
        void fill.offsetWidth;
        delete fill.dataset.snap;
      }
      fill.dataset.on = "1";
    },
    [hide],
  );

  return { rootRef, fillRef, onPointerMove, onPointerLeave: hide, hide };
}

export function ChatBar({ value, onValue, onSend, disabled, placeholder, field, leading, children, label }: {
  value: string;
  onValue: (text: string) => void;
  onSend: () => void;
  disabled?: boolean;
  placeholder?: string;
  field: React.Ref<HTMLTextAreaElement>;
  leading?: ReactNode;
  children?: ReactNode;
  label: string;
}) {
  const glide = useGlide<HTMLFormElement>();
  const submit = () => { if (!disabled) onSend(); };
  return (
    <form className="cc cc-card ab-chat-bar" ref={glide.rootRef}
      onSubmit={e => { e.preventDefault(); submit(); }}
      onPointerMove={glide.onPointerMove} onPointerLeave={glide.onPointerLeave}>
      <span ref={glide.fillRef} className="cc-fill" aria-hidden="true" data-on="0" />
      {leading}
      <textarea ref={field} className="cc-field" rows={1} value={value} disabled={disabled}
        aria-label={label} placeholder={placeholder} maxLength={8000} enterKeyHint="send"
        onChange={e => onValue(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          if (!e.repeat) submit();
        }} />
      {children}
    </form>
  );
}

export function Trace({ active, speakingRef }: { active: boolean; speakingRef: { current: boolean } }) {
  const [levels, setLevels] = useState<number[]>(() => Array(TRACE_BARS).fill(0));
  useEffect(() => {
    if (!active) {
      setLevels(Array(TRACE_BARS).fill(0));
      return;
    }
    const t = setInterval(() => {
      setLevels((a) => {
        const amp = speakingRef.current ? (Math.random() < 0.22 ? 0 : 0.2 + Math.random() * 0.8) : 0;
        return [...a.slice(1), amp];
      });
    }, TRACE_STEP_MS);
    return () => clearInterval(t);
  }, [active, speakingRef]);
  return (
    <span className="cc-trace" aria-hidden="true" dir="ltr">
      {levels.map((v, i) => (
        <i key={i} style={{ height: v ? 4 + v * 14 : 3 }} />
      ))}
    </span>
  );
}

type PickerProps = {
  open: boolean;
  anchor: HTMLElement | null;
  popRef: { current: HTMLDivElement | null };
  models: ChatModel[];
  selected: number;
  active: number;
  kbd: boolean;
  listId: string;
  optId: (i: number) => string;
  dir: "rtl" | "ltr";
  onHover: (i: number) => void;
  onPick: (i: number) => void;
  onExited: () => void;
};

export function ModelPicker({ open, anchor, popRef, models, selected, active, kbd, listId, optId, dir, onHover, onPick, onExited }: PickerProps) {
  const surface = useRef<HTMLDivElement>(null);
  const anim = useRef<Animation | null>(null);
  const glide = useGlide<HTMLUListElement>();

  const place = useCallback(() => {
    const el = popRef.current;
    if (!el || !anchor) return;
    const M = 12;
    const rect = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const left = clamp(rect.left + rect.width / 2 - w / 2, M, vw - w - M);
    const above = rect.top - M;
    const below = vh - rect.bottom - M;
    const up = above >= h && below >= h ? above >= below : above >= h ? true : below >= h ? false : above >= below;
    const top = clamp(up ? rect.top + 3 - h : rect.bottom - 3, M, vh - h - M);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.dataset.up = up ? "1" : "0";
    el.style.setProperty("--cc-ox", `${rect.left + rect.width / 2 - left}px`);
  }, [anchor, popRef]);

  useLayoutEffect(() => {
    const el = popRef.current;
    const sf = surface.current;
    if (!el || !sf) return;
    place();
    el.style.visibility = "visible";
    if (!sf.animate) return;
    const W = el.offsetWidth;
    const H = el.offsetHeight;
    const up = el.dataset.up === "1";
    const ox = parseFloat(el.style.getPropertyValue("--cc-ox")) || W / 2;
    const sw = 64;
    const sh = 34;
    const x0 = clamp(ox - sw / 2, 0, W - sw);
    const y0 = up ? H - sh : 0;
    const from = `inset(${y0}px ${W - x0 - sw}px ${H - y0 - sh}px ${x0}px round 10px)`;
    const a = sf.animate(
      [
        { clipPath: from, opacity: 0.5 },
        { opacity: 1, offset: 0.3 },
        { clipPath: "inset(0px 0px 0px 0px round 16px)", opacity: 1 },
      ],
      { duration: 260, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)", fill: "both" },
    );
    anim.current = a;
    return () => {
      a.cancel();
      anim.current = null;
    };
  }, [place, popRef]);

  useEffect(() => {
    const on = () => place();
    window.addEventListener("resize", on);
    window.addEventListener("scroll", on, true);
    return () => {
      window.removeEventListener("resize", on);
      window.removeEventListener("scroll", on, true);
    };
  }, [place]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const a = anim.current;
    if (open) {
      if (a) {
        a.playbackRate = 1;
        a.play();
      }
      return;
    }
    if (!a) {
      onExited();
      return;
    }
    a.onfinish = () => onExited();
    a.playbackRate = -1.7;
    a.play();
    return () => {
      a.onfinish = null;
    };
  }, [open, onExited]);

  return createPortal(
    <div ref={popRef} className="cc-pop" dir={dir} style={{ visibility: "hidden" }}>
      <div ref={surface} className="cc-pop-surface">
        <ul
          ref={glide.rootRef}
          id={listId}
          role="listbox"
          aria-label="可用模型"
          className="cc-pop-list"
          onPointerMove={glide.onPointerMove}
          onPointerLeave={glide.onPointerLeave}
        >
          <span ref={glide.fillRef} className="cc-fill" aria-hidden="true" data-on="0" />
          {models.map((m, i) => (
            <li
              key={m.id}
              id={optId(i)}
              role="option"
              aria-selected={i === selected}
              data-glide=""
              data-active={i === active ? "1" : "0"}
              data-kbd={kbd ? "1" : "0"}
              className="cc-opt"
              onPointerDown={(e) => e.preventDefault()}
              onPointerMove={() => onHover(i)}
              onClick={() => onPick(i)}
            >
              <span className="cc-opt-ico">{m.icon}</span>
              <span className="cc-opt-txt">
                <span className="cc-opt-name">{m.name}</span>
                <span className="cc-opt-desc">{m.description}</span>
              </span>
              {i === selected ? <Check className="cc-opt-check" size={17} strokeWidth={2} aria-hidden="true" /> : null}
            </li>
          ))}
        </ul>
      </div>
    </div>,
    document.body,
  );
}
