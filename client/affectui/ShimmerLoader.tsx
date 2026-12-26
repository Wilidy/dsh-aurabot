import * as React from "react";

import type { CSSProperties, ReactNode } from "react";

export type SkeletonProps = {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  circle?: boolean;
  className?: string;
  style?: CSSProperties;
};

export type ShimmerTextProps = {
  children: ReactNode;
  duration?: number;
  className?: string;
};

const len = (v: number | string | undefined) => (typeof v === "number" ? `${v}px` : v);

export function Skeleton({ width, height, radius, circle, className, style }: SkeletonProps) {
  const w = len(width);
  return (
    <>
      <span
        className={["ui-shm", className].filter(Boolean).join(" ")}
        aria-hidden="true"
        style={{
          flexShrink: circle || typeof width === "number" ? 0 : undefined,
          width: w,
          height: circle ? (w ?? len(height)) : len(height),
          borderRadius: circle ? "50%" : len(radius),
          ...style,
        }}
      />
    </>
  );
}

export function ShimmerText({ children, duration = 2, className }: ShimmerTextProps) {
  return (
    <>
      <span
        className={["ui-shm-text", className].filter(Boolean).join(" ")}
        style={{ "--ui-shm-text-dur": `${duration}s` } as CSSProperties}
      >
        {children}
      </span>
    </>
  );
}
