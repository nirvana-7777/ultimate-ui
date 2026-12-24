import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isCatchupEligible, isRestartEligible } from '@/lib/catchup';
import { initials, lanePeople, type LanePerson } from '@/lib/people';
import { techLabels } from '@/lib/programMeta';
import type { Program } from '@/lib/types';
import { fetchVodLink, useVodLink, vodLinkLabel, type VodLink } from '@/lib/vodLink';
import type { EPGService } from '@/services/epgService';
import { toTimed, type TimedProgram } from '../data';
import type { TimerItem } from '@/lib/recordings';
import { clamp, fmtMinutes, fmtTime } from '../format';
import { useRecordActions } from '../recordings';
import { useRemote } from '../remote';
import type { TvChannel } from '../types';
import { AutoScrollText } from './AutoScrollText';
import { CatchupIcon } from './CatchupIcon';
import { imageSrc, TvImage } from './TvImage';
import { usePreloadImages } from '../preload';

/** Must match .tv-details__pic width in tv.css (the same with and without people). */
const PIC_WIDTH_REM = 44;
/** Must match .tv-person__photo width in tv.css. */
const PERSON_WIDTH_REM = 6.4;
/** Portraits are cropped to 3:4 and shown small: ask for a much larger source so they stay sharp. */
const PERSON_MIN_PX = 360;
/** The preview picture is always requested in the larger size. */
const PIC_MIN_PX = 1280;
/** Portraits per programme that are loaded in advance (the row shows about four at a time). */
const PRELOAD_PEOPLE = 6;
const PIC_DELAY_MS = 250;

