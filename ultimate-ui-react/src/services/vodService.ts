import { api } from '@/lib/api';
import { normalizeStatus, pageOf } from '@/lib/vod';
import { parseVodMeta, type VodMeta } from '@/lib/vodMeta';
import type { VodEpisode, VodItem, VodPage, VodStatus } from '@/lib/vod';

export interface MovieQuery {
  provider?: string | null;
  includePriced: boolean;
  q?: string;
  limit: number;
  offset: number;
}

function qs(params: Record<string, string | number | boolean | null | undefined>) {
  const u = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== null && v !== undefined && v !== '') u.set(k, String(v));
  });
  const s = u.toString();
  return s ? `?${s}` : '';
}

const detailCache = new Map<string, { at: number; meta: VodMeta | null }>();
const DETAIL_TTL_MS = 10 * 60_000;

export const vodService = {
  /**
   * Everything the Ultimate Backend knows about one title (people with portraits, languages,
   * availability ...). The crawler's lists only carry the basics. Same route the TV uses
   * (/api/vod-tree/<provider>/<content_id> answers a single entry for a video); null when the
   * backend does not know the id or answers with something that is not a video.
   */
  async detail(provider: string, id: string, signal?: AbortSignal): Promise<VodMeta | null> {
    const key = `${provider}\u0000${id}`;
    const hit = detailCache.get(key);
    if (hit && Date.now() - hit.at < DETAIL_TTL_MS) return hit.meta;
    const path = `/api/vod-tree/${encodeURIComponent(provider)}/${id.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
    const data = await api.get<any>(path, { signal });
    const entry = Array.isArray(data?.entries) ? data.entries.find((e: any) => e && e.type !== 'vod_category') : null;
    const meta = entry ? parseVodMeta(entry) : null;
    detailCache.set(key, { at: Date.now(), meta });
    return meta;
  },

  async status(signal?: AbortSignal): Promise<VodStatus> {
    return normalizeStatus(await api.get<any>('/api/vod/status', { signal }));
  },

  async movies(p: MovieQuery, signal?: AbortSignal): Promise<VodPage<VodItem>> {
    const data = await api.get<any>(
      `/api/vod/movies${qs({
        provider: p.provider,
        include_priced: p.includePriced,
        q: p.q?.trim(),
        limit: p.limit,
        offset: p.offset,
      })}`,
      { signal }
    );
    return pageOf(data, 'movie');
  },

  async shows(provider?: string | null, signal?: AbortSignal): Promise<VodPage<VodItem>> {
    const data = await api.get<any>(`/api/vod/shows${qs({ provider })}`, { signal });
    return pageOf(data, 'show');
  },

  async episodes(
    showId: string,
    p: { provider?: string | null; includePriced: boolean; limit?: number; offset?: number },
    signal?: AbortSignal
  ): Promise<VodPage<VodEpisode>> {
    const data = await api.get<any>(
      `/api/vod/shows/${encodeURIComponent(showId)}/episodes${qs({
        provider: p.provider,
        include_priced: p.includePriced,
        limit: p.limit ?? 1000,
        offset: p.offset ?? 0,
      })}`,
      { signal }
    );
    return pageOf(data, 'episode');
  },

  sync(provider?: string | null) {
    return api.post<any>('/api/vod/sync', provider ? { provider } : {});
  },
};
