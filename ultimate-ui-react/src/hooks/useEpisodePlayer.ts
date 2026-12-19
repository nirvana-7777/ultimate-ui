import { useCallback } from 'react';
import { useVodPlayer } from '@/hooks/useVodPlayer';
import { currentOf, rememberContext, treeQueue } from '@/lib/upNext';
import type { NewEpisode } from '@/lib/favorites';
import type { VodVideo } from '@/tv/vod';

type Episode = Pick<VodVideo, 'provider' | 'id' | 'name' | 'seriesTitle' | 'season' | 'episode' | 'seriesId' | 'durationSeconds'>;

/**
 * The floating player for pages that start episodes of a series from outside the tree (Bookmarks,
 * Favorites): the next episode follows by itself, found through the folders it is in.
 */
export function useEpisodePlayer() {
  const { player, play, close } = useVodPlayer();

  const playEpisode = useCallback(
    (v: Episode, parents?: string[]) => {
      if (parents) rememberContext(v.provider, v.id, parents);
      const tag = v.season && v.episode ? `S${String(v.season).padStart(2, '0')}E${String(v.episode).padStart(2, '0')}` : undefined;
      void play(
        undefined,
        v.seriesTitle ?? v.name,
        [tag, v.seriesTitle ? v.name : undefined].filter(Boolean).join(' · ') || undefined,
        { provider: v.provider, id: v.id },
        { provider: v.provider, id: v.id, title: v.name, durationSeconds: v.durationSeconds },
        treeQueue(currentOf(v), parents, (next, nextParents) => playEpisode(next, nextParents))
      );
    },
    [play]
  );

  const playNew = useCallback(
    (n: NewEpisode) =>
      playEpisode(
        { provider: n.provider, id: n.id, name: n.title, seriesTitle: n.seriesTitle, season: n.season, episode: n.episode, durationSeconds: n.durationSeconds },
        n.parents
      ),
    [playEpisode]
  );

  return { player, play, close, playEpisode, playNew };
}
