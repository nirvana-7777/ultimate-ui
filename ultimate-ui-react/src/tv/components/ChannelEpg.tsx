import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isCatchupEligible } from '@/lib/catchup';
import { techLabels } from '@/lib/programMeta';
import type { Program } from '@/lib/types';
import type { EPGService } from '@/services/epgService';
import { toTimed, type TimedProgram } from '../data';
import { clamp, fmtMinutes, fmtRange, fmtTime } from '../format';
import { useRemote } from '../remote';
import type { TvChannel } from '../types';
import { CatchupIcon } from './CatchupIcon';

const DAY_MS = 86_400_000;
const MAX_AHEAD_DAYS = 14;
const MAX_BACK_DAYS = 7;
/** Rows drawn around the selection (the column clips the rest). */
const ROWS_BEFORE = 2;
const ROWS_AFTER = 9;
const PAGE = 6;

const startOfDay = (ms: number, offset = 0) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
};

function dayLabel(ms: number, now: number): string {
  const diff = Math.round((startOfDay(ms).getTime() - startOfDay(now).getTime()) / DAY_MS);
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Morgen';
  if (diff === -1) return 'Gestern';
  return new Date(ms).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
}

/**
 * One channel's programmes, a day at a time: today and tomorrow first, further
 * days are added when the selection gets close to an edge.
 */
