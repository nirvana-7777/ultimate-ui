import { useEffect, useState } from 'react';
import { apiUrl } from '@/lib/platform';

/** Where the VOD version of a programme can be played. */
export interface VodLink {
  provider: string;
  id: string;
}

const TTL_MS = 10 * 60_000;
const DEBOUNCE_MS = 300;

const cache = new Map<string, { at: number; value: Promise<VodLink | null> }>();

/** The backend sends UTC without a zone suffix. */
const utc = (v: unknown): number => {
  if (typeof v !== 'string' || !v) return NaN;
  return Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(v) ? v : `${v}Z`);
};

async function request(vodId: string): Promise<VodLink | null> {
  // GN_ ids are magenta2's; the only provider with VOD references so far.
  const resp = await fetch(apiUrl(`/api/vod-link/magenta2/${encodeURIComponent(vodId)}`));
  if (!resp.ok) throw new Error(`Mediathek-Abfrage fehlgeschlagen (HTTP ${resp.status})`);
  const t = (await resp.json())?.target;
  if (!t?.provider || !t?.content_id) return null;
  const now = Date.now();
  // Unknown (NaN) bounds do not restrict.
  if (utc(t.available_from) > now || utc(t.available_until) < now) return null;
  return { provider: String(t.provider), id: String(t.content_id) };
}

/** null = no playable VOD. Rejects when the lookup itself failed (not cached). */
export function fetchVodLink(vodId: string): Promise<VodLink | null> {
  const hit = cache.get(vodId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = request(vodId);
  cache.set(vodId, { at: Date.now(), value });
  value.catch(() => cache.delete(vodId));
  return value;
}

/** Link of the selected programme, looked up once the selection has settled. */
export function useVodLink(vodId: string | undefined): VodLink | null {
  const [state, setState] = useState<{ id: string; link: VodLink | null } | null>(null);
  useEffect(() => {
    if (!vodId) return;
    let alive = true;
    const t = window.setTimeout(() => {
      fetchVodLink(vodId).then(
        (link) => alive && setState({ id: vodId, link }),
        (e) => console.warn('[vod-link]', vodId, e)
      );
    }, DEBOUNCE_MS);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [vodId]);
  return state && state.id === vodId ? state.link : null;
}

export const vodLinkLabel = (link: VodLink): string => `Mediathek (${link.provider.toUpperCase()})`;
