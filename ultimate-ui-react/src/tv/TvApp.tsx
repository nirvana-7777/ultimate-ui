import type { VodLink } from '@/lib/vodLink';
import type { Program } from '@/lib/types';
import { TvImage } from './components/TvImage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getConfig } from '@/lib/api';
import { clearServerUrl } from '@/lib/platform';
import { EPGService } from '@/services/epgService';
import { createBackend } from './backend';
import { clearCatalog } from './catalogCache';
import {
  useClock,
  useTvCatalog,
  useTvEpg,
  useTvPlayback,
  toTimed,
  useTvPrefs,
} from './data';
import { dispatchNativeKey, installRemote, useMainMenuShortcut, useRemote } from './remote';
import { HistoryLane, LiveLane } from './components/Lanes';
import { VodLane } from './components/VodLane';
import { isRestartEligible } from '@/lib/catchup';
import { SCRUB_COMMIT_MS, useTransport } from './transport';
import { AUDIO_LANGUAGES, AUDIO_QUALITIES } from './tracks';
import { ChannelPanel } from './components/ChannelPanel';
import { Guide } from './components/Guide';
import { ContextMenu, type ContextInfo } from './components/ContextMenu';
import { InfoBanner } from './components/InfoBanner';
import { useUpdate } from '@/lib/update';
import { whenPicture } from '@/lib/pictureGate';
import { traceKey } from '@/lib/zapTrace';
import { MainMenu, SettingsMenu, type MainMenuTarget, type SettingsItem } from './components/MainMenu';
import { NumberEntry, VideoStatus } from './components/Overlays';
import { TransportBar, type TransportKind } from './components/TransportBar';
import { EventsPanel } from './components/EventsPanel';
import { RecordingsPanel } from './components/RecordingsPanel';
import { SearchPanel } from './components/SearchPanel';
import { clearSearch } from '@/lib/search';
import { VodPanel, deepLinkNav, type VodNav } from './components/VodPanel';
import { setVodShowPaid } from './vod';
import { BookmarksPanel, type BookmarksNav } from './components/BookmarksPanel';
import { ResumeDialog, type ResumeChoice } from './components/ResumeDialog';
import { FavoritesPanel, type FavoritesNav } from './components/FavoritesPanel';
import { UpNextCard } from './components/UpNextCard';
import { useTvUpNext } from './useTvUpNext';
import { useTvBookmarks } from './useTvBookmarks';
import { currentOf, rememberContext, treeQueue, type UpNextSource } from '@/lib/upNext';
import {
  acknowledgeEpisode,
  findFavorite,
  loadFavorites,
  markFavoriteSeen,
  removeFavorite as removeSeriesFavorite,
  toggleFavorite as toggleSeriesFavorite,
  useNewEpisodes,
  type Favorite,
  type NewEpisode,
} from '@/lib/favorites';
import { episodeLabel, findBookmark, headline, removeBookmark, type Bookmark } from '@/lib/bookmarks';
import { parseVodMeta } from '@/lib/vodMeta';
import { episodeTag, durationLabel, type VodCategoryNode, type VodVideo } from './vod';
import type { RecordingItem } from '@/lib/recordings';
import type { NativeTracks } from '@/lib/nativePlayer';
import { eventState, type EventItem } from '@/lib/events';
import { GROUP_ALL, GROUP_FAVORITES, GROUP_RECENT, type TvChannel, type TvGroup } from './types';
import './tv.css';

type Layer = 'none' | 'panel' | 'guide' | 'main' | 'events' | 'recordings' | 'vod' | 'search' | 'bookmarks' | 'favorites' | 'resume' | 'settings' | 'number' | 'context' | 'history' | 'epgLane' | 'vodLane';

/** The favourites (and with them "Neu" in the menu) are loaded this long after the start. */
const FAVORITES_DELAY_MS = 30_000;
const BANNER_MS = 5000;
const ZAP_COMMIT_MS = 350;
const TOAST_MS = 2600;
/** A channel counts as watched (history) after this long. */
const RECENT_AFTER_MS = 10_000;
const EXIT_WINDOW_MS = 2000;
/** The channel list refreshes itself in the background: every few hours, and after the TV woke up. */
const CATALOG_REFRESH_MS = 6 * 3_600_000;
const CATALOG_RESUME_MS = 3_600_000;

/**
 * Android TV interface (Live TV). The picture comes from the video backend
 * behind the page; everything here is drawn over it. Web and phone use the
 * normal interface: this component is only mounted on a TV.
 */
