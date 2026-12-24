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

function CardPicture({ url, name }: { url?: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const [portrait, setPortrait] = useState(false);
  if (!url || failed) return <div className="tv-card__empty">{name}</div>;
  return (
    <TvImage
      url={url}
      widthRem={CARD_REM}
      className={`tv-card__img ${portrait ? 'is-portrait' : ''}`}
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
              <CardPicture key={card.picture ?? ''} url={card.picture} name={card.fallback} />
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

interface HistoryProps {
  channels: TvChannel[];
  providers: TvProvider[];
  epg: TvEpg;
  now: number;
  onPlay(channel: TvChannel): void;
  onClose(): void;
}

/** Long Right in live TV: the channels watched before, each with what runs there now. */
export function HistoryLane({ channels, providers, epg, now, onPlay, onClose }: HistoryProps) {
  const [sel, setSel] = useState(0);
  const idx = clamp(sel, 0, Math.max(0, channels.length - 1));

  useEffect(() => {
    channels.slice(Math.max(0, idx - VISIBLE), idx + VISIBLE + 1).forEach((c) => epg.request(c));
  }, [channels, idx, epg]);

  useRemote((e) => {
    if (e.key === 'left') setSel(clamp(idx - 1, 0, channels.length - 1));
    else if (e.key === 'right') setSel(clamp(idx + 1, 0, channels.length - 1));
    else if (e.key === 'ok' && channels[idx]) onPlay(channels[idx]);
    else if (e.key === 'back' || e.key === 'up' || e.key === 'down') onClose();
    return true;
  });

  const cards = channels.map((channel) => programCard(channel.uid, channel, epg.nowNext(channel, now).now, now));
  return <Lane cards={cards} sel={idx} providers={providers} label="Zuletzt gesehen" />;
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
  onClose(): void;
}

/** Long Down in live TV: this channel's programme, back and forward in time. */
export function EpgLane({ service, channel, providers, now, onPlayLive, onPlayCatchup, onPlayVod, onNotice, onClose }: EpgProps) {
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
    else if (e.key === 'back' || e.key === 'up' || e.key === 'down') onClose();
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
  return <Lane cards={cards} sel={idx} centered providers={providers} label="Programm" />;
}
