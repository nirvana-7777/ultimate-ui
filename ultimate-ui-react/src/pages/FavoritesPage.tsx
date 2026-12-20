import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ColumnState } from '@/components/epg/ColumnState';
import { FloatingPlayer } from '@/components/epg/FloatingPlayer';
import { useEpisodePlayer } from '@/hooks/useEpisodePlayer';
import { useToast } from '@/lib/toast';
import { ProviderMark } from '@/components/ui/ProviderMark';
import { useProviderInfo, type ProviderInfo } from '@/lib/providerInfo';
import {
  loadFavorites,
  markFavoriteSeen,
  removeFavorite,
  useFavorites,
  useNewEpisodes,
  type Favorite,
  type NewEpisode,
} from '@/lib/favorites';

/** Saved series and titles. One with a new episode carries the label Neu and starts that episode. */
export function FavoritesPage() {
  const { items, loading, loaded, error, failed } = useFavorites();
  const fresh = useNewEpisodes();
  const [params, setParams] = useSearchParams();
  const provider = params.get('provider');
  const navigate = useNavigate();
  const { player, close, playNew } = useEpisodePlayer();
  const { showToast } = useToast();
  const providerInfo = useProviderInfo();

  useEffect(() => {
    void loadFavorites(true);
    const refresh = () => void loadFavorites(true);
    window.addEventListener('ultimate:refresh', refresh);
    return () => window.removeEventListener('ultimate:refresh', refresh);
  }, []);

  const newById = useMemo(() => new Map(fresh.map((n) => [`${n.provider}\u0000${n.favoriteId}`, n])), [fresh]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    items.forEach((f) => m.set(f.provider, (m.get(f.provider) ?? 0) + 1));
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);
  // Series with a new episode first, then the newest favourites.
  const list = useMemo(
    () =>
      (provider ? items.filter((f) => f.provider === provider) : items)
        .slice()
        .sort((a, b) => Number(newById.has(`${b.provider}\u0000${b.id}`)) - Number(newById.has(`${a.provider}\u0000${a.id}`))),
    [items, provider, newById]
  );

  const chip = (value: string | null, label: ReactNode, count: number) => (
    <button
      key={value ?? 'all'}
      className={`btn-date ${provider === value ? 'active' : ''}`}
      aria-pressed={provider === value}
      onClick={() => setParams(value ? { provider: value } : {}, { replace: true })}
    >
      {label} <span className="bm-count">{count}</span>
    </button>
  );

  const open = (f: Favorite, news?: NewEpisode) => {
    if (news) return playNew(news);
    // Nothing new: the library shows the title with all its episodes.
    navigate(`/vod?type=shows&q=${encodeURIComponent(f.seriesTitle ?? f.title ?? '')}`);
  };
  const remove = (f: Favorite) => removeFavorite(f.provider, f.id).catch((e) => showToast((e as Error).message, 'warning'));

  return (
    <div className="vod-page">
      <div className="vod-toolbar" role="group" aria-label="Provider">
        {chip(null, 'Alle', items.length)}
        {counts.map(([p, n]) => chip(p, <ProviderMark provider={providerInfo(p)} withName />, n))}
      </div>
      <div className="vod-scroll">
        {failed.length > 0 && <p className="vod-count">Nicht erreichbar: {failed.join(', ')}</p>}
        {!loaded && loading ? (
          <div className="bm-grid" aria-hidden="true">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="skeleton bm-skeleton" />
            ))}
          </div>
        ) : error && !loaded ? (
          <ColumnState
            icon="⚠️"
            title="Favoriten konnten nicht geladen werden"
            hint={error}
            action={
              <button className="btn-date" onClick={() => void loadFavorites(true)}>
                ↻ Erneut versuchen
              </button>
            }
          />
        ) : list.length === 0 ? (
          <ColumnState icon="⭐" title="Noch keine Favoriten" hint="Serien und Filme lassen sich im VOD-Bereich zu Favoriten hinzufügen." />
        ) : (
          <div className="bm-grid">
            {list.map((f) => (
              <FavoriteCard
                key={`${f.provider}:${f.id}`}
                f={f}
                provider={providerInfo(f.provider)}
                news={newById.get(`${f.provider}\u0000${f.id}`)}
                onOpen={open}
                onRemove={remove}
              />
            ))}
          </div>
        )}
      </div>
      <FloatingPlayer state={player} onClose={close} />
    </div>
  );
}

function FavoriteCard({
  f,
  provider,
  news,
  onOpen,
  onRemove,
}: {
  f: Favorite;
  provider: ProviderInfo;
  news?: NewEpisode;
  onOpen: (f: Favorite, news?: NewEpisode) => void;
  onRemove: (f: Favorite) => void;
}) {
  const [broken, setBroken] = useState(false);
  const title = f.seriesTitle ?? f.title ?? f.id;
  const image = f.image ?? news?.image;
  const tag = news?.season && news.episode ? `S${String(news.season).padStart(2, '0')}E${String(news.episode).padStart(2, '0')}` : undefined;
  return (
    <div className="bm-card">
      <button className="bm-pic" onClick={() => onOpen(f, news)} aria-label={news ? `${title}: neue Folge ansehen` : `${title} öffnen`}>
        {image && !broken ? (
          <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        ) : (
          <span className="vod-poster-fallback" aria-hidden="true">
            {title.substring(0, 2).toUpperCase()}
          </span>
        )}
        <span className="bm-play" aria-hidden="true">
          {news ? '▶' : '›'}
        </span>
        {news && <span className="new-badge">Neu</span>}
      </button>
      <span className="vod-card-title">{title}</span>
      {news && <span className="vod-card-sub">{[tag, news.title].filter(Boolean).join(' · ')}</span>}
      <span className="vod-card-sub">
        <ProviderMark provider={provider} />
      </span>
      <span className="bm-actions">
        {news && <button onClick={() => markFavoriteSeen(f.provider, f.id)}>Gesehen</button>}
        <button onClick={() => onRemove(f)}>Entfernen</button>
      </span>
    </div>
  );
}
