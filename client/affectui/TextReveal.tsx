import * as React from "react";

import { useEffect, useRef, useState, type CSSProperties } from "react";

export type TextRevealProps = {
  text: string;
  by?: "word" | "char";
  stagger?: number;
  delay?: number;
  duration?: number;
  as?: "p" | "h1" | "h2" | "h3" | "span";
  once?: boolean;
  className?: string;
};

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const graphemes = (s: string) => (segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s));

export function TextReveal({ text, by = "word", stagger = 40, delay = 0, duration = 700, as: Tag = "p", once = true, className }: TextRevealProps) {
  const ref = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return setShown(true);
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            setShown(true);
            if (once) io.disconnect();
          } else if (!once) {
            setShown(false);
          }
        }
      },
      { threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [once]);

  let i = 0;
  const parts = text.split(/(\s+)/).map((part, k) => {
    if (part === "") return null;
    if (/^\s+$/.test(part)) return part;
    if (by === "word") {
      return (
        <span key={k} className="ui-trv__p" style={{ "--ui-trv-i": i++ } as CSSProperties}>
          {part}
        </span>
      );
    }
    return (
      <span key={k} className="ui-trv__w">
        {graphemes(part).map((ch, c) => (
          <span key={c} className="ui-trv__p" style={{ "--ui-trv-i": i++ } as CSSProperties}>
            {ch}
          </span>
        ))}
      </span>
    );
  });

  return (
    <Tag
      ref={ref as never}
      className={["ui-trv", className].filter(Boolean).join(" ")}
      data-shown={shown ? "" : undefined}
      style={
        {
          "--ui-trv-stagger": `${stagger}ms`,
          "--ui-trv-delay": `${delay}ms`,
          "--ui-trv-duration": `${duration}ms`,
        } as CSSProperties
      }
    >
      <span className="ui-trv__sr">{text}</span>
      <span aria-hidden="true">{parts}</span>
    </Tag>
  );
}
