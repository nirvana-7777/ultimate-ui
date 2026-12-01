import { getServerUrl } from '@/lib/platform';
import type { RecordingItem, RecordingSource } from '@/lib/recordings';

/**
 * The recordings list of each provider, kept on the device: shown at once when the list is
 * opened, then replaced by the fresh list that is loaded silently in the background
 * (stale-while-revalidate). Also the fallback when a provider cannot be reached.
 */

const PREFIX = 'ultimate.recordings.v1';
const MAX_AGE_MS = 30 * 24 * 3_600_000;

interface Stored {
  v: 1;
  at: number;
  server: string;
  items: RecordingItem[];
}

const keyOf = (source: RecordingSource, provider: string) => `${PREFIX}.${source}.${provider}`;

function revive(r: any): RecordingItem {
  return { ...r, recordedAt: r.recordedAt ? new Date(r.recordedAt) : undefined };
}

export function readRecordings(source: RecordingSource, provider: string): RecordingItem[] {
  try {
    const raw = localStorage.getItem(keyOf(source, provider));
    if (!raw) return [];
    const s = JSON.parse(raw) as Stored;
    if (s.v !== 1 || s.server !== getServerUrl() || Date.now() - s.at > MAX_AGE_MS) return [];
    return Array.isArray(s.items) ? s.items.map(revive) : [];
  } catch {
    return [];
  }
}

export function writeRecordings(source: RecordingSource, provider: string, items: RecordingItem[]): void {
  try {
    const value: Stored = { v: 1, at: Date.now(), server: getServerUrl(), items };
    localStorage.setItem(keyOf(source, provider), JSON.stringify(value));
  } catch {
    /* storage full or unavailable: the list is simply loaded fresh each time */
  }
}
