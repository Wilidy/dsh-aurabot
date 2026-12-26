export type TintArea = 'primary' | 'heart' | 'oxygen' | 'temp' | 'sleep' | 'steps' | 'calm' | 'attn' | 'help' | 'neutral';

const FA = '۰۱۲۳۴۵۶۷۸۹';
export const toFaDigits = (s: string): string => s.replace(/[0-9]/g, (d) => FA[Number(d)]);

export const initialOf = (name: string): string => [...name.trim()][0] ?? '؟';

export const cx = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(' ');
