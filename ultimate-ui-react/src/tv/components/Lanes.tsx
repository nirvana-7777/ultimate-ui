import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isCatchupEligible } from '@/lib/catchup';
import type { Program } from '@/lib/types';
import { fetchVodLink, type VodLink } from '@/lib/vodLink';
import type { EPGService } from '@/services/epgService';
import type { TimedProgram, TvEpg, TvProvider } from '../data';
import { clamp, fmtRange } from '../format';
import { useRecordActions } from '../recordings';
import { useRemote } from '../remote';
import type { TvChannel } from '../types';
import { useChannelProgramme } from './ChannelEpg';
import { ProviderLogo } from './ProviderMark';
import { TvImage } from './TvImage';

/** Must match .tv-card width in tv.css; the step adds the gap. */
const CARD_REM = 26;
const STEP_REM = CARD_REM + 1.6;
const EDGE_REM = 4;
/** Fully visible cards in the history. */
const VISIBLE = 4;

export interface LaneCard {
  key: string;
  picture?: string;
  /** Shown when there is no picture. */
  fallback: string;
  provider: string;
  title: string;
  sub: string;
  /** Bottom left of the picture: channel logo, episode number ... */
  corner?: ReactNode;
  /** Progress line at the bottom of the picture. */
  bar?: ReactNode;
  /** A logo instead of a photo: shown whole. */
  contain?: boolean;
}

interface LaneProps {
  cards: LaneCard[];
  sel: number;
  /** Keep the selection in the middle of the screen (programme), not at the left (history). */
  centered?: boolean;
  providers: TvProvider[];
  label: string;
  /** Line above the cards. */
  head?: ReactNode;
}

function CardPicture({ url, name, contain }: { url?: string; name: string; contain?: boolean }) {
  const [failed, setFailed] = useState(false);
  const [portrait, setPortrait] = useState(false);
  if (!url || failed) return <div className="tv-card__empty">{name}</div>;
  return (
    <TvImage
      url={url}
      widthRem={CARD_REM}
      className={`tv-card__img ${contain ? 'is-logo' : portrait ? 'is-portrait' : ''}`}
      onLoad={(img) => setPortrait(img.naturalHeight > img.naturalWidth * 1.1)}
      onFail={() => setFailed(true)}
    />
  );
}

export function Lane({ cards, sel, centered, providers, label, head }: LaneProps) {
  const first = Math.max(0, sel - (VISIBLE - 1));
  const left = (i: number) =>
    centered ? `calc(50% + ${(i - sel) * STEP_REM - CARD_REM / 2}rem)` : `${EDGE_REM + (i - first) * STEP_REM}rem`;

  return (
    <div className="tv-lane" role="listbox" aria-label={label}>
      {head && <div className="tv-lane__head">{head}</div>}
      {cards.map((card, i) => {
        if (i < sel - VISIBLE || i > sel + VISIBLE) return null;
        const provider = providers.find((p) => p.key === card.provider);
        return (
          <div
            key={card.key}
            className={`tv-card ${i === sel ? 'is-focused' : ''}`}
            style={{ left: left(i) }}
            role="option"
            aria-selected={i === sel}
          >
            <div className="tv-card__pic">
              <CardPicture key={card.picture ?? ''} url={card.picture} name={card.fallback} contain={card.contain} />
              {provider && <ProviderLogo key={provider.key} provider={provider} className="tv-card__provider" />}
              {card.corner}
              {card.bar}
            </div>
            <div className="tv-card__title">{card.title}</div>
            <div className="tv-card__time">{card.sub}</div>
          </div>
        );
      })}
    </div>
  );
}

