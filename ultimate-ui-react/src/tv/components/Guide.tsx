import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChannelLogo } from '@/components/epg/ChannelLogo';
import { isCatchupEligible } from '@/lib/catchup';
import { techLabels } from '@/lib/programMeta';
import type { Program } from '@/lib/types';
import type { TvBackend } from '../backend';
import { useRecordActions } from '../recordings';
import { useRemote } from '../remote';
import { clamp, fmtRange, fmtTime } from '../format';
import type { TimedProgram, TvEpg } from '../data';
import type { TvChannel } from '../types';
import { CatchupIcon } from './CatchupIcon';

/** rem per minute, visible minutes, visible rows: 96 rem of grid = 3 h 12 min. */
const PPM = 0.5;
const VISIBLE_MIN = 192;
const ROWS = 7;
const SLOT_MIN = 30;

interface Props {
  channels: TvChannel[];
  startUid: string | null;
  favorites: string[];
  epg: TvEpg;
  now: number;
  backend: TvBackend;
  onPlayLive(channel: TvChannel): void;
  onPlayCatchup(channel: TvChannel, program: Program): void;
  onToggleFavorite(channel: TvChannel): void;
  onNotice(message: string): void;
  onClose(): void;
}

const findAt = (list: TimedProgram[], ms: number) => list.find((p) => p.start <= ms && ms < p.end) ?? null;

/**
 * Full programme guide: channel column, time ruler and programme cells, with the
 * running channel shrunk into the top-right corner (the hole is transparent, the
 * native video shows through).
 */
