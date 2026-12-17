import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useVodPlayer } from '@/hooks/useVodPlayer';
import { ColumnState } from '@/components/epg/ColumnState';
import { FloatingPlayer } from '@/components/epg/FloatingPlayer';
import { ProgressLine } from '@/components/vod/ProgressLine';
import { useToast } from '@/lib/toast';
import {
  enrichBookmark,
  episodeLabel,
  headline,
  loadBookmarks,
  percentOf,
  remainingLabel,
  removeBookmark,
  useBookmarks,
  type Bookmark,
} from '@/lib/bookmarks';

/** Everything that was started and not finished, newest first, filterable by provider. */
export function BookmarksPage() {
  const { items, loading, loaded, error, failed } = useBookmarks();
  const [params, setParams] = useSearchParams();
  const provider = params.get('provider');
  const { player, play, close } = useVodPlayer();
  const { showToast } = useToast();

  useEffect(() => {
    void loadBookmarks(true);
    const refresh = () => void loadBookmarks(true);
    window.addEventListener('ultimate:refresh', refresh);
    return () => window.removeEventListener('ultimate:refresh', refresh);
  }, []);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    items.forEach((b) => m.set(b.provider, (m.get(b.provider) ?? 0) + 1));
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);
  const list = provider ? items.filter((b) => b.provider === provider) : items;

  const chip = (value: string | null, label: string, count: number) => (
    <button
      key={label}
      className={`btn-date ${provider === value ? 'active' : ''}`}
      aria-pressed={provider === value}
      onClick={() => setParams(value ? { provider: value } : {}, { replace: true })}
    >
      {label} <span className="bm-count">{count}</span>
    </button>
  );

  const resume = (b: Bookmark, fromStart = false) =>
    void play(undefined, headline(b), episodeLabel(b) || undefined, { provider: b.provider, id: b.id }, {
      provider: b.provider,
      id: b.id,
      title: b.title,
      durationSeconds: b.duration,
      fromStart,
    });

  const remove = (b: Bookmark) =>
    removeBookmark(b.provider, b.id).catch((e) => showToast((e as Error).message, 'warning'));

  return (
    <div className="vod-page">
      <div className="vod-toolbar" role="group" aria-label="Provider">
        {chip(null, 'Alle', items.length)}
        {counts.map(([p, n]) => chip(p, p, n))}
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
            title="Bookmarks konnten nicht geladen werden"
            hint={error}
            action={
              <button className="btn-date" onClick={() => void loadBookmarks(true)}>
                ↻ Erneut versuchen
              </button>
            }
          />
        ) : list.length === 0 ? (
          <ColumnState icon="🔖" title="Nichts angefangen" hint="Begonnene Filme und Folgen erscheinen hier." />
        ) : (
          <div className="bm-grid">
            {list.map((b) => (
              <Card key={`${b.provider}:${b.id}`} b={b} onPlay={resume} onRemove={remove} />
            ))}
          </div>
        )}
      </div>
      <FloatingPlayer state={player} onClose={close} />
    </div>
  );
}

function Card({
  b,
  onPlay,
  onRemove,
}: {
  b: Bookmark;
  onPlay: (b: Bookmark, fromStart?: boolean) => void;
  onRemove: (b: Bookmark) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [broken, setBroken] = useState(false);

  // Details are only asked for cards that come into view.
  useEffect(() => {
    const el = ref.current;
    if (!el || (b.image && b.title)) return;
    if (typeof IntersectionObserver === 'undefined') return enrichBookmark(b);
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        enrichBookmark(b);
      },
      { rootMargin: '200px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [b]);

  const title = b.seriesTitle ?? b.title ?? b.id;
  const sub = [b.seriesTitle && b.title !== b.seriesTitle ? b.title : undefined, episodeLabel(b)]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="bm-card" ref={ref}>
      <button className="bm-pic" onClick={() => onPlay(b)} aria-label={`${title} weiterschauen`}>
        {b.image && !broken ? (
          <img src={b.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        ) : (
          <span className="vod-poster-fallback" aria-hidden="true">
            {title.substring(0, 2).toUpperCase()}
          </span>
        )}
        <span className="bm-play" aria-hidden="true">
          ▶
        </span>
        <ProgressLine percent={percentOf(b)} />
      </button>
      <span className="vod-card-title">{title}</span>
      {sub && <span className="vod-card-sub">{sub}</span>}
      <span className="vod-card-sub">
        {remainingLabel(b)} · {b.provider}
      </span>
      <span className="bm-actions">
        <button onClick={() => onPlay(b, true)}>Von vorn</button>
        <button onClick={() => onRemove(b)}>Entfernen</button>
      </span>
    </div>
  );
}