/** A programme of a channel as a card. */
function programCard(key: string, channel: TvChannel, item: TimedProgram | null, now: number): LaneCard {
  const running = !!item && item.start <= now && now < item.end;
  return {
    key,
    picture: item?.program.image_url || item?.program.icon_url,
    fallback: channel.display_name,
    provider: channel.provider ?? '',
    title: item ? item.program.title : 'Keine Programminformation',
    sub: item ? fmtRange(item.start, item.end) : channel.display_name,
    corner: channel.icon_url ? (
      <TvImage key={channel.icon_url} url={channel.icon_url} widthRem={7} cache className="tv-card__channel" />
    ) : null,
    bar: running && (
      <div className="tv-card__progress">
        <div style={{ width: `${clamp(((now - item.start) / (item.end - item.start)) * 100, 0, 100)}%` }} />
      </div>
    ),
  };
}

function Head({ title, hint }: { title: string; hint: string }) {
  return (
    <>
      <b>{title}</b>
      <span>{hint}</span>
    </>
  );
}

interface ChannelLaneProps {
  channels: TvChannel[];
  /** The focused channel at the start; the first one when it is not in the list. */
  start?: string;
  centered?: boolean;
  providers: TvProvider[];
  epg: TvEpg;
  now: number;
  title: string;
  hint: string;
  empty: string;
  onPlay(channel: TvChannel): void;
  onUp(channel: TvChannel | undefined): void;
  onDown(channel: TvChannel | undefined): void;
  onClose(): void;
}

/** Channels side by side, each with what runs there now. */
function ChannelLane({ channels, start, centered, providers, epg, now, title, hint, empty, onPlay, onUp, onDown, onClose }: ChannelLaneProps) {
  const [selUid, setSelUid] = useState(start);
  const idx = Math.max(0, channels.findIndex((c) => c.uid === selUid));
  const channel = channels[idx];

  useEffect(() => {
    channels.slice(Math.max(0, idx - VISIBLE), idx + VISIBLE + 1).forEach((c) => epg.request(c));
  }, [channels, idx, epg]);

  const move = (delta: number) => {
    const next = channels[clamp(idx + delta, 0, channels.length - 1)];
    if (next) setSelUid(next.uid);
  };

  useRemote((e) => {
    if (e.key === 'left') move(-1);
    else if (e.key === 'right') move(1);
    else if (e.key === 'ok' && channel) onPlay(channel);
    else if (e.key === 'up') onUp(channel);
    else if (e.key === 'down') onDown(channel);
    else if (e.key === 'back') onClose();
    return true;
  });

  if (!channel) {
    return (
      <div className="tv-lane">
        <div className="tv-lane__head">
          <Head title={title} hint={hint} />
        </div>
        <div className="tv-lane__note">{empty}</div>
      </div>
    );
  }
  const cards = channels.map((c) => programCard(c.uid, c, epg.nowNext(c, now).now, now));
  return (
    <Lane
      cards={cards}
      sel={idx}
      centered={centered}
      providers={providers}
      label={title}
      head={<Head title={`${title} · ${channel.display_name}`} hint={hint} />}
    />
  );
}

interface HistoryProps {
  history: TvChannel[];
  favorites: TvChannel[];
  providers: TvProvider[];
  epg: TvEpg;
  now: number;
  onPlay(channel: TvChannel): void;
  onClose(): void;
}

/** Long Right in live TV: the channels watched before; Down leads to the favourites, Up back. */
export function HistoryLane({ history, favorites, onClose, ...props }: HistoryProps) {
  // Nothing watched yet: straight to the favourites.
  const [fav, setFav] = useState(() => !history.length);
  return fav ? (
    <ChannelLane
      key="favorites"
      {...props}
      channels={favorites}
      title="Favoriten"
      hint={history.length ? '↑ Zuletzt gesehen' : ''}
      empty="Noch keine Favoriten"
      onUp={() => (history.length ? setFav(false) : onClose())}
      onDown={() => undefined}
      onClose={onClose}
    />
  ) : (
    <ChannelLane
      key="history"
      {...props}
      channels={history}
      title="Zuletzt gesehen"
      hint="↓ Favoriten"
      empty="Noch keine zuletzt gesehenen Sender"
      onUp={onClose}
      onDown={() => setFav(true)}
      onClose={onClose}
    />
  );
}

