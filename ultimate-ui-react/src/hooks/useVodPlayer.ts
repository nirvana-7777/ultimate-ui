import { useCallback, useState } from 'react';
import { resolveManifest } from '@/services/manifestService';
import type { PlayerState } from '@/components/epg/FloatingPlayer';
import { useToast } from '@/lib/toast';
import type { BookmarkTarget } from '@/lib/bookmarks';

export type PlayVod = (
  url: string | undefined,
  title: string,
  subtitle?: string,
  drm?: { provider: string; id: string },
  bookmark?: BookmarkTarget
) => Promise<void>;

/** Floating player for VOD titles (VOD and Bookmarks pages). */
export function useVodPlayer() {
  const { showToast } = useToast();
  const [player, setPlayer] = useState<PlayerState | null>(null);

  const play: PlayVod = useCallback(
    async (url, title, subtitle, drm, bookmark) => {
      if (!drm) {
        if (url) setPlayer({ url, title, subtitle, drm: null, bookmark });
        return;
      }
      // Encrypted: /manifest gives the license info, /manifest/url the unproxied stream.
      try {
        const r = await resolveManifest('vod', drm.provider, drm.id);
        if (!r.url) throw new Error('Kein Stream für diesen Titel verfügbar');
        setPlayer({ url: r.url, title, subtitle, drm: r.drm, bookmark });
      } catch (e) {
        showToast((e as Error).message, 'error');
      }
    },
    [showToast]
  );

  return { player, play, close: useCallback(() => setPlayer(null), []) };
}