export default function TvApp() {
  const service = useMemo(() => {
    const cfg = getConfig();
    return new EPGService({
      timezone: cfg.ui.timezone,
      catchupMaxHours: cfg.catchup.max_hours,
      ultimateBackendPublicUrl: cfg.ultimate_backend.public_url || cfg.ultimate_backend.url,
    });
  }, []);
  const backend = useMemo(() => createBackend(), []);

  const catalog = useTvCatalog(service);
  const prefs = useTvPrefs();
  const epg = useTvEpg(service);
  const playback = useTvPlayback(service, backend);
  const now = useClock();

  const [layer, setLayer] = useState<Layer>('none');
  const [groupId, setGroupId] = useState(GROUP_ALL);
  /** Group the channel list opens on when it was entered from the menu (Favourites); null = the chosen group. */
  const [panelGroup, setPanelGroup] = useState<string | null>(null);
  const [digits, setDigits] = useState('');
  const [bannerOn, setBannerOn] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  /** Channel picked by zapping but not yet started (rapid zapping only starts the last one). */
  const [pending, setPending] = useState<TvChannel | null>(null);
  /** Audio and subtitle tracks for the context menu (null until the player has reported them). */
  const [tracks, setTracks] = useState<NativeTracks | null>(null);

  /** Where the viewer is in the VOD tree: kept while a video plays, so Back returns to the same place. */
  const vodStore = useRef<VodNav | null>(null);
  const bookmarksStore = useRef<BookmarksNav>({ provider: null, sel: 0 });
  /** The list the current video was started from: Back returns there. */
  const favoritesStore = useRef<FavoritesNav>({ provider: null, sel: 0 });
  const videoOrigin = useRef<'vod' | 'bookmarks' | 'favorites' | 'epg'>('vod');
  /** The folders (root first) of the video last picked in the VOD lane. */
  const vodLanePath = useRef<string[]>([]);
  /** What follows the episode that plays: set when an episode starts, asked once while it runs. */
  const upNextSource = useRef<UpNextSource | null>(null);
  const [resume, setResume] = useState<{ item: VodVideo; detail?: string } | null>(null);
  const fromStart = useRef(false);

  const bannerTimer = useRef<number>();
  const toastTimer = useRef<number>();
  const update = useUpdate();
  const zapTimer = useRef<number>();
  const lastZap = useRef(0);
  /** Channel that was on before a run of quick presses: "last channel" goes back there. */
  const burstFrom = useRef<string | null>(null);
  const exitArmed = useRef(false);
  const exitTimer = useRef<number>();
  const started = useRef(false);
  const previousUid = useRef<string | null>(null);
  /** A paused catchup / recording keeps its transport bar on screen. */
  const keepBanner = useRef(false);

  // ------------------------------------------------------------- plumbing

  useEffect(() => installRemote(), []);

  // Subtitles: off unless the viewer switched them on; the native player gets the choice at start and on change.
  useEffect(() => {
    void backend.setSubtitles(prefs.subtitles).catch(() => undefined);
  }, [backend, prefs.subtitles]);

  // Paid content: hidden by default. The VOD pages are cached with the old choice, so they and the position in the tree are dropped.
  useEffect(() => {
    setVodShowPaid(prefs.showPaid);
    vodStore.current = null;
    clearSearch();
  }, [prefs.showPaid]);

  // Preferred audio language and quality: the native player starts every stream with them.
  useEffect(() => {
    void backend.setAudioPreferences(prefs.audioLang, prefs.audioQuality).catch(() => undefined);
  }, [backend, prefs.audioLang, prefs.audioQuality]);

  const { reload: reloadCatalog } = catalog;
  useEffect(() => {
    let last = Date.now();
    const run = () => {
      last = Date.now();
      reloadCatalog();
    };
    const timer = window.setInterval(run, CATALOG_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - last > CATALOG_RESUME_MS) run();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reloadCatalog]);

  // Native UltimateTV splash stays up until the first picture (or loading the channel list failed).
  useEffect(() => {
    if (catalog.loading) return;
    const hide = () => void backend.hideSplash().catch(() => undefined);
    if (catalog.error) hide();
    else void whenPicture(6000).then(hide);
  }, [backend, catalog.loading, catalog.error]);

  useEffect(() => {
    void backend.setRemoteMode(true);
    const off = backend.onKey((key) => dispatchNativeKey(key));
    return () => {
      off();
      void backend.setRemoteMode(false);
    };
  }, [backend]);

  const showToast = useCallback((message: string, ms = TOAST_MS) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), ms);
  }, []);

  const showBanner = useCallback(() => {
    setBannerOn(true);
    window.clearTimeout(bannerTimer.current);
    bannerTimer.current = window.setTimeout(() => {
      if (!keepBanner.current) setBannerOn(false);
    }, BANNER_MS);
  }, []);

  // ----------------------------------------------------------- channel data

  const channels = catalog.channels;

  const groups = useMemo<TvGroup[]>(() => {
    const byUid = new Map(channels.map((c) => [c.uid, c]));
    const pick = (uids: string[]) => uids.map((u) => byUid.get(u)).filter((c): c is TvChannel => !!c);
    const list: TvGroup[] = [];
    const fav = pick(prefs.favorites);
    if (fav.length) list.push({ id: GROUP_FAVORITES, label: 'Favoriten', channels: fav });
    const rec = pick(prefs.recent);
    if (rec.length) list.push({ id: GROUP_RECENT, label: 'Zuletzt gesehen', channels: rec });
    list.push({ id: GROUP_ALL, label: 'Alle Kanäle', channels });
    for (const p of catalog.providers) {
      const own = channels.filter((c) => c.provider === p.key);
      if (own.length) list.push({ id: `p:${p.key}`, label: p.label, channels: own });
    }
    return list;
  }, [channels, catalog.providers, prefs.favorites, prefs.recent]);

  /** Zapping walks the chosen group; "recently watched" reorders itself while you zap, so it uses all channels. */
  const zapList = useMemo(() => {
    const g = groups.find((x) => x.id === groupId && x.id !== GROUP_RECENT);
    return g && g.channels.length ? g.channels : channels;
  }, [groups, groupId, channels]);

  const current = playback.state.channel;
  useTvBookmarks(backend, playback.state, fromStart);
  const upNext = useTvUpNext(
    backend,
    playback.state.vod ? `${playback.state.vod.provider}:${playback.state.vod.id}` : null,
    playback.state.status === 'playing',
    upNextSource
  );
  /** Favourite series with an unseen episode (also starts the background lookup of favourites). */
  const hasNewEpisodes = useNewEpisodes(false).length > 0;
  // Asking every provider for its favourites is slow: not while the TV is still starting up.
  useEffect(() => {
    const timer = window.setTimeout(() => void loadFavorites(), FAVORITES_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);

  /** Catchup, recording or event: everything that is not the live picture of a channel. */
  const nonLive = !!(
    playback.state.catchup ||
    playback.state.recording ||
    playback.state.event ||
    playback.state.vod ||
    playback.state.timeshift
  );
  /** Plain live of a channel whose provider keeps a seekable window: pause / rewind are possible. */
  const canTimeshift =
    !nonLive && !!playback.state.channel && (playback.state.timeshiftSeconds ?? 0) > 0 && playback.state.status === 'playing';
  const transport = useTransport(
    backend,
    nonLive,
    bannerOn,
    `${playback.state.channel?.uid ?? ''}|${playback.state.catchup?.start_time ?? ''}|${playback.state.recording?.key ?? ''}|${playback.state.event?.key ?? ''}|${playback.state.vod?.key ?? ''}|${playback.state.timeshift ? 'ts' : ''}`
  );
  keepBanner.current = nonLive && (transport.status?.playing === false || transport.barFocus);

  const { addRecent } = prefs;
  const watchedUid = current?.uid;
  useEffect(() => {
    if (!watchedUid) return;
    const t = window.setTimeout(() => addRecent(watchedUid), RECENT_AFTER_MS);
    return () => window.clearTimeout(t);
  }, [watchedUid, addRecent]);

  /** The history lane: newest first, without the channel on screen. */
  const history = useMemo(() => {
    const byUid = new Map(channels.map((c) => [c.uid, c]));
    return prefs.recent
      .filter((u) => u !== watchedUid)
      .map((u) => byUid.get(u))
      .filter((c): c is TvChannel => !!c);
  }, [channels, prefs.recent, watchedUid]);

  const favoriteChannels = useMemo(() => channels.filter((c) => prefs.favorites.includes(c.uid)), [channels, prefs.favorites]);

  // ------------------------------------------------------------- actions

  const currentUid = useRef<string | null>(null);
  currentUid.current = playback.state.channel?.uid ?? null;
  const stateRef = useRef(playback.state);
  stateRef.current = playback.state;
  const { playChannel, playRecording, playEvent, playVod } = playback;
  const { markWatched } = prefs;
  const { request: requestEpg } = epg;

  const play = useCallback(
    (channel: TvChannel) => {
      if (currentUid.current && currentUid.current !== channel.uid) previousUid.current = currentUid.current;
      setPending(null);
      requestEpg(channel);
      void playChannel(channel);
      markWatched(channel.uid);
      showBanner();
    },
    [playChannel, markWatched, requestEpg, showBanner]
  );

  /** Channel chosen from the list, the guide or by number. The channel already on screen is not restarted. */
  const select = useCallback(
    (channel: TvChannel) => {
      const st = stateRef.current;
      if (st.channel?.uid === channel.uid && !st.catchup && !st.recording && !st.event && !st.vod && !st.timeshift && st.status !== 'error') {
        setPending(null);
        showBanner();
        return;
      }
      play(channel);
    },
    [play, showBanner]
  );

  const zap = useCallback(
    (delta: number) => {
      if (!zapList.length) return;
      const from = pending ?? current;
      const i = from ? zapList.findIndex((c) => c.uid === from.uid) : -1;
      const target = zapList[(i + delta + zapList.length * 2) % zapList.length];
      if (target.uid === from?.uid) return showBanner();
      traceKey(target.uid);
      window.clearTimeout(zapTimer.current);
      const now = Date.now();
      const quick = now - lastZap.current < ZAP_COMMIT_MS;
      lastZap.current = now;
      if (!quick) {
        // A single press starts at once.
        burstFrom.current = currentUid.current;
        play(target);
        return;
      }
      setPending(target);
      requestEpg(target);
      showBanner();
      zapTimer.current = window.setTimeout(() => {
        const st = stateRef.current;
        // Up and down again: that channel is already starting.
        if (st.channel?.uid === target.uid && !st.catchup && st.status !== 'error') setPending(null);
        else play(target);
        if (burstFrom.current && burstFrom.current !== target.uid) previousUid.current = burstFrom.current;
      }, ZAP_COMMIT_MS);
    },
    [zapList, pending, current, requestEpg, play, showBanner]
  );

  /** Back to the channel watched before this one (also after a restart: the recent list remembers it). */
  const switchToLast = useCallback(() => {
    const uid = previousUid.current ?? prefs.recent.find((u) => u !== currentUid.current) ?? null;
    const prev = uid ? channels.find((c) => c.uid === uid) : undefined;
    if (prev) play(prev);
    else showToast('Kein vorheriger Sender');
  }, [channels, prefs.recent, play, showToast]);

  const toggleFavorite = useCallback(
    (channel: TvChannel) => {
      const added = prefs.toggleFavorite(channel.uid);
      showToast(added ? `${channel.display_name} zu Favoriten hinzugefügt` : `${channel.display_name} aus Favoriten entfernt`);
    },
    [prefs, showToast]
  );

  /** The layer a video was started from; one started in the channel's programme returns to live TV. */
  const returnFromVideo = useCallback(() => {
    const origin = videoOrigin.current;
    setLayer(origin === 'epg' ? 'none' : origin);
  }, []);

  /** Stop / Back on a catchup, recording, event or VOD video: back to the live channel that was on. */
  const backToLive = useCallback(() => {
    const st = stateRef.current;
    if (st.channel) play(st.channel);
    // A video from the VOD tree returns to the tree, at the place it was started from.
    if (st.vod) returnFromVideo();
  }, [play]);

  const seekBy = useCallback(
    (direction: 1 | -1, delayMs?: number) => {
      if (transport.seek(direction, delayMs)) showBanner();
      else showToast('Springen ist bei diesem Stream nicht möglich');
    },
    [transport, showBanner, showToast]
  );

  /** Up on a catchup / recording: the progress bar takes the focus. */
  const focusProgress = useCallback(() => {
    if (transport.focusBar()) showBanner();
    else showToast('Springen ist bei diesem Stream nicht möglich');
  }, [transport, showBanner, showToast]);

  const togglePause = useCallback(() => {
    showBanner();
    void transport.toggle();
  }, [transport, showBanner]);

  /**
   * Live TV pause / rewind: swaps to the provider's DVR-window stream at the same wall-clock time.
   * From then on the transport bar drives it like a catchup, and Back / Stop return to plain live.
   */
  const { enterTimeshift } = playback;
  const startTimeshift = useCallback(
    async (offsetMs: number, paused: boolean) => {
      showBanner();
      const result = await enterTimeshift(offsetMs, paused);
      if (result === 'unsupported') showToast('Timeshift braucht die aktuelle App-Version', 5000);
      else if (result === 'failed') showToast('Timeshift ist für diesen Sender nicht verfügbar');
    },
    [enterTimeshift, showBanner, showToast]
  );

  const refreshTracks = useCallback(() => {
    backend
      .tracks()
      .then(setTracks)
      .catch(() => setTracks({ audio: [], text: [], textEnabled: false }));
  }, [backend]);

  const openContext = useCallback(() => {
    setTracks(null);
    setBannerOn(false);
    setLayer('context');
  }, []);

  // The context menu asks the player for its tracks, and once more shortly after (they can arrive late).
  useEffect(() => {
    if (layer !== 'context') return;
    refreshTracks();
    const t = window.setTimeout(refreshTracks, 1500);
    return () => window.clearTimeout(t);
  }, [layer, refreshTracks]);

  const chooseAudio = useCallback(
    (index: number) => {
      void backend
        .selectAudio(index)
        .catch(() => showToast('Audiospur konnte nicht gewählt werden'))
        .finally(refreshTracks);
    },
    [backend, refreshTracks, showToast]
  );

  const chooseText = useCallback(
    (index: number) => {
      void backend
        .selectText(index)
        .catch(() => showToast('Untertitel konnten nicht gewählt werden'))
        .finally(refreshTracks);
    },
    [backend, refreshTracks, showToast]
  );

  // First start: resume the last channel.
  useEffect(() => {
    if (started.current || channels.length === 0) return;
    started.current = true;
    play(channels.find((c) => c.uid === prefs.lastUid) ?? channels[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels]);

  // A finished catchup programme (or recording, event, video) returns to the live channel.
  useEffect(() => {
    if (
      playback.state.status === 'ended' &&
      (playback.state.catchup || playback.state.recording || playback.state.event || playback.state.vod) &&
      playback.state.channel
    ) {
      // Binge watching: the next episode starts by itself, unless the viewer said no.
      const next = playback.state.vod ? upNext.take() : null;
      if (next) {
        next.start();
        return;
      }
      void playback.playChannel(playback.state.channel);
      if (playback.state.vod) returnFromVideo();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback.state.status]);

  useEffect(
    () => () => {
      window.clearTimeout(bannerTimer.current);
      window.clearTimeout(toastTimer.current);
      window.clearTimeout(zapTimer.current);
      window.clearTimeout(exitTimer.current);
    },
    []
  );

  const closeLayer = useCallback(() => setLayer('none'), []);

  const playRecordingItem = useCallback(
    (item: RecordingItem) => {
      if (item.status === 'PENDING') return showToast('Diese Aufnahme hat noch nicht begonnen');
      if (item.status === 'FAILED') return showToast('Diese Aufnahme ist fehlgeschlagen');
      closeLayer();
      void playRecording(item);
      showToast(`Aufnahme: ${item.title}`, 4000);
    },
    [closeLayer, playRecording, showToast]
  );

  const playEventItem = useCallback(
    (item: EventItem) => {
      const state = eventState(item);
      if (state === 'upcoming') return showToast('Dieses Event hat noch nicht begonnen');
      if (state === 'cancelled') return showToast('Dieses Event wurde abgesagt');
      if (state === 'ended') return showToast('Dieses Event ist beendet');
      closeLayer();
      void playEvent(item);
      showToast(`Event: ${item.title}`, 4000);
    },
    [closeLayer, playEvent, showToast]
  );

  /**
   * Plays a video. parents = the folders it is in (nearest first), when known: the episode after it is
   * then found and offered shortly before the end.
   */
  const startVideo = useCallback(
    (item: VodVideo, parents?: string[]) => {
      closeLayer();
      if (parents?.length) rememberContext(item.provider, item.id, parents);
      acknowledgeEpisode(item.provider, item.id);
      upNextSource.current = treeQueue(currentOf(item), parents, (next, nextParents) => startVideo(next, nextParents));
      void playVod(item);
      showToast(`VOD: ${item.name}`, 4000);
    },
    [closeLayer, playVod, showToast]
  );

  /** OK on a video plays it; a started one continues where it stopped (useTvBookmarks). */
  const openVideo = (item: VodVideo, origin: 'vod' | 'bookmarks' | 'favorites' | 'epg', parents?: string[]) => {
    videoOrigin.current = origin;
    fromStart.current = false;
    startVideo(item, parents);
  };

  /** The VOD version of a programme picked in the channel's programme list. */
  const openProgramVod = (program: Program, link: VodLink) =>
    openVideo(
      {
        kind: 'item',
        key: `v:${link.id}`,
        provider: link.provider,
        id: link.id,
        name: program.title,
        logo: program.image_url || program.icon_url,
        description: program.description,
        genres: [],
        cast: [],
        paid: false,
        free: false,
        meta: parseVodMeta({ description: program.description }),
      },
      'epg'
    );

  /** A new episode of a favourite series (Bookmarks lane, Favorites). */
  const openNew = (n: NewEpisode, origin: 'bookmarks' | 'favorites') =>
    openVideo(
      {
        kind: 'item',
        key: `v:${n.id}`,
        provider: n.provider,
        id: n.id,
        name: n.title,
        logo: n.image,
        description: n.description,
        durationSeconds: n.durationSeconds,
        season: n.season,
        episode: n.episode,
        seriesTitle: n.seriesTitle,
        genres: [],
        cast: [],
        paid: false,
        free: false,
        meta: parseVodMeta({}),
      },
      origin,
      n.parents
    );

  /** A favourite series opens in the VOD tree, on the series itself. */
  const openFavoriteNode = (f: Favorite) => {
    vodStore.current = deepLinkNav(catalog.providers, f.provider, f.id, f.seriesTitle ?? f.title ?? f.id);
    setLayer('vod');
  };

  /** Long OK in the VOD tree: favourite or not. */
  const toggleVodFavorite = (node: VodCategoryNode | VodVideo) => {
    const video = node.kind === 'item' ? node : null;
    toggleSeriesFavorite({
      provider: node.provider,
      id: node.id,
      type: video?.episode ? 'CLIP' : 'PROGRAM',
      title: node.name,
      seriesTitle: video ? video.seriesTitle : node.name,
      image: node.logo,
    })
      .then((on) => showToast(on ? `${node.name} zu Favoriten hinzugefügt` : `${node.name} aus Favoriten entfernt`))
      .catch((e) => showToast((e as Error).message));
  };

  const removeVodFavorite = (f: Favorite) => {
    const name = f.seriesTitle ?? f.title ?? f.id;
    removeSeriesFavorite(f.provider, f.id)
      .then(() => showToast(`${name} aus Favoriten entfernt`))
      .catch((e) => showToast((e as Error).message));
  };

  /** Long OK: only a started title has options. */
  const openOptions = (item: VodVideo, origin: 'vod' | 'bookmarks', detail?: string) => {
    if (!findBookmark(item.provider, item.id)) return;
    videoOrigin.current = origin;
    setResume({ item, detail });
    setLayer('resume');
  };

  const bookmarkVideo = (b: Bookmark): VodVideo => ({
    kind: 'item',
    key: `v:${b.id}`,
    provider: b.provider,
    id: b.id,
    name: headline(b),
    logo: b.image,
    durationSeconds: b.duration,
    season: b.season,
    episode: b.episode,
    seriesTitle: b.seriesTitle,
    genres: [],
    cast: [],
    paid: false,
    free: false,
    meta: parseVodMeta({}),
  });

  const chooseResume = (choice: ResumeChoice) => {
    if (!resume) return;
    const { item } = resume;
    if (choice === 'remove') {
      returnFromVideo();
      void removeBookmark(item.provider, item.id).catch((e) => showToast((e as Error).message));
      return;
    }
    if (choice === 'favorite') {
      returnFromVideo();
      toggleVodFavorite(item);
      return;
    }
    fromStart.current = true;
    startVideo(item);
  };

  const openMainTarget = useCallback(
    (target: MainMenuTarget) => {
      switch (target) {
        case 'channels':
          setPanelGroup(null);
          setLayer('panel');
          break;
        case 'favorites':
          if (prefs.favorites.length === 0) showToast('Noch keine Favoriten');
          else {
            setPanelGroup(GROUP_FAVORITES);
            setLayer('panel');
          }
          break;
        case 'guide':
          setLayer('guide');
          break;
        case 'events':
          setLayer('events');
          break;
        case 'recordings':
          setLayer('recordings');
          break;
        case 'bookmarks':
          setLayer('bookmarks');
          break;
        case 'favs':
          setLayer('favorites');
          break;
        case 'settings':
          setLayer('settings');
          break;
        case 'search':
          setLayer('search');
          break;
        case 'vod':
          // Search results use the VOD panel too: VOD from the menu starts at the tree again.
          if (vodStore.current?.levels[0].title === 'Suche') vodStore.current = null;
          setLayer('vod');
          break;
        default:
          break;
      }
    },
    [prefs.favorites.length, showToast]
  );

  const showPlaybackInfo = useCallback(() => {
    backend
      .info()
      .then((text) => showToast(text, 8000))
      .catch(() => showToast('Wiedergabe-Info nicht verfügbar'));
  }, [backend, showToast]);

  const openMainMenu = useCallback(() => {
    setBannerOn(false);
    setLayer('main');
  }, []);
  useMainMenuShortcut(openMainMenu);

  /** Starts the running programme of the channel on screen from its beginning. */
  const restartCurrent = () => {
    const program = current ? epg.nowNext(current, Date.now()).now?.program : undefined;
    if (!current || !program || !isRestartEligible(program, current)) {
      showToast('Restart für diese Sendung nicht möglich');
      return;
    }
    void playback.playCatchup(current, program);
    showBanner();
  };

  const openLane = (lane: 'history' | 'epgLane' | 'vodLane') => {
    if (lane === 'history' && !history.length && !favoriteChannels.length) return showToast('Noch keine zuletzt gesehenen Sender');
    if (lane === 'epgLane' && !current) return;
    setBannerOn(false);
    setLayer(lane);
  };

  const lookupNumber = (value: string) => channels.find((c) => c.number === Number(value)) ?? null;

  const commitNumber = useCallback(() => {
    const target = lookupNumber(digits);
    setLayer('none');
    setDigits('');
    if (target) select(target);
    else if (digits) showToast(`Kanal ${digits} nicht gefunden`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digits, channels, select, showToast]);

  // ------------------------------------------------------- the TV layer

  useRemote(
    (e) => {
      // The progress bar has the focus: Left / Right move it, OK applies, Down or Back lets it go.
      if (nonLive && transport.barFocus) {
        switch (e.key) {
          case 'left':
            seekBy(-1, SCRUB_COMMIT_MS);
            return true;
          case 'right':
            seekBy(1, SCRUB_COMMIT_MS);
            return true;
          case 'ok':
            transport.commit();
            showBanner();
            return true;
          case 'down':
          case 'back':
            transport.cancel();
            showBanner();
            return true;
          case 'up':
            showBanner();
            return true;
          default:
            transport.cancel();
        }
      }
      // The next-episode card is on screen: OK starts it now, Down cancels the automatic start.
      if (upNext.visible && playback.state.vod) {
        if (e.key === 'ok') {
          upNext.take()?.start();
          return true;
        }
        if (e.key === 'down') {
          upNext.dismiss();
          return true;
        }
      }
      switch (e.key) {
        case 'up':
          if (nonLive) focusProgress();
          else zap(1);
          return true;
        case 'down':
          if (nonLive) showBanner();
          else zap(-1);
          return true;
        case 'channelUp':
          zap(1);
          return true;
        case 'channelDown':
          zap(-1);
          return true;
        case 'ok':
          if (playback.state.status === 'error') playback.retry();
          else if (nonLive) togglePause();
          // A second OK while the banner shows pauses live TV (remotes without a Play/Pause key).
          else if (bannerOn && canTimeshift) void startTimeshift(0, true);
          else showBanner();
          return true;
        case 'okLong':
          openContext();
          return true;
        case 'left':
          if (nonLive) {
            seekBy(-1);
            return true;
          }
          setPanelGroup(null);
          setLayer('panel');
          return true;
        case 'right':
          if (nonLive) seekBy(1);
          else switchToLast();
          return true;
        case 'rewind':
          if (nonLive) seekBy(-1);
          else if (canTimeshift) void startTimeshift(-10_000, false);
          else restartCurrent();
          return true;
        case 'rewindLong':
          restartCurrent();
          return true;
        case 'rightLong':
          openLane('history');
          return true;
        case 'downLong':
          openLane(playback.state.vod ? 'vodLane' : 'epgLane');
          return true;
        case 'fastForward':
          if (nonLive) seekBy(1);
          return nonLive;
        case 'playPause':
          if (nonLive) togglePause();
          else if (canTimeshift) void startTimeshift(0, true);
          return nonLive || canTimeshift;
        case 'stop':
          // No stop button in the bar any more; the remote's Stop key still returns to live.
          if (nonLive) backToLive();
          return nonLive;
        case 'info':
          // Info once: banner. Info again while it shows: decoder / playback details.
          if (bannerOn) showPlaybackInfo();
          else showBanner();
          return true;
        case 'guide':
          setLayer('guide');
          return true;
        case 'menu':
          setLayer('main');
          return true;
        case 'red':
        case 'yellow':
          if (current) toggleFavorite(current);
          return true;
        case 'lastChannel':
          switchToLast();
          return true;
        case 'digit':
          setDigits(String(e.digit));
          setLayer('number');
          return true;
        case 'back':
          if (nonLive && playback.state.channel) {
            // Leaving a catchup, a recording or an event returns to the channel that was on.
            backToLive();
          } else if (bannerOn) {
            setBannerOn(false);
          } else if (exitArmed.current) {
            void backend.stop();
            void backend.exit();
          } else {
            exitArmed.current = true;
            showToast('Zum Beenden nochmals „Zurück“ drücken');
            window.clearTimeout(exitTimer.current);
            exitTimer.current = window.setTimeout(() => {
              exitArmed.current = false;
            }, EXIT_WINDOW_MS);
          }
          return true;
        default:
          return false;
      }
    },
    // In a video only Down can be held (Left / Right keep seeking), and not while the progress bar has the focus.
    {
      modal: false,
      active: layer === 'none',
      holds: !nonLive ? ['left', 'right', 'down', 'rewind'] : playback.state.vod && !transport.barFocus ? ['down'] : [],
    }
  );

  const langIdx = Math.max(0, AUDIO_LANGUAGES.findIndex((l) => l.code === prefs.audioLang));
  const qualityIdx = Math.max(0, AUDIO_QUALITIES.findIndex((q) => q.value === prefs.audioQuality));

  const settingsItems: SettingsItem[] = [
    { label: 'Untertitel', value: prefs.subtitles ? 'An' : 'Aus', action: () => prefs.setSubtitles(!prefs.subtitles) },
    { label: 'Kostenpflichtige Inhalte', value: prefs.showPaid ? 'An' : 'Aus', action: () => prefs.setShowPaid(!prefs.showPaid) },
    {
      label: 'Bevorzugte Sprache',
      value: AUDIO_LANGUAGES.find((l) => l.code === prefs.audioLang)?.label ?? prefs.audioLang,
      action: () => prefs.setAudioLang(AUDIO_LANGUAGES[(langIdx + 1) % AUDIO_LANGUAGES.length].code),
      previous: () => prefs.setAudioLang(AUDIO_LANGUAGES[(langIdx - 1 + AUDIO_LANGUAGES.length) % AUDIO_LANGUAGES.length].code),
    },
    {
      label: 'Audioqualität',
      value: AUDIO_QUALITIES[qualityIdx].label,
      action: () => prefs.setAudioQuality(AUDIO_QUALITIES[(qualityIdx + 1) % AUDIO_QUALITIES.length].value),
      previous: () => prefs.setAudioQuality(AUDIO_QUALITIES[(qualityIdx - 1 + AUDIO_QUALITIES.length) % AUDIO_QUALITIES.length].value),
    },
    ...(backend.native
      ? [
          {
            label: 'Server ändern',
            action: () => {
              void backend.stop();
              clearServerUrl();
              clearCatalog();
              window.location.reload();
            },
          },
        ]
      : []),
    {
      label: 'App-Version',
      value: update.busy
        ? 'Lädt…'
        : update.info?.available
          ? `${update.info.latest} installieren`
          : update.info?.current ?? 'Nach Updates suchen',
      action: () => {
        if (update.busy) return;
        const fail = (err: Error) => showToast(err.message);
        if (update.info?.available) update.install(update.info).catch(fail);
        else update.check().then((r) => r && !r.available && showToast('UltimateTV ist aktuell')).catch(fail);
      },
    },
  ];

  // ---------------------------------------------------------------- render

  const shown = pending ?? current;

  const st = playback.state;
  const transportKind: TransportKind = st.timeshift
    ? 'timeshift'
    : st.recording
      ? 'recording'
      : st.event
        ? 'event'
        : st.vod
          ? 'vod'
          : 'catchup';
  const transportTitle = st.timeshift
    ? (st.channel?.display_name ?? '')
    : (st.recording?.title ?? st.event?.title ?? st.vod?.name ?? st.catchup?.title ?? '');
  const transportMeta = st.timeshift
    ? 'Zurück zu Live: Zurück-Taste'
    : st.recording
    ? (st.recording.channelName ?? '')
    : st.event
      ? [st.event.subtitle, st.event.channel].filter(Boolean).join(' · ')
      : st.vod
        ? [st.vod.seriesTitle, episodeTag(st.vod), durationLabel(st.vod.durationSeconds)].filter(Boolean).join(' · ')
        : [st.channel?.display_name, st.catchup?.start_time_local].filter(Boolean).join(' · ');

  // The programme the context menu describes: the catchup programme, or what runs on the channel now.
  const contextItem = st.catchup ? toTimed([st.catchup])[0] ?? null : st.recording || st.event || st.vod || !current ? null : epg.nowNext(current, now).now;
  const contextInfo: ContextInfo | null = st.recording
    ? { title: st.recording.title, subtitle: [st.recording.episodeName, st.recording.channelName].filter(Boolean).join(' · '), description: st.recording.plot }
    : st.event
      ? { title: st.event.title, subtitle: st.event.subtitle || st.event.channel, description: st.event.description }
      : st.vod
        ? {
            title: st.vod.name,
            subtitle: [st.vod.seriesTitle, episodeTag(st.vod), st.vod.year].filter(Boolean).join(' · '),
            description: st.vod.description,
          }
        : null;

  return (
    <div className="tv-root">
      {catalog.loading && (
        <div className="tv-splash">
          <div className="tv-spinner" />
          <p>Kanäle werden geladen …</p>
        </div>
      )}

      {!catalog.loading && catalog.error && (
        <div className="tv-splash" role="alert">
          <h2>{catalog.error}</h2>
          <p>
            <b>Menü</b> öffnet die Optionen
          </p>
        </div>
      )}

      {!catalog.loading && !catalog.error && <VideoStatus state={playback.state} />}

      <TransportBar
        visible={nonLive && bannerOn && layer === 'none'}
        kind={transportKind}
        art={st.vod?.meta?.art}
        title={transportTitle}
        meta={transportMeta}
        channel={st.catchup || st.timeshift ? st.channel : null}
        status={transport.status}
        positionMs={transport.positionMs}
        flash={transport.flash}
        scrubbing={transport.barFocus}
      />

      <InfoBanner
        visible={!nonLive && bannerOn && layer === 'none'}
        channel={shown}
        catchup={pending ? null : playback.state.catchup}
        favorite={!!shown && prefs.favorites.includes(shown.uid)}
        epg={epg}
        now={now}
      />

      {layer === 'panel' && (
        <ChannelPanel
          service={service}
          groups={groups}
          initialGroupId={panelGroup ?? groupId}
          currentUid={current?.uid ?? null}
          favorites={prefs.favorites}
          epg={epg}
          now={now}
          onPlay={(channel, gid) => {
            setGroupId(gid);
            closeLayer();
            select(channel);
          }}
          onPlayCatchup={(channel, program) => {
            closeLayer();
            prefs.markWatched(channel.uid);
            void playback.playCatchup(channel, program);
            showBanner();
          }}
          onPlayVod={openProgramVod}
          onNotice={showToast}
          onToggleFavorite={toggleFavorite}
          onGuide={() => setLayer('guide')}
          onMainMenu={() => setLayer('main')}
          onClose={closeLayer}
        />
      )}

      {layer === 'guide' && (
        <Guide
          channels={channels}
          startUid={current?.uid ?? null}
          favorites={prefs.favorites}
          epg={epg}
          now={now}
          backend={backend}
          onPlayLive={(channel) => {
            closeLayer();
            select(channel);
          }}
          onPlayCatchup={(channel, program) => {
            closeLayer();
            prefs.markWatched(channel.uid);
            void playback.playCatchup(channel, program);
            showBanner();
          }}
          onToggleFavorite={toggleFavorite}
          onNotice={showToast}
          onClose={closeLayer}
        />
      )}

      {layer === 'history' && (
        <HistoryLane
          history={history}
          favorites={favoriteChannels}
          providers={catalog.providers}
          epg={epg}
          now={now}
          onPlay={(channel) => {
            closeLayer();
            select(channel);
          }}
          onClose={closeLayer}
        />
      )}

      {layer === 'epgLane' && current && (
        <LiveLane
          service={service}
          channel={current}
          channels={channels}
          providers={catalog.providers}
          epg={epg}
          now={now}
          onPlayLive={(channel) => {
            closeLayer();
            select(channel);
          }}
          onPlayCatchup={(channel, program) => {
            closeLayer();
            prefs.markWatched(channel.uid);
            void playback.playCatchup(channel, program);
            showBanner();
          }}
          onPlayVod={openProgramVod}
          onNotice={showToast}
          onClose={closeLayer}
        />
      )}

      {layer === 'vodLane' && st.vod && (
        <VodLane
          key={`${st.vod.provider}:${st.vod.id}`}
          playing={st.vod}
          providers={catalog.providers}
          nav={vodStore.current}
          lastPath={vodLanePath.current}
          onPlay={(item, path) => {
            vodLanePath.current = path;
            // Nearest first, without the provider's root: the form the next-episode queue expects.
            const parents = path.filter(Boolean).reverse().slice(0, 2);
            openVideo(item, videoOrigin.current, parents);
          }}
          onClose={closeLayer}
        />
      )}

      {layer === 'context' && st.vod?.meta?.art.clearlogo && (
        <div className="tv-clearlogo is-visible" aria-hidden="true">
          <TvImage key={st.vod.meta.art.clearlogo} url={st.vod.meta.art.clearlogo} widthRem={26} />
        </div>
      )}
      {layer === 'context' && st.vod?.meta?.art.poster && (
        <TvImage key={st.vod.meta.art.poster} url={st.vod.meta.art.poster} widthRem={18} className="tv-ctx-poster" />
      )}

      {layer === 'context' && (
        <ContextMenu
          channel={st.recording || st.event || st.vod ? null : current}
          item={contextItem}
          info={contextInfo}
          tracks={tracks}
          now={now}
          onSelectAudio={chooseAudio}
          onSelectText={chooseText}
          onClose={closeLayer}
          picture={st.vod ? st.vod.logo ?? st.vod.meta?.art.fanart ?? st.vod.meta?.art.banner : undefined}
        />
      )}

      {layer === 'main' && <MainMenu onSelect={openMainTarget} onClose={closeLayer} fresh={hasNewEpisodes} update={update.info?.available} />}

      {layer === 'events' && (
        <EventsPanel
          showPaid={prefs.showPaid}
          providers={catalog.providers}
          onPlay={playEventItem}
          onMainMenu={() => setLayer('main')}
          onClose={closeLayer}
        />
      )}

      {layer === 'recordings' && (
        <RecordingsPanel
          providers={catalog.providers}
          onPlay={playRecordingItem}
          onMainMenu={() => setLayer('main')}
          onClose={closeLayer}
        />
      )}

      {layer === 'search' && (
        <SearchPanel
          providers={catalog.providers}
          onOpen={(nav) => {
            vodStore.current = nav;
            setLayer('vod');
          }}
          onMainMenu={() => setLayer('main')}
          onClose={closeLayer}
        />
      )}

      {layer === 'vod' && (
        <VodPanel
          providers={catalog.providers}
          store={vodStore}
          onPlay={(item, parents) => openVideo(item, 'vod', parents)}
          onOptions={(item) => openOptions(item, 'vod')}
          onFavorite={toggleVodFavorite}
          onMainMenu={() => setLayer('main')}
          onClose={() => (vodStore.current?.levels[0].title === 'Suche' ? setLayer('search') : closeLayer())}
        />
      )}

      {layer === 'bookmarks' && (
        <BookmarksPanel
          providers={catalog.providers}
          store={bookmarksStore}
          onOpen={(b) => openVideo(bookmarkVideo(b), 'bookmarks')}
          onOptions={(b) => openOptions(bookmarkVideo(b), 'bookmarks', episodeLabel(b) || undefined)}
          onOpenNew={(n) => openNew(n, 'bookmarks')}
          onSeenNew={(n) => {
            markFavoriteSeen(n.provider, n.favoriteId);
            showToast(`${n.seriesTitle ?? n.title}: als gesehen markiert`);
          }}
          onMainMenu={() => setLayer('main')}
          onClose={closeLayer}
        />
      )}

      {layer === 'favorites' && (
        <FavoritesPanel
          providers={catalog.providers}
          store={favoritesStore}
          onOpenNew={(n) => openNew(n, 'favorites')}
          onOpenNode={openFavoriteNode}
          onRemove={removeVodFavorite}
          onMainMenu={() => setLayer('main')}
          onClose={closeLayer}
        />
      )}

      {layer === 'resume' && resume && (
        <ResumeDialog
          title={resume.item.name}
          detail={resume.detail}
          favorite={videoOrigin.current === 'vod' ? !!findFavorite(resume.item.provider, resume.item.id) : undefined}
          onChoose={chooseResume}
          onClose={() => returnFromVideo()}
        />
      )}

      {layer === 'settings' && <SettingsMenu items={settingsItems} onClose={() => setLayer('main')} />}

      {layer === 'number' && (
        <NumberEntry
          digits={digits}
          match={lookupNumber(digits)}
          onDigit={(d) => setDigits((cur) => (cur.length >= 4 ? String(d) : cur + d))}
          onCommit={commitNumber}
          onCancel={() => {
            setDigits('');
            closeLayer();
          }}
        />
      )}

      {upNext.visible && upNext.entry && upNext.secondsLeft !== null && layer === 'none' && (
        <UpNextCard entry={upNext.entry} secondsLeft={upNext.secondsLeft} raised={bannerOn} />
      )}

      {toast && <div className="tv-toast">{toast}</div>}
    </div>
  );
}
