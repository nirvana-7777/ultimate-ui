/** Time from key press to picture, one line per channel start. */
let trace: { key: string; t0: number; started: boolean; marks: string[] } | null = null;

const fresh = (key: string) => ({ key, t0: performance.now(), started: false, marks: [] as string[] });

/** Key press (again on every press: the last one counts). */
export function traceKey(key: string): void {
  trace = fresh(key);
}

/** The stream lookup begins. Without a preceding key press the clock starts here. */
export function traceStart(key: string): void {
  if (!trace || trace.key !== key || trace.started) trace = fresh(key);
  trace.started = true;
  traceMark(key, 'start');
}

/** Marks of superseded channels are ignored. */
export function traceMark(key: string, name: string): void {
  // Each name once: the first occurrence is the one that counts.
  if (trace?.key === key && !trace.marks.some((m) => m.startsWith(`${name}=`))) trace.marks.push(`${name}=${Math.round(performance.now() - trace.t0)}`);
}

/** A milestone reported by the player. It belongs to the trace only once the stream was handed over. */
export function tracePlayer(name: string): void {
  if (trace?.marks.some((m) => m.startsWith('play='))) traceMark(trace.key, name);
}

/** The finished line, or null when nothing was handed to the player. */
export function traceEnd(end: 'frame' | 'error'): string | null {
  if (!trace || !trace.marks.some((m) => m.startsWith('play='))) return null;
  traceMark(trace.key, end);
  const line = `${trace.key} ${trace.marks.join(' ')} (ms)`;
  trace = null;
  return line;
}
