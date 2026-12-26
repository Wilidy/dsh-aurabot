import * as React from 'react';
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties,
  type KeyboardEvent, type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, FolderOpen, Hand, Hash, ListChecks, Mail, Mic,
  Plus, ShieldAlert, X,
} from '../icons';
import {
  defaultModels, type ChatComposerLabels, zhLabels, type ChatComposerProps,
} from './composer-labels.ts';
import { useGlide, Trace, ModelPicker } from './ComposerControls.tsx';

const WORD_START_MS = 650;
const WORD_STEP_MS = 340;
const COMMIT_MS = 220;

export function ChatComposer({
  placeholder,
  models = defaultModels,
  loadMs = 1300,
  dictation = "",
  labels: labelOverride,
  value: controlled,
  onValueChange,
  disabled = false,
  onSend,
  onModelChange,
  onAttach,
  onConnectApps,
  onRequestApproval,
  onSelectProject,
  simple = false,
  maxLength,
  className,
}: ChatComposerProps) {
  const L = useMemo<ChatComposerLabels>(() => ({ ...zhLabels, ...labelOverride }), [labelOverride]);
  const uid = useId();
  const listId = `${uid}-models`;
  const optId = useCallback((i: number) => `${uid}-opt-${i}`, [uid]);

  const rootRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const modelBtn = useRef<HTMLButtonElement>(null);
  const micBtn = useRef<HTMLButtonElement>(null);
  const useBtn = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const speakingRef = useRef(false);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const glide = useGlide<HTMLDivElement>();

  const [inner, setInner] = useState("");
  const value = controlled ?? inner;
  const setValue = useCallback(
    (v: string) => {
      if (controlled === undefined) setInner(v);
      onValueChange?.(v);
    },
    [controlled, onValueChange],
  );

  const [selectedModel, setSelectedModel] = useState<string | undefined>();
  const sel = Math.max(0, models.findIndex(m => m.id === selectedModel));
  const [pk, setPk] = useState({ open: false, mounted: false, active: 0, kbd: false });
  const [conn, setConn] = useState<"idle" | "loading" | "ready">("idle");
  const [appr, setAppr] = useState<"idle" | "loading" | "granted">("idle");
  const [rec, setRec] = useState<"off" | "on" | "commit">("off");
  const [heard, setHeard] = useState(0);
  const [note, setNote] = useState("");
  const [dir, setDir] = useState<"rtl" | "ltr">("rtl");

  const words = useMemo(() => dictation.trim().split(/\s+/).filter(Boolean), [dictation]);
  speakingRef.current = rec === "on" && heard < words.length;

  const later = useCallback((fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
    return t;
  }, []);
  useEffect(() => {
    const set = timers.current;
    return () => {
      set.forEach((t) => {
        clearTimeout(t);
        clearInterval(t as unknown as number);
      });
    };
  }, []);

  useLayoutEffect(() => {
    if (rootRef.current) setDir(getComputedStyle(rootRef.current).direction === "ltr" ? "ltr" : "rtl");
  });

  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.blockSize = "auto";
    el.style.blockSize = `${Math.min(el.scrollHeight, 150)}px`;
  }, [value, rec]);

  useEffect(() => glide.hide(), [conn, appr, rec, glide]);

  const openPicker = (kbd: boolean, active = sel) => setPk({ open: true, mounted: true, active, kbd });
  const closePicker = useCallback(() => setPk((p) => (p.open ? { ...p, open: false } : p)), []);
  const onExited = useCallback(() => setPk((p) => (p.open ? p : { ...p, mounted: false })), []);
  const pick = (i: number) => {
    if (!models[i]) return;
    setSelectedModel(models[i].id);
    onModelChange?.(models[i]);
    setNote(`${L.modelPicked} ${models[i].name}`);
    closePicker();
    modelBtn.current?.focus();
  };

  useEffect(() => {
    if (!pk.open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || modelBtn.current?.contains(t)) return;
      closePicker();
    };
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, [pk.open, closePicker]);

  const pickerKey = (e: KeyboardEvent<HTMLElement>): boolean => {
    const onBtn = e.target === modelBtn.current;
    const n = models.length;
    if (e.altKey || e.ctrlKey || e.metaKey) return false;
    if (!pk.open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!onBtn && taRef.current && taRef.current.value.includes("\n")) return false;
        e.preventDefault();
        openPicker(true);
        return true;
      }
      return false;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setPk((p) => ({ ...p, active: (p.active + 1) % n, kbd: true }));
        return true;
      case "ArrowUp":
        e.preventDefault();
        setPk((p) => ({ ...p, active: (p.active - 1 + n) % n, kbd: true }));
        return true;
      case "Home":
        e.preventDefault();
        setPk((p) => ({ ...p, active: 0, kbd: true }));
        return true;
      case "End":
        e.preventDefault();
        setPk((p) => ({ ...p, active: n - 1, kbd: true }));
        return true;
      case "Enter":
        e.preventDefault();
        pick(pk.active);
        return true;
      case " ":
        if (!onBtn) return false;
        e.preventDefault();
        pick(pk.active);
        return true;
      case "Tab":
        closePicker();
        return false;
      default:
        return false;
    }
  };

  const text = value.trim();
  const canSend = !!onSend && !disabled && rec === "off" && text.length > 0;
  const send = () => {
    if (!canSend) return;
    onSend?.(text, { model: models[sel]?.id ?? '' });
    setValue("");
  };

  const onFieldKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (pickerKey(e)) return;
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };

  const connect = async () => {
    if (!onConnectApps || conn !== "idle" || disabled) return;
    setConn("loading");
    setNote(L.connecting);
    let ok = false;
    try { ok = await onConnectApps() === true; } catch {}
    setConn(ok ? "ready" : "idle");
    setNote(ok ? L.connected : "连接失败，请重试。");
  };

  const approve = async () => {
    if (!onRequestApproval || appr !== "idle" || disabled) return;
    setAppr("loading");
    setNote(L.approving);
    let ok = false;
    try { ok = await onRequestApproval() === true; } catch {}
    setAppr(ok ? "granted" : "idle");
    setNote(ok ? L.approved : "未获授权。");
  };

  const wordTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopWords = () => {
    if (wordTimer.current) clearInterval(wordTimer.current);
    wordTimer.current = null;
  };
  useEffect(() => stopWords, []);

  const startRec = () => {
    if (rec !== "off" || disabled) return;
    setPk((p) => (p.open ? { ...p, open: false } : p));
    setHeard(0);
    setRec("on");
    setNote(L.recording);
    later(() => {
      setHeard((h) => Math.min(h + 1, words.length));
      wordTimer.current = setInterval(() => {
        setHeard((h) => {
          if (h + 1 >= words.length) stopWords();
          return Math.min(h + 1, words.length);
        });
      }, WORD_STEP_MS);
    }, WORD_START_MS);
    later(() => useBtn.current?.focus(), 0);
  };

  const discardRec = () => {
    if (rec === "off") return;
    stopWords();
    setRec("off");
    setHeard(0);
    setNote(L.discarded);
    later(() => micBtn.current?.focus(), 0);
  };

  const useRec = () => {
    if (rec !== "on") return;
    stopWords();
    const add = words.slice(0, heard).join(" ");
    setRec("commit");
    later(
      () => {
        if (add) setValue(value && !/\s$/.test(value) ? `${value} ${add}` : `${value}${add}`);
        setRec("off");
        setHeard(0);
        setNote(L.recorded);
        later(() => {
          const el = taRef.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }, 0);
      },
      COMMIT_MS,
    );
  };

  const onRootKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    if (pk.open) {
      e.preventDefault();
      closePicker();
      modelBtn.current?.focus();
    } else if (rec === "on") {
      e.preventDefault();
      discardRec();
    }
  };

  const onCardClick = (e: ReactMouseEvent) => {
    if ((e.target as Element).closest("button, textarea, a, [role='listbox']")) return;
    if (rec === "off") taRef.current?.focus();
  };

  const recording = rec !== "off";
  const hearing = words.slice(0, heard);
  const model = models[sel];
  const labelStyle = { "--cc-load": `${loadMs}ms` } as CSSProperties;

  return (
    <div ref={rootRef} className={`cc${className ? ` ${className}` : ""}`} data-simple={simple ? "1" : undefined} style={labelStyle} onKeyDown={onRootKey}>
      <div
        ref={glide.rootRef}
        className="cc-card"
        data-rec={recording ? "1" : "0"}
        onPointerMove={glide.onPointerMove}
        onPointerLeave={glide.onPointerLeave}
        onClick={onCardClick}
      >
        <span ref={glide.fillRef} className="cc-fill" aria-hidden="true" data-on="0" />

        { }
        <div className="cc-main">
          <textarea
            ref={taRef}
            className="cc-field"
            rows={1}
            value={value}
            placeholder={placeholder ?? L.placeholder}
            disabled={disabled}
            hidden={recording}
            maxLength={maxLength}
            aria-label={placeholder ?? L.placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onFieldKey}
          />
          {recording ? (
            <div className={`cc-field cc-live${rec === "commit" ? " is-commit" : ""}`} aria-hidden="true">
              {value ? `${value} ` : ""}
              {hearing.map((w, i) => (
                <span key={i} className="cc-w">
                  {w}{" "}
                </span>
              ))}
            </div>
          ) : null}
        </div>

        {simple ? (
          <div className="cc-bar">
            <span className="cc-spacer" />
            <button type="button" className="cc-send" aria-label={L.send} disabled={!canSend} onClick={send}>
              <ArrowUp size={19} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <>
          { }
          <div className="cc-bar">
            {onAttach && <button type="button" className="cc-btn cc-plus" data-glide="" aria-label={L.attach} disabled={disabled} onClick={() => onAttach?.()}>
              <Plus size={19} strokeWidth={1.6} aria-hidden="true" />
            </button>}

            {onRequestApproval && <button
              type="button"
              className="cc-btn cc-approve"
              data-glide={appr === "idle" ? "" : undefined}
              data-state={appr}
              aria-busy={appr === "loading"}
              aria-label={appr === "granted" ? L.unrestricted : L.requestApproval}
              disabled={disabled}
              onClick={approve}
            >
              <span className="cc-ap-a" aria-hidden={appr === "granted"}>
                <Hand className="cc-hand" size={18} strokeWidth={1.6} aria-hidden="true" />
                <span className="cc-ap-label cc-label">{L.requestApproval}</span>
              </span>
              <span className="cc-ap-b" aria-hidden={appr !== "granted"}>
                <ShieldAlert size={18} strokeWidth={1.6} aria-hidden="true" />
                <span className="cc-ap-label">{L.unrestricted}</span>
              </span>
            </button>}

            <span className="cc-spacer" />

            <div className="cc-end">
              <div className="cc-grp cc-tools" data-hidden={recording ? "1" : "0"} inert={recording}>
                {model && <button
                  ref={modelBtn}
                  type="button"
                  className="cc-btn cc-model"
                  data-glide=""
                  data-open={pk.open ? "1" : "0"}
                  role="combobox"
                  aria-label={`${L.model}: ${model.name}`}
                  aria-haspopup="listbox"
                  aria-expanded={pk.open}
                  aria-controls={listId}
                  aria-activedescendant={pk.open ? optId(pk.active) : undefined}
                  disabled={disabled}
                  onClick={() => (pk.open ? closePicker() : openPicker(false))}
                  onKeyDown={(e) => {
                    pickerKey(e);
                  }}
                >
                  <span className="cc-model-name">{model.name}</span>
                  <ChevronDown className="cc-chev" size={16} strokeWidth={1.8} aria-hidden="true" />
                </button>}
                {words.length > 0 && <button ref={micBtn} type="button" className="cc-btn cc-icon-btn cc-mic" aria-label={L.voice} disabled={disabled} onClick={startRec}>
                  <Mic size={19} strokeWidth={1.6} aria-hidden="true" />
                </button>}
                <button type="button" className="cc-send" aria-label={L.send} disabled={!canSend} onClick={send}>
                  <ArrowUp size={19} strokeWidth={1.8} aria-hidden="true" />
                </button>
              </div>

              <div className="cc-grp cc-recbar" data-hidden={recording ? "0" : "1"} inert={!recording}>
                <Trace active={rec === "on"} speakingRef={speakingRef} />
                <button type="button" className="cc-btn cc-discard" aria-label={L.discard} onClick={discardRec}>
                  <X size={19} strokeWidth={1.8} aria-hidden="true" />
                </button>
                <button ref={useBtn} type="button" className="cc-send cc-use" aria-label={L.use} onClick={useRec}>
                  <Check size={19} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          </>
        )}

        {simple || !onConnectApps || !onSelectProject ? null : (
          <>
          { }
          <div className="cc-tray">
            <button
              type="button"
              className="cc-conn cc-conn-a"
              data-glide={conn === "idle" ? "" : undefined}
              data-state={conn}
              data-shown={conn === "ready" ? "0" : "1"}
              aria-busy={conn === "loading"}
              inert={conn === "ready"}
              aria-hidden={conn === "ready"}
              disabled={disabled}
              onClick={connect}
            >
              <span className="cc-logos" aria-hidden="true">
                <span className="cc-logo" style={{ color: "#ea4335" }}><Mail size={18} strokeWidth={2} /></span>
                <span className="cc-logo" style={{ color: "#2eb67d" }}><Hash size={18} strokeWidth={2.2} /></span>
                <span className="cc-logo" style={{ color: "#7b68ee" }}><ListChecks size={18} strokeWidth={2.2} /></span>
              </span>
              <span className="cc-label cc-conn-label">{L.connectApps}</span>
            </button>
            <button
              type="button"
              className="cc-conn cc-conn-b"
              data-glide=""
              data-shown={conn === "ready" ? "1" : "0"}
              inert={conn !== "ready"}
              aria-hidden={conn !== "ready"}
              disabled={disabled}
              onClick={() => onSelectProject?.()}
            >
              <FolderOpen className="cc-folder" size={18} strokeWidth={1.8} aria-hidden="true" />
              <span className="cc-conn-label">{L.selectProject}</span>
              {dir === "rtl" ? <ChevronLeft className="cc-go" size={14} strokeWidth={1.8} aria-hidden="true" /> : <ChevronRight className="cc-go" size={14} strokeWidth={1.8} aria-hidden="true" />}
            </button>
          </div>
          </>
        )}
      </div>

      {pk.mounted && model ? (
        <ModelPicker
          open={pk.open}
          anchor={modelBtn.current}
          popRef={popRef}
          models={models}
          selected={sel}
          active={pk.active}
          kbd={pk.kbd}
          listId={listId}
          optId={optId}
          dir={dir}
          onHover={(i) => setPk((p) => (p.active === i && !p.kbd ? p : { ...p, active: i, kbd: false }))}
          onPick={pick}
          onExited={onExited}
        />
      ) : null}

      <span className="cc-sr" role="status" aria-live="polite">
        {note}
      </span>
    </div>
  );
}

export {
  type ChatModel, defaultModels, type ChatComposerLabels, zhLabels, faLabels, enLabels,
  type ChatComposerProps,
} from './composer-labels.ts';
export { ChatBar } from './ComposerControls.tsx';