interface LiveProps {
  service: EPGService;
  /** The channel on screen. */
  channel: TvChannel;
  channels: TvChannel[];
  providers: TvProvider[];
  epg: TvEpg;
  now: number;
  onPlayLive(channel: TvChannel): void;
  onPlayCatchup(channel: TvChannel, program: Program): void;
  onPlayVod(program: Program, link: VodLink): void;
  onNotice(message: string): void;
  onClose(): void;
}

type Level =
  | { at: 'epg'; channel: TvChannel }
  | { at: 'channels'; provider: string; uid?: string }
  | { at: 'providers'; provider: string };

/**
 * Long Down in live TV: the programme of the channel on screen. Down leads one level higher (the
 * provider's channels, then the providers), Up into the focused card again.
 */
export function LiveLane({ service, channel, channels, providers, epg, now, onPlayLive, onPlayCatchup, onPlayVod, onNotice, onClose }: LiveProps) {
  const [level, setLevel] = useState<Level>({ at: 'epg', channel });

  if (level.at === 'epg') {
    const shown = level.channel;
    return (
      <EpgLane
        key={shown.uid}
        service={service}
        channel={shown}
        providers={providers}
        now={now}
        onPlayLive={() => onPlayLive(shown)}
        onPlayCatchup={(program) => onPlayCatchup(shown, program)}
        onPlayVod={onPlayVod}
        onNotice={onNotice}
        onHigher={() => setLevel({ at: 'channels', provider: shown.provider ?? '', uid: shown.uid })}
        onClose={onClose}
      />
    );
  }

  if (level.at === 'channels') {
    const own = channels.filter((c) => (c.provider ?? '') === level.provider);
    return (
      <ChannelLane
        key={`channels:${level.provider}`}
        channels={own}
        start={level.uid}
        centered
        providers={providers}
        epg={epg}
        now={now}
        title={providers.find((p) => p.key === level.provider)?.label ?? 'Sender'}
        hint="↓ Provider · ↑ Programm"
        empty="Keine Sender"
        onPlay={onPlayLive}
        onUp={(c) => c && setLevel({ at: 'epg', channel: c })}
        onDown={() => setLevel({ at: 'providers', provider: level.provider })}
        onClose={onClose}
      />
    );
  }

  return (
    <ProviderLane
      providers={providers}
      channels={channels}
      start={level.provider}
      // Back on the provider one came from, the channel on screen is the natural place to start.
      onOpen={(provider) => setLevel({ at: 'channels', provider, uid: provider === channel.provider ? channel.uid : undefined })}
      onClose={onClose}
    />
  );
}

interface ProviderLaneProps {
  providers: TvProvider[];
  channels: TvChannel[];
  start: string;
  onOpen(provider: string): void;
  onClose(): void;
}

function ProviderLane({ providers, channels, start, onOpen, onClose }: ProviderLaneProps) {
  const count = new Map<string, number>();
  channels.forEach((c) => count.set(c.provider ?? '', (count.get(c.provider ?? '') ?? 0) + 1));
  const listed = providers.filter((p) => count.has(p.key));
  const [sel, setSel] = useState(() => Math.max(0, listed.findIndex((p) => p.key === start)));
  const idx = clamp(sel, 0, Math.max(0, listed.length - 1));

  useRemote((e) => {
    if (e.key === 'left') setSel(clamp(idx - 1, 0, listed.length - 1));
    else if (e.key === 'right') setSel(clamp(idx + 1, 0, listed.length - 1));
    else if ((e.key === 'ok' || e.key === 'up') && listed[idx]) onOpen(listed[idx].key);
    else if (e.key === 'back') onClose();
    return true;
  });

  const cards: LaneCard[] = listed.map((p) => ({
    key: p.key,
    picture: p.logo,
    contain: true,
    fallback: p.label,
    provider: '',
    title: p.label,
    sub: `${count.get(p.key)} Sender`,
  }));
  return <Lane cards={cards} sel={idx} centered providers={providers} label="Provider" head={<Head title="Provider" hint="↑ Sender" />} />;
}

