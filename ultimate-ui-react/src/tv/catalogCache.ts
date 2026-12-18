import { getServerUrl } from '@/lib/platform';
import type { TvChannel } from './types';

/**
 * The channel list of the last successful start, kept on the device so the next
 * start can show channels and begin playing at once; the fresh list replaces it
 * when it arrives (stale-while-revalidate).
 */
export interface CachedCatalog {
  providers: { key: string; label: string }[];
  channels: TvChannel[];
}

const KEY = 'ultimate.tv.catalog.v1';
const MAX_AGE_MS = 30 * 24 * 3_600_000;
const MAX_BYTES = 3_000_000;

interface Stored extends CachedCatalog {
  v: 1;
  at: number;
  server: string;
}

export function readCatalog(): CachedCatalog | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Stored;
    if (s.v !== 1 || s.server !== getServerUrl() || Date.now() - s.at > MAX_AGE_MS) return null;
    if (!Array.isArray(s.channels) || s.channels.length === 0 || !Array.isArray(s.providers)) return null;
    return { providers: s.providers, channels: s.channels };
  } catch {
    return null;
  }
}

/** Only what the TV interface and stream lookup use: provider lists carry many more raw fields. */
function slim(c: TvChannel): TvChannel {
  const out: Record<string, unknown> = {
    id: c.id,
    uid: c.uid,
    number: c.number,
    name: c.name,
    display_name: c.display_name,
    provider: c.provider,
    catchup: c.catchup,
  };
  if (c.icon_url) out.icon_url = c.icon_url;
  if (c.streamUrl) out.streamUrl = c.streamUrl;
  if (c.StreamUrl) out.StreamUrl = c.StreamUrl;
  return out as unknown as TvChannel;
}

export function writeCatalog(catalog: CachedCatalog): void {
  try {
    const slimmed = { providers: catalog.providers, channels: catalog.channels.map(slim) };
    const raw = JSON.stringify({ v: 1, at: Date.now(), server: getServerUrl(), ...slimmed } satisfies Stored);
    if (raw.length > MAX_BYTES) return; // too big for a start-up cache: just load normally
    localStorage.setItem(KEY, raw);
  } catch {
    /* storage full or unavailable: no cache, start-up is merely slower */
  }
}

export function clearCatalog(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** Cheap change detection: same channels in the same order with the same look = nothing to re-render. */
export function catalogSignature(channels: TvChannel[], providers: { key: string; label: string; logo?: string }[] = []): string {
  let h = 5381;
  for (const p of providers) {
    const part = `${p.key}|${p.label}|${p.logo ?? ''}`;
    for (let i = 0; i < part.length; i++) h = ((h << 5) + h + part.charCodeAt(i)) | 0;
  }
  for (const c of channels) {
    const part = `${c.uid}|${c.display_name}|${c.icon_url ?? ''}|${c.number}|${c.catchup?.hours ?? 0}`;
    for (let i = 0; i < part.length; i++) h = ((h << 5) + h + part.charCodeAt(i)) | 0;
  }
  return `${channels.length}:${h}`;
}
