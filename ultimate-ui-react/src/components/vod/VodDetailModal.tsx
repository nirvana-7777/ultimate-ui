import { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { FskBadge } from '@/components/ui/FskBadge';
import { vodService } from '@/services/vodService';
import { formatDuration, playableUrl } from '@/lib/vod';
import type { VodEpisode, VodItem } from '@/lib/vod';
import { PersonLane } from '@/components/epg/PersonLane';
import { lanePeople, textCredits } from '@/lib/people';
import { availability, communityLabel, tierLabel, vodCredits, vodTechLabels } from '@/lib/vodMeta';
import type { VodMeta } from '@/lib/vodMeta';
import { AccessBadge } from './VodCard';
import { ProgressLine } from './ProgressLine';
import { clock, findBookmark, percentOf, useBookmarks } from '@/lib/bookmarks';
import type { PlayVod } from '@/hooks/useVodPlayer';
import { pickNext, type UpNextSource } from '@/lib/upNext';
import { toggleFavorite, useIsFavorite } from '@/lib/favorites';
import { useToast } from '@/lib/toast';
import { downloadTs, safeFilename } from '@/lib/download';

interface Props {
  item: VodItem | null;
  provider: string | null;
  includePriced: boolean;
  onClose: () => void;
  onPlay: PlayVod;
}

function PlayButton({
  target,
  onPlay,
  small,
  canResolveDrm,
  label = '▶ Play',
}: {
  target: { manifestUrl?: string; drm: boolean; dynamic: boolean };
  onPlay: () => void;
  small?: boolean;
  label?: string;
  /** Provider and id are known, so a DRM stream can be fetched via /manifest + /manifest/url. */
  canResolveDrm: boolean;
}) {
  if (playableUrl(target) || (target.drm && !target.dynamic && canResolveDrm)) {
    return (
      <button className={`btn-play ${small ? 'vod-btn-small' : ''}`} onClick={onPlay}>
        {label}
      </button>
    );
  }
  const why = target.drm
    ? 'DRM-geschützt – im Browser nicht abspielbar'
    : target.dynamic
    ? 'Dynamisches Manifest – im Browser nicht abspielbar'
    : 'Kein Stream hinterlegt';
  return (
    <span className="vod-noplay" title={why}>
      {target.drm ? '🔒 DRM' : '—'}
    </span>
  );
}

export function VodDetailModal({ item, provider, includePriced, onClose, onPlay }: Props) {
  const [episodes, setEpisodes] = useState<VodEpisode[]>([]);
  const [epTotal, setEpTotal] = useState(0);
  const [epLoading, setEpLoading] = useState(false);
  const [epError, setEpError] = useState<string | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  useBookmarks(); // re-render when a position changes
  // Backend details (people, languages, availability ...) arrive after the modal is open.
  const [meta, setMeta] = useState<VodMeta | null>(null);
  const backendProvider = item?.providers[0] ?? provider;
  const favProvider = provider ?? item?.providers[0];
  const isFavorite = useIsFavorite(favProvider ?? undefined, item?.id);
  const { showToast } = useToast();
  const toggleFav = () => {
    if (!item || !favProvider) return;
    toggleFavorite({ provider: favProvider, id: item.id, type: 'PROGRAM', title: item.title, seriesTitle: item.kind === 'show' ? item.title : undefined, image: item.poster })
      .then((on) => showToast(on ? `${item.title} zu Favoriten hinzugefügt` : `${item.title} aus Favoriten entfernt`, 'success'))
      .catch((e) => showToast((e as Error).message, 'warning'));
  };

  useEffect(() => {
    setMeta(null);
    if (!item || item.kind !== 'movie' || !backendProvider || !item.id) return;
    const c = new AbortController();
    vodService
      .detail(backendProvider, item.id, c.signal)
      .then((m) => !c.signal.aborted && setMeta(m))
      .catch(() => undefined); // the crawler data is enough, details are a bonus
    return () => c.abort();
  }, [item, backendProvider]);

  useEffect(() => {
    setEpisodes([]);
    setEpTotal(0);
    setSeason(null);
    setEpError(null);
    if (!item || item.kind !== 'show') return;
    const c = new AbortController();
    setEpLoading(true);
    vodService
      .episodes(item.id, { provider, includePriced }, c.signal)
      .then((p) => {
        setEpisodes(p.items);
        setEpTotal(p.total);
        setSeason(p.items.length ? Math.min(...p.items.map((e) => e.season)) : null);
      })
      .catch((e) => (e as any)?.name !== 'AbortError' && setEpError((e as Error).message))
      .finally(() => !c.signal.aborted && setEpLoading(false));
    return () => c.abort();
  }, [item, provider, includePriced]);

  const seasons = useMemo(
    () => Array.from(new Set(episodes.map((e) => e.season))).sort((a, b) => a - b),
    [episodes]
  );
  const visible = useMemo(
    () => episodes.filter((e) => e.season === season).sort((a, b) => a.episode - b.episode),
    [episodes, season]
  );

  const people = useMemo(() => (meta ? lanePeople(vodCredits(meta)) : []), [meta]);
  const avail = meta ? availability(meta) : null;
  const tech = meta ? vodTechLabels(meta) : [];
  const community = meta ? communityLabel(meta) : undefined;
  const hero = meta?.art.banner ?? meta?.art.fanart;
  const plot = meta?.description && meta.description.length > (item?.plot?.length ?? 0) ? meta.description : item?.plot;

  // Same rows as the EPG details; with portraits the person lane replaces the Regie/Besetzung text.
  const creditRows: [string, string | undefined][] =
    meta && people.length === 0
      ? textCredits(vodCredits(meta)).map((l) => [l.label, l.value] as [string, string])
      : meta
        ? []
        : [
            ['Regie', item?.director],
            ['Besetzung', item?.cast.join(', ')],
          ];
  const details: [string, string | undefined][] = item
    ? [
        ['Genre', (meta?.genres.length ? meta.genres : item.genres).join(', ')],
        ['Land', meta?.countries.join(', ')],
        ...creditRows,
        ['Sprache', item.language],
        ['Provider', item.providers.join(', ')],
        ['IMDb', item.imdbId],
        ['TMDb', item.tmdbId],
      ]
    : [];
  const trailer = item?.trailerUrl ?? meta?.trailerUrl;

  /** Unencrypted titles only; the server checks the manifest again. */
  const downloadButton = (
    x: { drm: boolean; dynamic: boolean },
    provider: string | undefined,
    id: string | undefined,
    name: string,
    small?: boolean
  ) => {
    if (x.drm || x.dynamic || !provider || !id) return null;
    const download = () => {
      const filename = safeFilename(name);
      const params = new URLSearchParams({ provider, id, filename });
      void downloadTs(`/api/proxy/vod/download?${params}`, filename, showToast, 'Download für diesen Titel nicht verfügbar');
    };
    return (
      <button className={`btn-play btn-download ${small ? 'vod-btn-small' : ''}`} onClick={download}>
        ⬇ Download
      </button>
    );
  };

  const epProvider = (e: VodEpisode) => e.provider || item?.providers[0];
  const epPlayable = (e: VodEpisode) =>
    playableUrl(e) || (e.drm && !e.dynamic && !!epProvider(e) && !!e.id);

  /** Plays one episode; what follows is looked up in the list the viewer is looking at. */
  const playEpisode = (e: VodEpisode) => {
    if (!item) return;
    const p = epProvider(e);
    const tag = (x: VodEpisode) => `S${String(x.season).padStart(2, '0')}E${String(x.episode).padStart(2, '0')}`;
    const upNext: UpNextSource = async () => {
      const next = pickNext(episodes, e);
      if (!next || !epPlayable(next)) return null;
      return {
        key: next.key,
        title: next.title || `Episode ${next.episode}`,
        subtitle: `${item.title} · ${tag(next)}`,
        image: item.poster,
        description: next.plot,
        durationSeconds: next.durationSeconds,
        start: () => playEpisode(next),
      };
    };
    void onPlay(
      e.manifestUrl,
      `${item.title} · ${tag(e)}`,
      e.title,
      e.drm ? { provider: p!, id: e.id } : undefined,
      p ? { provider: p, id: e.id, title: e.title || item.title, durationSeconds: e.durationSeconds } : undefined,
      upNext
    );
  };

  return (
    <Modal open={!!item} onClose={onClose} maxWidth={900}>
      {item && (
        <>
          <div className="modal-header">
            <h3>
              {item.title}
              {meta?.originalTitle && <span className="vod-original-title"> ({meta.originalTitle})</span>}
            </h3>
            <button className="modal-close" onClick={onClose} aria-label="Schließen">
              ×
            </button>
          </div>
          <div className="modal-body">
            {hero && (
              <div className="vod-hero" key={hero}>
                <img className="vod-hero-bg" src={hero} alt="" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.parentElement!.style.display = 'none')} />
                {meta?.art.clearlogo && (
                  <img className="vod-hero-logo" src={meta.art.clearlogo} alt="" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.display = 'none')} />
                )}
              </div>
            )}
            <div className="modal-body-content">
              <div className="modal-program-header">
                {item.poster && (
                  <img
                    className="modal-program-image"
                    src={item.poster}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={(e) => (e.currentTarget.style.display = 'none')}
                  />
                )}
                <div className="modal-program-info">
                  <div className="modal-program-meta">
                    {(item.year ?? meta?.year) && <span className="vod-chip">{item.year ?? meta?.year}</span>}
                    {formatDuration(item.durationSeconds ?? meta?.durationSeconds) && (
                      <span className="vod-chip">{formatDuration(item.durationSeconds ?? meta?.durationSeconds)}</span>
                    )}
                    <FskBadge rating={item.rating ?? meta?.rating} />
                    {meta?.kids && <span className="vod-chip">Kinder</span>}
                    {community && <span className="vod-chip">{community}</span>}
                    <AccessBadge access={item.access} price={item.price} tier={meta ? tierLabel(meta) : undefined} />
                    {tech.map((t) => (
                      <span key={t} className="vod-chip">
                        {t}
                      </span>
                    ))}
                  </div>
                  {avail && <div className={`vod-availability ${avail.soon ? 'is-soon' : ''}`}>{avail.text}</div>}
                  {plot && <p className="modal-program-description">{plot}</p>}
                  <div className="modal-program-details">
                    {details
                      .filter(([, v]) => !!v)
                      .map(([label, v]) => (
                        <div className="detail-item" key={label}>
                          <span className="detail-label">{label}</span>
                          <span className="detail-value">{v}</span>
                        </div>
                      ))}
                  </div>
                  {people.length > 0 && <PersonLane people={people} />}
                  {item.kind === 'movie' && (
                    <div className="modal-actions vod-actions">
                      {(() => {
                        const bm = findBookmark(item.providers, item.id);
                        const provider = bm?.provider ?? item.providers[0];
                        const start = (fromStart: boolean) =>
                          onPlay(
                            item.manifestUrl,
                            item.title,
                            item.year ? String(item.year) : undefined,
                            item.drm ? { provider, id: item.id } : undefined,
                            provider
                              ? { provider, id: item.id, title: item.title, durationSeconds: item.durationSeconds, fromStart }
                              : undefined
                          );
                        const canDrm = !!item.providers[0] && !!item.id;
                        return (
                          <>
                            <PlayButton
                              target={item}
                              canResolveDrm={canDrm}
                              label={bm ? `▶ Weiterschauen ab ${clock(bm.position)}` : undefined}
                              onPlay={() => start(false)}
                            />
                            {bm && (playableUrl(item) || (item.drm && !item.dynamic && canDrm)) && (
                              <button className="btn-reminder" onClick={() => start(true)}>
                                Von vorn
                              </button>
                            )}
                            {downloadButton(item, item.providers[0], item.id, item.title)}
                          </>
                        );
                      })()}
                      {trailer && (
                        <a className="btn-reminder" href={trailer} target="_blank" rel="noreferrer noopener">
                          Trailer ↗
                        </a>
                      )}
                    </div>
                  )}
                  {favProvider && (
                    <div className="modal-actions vod-actions">
                      <button className="btn-reminder" onClick={toggleFav} aria-pressed={isFavorite}>
                        {isFavorite ? '★ In Favoriten' : '☆ Zu Favoriten'}
                      </button>
                    </div>
                  )}
                  {meta?.copyright && <div className="vod-copyright">© {meta.copyright}</div>}
                </div>
              </div>

              {item.kind === 'show' && (
                <div className="vod-episodes">
                  {epLoading ? (
                    <p className="muted">Episoden werden geladen…</p>
                  ) : epError ? (
                    <p className="vod-error">Episoden konnten nicht geladen werden: {epError}</p>
                  ) : episodes.length === 0 ? (
                    <p className="muted">
                      Keine Episoden gefunden
                      {!includePriced ? ' (kostenpflichtige Inhalte sind ausgeblendet).' : '.'}
                    </p>
                  ) : (
                    <>
                      <div className="vod-seasons" role="tablist">
                        {seasons.map((s) => (
                          <button
                            key={s}
                            role="tab"
                            aria-selected={s === season}
                            className={`btn-date ${s === season ? 'active' : ''}`}
                            onClick={() => setSeason(s)}
                          >
                            {s === 0 ? 'Specials' : `Staffel ${s}`}
                          </button>
                        ))}
                      </div>
                      <ul className="vod-episode-list">
                        {visible.map((e) => (
                          <li key={e.key} className="vod-episode">
                            <span className="vod-ep-num">{e.episode ? `E${String(e.episode).padStart(2, '0')}` : '—'}</span>
                            <span className="vod-ep-body">
                              <span className="vod-ep-title">{e.title || `Episode ${e.episode}`}</span>
                              {e.plot && <span className="vod-ep-plot">{e.plot}</span>}
                              {(() => {
                                const pct = percentOf(findBookmark(e.provider || item.providers, e.id));
                                return pct !== undefined ? (
                                  <span className="vod-ep-progress">
                                    <ProgressLine percent={pct} />
                                  </span>
                                ) : null;
                              })()}
                            </span>
                            <span className="vod-ep-meta">{formatDuration(e.durationSeconds)}</span>
                            <AccessBadge access={e.access} price={e.price} />
                            <PlayButton
                              small
                              target={e}
                              canResolveDrm={!!(e.provider || item.providers[0]) && !!e.id}
                              onPlay={() => playEpisode(e)}
                            />
                            {downloadButton(
                              e,
                              epProvider(e),
                              e.id,
                              `${item.title}_S${String(e.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')}_${e.title ?? ''}`,
                              true
                            )}
                          </li>
                        ))}
                      </ul>
                      {epTotal > episodes.length && (
                        <p className="muted">
                          {episodes.length} von {epTotal} Episoden geladen.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
