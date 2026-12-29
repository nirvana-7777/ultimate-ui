import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ColumnState } from '@/components/epg/ColumnState';
import { FloatingPlayer } from '@/components/epg/FloatingPlayer';
import { ProviderMark } from '@/components/ui/ProviderMark';
import { useEpisodePlayer } from '@/hooks/useEpisodePlayer';
import { useProviderInfo } from '@/lib/providerInfo';
import { loadRecordingProviders } from '@/services/recordingsService';
import { clearSearch, loadMoreHits, startSearch, useSearch, useSearchProviders } from '@/lib/search';
import { treeQueue } from '@/lib/upNext';
import { durationLabel, episodeTag, loadVodPage, setVodShowPaid, type VodCategoryNode, type VodNode, type VodVideo } from '@/tv/vod';

interface Folder {
  node: VodCategoryNode;
  entries: VodNode[];
  cursor: string | null;
  loading: boolean;
  error?: string;
}

/** Search in the providers' VOD catalogues: all of them or one. Series and folders open in place. */
export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const search = useSearch();
  const providerInfo = useProviderInfo();
  const [allKeys, setAllKeys] = useState<string[]>([]);
  const searchable = useSearchProviders(allKeys);
  const keys = useMemo(() => (allKeys.length && searchable ? searchable : []), [allKeys, searchable]);
  const [text, setText] = useState(params.get('q') ?? search.query);
  const [scope, setScope] = useState(params.get('provider') ?? search.scope);
  const [paid, setPaid] = useState(false);
  const [path, setPath] = useState<Folder[]>([]);
  const { player, play, close, playEpisode } = useEpisodePlayer();

  // The same list the other pages use for names and logos.
  useEffect(() => {
    let alive = true;
    void loadRecordingProviders().then((list) => alive && setAllKeys(list.map((p) => p.key)));
    return () => {
      alive = false;
    };
  }, []);

  // A link with ?q= searches as soon as the providers are known.
  useEffect(() => {
    const q = params.get('q');
    if (q && keys.length && q !== search.query) startSearch(q, keys, params.get('provider') ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.length]);

  const run = (withPaid = paid) => {
    setVodShowPaid(withPaid);
    setPath([]);
    const q = text.trim();
    if (!q) return clearSearch();
    setParams(scope ? { q, provider: scope } : { q }, { replace: true });
    startSearch(q, keys, scope);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    run();
  };

  const loadFolder = async (node: VodCategoryNode, depth: number, before: VodNode[], cursor: string | null) => {
    const put = (folder: Folder) =>
      setPath((p) => (p.length > depth && p[depth].node !== node ? p : [...p.slice(0, depth), folder]));
    setPath((p) => [...p.slice(0, depth), { node, entries: before, cursor, loading: true }]);
    try {
      const page = await loadVodPage({ provider: node.provider, contentId: node.id }, cursor);
      put({ node, entries: [...before, ...page.entries], cursor: page.nextCursor, loading: false });
    } catch (e) {
      put({ node, entries: before, cursor, loading: false, error: (e as Error).message });
    }
  };

  const openItem = (v: VodVideo) =>
    void play(
      undefined,
      v.name,
      [v.seriesTitle, episodeTag(v)].filter(Boolean).join(' · ') || undefined,
      { provider: v.provider, id: v.id },
      { provider: v.provider, id: v.id, title: v.name, durationSeconds: v.durationSeconds },
      treeQueue(
        { provider: v.provider, id: v.id, season: v.season, episode: v.episode },
        path.map((f) => f.node.id).reverse().slice(0, 2),
        (next, parents) => playEpisode(next, parents)
      )
    );

  const grid = (entries: VodNode[]) => (
    <div className="bm-grid">
      {entries.map((n) => {
        if (n.kind === 'provider') return null;
        const sub =
          n.kind === 'item'
            ? [n.year, episodeTag(n), durationLabel(n.durationSeconds), n.paid ? 'Kostenpflichtig' : ''].filter(Boolean).join(' · ')
            : n.childCount
              ? `${n.childCount} Einträge`
              : 'Öffnen';
        return (
          <div className="bm-card" key={`${n.provider}:${n.key}`}>
            <button
              className="bm-pic"
              onClick={() => (n.kind === 'item' ? openItem(n) : void loadFolder(n, path.length, [], null))}
              aria-label={`${n.name} ${n.kind === 'item' ? 'abspielen' : 'öffnen'}`}
            >
              {n.logo ? (
                <img src={n.logo} alt="" loading="lazy" referrerPolicy="no-referrer" />
              ) : (
                <span className="vod-poster-fallback" aria-hidden="true">
                  {n.name.substring(0, 2).toUpperCase()}
                </span>
              )}
              <span className="bm-play" aria-hidden="true">
                {n.kind === 'item' ? '▶' : '📁'}
              </span>
            </button>
            <span className="vod-card-title">{n.name}</span>
            <span className="vod-card-sub">{sub}</span>
          </div>
        );
      })}
    </div>
  );

  const folder = path[path.length - 1];
  const hits = search.results.filter((r) => r.status === 'error' || r.entries.length > 0);
  const pending = search.results.filter((r) => r.status === 'pending');

  return (
    <div className="vod-page">
      <form className="vod-toolbar" role="search" onSubmit={submit}>
        <input
          className="vod-search"
          type="search"
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Filme und Serien suchen…"
          aria-label="Suchbegriff"
        />
        <select className="vod-select" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Provider">
          <option value="">Alle Provider</option>
          {keys.map((k) => (
            <option key={k} value={k}>
              {providerInfo(k).label}
            </option>
          ))}
        </select>
        <label className="vod-check">
          <input
            type="checkbox"
            checked={paid}
            onChange={(e) => {
              setPaid(e.target.checked);
              if (search.query) run(e.target.checked);
            }}
          />
          Kostenpflichtige
        </label>
        <button className="btn-date" type="submit" disabled={!keys.length}>
          Suchen
        </button>
      </form>

      <div className="vod-scroll">
        {folder ? (
          <>
            <button className="btn-date" onClick={() => setPath((p) => p.slice(0, -1))}>
              ← Zurück
            </button>
            <h3 className="bm-section">{folder.node.name}</h3>
            {grid(folder.entries)}
            {folder.loading && <p className="vod-more muted">Lädt…</p>}
            {folder.error && <p className="vod-count">{folder.error}</p>}
            {!folder.loading && (folder.cursor || folder.error) && (
              <button className="btn-date" onClick={() => void loadFolder(folder.node, path.length - 1, folder.entries, folder.cursor)}>
                {folder.error ? 'Erneut versuchen' : 'Mehr laden'}
              </button>
            )}
          </>
        ) : !search.query ? (
          <ColumnState icon="🔍" title="Suche" hint="Begriff eingeben und Enter drücken." />
        ) : (
          <>
            <p className="vod-count" aria-live="polite">
              {pending.length
                ? `Warte noch auf: ${pending.map((r) => providerInfo(r.provider).label).join(', ')}`
                : hits.length
                  ? `Ergebnisse für „${search.query}“`
                  : `Keine Treffer für „${search.query}“`}
            </p>
            {hits.map((r) => (
              <section key={r.provider} aria-label={providerInfo(r.provider).label}>
                <h3 className="bm-section">
                  <ProviderMark provider={providerInfo(r.provider)} withName />
                </h3>
                {r.error && <p className="vod-count">{r.error}</p>}
                {grid(r.entries)}
                {r.nextCursor && (
                  <button className="btn-date" onClick={() => void loadMoreHits(r.provider)}>
                    Mehr laden
                  </button>
                )}
              </section>
            ))}
          </>
        )}
      </div>
      <FloatingPlayer state={player} onClose={close} />
    </div>
  );
}
