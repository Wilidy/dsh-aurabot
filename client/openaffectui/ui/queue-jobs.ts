import { type ReactNode } from "react";
import { Bot, Sparkles, UserRound, Wrench } from '../icons';
import { faNum } from "./digits";

export type QueueKind = "llm" | "tool" | "agent" | "human";
export type QueueStatus = "queued" | "running" | "done" | "failed";
export type QueuePriority = "high" | "normal" | "low";

export type QueueJob = {
  id: string;
  name: string;
  kind: QueueKind;
  status: QueueStatus;
  enqueuedAt: number;
  priority?: QueuePriority;
  startedAt?: number;
  endedAt?: number;
  worker?: string;
  progress?: number;
  estimate?: number;
  attempt?: number;
  maxAttempts?: number;
  detail?: string;
  icon?: ReactNode;
  error?: string;
};

export type QueueWorker = { id: string; name: string; detail?: string; icon?: ReactNode };
export type QueueRateLimit = { from: number; until: number; label?: string };
export type QueueItem = QueueJob;

export type AgentQueueProps = {
  jobs: QueueJob[];
  workers: QueueWorker[];
  now?: number;
  rateLimits?: QueueRateLimit[];
  paused?: boolean;
  onPausedChange?: (paused: boolean) => void;
  onConcurrencyChange?: (workers: number) => void;
  minConcurrency?: number;
  maxConcurrency?: number;
  backpressure?: number;
  window?: number;
  totals?: { done?: number; failed?: number };
  openId?: string | null;
  defaultOpenId?: string | null;
  onOpenChange?: (id: string | null, job?: QueueJob) => void;
  onPromote?: (job: QueueJob) => void;
  onCancel?: (job: QueueJob) => void;
  title?: string;
  name?: string;
  className?: string;
};

export const KIND: Record<QueueKind, { label: string; Icon: typeof Sparkles }> = {
  llm: { label: "فراخوانی LLM", Icon: Sparkles },
  tool: { label: "ابزار", Icon: Wrench },
  agent: { label: "زیرعامل", Icon: Bot },
  human: { label: "بازبینی انسانی", Icon: UserRound },
};
export const PRIORITY: Record<QueuePriority, string> = { high: "بالا", normal: "عادی", low: "پایین" };
export const STATUS: Record<QueueStatus, string> = { queued: "در انتظار", running: "در حال اجرا", done: "انجام شد", failed: "ناموفق" };

const one = (n: number) => n.toLocaleString("fa-IR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export function fmtDur(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return `${one(s)} ث`;
  if (s < 60) return `${faNum(Math.round(s))} ث`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${faNum(m)} د${Math.round(s % 60) ? ` و ${faNum(Math.round(s % 60))} ث` : ""}`;
  return `${faNum(Math.floor(m / 60))} س${m % 60 ? ` و ${faNum(m % 60)} د` : ""}`;
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

function pausedMs(from: number, to: number, limits: QueueRateLimit[]): number {
  let sum = 0;
  for (const l of limits) sum += Math.max(0, Math.min(to, l.until) - Math.max(from, l.from));
  return sum;
}
export function runMs(j: QueueJob, now: number, limits: QueueRateLimit[]): number {
  if (j.startedAt == null) return 0;
  const end = j.endedAt ?? now;
  return Math.max(0, end - j.startedAt - pausedMs(j.startedAt, end, limits));
}
export function progressOf(j: QueueJob, now: number, limits: QueueRateLimit[]): number {
  if (j.status === "done") return 1;
  if (j.progress != null) return clamp(j.progress, 0, 1);
  const r = runMs(j, now, limits);
  if (j.estimate) return Math.min(0.97, r / j.estimate);
  return Math.min(0.92, 1 - Math.exp(-r / 6000));
}
export const prioRank = (p?: QueuePriority) => (p === "high" ? 0 : p === "low" ? 2 : 1);

export type Ghost = { id: string; job: QueueJob; outcome: "done" | "failed" | "retry"; worker?: string };
export const HOLD = { done: 640, failed: 620, retry: 560 };

export const KINDS_ICON: Record<QueueKind, typeof Sparkles> = { llm: Sparkles, tool: Wrench, agent: Bot, human: UserRound };
