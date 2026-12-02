/** 21:45 in the device's timezone, German 24 h style. */
export function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function fmtRange(start: number, end: number): string {
  return `${fmtTime(start)} – ${fmtTime(end)}`;
}

export function fmtMinutes(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} Min`;
  return m % 60 === 0 ? `${m / 60} Std` : `${Math.floor(m / 60)} Std ${m % 60} Min`;
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
