/**
 * Collects the programme requests made within a few milliseconds for the same
 * provider and time range into one call of /api/programs.
 */
import { api } from '@/lib/api';

const WAIT_MS = 20;
const MAX_CHANNELS = 40;
/** Keeps the request line below gunicorn's limit of 4094 bytes. */
const MAX_QUERY_CHARS = 3000;

interface Waiter {
  resolve: (programs: any[]) => void;
  reject: (error: unknown) => void;
}

interface Batch {
  base: string;
  channels: Map<string, Waiter[]>;
  length: number;
  timer: ReturnType<typeof setTimeout>;
}

const batches = new Map<string, Batch>();

function flush(base: string): void {
  const batch = batches.get(base);
  if (!batch) return;
  batches.delete(base);
  clearTimeout(batch.timer);
  const query = [...batch.channels.keys()].map((c) => `&channel=${encodeURIComponent(c)}`).join('');
  const all = () => [...batch.channels.values()].flat();
  api.get<any>(`${base}${query}`).then(
    (data) => {
      for (const [channel, waiters] of batch.channels) {
        const programs = data?.programs?.[channel];
        for (const w of waiters) {
          if (Array.isArray(programs)) w.resolve(programs.map((p) => ({ ...p })));
          else w.reject(new Error('Programm konnte nicht geladen werden.'));
        }
      }
    },
    (error) => all().forEach((w) => w.reject(error))
  );
}

export function loadPrograms(
  channelId: string,
  start: Date,
  end: Date,
  provider?: string | null,
  signal?: AbortSignal
): Promise<any[]> {
  let base = `/api/programs?start=${start.toISOString()}&end=${end.toISOString()}`;
  if (provider) base += `&provider=${encodeURIComponent(provider)}`;

  return new Promise((resolve, reject) => {
    const aborted = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal?.aborted) return aborted();
    signal?.addEventListener('abort', aborted, { once: true });

    let batch = batches.get(base);
    if (!batch) {
      batch = { base, channels: new Map(), length: 0, timer: setTimeout(() => flush(base), WAIT_MS) };
      batches.set(base, batch);
    }
    const waiters = batch.channels.get(channelId);
    if (waiters) waiters.push({ resolve, reject });
    else {
      batch.channels.set(channelId, [{ resolve, reject }]);
      batch.length += encodeURIComponent(channelId).length + '&channel='.length;
    }
    if (batch.channels.size >= MAX_CHANNELS || batch.length >= MAX_QUERY_CHARS) flush(base);
  });
}