const DAY_MS = 86_400_000;
const MAX_AHEAD_DAYS = 14;
const MAX_BACK_DAYS = 7;
/** Rows drawn around the selection (the column clips the rest). */
const ROWS_BEFORE = 3;
const ROWS_AFTER = 11;
const PAGE = 6;
/** Next/previous day is fetched as soon as the drawn rows (plus this many) reach the end of the loaded data. */
const PREFETCH_ROWS = 2;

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
export function useChannelProgramme(service: EPGService, channel: TvChannel) {
  const base = useRef(Date.now());
  const loaded = useRef(new Set<number>());
  const range = useRef({ lo: 0, hi: 1 });
  /** Only one extra day is fetched at a time; `tick` re-runs the edge check once it has arrived. */
  const busy = useRef(false);
  const [tick, setTick] = useState(0);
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
    if (busy.current || range.current.lo <= -maxBack) return;
    busy.current = true;
    range.current.lo -= 1;
    void load(range.current.lo).finally(() => {
      busy.current = false;
      setTick((t) => t + 1);
    });
  }, [load, maxBack]);

  const later = useCallback(() => {
    if (busy.current || range.current.hi >= MAX_AHEAD_DAYS) return;
    busy.current = true;
    range.current.hi += 1;
    void load(range.current.hi).finally(() => {
      busy.current = false;
      setTick((t) => t + 1);
    });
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

  return {
    programs,
    loading: initial && programs.length === 0,
    /** The first two days have been asked for. */
    settled: !initial,
    failed: failed && programs.length === 0,
    earlier,
    later,
    tick,
  };
}

type DetailsButton = 'restart' | 'record' | 'vod';

interface Props {
  service: EPGService;
  channel: TvChannel;
  now: number;
  onPlayLive(): void;
  onPlayCatchup(program: Program): void;
  onPlayVod(program: Program, link: VodLink): void;
  onNotice(message: string): void;
  onBack(): void;
}

/**
 * The programme of the channel selected in the list, as in the web interface:
 * one continuous list with day headers, the selected programme expanded in place.
 * Mounted only while it has the focus, so its key handler is always on top.
 */
export function ChannelEpg({ service, channel, now, onPlayLive, onPlayCatchup, onPlayVod, onNotice, onBack }: Props) {
  const { programs, loading, failed, earlier, later, tick } = useChannelProgramme(service, channel);
  const [selStart, setSelStart] = useState<number | null>(null);
  const record = useRecordActions(channel.provider, onNotice);
  /** Index of the focused person in the details' person row; null while the list has the focus. */
  const [personIdx, setPersonIdx] = useState<number | null>(null);
  /** The button in the details has the focus (Right from the list; OK presses it). */
  const [buttonFocus, setButtonFocus] = useState(false);

  // Start on the running programme (or the next one) as soon as data is there.
  useEffect(() => {
    if (selStart !== null || programs.length === 0) return;
    const live = programs.find((p) => p.start <= now && now < p.end) ?? programs.find((p) => p.start > now) ?? programs[0];
    setSelStart(live.start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programs, selStart]);

  const idx = selStart === null ? -1 : Math.max(0, programs.findIndex((p) => p.start === selStart));
  const sel = idx >= 0 ? programs[idx] : null;
  const people = useMemo(() => (sel ? lanePeople(sel.program) : []), [sel]);
  // Another programme (or no people at all) always hands the focus back to the list.
  useEffect(() => {
    setPersonIdx(null);
    setButtonFocus(false);
  }, [selStart]);
  // Only the running programme of a catchup channel can be restarted.
  const restartOk =
    !!sel && sel.start <= now && now < sel.end && isRestartEligible(sel.program, channel, new Date(now));

  const vodId = sel?.program.provider_vod_id;
  const link = useVodLink(vodId);
  const catchupOk = !!sel && sel.end <= now && isCatchupEligible(sel.program, channel, new Date(now));
  // The one button of the details: what OK on the list does not do.
  const button: DetailsButton | undefined = !sel
    ? undefined
    : restartOk
      ? 'restart'
      : sel.start > now
        ? 'record'
        : catchupOk && link
          ? 'vod'
          : undefined;
  // Read after a lookup: the selection may have moved, or this column may be gone.
  const current = useRef<number | null>(null);
  current.current = selStart;
  useEffect(
    () => () => {
      current.current = null;
    },
    []
  );

  /** A lookup is running: a second OK must not toggle the recording twice. */
  const looking = useRef(false);

  /** Plays the VOD version; `otherwise` runs when there is none. */
  const playVodOr = (item: TimedProgram, otherwise: () => void) => {
    const id = item.program.provider_vod_id;
    if (!id) return otherwise();
    if (looking.current) return;
    looking.current = true;
    fetchVodLink(id).finally(() => {
      looking.current = false;
    }).then(
      (found) => {
        if (current.current !== item.start) return;
        if (found) onPlayVod(item.program, found);
        else otherwise();
      },
      // Never fall through to a recording because the lookup failed.
      (e) => current.current === item.start && onNotice(e instanceof Error ? e.message : 'Mediathek nicht erreichbar')
    );
  };

  useEffect(() => {
    if (idx < 0) return;
    // Fetch the neighbouring day as soon as the rows that are drawn would run out of data,
    // so the first programme of the next day is already there when it scrolls into view.
    if (idx - ROWS_BEFORE - PREFETCH_ROWS <= 0) earlier();
    if (idx + ROWS_AFTER + PREFETCH_ROWS >= programs.length - 1) later();
  }, [idx, programs.length, tick, earlier, later]);

  const move = (to: number) => {
    const next = programs[clamp(to, 0, programs.length - 1)];
    if (next) setSelStart(next.start);
  };

  const activate = () => {
    if (!sel) return onPlayLive();
    if (sel.start <= now && now < sel.end) return onPlayLive();
    if (sel.end <= now) {
      if (isCatchupEligible(sel.program, channel, new Date(now))) return onPlayCatchup(sel.program);
      return playVodOr(sel, () => onNotice('Catchup für diese Sendung nicht verfügbar'));
    }
    // Not started yet: the VOD version if there is one (recording is then the details button),
    // otherwise plan or cancel a recording.
    playVodOr(sel, () => void record.toggle(channel, sel.program));
  };

  useRemote((e) => {
    // Details button: OK presses it, Right goes on to the people, anything else returns to the list.
    if (buttonFocus) {
      setButtonFocus(false);
      if (e.key === 'ok') {
        if (sel && button === 'restart') onPlayCatchup(sel.program);
        else if (sel && button === 'record') void record.toggle(channel, sel.program);
        else if (sel && button === 'vod' && link) onPlayVod(sel.program, link);
      } else if (e.key === 'right' && people.length > 0) {
        setPersonIdx(0);
      }
      return true;
    }
    // Person row: Left/Right walk through the people, everything else returns to the list.
    if (personIdx !== null) {
      switch (e.key) {
        case 'left':
          setPersonIdx(personIdx > 0 ? personIdx - 1 : null);
          break;
        case 'right':
          setPersonIdx(Math.min(personIdx + 1, people.length - 1));
          break;
        case 'up':
        case 'down':
        case 'back':
        case 'ok':
          setPersonIdx(null);
          break;
        default:
          break;
      }
      return true;
    }
    switch (e.key) {
      case 'right':
        // A record button needs the focus only when OK on the list plays the VOD instead.
        if (button && (button !== 'record' || vodId)) setButtonFocus(true);
        else if (people.length > 0) setPersonIdx(0);
        break;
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
  }, { holds: personIdx === null ? ['left'] : [] });

  const first = Math.max(0, idx - ROWS_BEFORE);
  const shown = idx < 0 ? [] : programs.slice(first, first + ROWS_BEFORE + ROWS_AFTER);

  // Pictures and portraits of the visible rows, quietly loaded in advance (nearest to the selection first).
  const preload = useMemo(() => {
    if (idx < 0) return [];
    const urls: string[] = [];
    const near = shown
      .map((p, i) => ({ p, d: first + i - idx }))
      .filter(({ d }) => d !== 0) // the selected one is loaded by the details themselves
      .sort((a, b) => Math.abs(a.d) - Math.abs(b.d) || b.d - a.d);
    for (const { p } of near) {
      const pic = p.program.image_url || p.program.icon_url;
      if (pic) urls.push(imageSrc(pic, PIC_WIDTH_REM, PIC_MIN_PX));
      for (const person of lanePeople(p.program).slice(0, PRELOAD_PEOPLE)) {
        if (person.image) urls.push(imageSrc(person.image, PERSON_WIDTH_REM, PERSON_MIN_PX));
      }
    }
    return urls;
  }, [shown, first, idx]);
  usePreloadImages(preload);

  return (
    <>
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
            const catchupOk = past && isCatchupEligible(p.program, channel, new Date(now));
            const recording = p.start > now && !!record.timerFor(p.program);
            return (
              <div key={`${p.start}-${p.program.title}`}>
                {newDay && <div className="tv-cepg__day">{dayLabel(p.start, now)}</div>}
                <div
                  className={`tv-prog ${p.start === selStart ? 'is-selected' : ''} ${past ? 'is-past' : ''} ${live ? 'is-live' : ''}`}
                >
                  <div className="tv-prog__head">
                    <span className="tv-prog__time">{fmtTime(p.start)}</span>
                    <span className="tv-prog__title">{p.program.title}</span>
                    {live && <span className="tv-badge tv-badge--live">Live</span>}
                    {recording && <span className="tv-badge tv-badge--rec">Rec</span>}
                    {catchupOk && (
                      <span className="tv-badge tv-badge--icon">
                        <CatchupIcon size="1.4rem" />
                      </span>
                    )}
                  </div>
                  {live && (
                    <div className="tv-bar">
                      <div
                        className="tv-bar__fill"
                        style={{ width: `${clamp(((now - p.start) / (p.end - p.start)) * 100, 0, 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <ProgramDetails
        item={sel}
        channel={channel}
        now={now}
        timer={sel ? record.timerFor(sel.program) : undefined}
        people={people}
        personIdx={personIdx}
        button={button}
        buttonFocused={buttonFocus}
        vodLink={link}
      />
    </>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

const castText = (p: Program): string => {
  const people = p.credits?.actors;
  if (people && people.length) {
    return people
      .slice(0, 6)
      .map((a) => (a.character_name ? `${a.name} (${a.character_name})` : a.name))
      .join(', ');
  }
  return typeof p.actors === 'string' ? p.actors : '';
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return children ? (
    <div className="tv-details__fact">
      <span>{label}</span> {children}
    </div>
  ) : null;
}

function PersonCard({ person, loadImage, focused }: { person: LanePerson; loadImage: boolean; focused: boolean }) {
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [focused]);
  const showImage = person.image !== '' && !failed;
  return (
    <li ref={ref} className={`tv-person ${focused ? 'is-focused' : ''}`}>
      <div className="tv-person__photo">
        {showImage ? (
          loadImage && <TvImage url={person.image} widthRem={PERSON_WIDTH_REM} minPx={PERSON_MIN_PX} onFail={() => setFailed(true)} />
        ) : (
          <span className="tv-person__initials">{initials(person.name)}</span>
        )}
      </div>
      <span className="tv-person__name">{person.name}</span>
      <span className="tv-person__sub">{person.character || person.role}</span>
    </li>
  );
}

/** Cast and crew of the selected programme: portrait, name, character (or function). */
function PersonRow({ people, focusIdx, loadImages }: { people: LanePerson[]; focusIdx: number | null; loadImages: boolean }) {
  return (
    <ul className="tv-people" aria-label="Mitwirkende">
      {people.map((p, i) => (
        <PersonCard key={p.key} person={p} loadImage={loadImages} focused={focusIdx === i} />
      ))}
    </ul>
  );
}

/** Right-hand column: preview picture and everything known about the selected programme. */
export function ProgramDetails({
  item,
  channel,
  now,
  timer,
  people,
  personIdx,
  button,
  buttonFocused,
  vodLink,
}: {
  item: TimedProgram | null;
  channel: TvChannel;
  now: number;
  timer?: TimerItem;
  people: LanePerson[];
  personIdx: number | null;
  /** The pressable button (channel's programme list only). */
  button?: DetailsButton;
  buttonFocused?: boolean;
  vodLink?: VodLink | null;
}) {
  // The picture follows the selection a moment later, so holding Down does not fetch one per row.
  const picUrl = useDebounced(item?.program.image_url || item?.program.icon_url || '', PIC_DELAY_MS);
  // Same for the portraits: they are only requested once the selection has settled.
  const settled = useDebounced(item?.start ?? 0, PIC_DELAY_MS) === (item?.start ?? 0);
  if (!item) return <aside className="tv-details" />;
  const pr = item.program;
  const live = item.start <= now && now < item.end;
  const past = item.end <= now;
  const future = item.start > now;
  const catchupOk = past && isCatchupEligible(pr, channel, new Date(now));
  const duration = item.end > item.start ? fmtMinutes(item.end - item.start) : '';
  const tags = [pr.category, pr.year, pr.country, pr.rating, pr.episode_formatted, duration, ...techLabels(pr)].filter(Boolean);
  const cast = castText(pr);
  const hasPeople = people.length > 0;
  // Only a fact is shown here, no key hints: a past programme that cannot be played.
  const note = past && !catchupOk && !vodLink ? 'Kein Archiv für diese Sendung' : '';

  return (
    <aside className={`tv-details ${hasPeople ? 'has-people' : ''}`}>
      {picUrl || pr.subtitle ? (
        <div className="tv-details__pic">
          {picUrl && (
            <TvImage key={picUrl} url={picUrl} widthRem={PIC_WIDTH_REM} minPx={PIC_MIN_PX} alt="" />
          )}
          {pr.subtitle && <div className="tv-details__sub">{pr.subtitle}</div>}
        </div>
      ) : null}
      {tags.length > 0 && (
        <div className="tv-details__tags">
          {tags.map((t) => (
            <span key={String(t)} className="tv-tag">
              {t}
            </span>
          ))}
        </div>
      )}
      {pr.description && <AutoScrollText key={`desc-${item.start}`} text={pr.description} className="tv-details__scroll" />}
      {hasPeople ? (
        <PersonRow key={item.start} people={people} focusIdx={personIdx} loadImages={settled} />
      ) : (
        <>
          <Fact label="Regie">{typeof pr.directors === 'string' ? pr.directors : ''}</Fact>
          <Fact label="Besetzung">{cast}</Fact>
        </>
      )}
      {vodLink && !live && <div className="tv-details__hint">▶ {vodLinkLabel(vodLink)}</div>}
      {button === 'restart' && (
        <div className={`tv-button tv-button--small ${buttonFocused ? 'is-focused' : ''}`}>⏮ Von vorn</div>
      )}
      {button === 'vod' && vodLink && (
        <div className={`tv-button tv-button--small ${buttonFocused ? 'is-focused' : ''}`}>▶ {vodLinkLabel(vodLink)}</div>
      )}
      {future && (
        <div className={`tv-button tv-button--small ${timer ? 'is-set' : ''} ${buttonFocused ? 'is-focused' : ''}`}>
          <span className="tv-rec-dot" />
          {timer ? 'Aufnahme geplant' : 'Aufnehmen'}
        </div>
      )}
      {note && <div className="tv-details__hint">{note}</div>}
    </aside>
  );
}
