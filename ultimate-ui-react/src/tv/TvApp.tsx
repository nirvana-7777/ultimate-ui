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
  useTvPrefs,
} from './data';
import { dispatchNativeKey, installRemote, useRemote } from './remote';
import { ChannelPanel } from './components/ChannelPanel';
import { Guide } from './components/Guide';
import { InfoBanner } from './components/InfoBanner';
import { MainMenu, SettingsMenu, type MainMenuTarget } from './components/MainMenu';
import { MenuOverlay, NumberEntry, VideoStatus, type MenuItem } from './components/Overlays';
import { GROUP_ALL, GROUP_FAVORITES, GROUP_RECENT, type TvChannel, type TvGroup } from './types';
import './tv.css';

type Layer = 'none' | 'panel' | 'guide' | 'menu' | 'main' | 'settings' | 'number';

const BANNER_MS = 5000;
const ZAP_COMMIT_MS = 350;
const TOAST_MS = 2600;
const EXIT_WINDOW_MS = 2000;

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
  const [digits, setDigits] = useState('');
  const [bannerOn, setBannerOn] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  /** Channel picked by zapping but not yet started (rapid zapping only starts the last one). */
  const [pending, setPending] = useState<TvChannel | null>(null);

  const bannerTimer = useRef<number>();
  const toastTimer = useRef<number>();
  const zapTimer = useRef<number>();
  const exitArmed = useRef(false);
  const exitTimer = useRef<number>();
  const started = useRef(false);
  const previousUid = useRef<string | null>(null);

  // ------------------------------------------------------------- plumbing

  useEffect(() => installRemote(), []);

  // Subtitles: off unless the viewer switched them on; the native player gets the choice at start and on change.
  useEffect(() => {
    void backend.setSubtitles(prefs.subtitles).catch(() => undefined);
  }, [backend, prefs.subtitles]);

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
    bannerTimer.current = window.setTimeout(() => setBannerOn(false), BANNER_MS);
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

  // ------------------------------------------------------------- actions

  const currentUid = useRef<string | null>(null);
  currentUid.current = playback.state.channel?.uid ?? null;
  const stateRef = useRef(playback.state);
  stateRef.current = playback.state;
  const { playChannel } = playback;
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
      if (st.channel?.uid === channel.uid && !st.catchup && st.status !== 'error') {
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
      setPending(target);
      requestEpg(target);
      showBanner();
      window.clearTimeout(zapTimer.current);
      zapTimer.current = window.setTimeout(() => play(target), ZAP_COMMIT_MS);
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

  // First start: resume the last channel.
  useEffect(() => {
    if (started.current || channels.length === 0) return;
    started.current = true;
    play(channels.find((c) => c.uid === prefs.lastUid) ?? channels[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels]);

  // A finished catchup programme returns to the live channel.
  useEffect(() => {
    if (playback.state.status === 'ended' && playback.state.catchup && playback.state.channel) {
      void playback.playChannel(playback.state.channel);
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

  const openMainTarget = useCallback(
    (target: MainMenuTarget) => {
      if (target === 'channels') setLayer('panel');
      else if (target === 'settings') setLayer('settings');
      else {
        // Recordings and VOD have no TV screens yet: the entries are in place, the screens follow.
        setLayer('none');
        showToast(target === 'vod' ? 'VOD ist auf dem Fernseher noch nicht verfügbar' : 'Aufnahmen sind auf dem Fernseher noch nicht verfügbar');
      }
    },
    [showToast]
  );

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
      switch (e.key) {
        case 'up':
        case 'channelUp':
          zap(1);
          return true;
        case 'down':
        case 'channelDown':
          zap(-1);
          return true;
        case 'ok':
          if (playback.state.status === 'error') playback.retry();
          else showBanner();
          return true;
        case 'left':
          setLayer('panel');
          return true;
        case 'right':
          switchToLast();
          return true;
        case 'info':
          showBanner();
          return true;
        case 'guide':
          setLayer('guide');
          return true;
        case 'menu':
          setLayer('menu');
          return true;
        case 'red':
        case 'yellow':
        case 'okLong':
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
          if (bannerOn) {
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
    { modal: false, active: layer === 'none' }
  );

  const menuItems: MenuItem[] = [
    ...(current
      ? [
          {
            label: prefs.favorites.includes(current.uid) ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen',
            action: () => toggleFavorite(current),
          },
        ]
      : []),
    { label: 'Programmführer', action: () => setLayer('guide') },
    { label: 'Kanalliste neu laden', action: catalog.reload },
    {
      label: 'Wiedergabe-Info',
      action: () => {
        backend
          .info()
          .then((text) => showToast(text, 8000))
          .catch(() => showToast('Wiedergabe-Info nicht verfügbar'));
      },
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
      label: 'App beenden',
      action: () => {
        void backend.stop();
        void backend.exit();
      },
    },
    { label: 'Schließen', action: () => undefined },
  ];

  // ---------------------------------------------------------------- render

  const shown = pending ?? current;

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

      <InfoBanner
        visible={bannerOn && layer === 'none'}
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
          initialGroupId={groupId}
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

      {layer === 'menu' && <MenuOverlay items={menuItems} onClose={closeLayer} />}

      {layer === 'main' && <MainMenu onSelect={openMainTarget} onClose={closeLayer} />}

      {layer === 'settings' && (
        <SettingsMenu subtitles={prefs.subtitles} onSubtitles={prefs.setSubtitles} onClose={() => setLayer('main')} />
      )}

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

      {toast && <div className="tv-toast">{toast}</div>}
    </div>
  );
}