interface EpgProps {
  service: EPGService;
  channel: TvChannel;
  providers: TvProvider[];
  now: number;
  onPlayLive(): void;
  onPlayCatchup(program: Program): void;
  onPlayVod(program: Program, link: VodLink): void;
  onNotice(message: string): void;
  /** Down: the level above, the channels. */
  onHigher(): void;
  onClose(): void;
}

/** One channel's programme, back and forward in time. */
function EpgLane({ service, channel, providers, now, onPlayLive, onPlayCatchup, onPlayVod, onNotice, onHigher, onClose }: EpgProps) {
  const { programs, settled, failed, earlier, later, tick } = useChannelProgramme(service, channel);
  const [selStart, setSelStart] = useState<number | null>(null);
  const record = useRecordActions(channel.provider, onNotice);

  // Start on the running programme. Days arrive one by one, so only settle for another one when both are in.
  useEffect(() => {
    if (selStart !== null) return;
    const running = programs.find((p) => p.start <= now && now < p.end);
    const start = running ?? (settled ? programs.find((p) => p.start > now) ?? programs[programs.length - 1] : undefined);
    if (start) setSelStart(start.start);
  }, [programs, settled, selStart, now]);

  const idx = selStart === null ? -1 : Math.max(0, programs.findIndex((p) => p.start === selStart));
  const sel = idx >= 0 ? programs[idx] : null;

  useEffect(() => {
    if (idx < 0) return;
    if (idx <= VISIBLE) earlier();
    if (idx >= programs.length - 1 - VISIBLE) later();
  }, [idx, programs.length, tick, earlier, later]);

  /** The selection a running VOD lookup was started for; null once the lane is gone. */
  const current = useRef<number | null>(null);
  current.current = selStart;
  useEffect(
    () => () => {
      current.current = null;
    },
    []
  );
  const looking = useRef(false);

  /** Plays the VOD version; `otherwise` runs when there is none. */
  const playVodOr = (item: TimedProgram, otherwise: () => void) => {
    const id = item.program.provider_vod_id;
    if (!id) return otherwise();
    if (looking.current) return;
    looking.current = true;
    fetchVodLink(id)
      .finally(() => {
        looking.current = false;
      })
      .then(
        (found) => {
          if (current.current !== item.start) return;
          if (found) onPlayVod(item.program, found);
          else otherwise();
        },
        (e) => current.current === item.start && onNotice(e instanceof Error ? e.message : 'Mediathek nicht erreichbar')
      );
  };

  /** OK does what it does in the channel's programme list. */
  const activate = () => {
    if (!sel || (sel.start <= now && now < sel.end)) return onPlayLive();
    if (sel.end <= now) {
      if (isCatchupEligible(sel.program, channel, new Date(now))) return onPlayCatchup(sel.program);
      return playVodOr(sel, () => onNotice('Catchup für diese Sendung nicht verfügbar'));
    }
    playVodOr(sel, () => void record.toggle(channel, sel.program));
  };

  const move = (delta: number) => {
    const next = programs[clamp(idx + delta, 0, programs.length - 1)];
    if (next) setSelStart(next.start);
  };

  useRemote((e) => {
    if (e.key === 'left') move(-1);
    else if (e.key === 'right') move(1);
    else if (e.key === 'ok') activate();
    else if (e.key === 'down') onHigher();
    else if (e.key === 'back' || e.key === 'up') onClose();
    return true;
  });

  if (!sel) {
    return (
      <div className="tv-lane">
        <div className="tv-lane__note">
          {failed ? 'Programm nicht erreichbar' : settled ? 'Keine Programminformation' : 'Programm wird geladen …'}
        </div>
      </div>
    );
  }
  const cards = programs.map((item) => programCard(`${item.start}|${item.program.title}`, channel, item, now));
  return (
    <Lane
      cards={cards}
      sel={idx}
      centered
      providers={providers}
      label="Programm"
      head={<Head title={channel.display_name} hint="↓ Sender" />}
    />
  );
}