function useChannelProgramme(service: EPGService, channel: TvChannel) {
  const base = useRef(Date.now());
  const loaded = useRef(new Set<number>());
  const range = useRef({ lo: 0, hi: 1 });
  const [days, setDays] = useState<Map<number, TimedProgram[]>>(new Map());
  const [failed, setFailed] = useState(false);
  const [initial, setInitial] = useState(true);

  const maxBack = channel.catchup?.enabled
    ? Math.min(MAX_BACK_DAYS, Math.max(1, Math.ceil((channel.catchup.hours || 0) / 24)))
    : 1;

  const load = useCallback(
    async (offset: number) => {
      if (loaded.current.has(offset)) return;
      loaded.current.add(offset);
      try {
        const programs = await service.fetchProgramsForChannel(
          channel.id,
          startOfDay(base.current, offset),
          startOfDay(base.current, offset + 1),
          channel.provider
        );
        setDays((m) => new Map(m).set(offset, toTimed(programs)));
        if (offset === 0) setFailed(false);
      } catch {
        loaded.current.delete(offset);
        if (offset === 0) setFailed(true);
      }
    },
    [service, channel]
  );

  useEffect(() => {
    let alive = true;
    void Promise.all([load(0), load(1)]).finally(() => alive && setInitial(false));
    return () => {
      alive = false;
    };
  }, [load]);

  const earlier = useCallback(() => {
    if (range.current.lo <= -maxBack) return;
    range.current.lo -= 1;
    void load(range.current.lo);
  }, [load, maxBack]);

  const later = useCallback(() => {
    if (range.current.hi >= MAX_AHEAD_DAYS) return;
    range.current.hi += 1;
    void load(range.current.hi);
  }, [load]);

  const programs = useMemo(() => {
    const seen = new Set<string>();
    const out: TimedProgram[] = [];
    for (const list of days.values()) {
      for (const p of list) {
        const key = `${p.start}|${p.program.title}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(p);
        }
      }
    }
    return out.sort((a, b) => a.start - b.start);
  }, [days]);

  return { programs, loading: initial && programs.length === 0, failed: failed && programs.length === 0, earlier, later };
}

interface Props {
  service: EPGService;
  channel: TvChannel;
  now: number;
  onPlayLive(): void;
  onPlayCatchup(program: Program): void;
  onNotice(message: string): void;
  onBack(): void;
}

/**
 * The programme of the channel selected in the list, as in the web interface:
 * one continuous list with day headers, the selected programme expanded in place.
 * Mounted only while it has the focus, so its key handler is always on top.
 */
export function ChannelEpg({ service, channel, now, onPlayLive, onPlayCatchup, onNotice, onBack }: Props) {
  const { programs, loading, failed, earlier, later } = useChannelProgramme(service, channel);
  const [selStart, setSelStart] = useState<number | null>(null);

  // Start on the running programme (or the next one) as soon as data is there.
  useEffect(() => {
    if (selStart !== null || programs.length === 0) return;
    const live = programs.find((p) => p.start <= now && now < p.end) ?? programs.find((p) => p.start > now) ?? programs[0];
    setSelStart(live.start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programs, selStart]);

  const idx = selStart === null ? -1 : Math.max(0, programs.findIndex((p) => p.start === selStart));
  const sel = idx >= 0 ? programs[idx] : null;

  useEffect(() => {
    if (idx < 0) return;
    if (idx < 3) earlier();
    if (idx > programs.length - 5) later();
  }, [idx, programs.length, earlier, later]);

  const move = (to: number) => {
    const next = programs[clamp(to, 0, programs.length - 1)];
    if (next) setSelStart(next.start);
  };

  const activate = () => {
    if (!sel) return onPlayLive();
    if (sel.start <= now && now < sel.end) return onPlayLive();
    if (sel.end <= now) {
      if (isCatchupEligible(sel.program, channel, new Date(now))) return onPlayCatchup(sel.program);
      return onNotice('Catchup für diese Sendung nicht verfügbar');
    }
    onNotice('Diese Sendung hat noch nicht begonnen');
  };

  useRemote((e) => {
    switch (e.key) {
      case 'left':
      case 'back':
        onBack();
        break;
      case 'up':
        move(idx - 1);
        break;
      case 'down':
        move(idx + 1);
        break;
      case 'channelUp':
        move(idx - PAGE);
        break;
      case 'channelDown':
        move(idx + PAGE);
        break;
      case 'ok':
        activate();
        break;
      default:
        break;
    }
    return true;
  });

  const first = Math.max(0, idx - ROWS_BEFORE);
  const shown = idx < 0 ? [] : programs.slice(first, first + ROWS_BEFORE + ROWS_AFTER);

  return (
    <div className="tv-cepg" role="region" aria-label={`Programm ${channel.display_name}`}>
      <div className="tv-cepg__title">{channel.display_name}</div>

      {loading && <div className="tv-empty">Programm wird geladen …</div>}
      {failed && <div className="tv-empty">Programm konnte nicht geladen werden</div>}
      {!loading && !failed && programs.length === 0 && <div className="tv-empty">Keine Programminformation</div>}

      <div className="tv-cepg__list">
        {shown.map((p, i) => {
          const prev = i === 0 ? null : shown[i - 1];
          const newDay = !prev || startOfDay(prev.start).getTime() !== startOfDay(p.start).getTime();
          const live = p.start <= now && now < p.end;
          const past = p.end <= now;
          const selected = p.start === selStart;
          const catchupOk = past && isCatchupEligible(p.program, channel, new Date(now));
          const tech = selected ? techLabels(p.program) : [];
          const pr = p.program;
          const facts = [pr.category, pr.year, pr.country].filter(Boolean).join(' · ');
          return (
            <div key={`${p.start}-${pr.title}`}>
              {newDay && <div className="tv-cepg__day">{dayLabel(p.start, now)}</div>}
              <div className={`tv-prog ${selected ? 'is-selected' : ''} ${past ? 'is-past' : ''} ${live ? 'is-live' : ''}`}>
                <div className="tv-prog__head">
                  <span className="tv-prog__time">{fmtTime(p.start)}</span>
                  <span className="tv-prog__title">{pr.title}</span>
                  {live && <span className="tv-badge tv-badge--live">Live</span>}
                  {catchupOk && (
                    <span className="tv-badge tv-badge--icon">
                      <CatchupIcon size="1.4rem" />
                    </span>
                  )}
                </div>
                {live && (
                  <div className="tv-bar">
                    <div className="tv-bar__fill" style={{ width: `${clamp(((now - p.start) / (p.end - p.start)) * 100, 0, 100)}%` }} />
                  </div>
                )}
                {selected && (
                  <div className="tv-prog__more">
                    <div className="tv-prog__meta">
                      {fmtRange(p.start, p.end)} · {fmtMinutes(p.end - p.start)}
                      {facts ? ` · ${facts}` : ''}
                      {pr.rating ? ` · ${pr.rating}` : ''}
                      {pr.episode_formatted ? ` · ${pr.episode_formatted}` : ''}
                      {tech.map((t) => (
                        <span key={t} className="tv-tag">
                          {t}
                        </span>
                      ))}
                    </div>
                    {pr.subtitle && <div className="tv-prog__sub">{pr.subtitle}</div>}
                    {pr.description && <p className="tv-prog__desc">{pr.description}</p>}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