export function Guide({
  channels,
  startUid,
  favorites,
  epg,
  now,
  backend,
  onPlayLive,
  onPlayCatchup,
  onToggleFavorite,
  onNotice,
  onClose,
}: Props) {
  const win = epg.window;
  const totalMin = (win.to - win.from) / 60_000;
  const minOf = (ms: number) => (ms - win.from) / 60_000;

  const [chIdx, setChIdx] = useState(() => Math.max(0, channels.findIndex((c) => c.uid === startUid)));
  const [selMs, setSelMs] = useState(() => Math.floor(now / 60_000) * 60_000);
  const [scrollMin, setScrollMin] = useState(() =>
    clamp(minOf(now) - SLOT_MIN, 0, Math.max(0, totalMin - VISIBLE_MIN))
  );
  const previewRef = useRef<HTMLDivElement>(null);

  const row = channels[chIdx];
  const record = useRecordActions(row?.provider, onNotice);
  const rowProgs = (row && epg.programs(row)) || [];
  const sel = findAt(rowProgs, selMs);

  const top = clamp(chIdx - 3, 0, Math.max(0, channels.length - ROWS));
  const visibleRows = channels.slice(top, top + ROWS);

  // Load what is on screen, plus a few rows either side so moving is instant.
  useEffect(() => {
    channels.slice(Math.max(0, top - 3), top + ROWS + 3).forEach((c) => epg.request(c));
  }, [channels, top, epg]);

  // Keep the selected programme inside the visible time range.
  const selStart = sel?.start;
  const selEnd = sel?.end;
  useEffect(() => {
    const s = selStart !== undefined ? minOf(Math.max(selStart, win.from)) : minOf(selMs);
    const e = selEnd !== undefined ? minOf(Math.min(selEnd, win.to)) : s + SLOT_MIN;
    setScrollMin((cur) => {
      let next = cur;
      if (e - s > VISIBLE_MIN || s < cur) next = s; // long programme: show its start
      else if (e > cur + VISIBLE_MIN) next = e - VISIBLE_MIN;
      return clamp(next, 0, Math.max(0, totalMin - VISIBLE_MIN));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selStart, selEnd, selMs]);

  // The running channel plays in the corner while the guide is open.
  useLayoutEffect(() => {
    const el = previewRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      void backend.setLayout({ x: r.left, y: r.top, width: r.width, height: r.height });
    }
    return () => {
      void backend.setLayout(null);
    };
  }, [backend]);

  const activate = () => {
    if (!row) return;
    if (!sel) return onPlayLive(row);
    if (sel.start <= now && now < sel.end) return onPlayLive(row);
    if (sel.end <= now) {
      if (isCatchupEligible(sel.program, row, new Date(now))) return onPlayCatchup(row, sel.program);
      return onNotice('Catchup für diese Sendung nicht verfügbar');
    }
    void record.toggle(row, sel.program);
  };

  useRemote((e) => {
    switch (e.key) {
      case 'back':
      case 'guide':
        onClose();
        break;
      case 'up':
        setChIdx(clamp(chIdx - 1, 0, channels.length - 1));
        break;
      case 'down':
        setChIdx(clamp(chIdx + 1, 0, channels.length - 1));
        break;
      case 'channelUp':
        setChIdx(clamp(chIdx - ROWS, 0, channels.length - 1));
        break;
      case 'channelDown':
        setChIdx(clamp(chIdx + ROWS, 0, channels.length - 1));
        break;
      case 'left': {
        const prev = [...rowProgs].reverse().find((p) => p.start < (sel ? sel.start : selMs));
        if (prev) setSelMs(prev.start);
        else if (!sel) setSelMs((ms) => Math.max(win.from, ms - SLOT_MIN * 60_000));
        break;
      }
      case 'right': {
        const next = rowProgs.find((p) => p.start >= (sel ? sel.end : selMs + 1));
        if (next) setSelMs(next.start);
        else if (!sel) setSelMs((ms) => Math.min(win.to - 1, ms + SLOT_MIN * 60_000));
        break;
      }
      case 'ok':
        activate();
        break;
      case 'okLong':
      case 'yellow':
      case 'menu':
        if (row) onToggleFavorite(row);
        break;
      default:
        break;
    }
    return true;
  });

  // Time ruler ticks around the visible range.
  const firstTick = Math.floor(scrollMin / SLOT_MIN) * SLOT_MIN;
  const ticks: number[] = [];
  for (let t = firstTick; t <= scrollMin + VISIBLE_MIN + SLOT_MIN; t += SLOT_MIN) ticks.push(t);
  const shift = `translateX(${-scrollMin * PPM}rem)`;
  const nowX = (minOf(now) - scrollMin) * PPM;
  const catchupOk = !!(sel && row && sel.end <= now && isCatchupEligible(sel.program, row, new Date(now)));

  return (
    <div className="tv-guide" role="dialog" aria-label="Programmführer">
      <div className="tv-guide__top">
        <div className="tv-guide__details">
          {row && (
            <div className="tv-guide__chan">
              {row.display_name}
              {favorites.includes(row.uid) && <span className="tv-row__fav"> ★</span>}
            </div>
          )}
          {sel ? (
            <>
              <h2>{sel.program.title}</h2>
              <div className="tv-guide__meta">
                {fmtRange(sel.start, sel.end)}
                {sel.program.category ? ` · ${sel.program.category}` : ''}
                {techLabels(sel.program).map((t) => ` · ${t}`)}
                {catchupOk && (
                  <span className="tv-badge tv-badge--icon">
                    <CatchupIcon />
                  </span>
                )}
              </div>
              {sel.program.subtitle && <div className="tv-guide__sub">{sel.program.subtitle}</div>}
              <p className="tv-guide__desc">{sel.program.description || sel.program.plot || ''}</p>
            </>
          ) : (
            <h2 className="tv-guide__none">
              {row && epg.programs(row) === undefined ? 'Programm wird geladen …' : 'Keine Programminformation'}
            </h2>
          )}
        </div>
        <div className="tv-guide__preview" ref={previewRef} />
      </div>

      <div className="tv-guide__grid">
        <div className="tv-guide__ruler">
          <div className="tv-guide__corner" />
          <div className="tv-guide__viewport">
            <div className="tv-guide__strip" style={{ transform: shift }}>
              {ticks.map((t) => (
                <span key={t} className="tv-guide__tick" style={{ left: `${t * PPM}rem` }}>
                  {fmtTime(win.from + t * 60_000)}
                </span>
              ))}
            </div>
          </div>
        </div>

        {visibleRows.map((c, i) => {
          const idx = top + i;
          const progs = epg.programs(c);
          const viewFrom = win.from + (scrollMin - 60) * 60_000;
          const viewTo = win.from + (scrollMin + VISIBLE_MIN + 60) * 60_000;
          return (
            <div key={c.uid} className={`tv-grow ${idx === chIdx ? 'is-selected' : ''}`}>
              <div className="tv-grow__chan">
                <ChannelLogo name={c.display_name} url={c.icon_url} size={44} />
                <span className="tv-grow__name">{c.display_name}</span>
              </div>
              <div className="tv-guide__viewport">
                <div className="tv-guide__strip" style={{ transform: shift }}>
                  {!progs || progs.length === 0 ? (
                    <div
                      className="tv-cell tv-cell--empty"
                      style={{ left: `${scrollMin * PPM}rem`, width: `${VISIBLE_MIN * PPM - 0.2}rem` }}
                    >
                      {progs ? 'Keine Programminformation' : 'Lade Programm …'}
                    </div>
                  ) : (
                    progs
                      .filter((p) => p.end > viewFrom && p.start < viewTo)
                      .map((p) => {
                        const s = Math.max(p.start, win.from);
                        const e = Math.min(p.end, win.to);
                        const live = p.start <= now && now < p.end;
                        const pct = live ? clamp(((now - p.start) / (p.end - p.start)) * 100, 0, 100) : 0;
                        return (
                          <div
                            key={`${p.start}-${p.program.title}`}
                            className={`tv-cell ${live ? 'is-live' : ''} ${p.end <= now ? 'is-past' : ''} ${
                              idx === chIdx && p === sel ? 'is-selected' : ''
                            }`}
                            style={{
                              left: `${minOf(s) * PPM}rem`,
                              width: `${(e - s) / 60_000 * PPM - 0.2}rem`,
                              ['--progress' as string]: `${pct}%`,
                            }}
                          >
                            <span className="tv-cell__title">{p.program.title}</span>
                            <span className="tv-cell__time">
                              {fmtTime(p.start)}
                              {p.end <= now && isCatchupEligible(p.program, c, new Date(now)) && (
                                <CatchupIcon size="1.2rem" />
                              )}
                            </span>
                          </div>
                        );
                      })
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {nowX >= 0 && nowX <= VISIBLE_MIN * PPM && (
          <div className="tv-guide__now" style={{ left: `calc(var(--guide-chan) + ${nowX}rem)` }} />
        )}
      </div>

      <div className="tv-guide__fill" />
    </div>
  );
}
