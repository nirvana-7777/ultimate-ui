/**
 * Recordings + timers: types, bitmask helpers and normalisers.
 *
 * The backend serialises models in PascalCase (Recording.to_dict(),
 * Timer.to_dict(), TimerType.to_dict()) but accepts snake_case timer bodies.
 * Normalisers read both spellings so a small backend rename does not blank the UI.
 */

export type RecordingSource = 'cloud' | 'local';

export type RecordingStatus = 'PENDING' | 'RECORDING' | 'COMPLETED' | 'FAILED' | 'DELETED';

export interface RecordingItem {
  /** source|provider|id - unique across providers and sources */
  key: string;
  source: RecordingSource;
  provider: string;
  id: string;
  title: string;
  episodeName?: string;
  channelName?: string;
  recordedAt?: Date;
  durationSeconds?: number;
  plot?: string;
  thumbnail?: string;
  season?: number;
  episode?: number;
  status: RecordingStatus;
  playCount: number;
  lastPlayedPosition: number;
  sizeInBytes?: number;
  /** local only: reason of a failed/partial recording */
  note?: string;
  /** local only: direct file URL (open in VLC/Kodi or download) */
  downloadUrl?: string;
}

export interface TimerItem {
  key: string;
  source: RecordingSource;
  provider: string;
  clientIndex: number;
  /** local only: id at ultimate-recording (clientIndex stays 0) */
  localId?: string;
  title: string;
  state: string;
  channelName?: string;
  start?: Date;
  end?: Date;
  weekdays: number;
  epgSearch?: string;
  /** Channel uid the timer belongs to (needed to re-send the timer on update). */
  channelUid?: number;
  /** Provider event id the timer was created for (create/update/delete are matched by it). */
  epgEventId?: string;
  repeating: boolean;
  /** Channel id as the provider/EPG knows it (local timers carry it; needed to re-plan on update). */
  channelId?: string;
  /** Lead/trail time in minutes the timer was created with. */
  marginStart?: number;
  marginEnd?: number;
  thumbnail?: string;
  /** local only: mode the timer was created with */
  localMode?: 'auto' | 'catchup' | 'live';
  /** local only: catchup window of the channel in seconds (when the service reports it) */
  catchupWindowS?: number;
}

export interface IntOption {
  value: number;
  description: string;
}

/** Mirrors TimerTypeAttribute in the backend (only the bits the UI needs). */
export const TA = {
  IS_MANUAL: 0x1,
  IS_REPEATING: 0x2,
  IS_EPG_BASED: 0x4,
  SUPPORTS_CHANNELS: 0x10,
  SUPPORTS_START_TIME: 0x20,
  SUPPORTS_END_TIME: 0x80,
  SUPPORTS_EPG_SEARCH: 0x800,
  SUPPORTS_PRIORITIES: 0x4000,
  SUPPORTS_LIFETIMES: 0x8000,
  SUPPORTS_PADDING: 0x10000,
} as const;

export interface TimerTypeInfo {
  id: number;
  attributes: number;
  description: string;
  priorityOptions: IntOption[];
  priorityDefault: number;
  lifetimeOptions: IntOption[];
  lifetimeDefault: number;
  /** local only: mode at ultimate-recording */
  mode?: 'auto' | 'catchup' | 'live';
}

export const typeHas = (t: TimerTypeInfo, bit: number) => (t.attributes & bit) !== 0;

const pick = (o: any, ...keys: string[]) => {
  for (const k of keys) if (o?.[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};
const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? undefined : n;
};
const str = (v: unknown): string | undefined => {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s || undefined;
};
const date = (v: unknown): Date | undefined => {
  if (!v) return undefined;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? undefined : d;
};

export function normalizeRecording(raw: any, provider: string, source: RecordingSource = 'cloud'): RecordingItem {
  const id = String(pick(raw, 'RecordingId', 'recording_id', 'ContentId', 'content_id', 'Id', 'id') ?? '');
  const status = String(pick(raw, 'Status', 'status') ?? 'COMPLETED').toUpperCase() as RecordingStatus;
  return {
    key: `${source}|${provider}|${id}`,
    source,
    provider,
    id,
    title: String(pick(raw, 'Name', 'name', 'Title', 'title') ?? '') || 'Ohne Titel',
    episodeName: pick(raw, 'EpisodeName', 'episode_name'),
    channelName: pick(raw, 'ChannelName', 'channel_name'),
    recordedAt: date(pick(raw, 'RecordingTime', 'recording_time')),
    durationSeconds: num(pick(raw, 'DurationSeconds', 'duration_seconds')),
    plot: pick(raw, 'PlotOutline', 'plot_outline', 'Plot', 'plot', 'Description', 'description'),
    thumbnail: pick(raw, 'ThumbnailUrl', 'thumbnail_url', 'IconPath', 'icon_path', 'LogoUrl', 'logo_url'),
    season: num(pick(raw, 'SeasonNumber', 'season_number')),
    episode: num(pick(raw, 'EpisodeNumber', 'episode_number')),
    status: ['PENDING', 'RECORDING', 'COMPLETED', 'FAILED', 'DELETED'].includes(status) ? status : 'COMPLETED',
    playCount: num(pick(raw, 'PlayCount', 'play_count')) ?? 0,
    lastPlayedPosition: num(pick(raw, 'LastPlayedPosition', 'last_played_position')) ?? 0,
    sizeInBytes: num(pick(raw, 'SizeInBytes', 'size_in_bytes')),
  };
}

export function normalizeTimer(raw: any, provider: string, source: RecordingSource = 'cloud'): TimerItem {
  const clientIndex = num(pick(raw, 'ClientIndex', 'client_index')) ?? 0;
  const attrs = num(pick(raw, 'Attributes', 'attributes')) ?? 0;
  const weekdays = num(pick(raw, 'Weekdays', 'weekdays')) ?? 0;
  return {
    key: `${source}|${provider}|${clientIndex}`,
    source,
    provider,
    clientIndex,
    title: String(pick(raw, 'Title', 'title') ?? '') || 'Ohne Titel',
    state: String(pick(raw, 'State', 'state') ?? 'NEW').toUpperCase(),
    channelName: pick(raw, 'ChannelName', 'channel_name'),
    channelUid: num(pick(raw, 'ClientChannelUid', 'client_channel_uid', 'ChannelUid', 'channel_uid')),
    start: date(pick(raw, 'StartTime', 'start_time')),
    end: date(pick(raw, 'EndTime', 'end_time')),
    weekdays,
    epgSearch: pick(raw, 'EpgSearchString', 'epg_search_string') || undefined,
    epgEventId: str(pick(raw, 'EpgEventId', 'epg_event_id')),
    repeating: weekdays > 0 || (attrs & TA.IS_REPEATING) !== 0,
    marginStart: num(pick(raw, 'MarginStart', 'margin_start')),
    marginEnd: num(pick(raw, 'MarginEnd', 'margin_end')),
  };
}

const options = (v: any): IntOption[] =>
  Array.isArray(v)
    ? v.map((o) => ({
        value: Number(pick(o, 'Value', 'value') ?? 0),
        description: String(pick(o, 'Description', 'description') ?? ''),
      }))
    : [];

export function normalizeTimerType(raw: any): TimerTypeInfo {
  return {
    id: num(pick(raw, 'TypeId', 'type_id')) ?? 1,
    attributes: num(pick(raw, 'Attributes', 'attributes')) ?? 0,
    description: String(pick(raw, 'Description', 'description') ?? ''),
    priorityOptions: options(pick(raw, 'PriorityOptions', 'priority_options')),
    priorityDefault: num(pick(raw, 'PriorityDefault', 'priority_default')) ?? 50,
    lifetimeOptions: options(pick(raw, 'LifetimeOptions', 'lifetime_options')),
    lifetimeDefault: num(pick(raw, 'LifetimeDefault', 'lifetime_default')) ?? 0,
  };
}

/**
 * Types usable for "record this EPG event": one-shot, EPG-linked first, manual as fallback.
 * An EPG-based timer is bound to the provider's `epg_event_id`; without one (the EPG row has
 * no event id) the manual start/end types are tried first and EPG-based ones only as last resort.
 */
export function typesForSingleEvent(types: TimerTypeInfo[], hasEventId = true): TimerTypeInfo[] {
  const oneShot = (t: TimerTypeInfo) =>
    !typeHas(t, TA.IS_REPEATING) && !typeHas(t, TA.SUPPORTS_EPG_SEARCH);
  const epg = types.filter((t) => oneShot(t) && typeHas(t, TA.IS_EPG_BASED));
  const manual = types.filter(
    (t) => oneShot(t) && typeHas(t, TA.IS_MANUAL) && typeHas(t, TA.SUPPORTS_START_TIME) && typeHas(t, TA.SUPPORTS_END_TIME)
  );
  if (hasEventId) return epg.length ? epg : manual;
  return manual.length ? manual : epg;
}

/**
 * Finds the timer that belongs to an EPG programme: by provider event id first,
 * otherwise by title + start time (within a minute). Finished/aborted timers are ignored.
 */
export function findTimerForProgram(
  timers: TimerItem[],
  program: { epg_event_id?: string; title?: string; start_time?: string }
): TimerItem | undefined {
  const active = timers.filter((t) => !['COMPLETED', 'ABORTED', 'CANCELLED', 'DISABLED'].includes(t.state));
  const eventId = str(program.epg_event_id);
  if (eventId) {
    const hit = active.find((t) => t.epgEventId === eventId);
    if (hit) return hit;
  }
  const start = program.start_time ? new Date(program.start_time).getTime() : NaN;
  const title = String(program.title ?? '').trim().toLowerCase();
  if (!Number.isFinite(start) || !title) return undefined;
  return active.find(
    (t) =>
      !t.repeating &&
      !!t.start &&
      Math.abs(t.start.getTime() - start) <= 60_000 &&
      t.title.trim().toLowerCase() === title
  );
}

/**
 * Finds the timer behind a not-yet-finished recording (recordings carry no timer id):
 * same title, start closest to the recording time; a lone title match is accepted
 * even when the times differ.
 */
export function findTimerForRecording(timers: TimerItem[], rec: RecordingItem): TimerItem | undefined {
  const title = rec.title.trim().toLowerCase();
  const same = timers.filter((t) => t.title.trim().toLowerCase() === title);
  if (same.length === 0) return undefined;
  const at = rec.recordedAt?.getTime();
  if (at !== undefined && Number.isFinite(at)) {
    const ranked = [...same]
      .filter((t) => t.start)
      .sort((a, b) => Math.abs(a.start!.getTime() - at) - Math.abs(b.start!.getTime() - at));
    if (ranked.length && Math.abs(ranked[0].start!.getTime() - at) <= 10 * 60_000) return ranked[0];
  }
  return same.length === 1 ? same[0] : undefined;
}

/** Python's datetime.fromisoformat (<3.11) cannot read "Z": send an explicit offset. */
export const toBackendIso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, '+00:00');

export interface TimerDraft {
  type: TimerTypeInfo;
  title: string;
  channelId: string | number;
  channelName?: string;
  start: Date;
  end: Date;
  /** Provider event id (Program.epg_event_id) - what timer create/update/delete are keyed on. */
  epgEventId?: string;
  /** Numeric EPG uid (Program.ultimate_epg_id), only an extra hint for the backend. */
  epgUid?: string | number;
  marginStart: number;
  marginEnd: number;
  priority: number;
  lifetime: number;
  /** false when the EPG does not release the programme for catchup (local planning) */
  catchupEnabled?: boolean;
  /** The channel's catchup window in hours (channel.catchup.hours); the service must not guess it */
  catchupHours?: number;
  /** Programme image (http/https URL); local recordings store it so lists can show a picture. */
  thumbnail?: string;
}

/** snake_case body for POST /api/timers/<provider>. */
export function buildTimerBody(d: TimerDraft): Record<string, unknown> {
  const body: Record<string, unknown> = {
    title: d.title,
    timer_type_id: d.type.id,
    state: 'SCHEDULED',
    channel_name: d.channelName,
    start_time: toBackendIso(d.start),
    end_time: toBackendIso(d.end),
  };
  // The backend's channel uid is an integer; provider channel ids are often strings.
  const uid = num(d.channelId);
  if (uid !== undefined && Number.isInteger(uid)) body.client_channel_uid = uid;
  const eventId = str(d.epgEventId);
  if (eventId) body.epg_event_id = eventId;
  const epgUid = num(d.epgUid);
  if (epgUid !== undefined && Number.isInteger(epgUid)) body.epg_uid = epgUid;
  if (typeHas(d.type, TA.SUPPORTS_PADDING)) {
    body.margin_start = d.marginStart;
    body.margin_end = d.marginEnd;
  }
  if (typeHas(d.type, TA.SUPPORTS_PRIORITIES)) body.priority = d.priority;
  if (typeHas(d.type, TA.SUPPORTS_LIFETIMES)) body.lifetime = d.lifetime;
  return body;
}

// ---- ultimate-recording (local) ---------------------------------------------------------------

const localType = (id: number, mode: 'auto' | 'catchup' | 'live', attributes: number, description: string): TimerTypeInfo => ({
  id, mode, attributes, description, priorityOptions: [], priorityDefault: 0, lifetimeOptions: [], lifetimeDefault: 0,
});

/** The service decides on the stream; these are its modes, not provider timer types. */
export const LOCAL_TIMER_TYPES: TimerTypeInfo[] = [
  localType(1, 'auto', TA.IS_EPG_BASED | TA.SUPPORTS_PADDING, 'Automatisch (Catchup, sonst live)'),
  localType(2, 'catchup', TA.IS_EPG_BASED, 'Catchup holen (nach der Sendung)'),
  localType(3, 'live', TA.IS_EPG_BASED | TA.SUPPORTS_PADDING, 'Live aufnehmen'),
];

const LOCAL_RECORDING_STATUS: Record<string, RecordingStatus> = {
  done: 'COMPLETED', failed: 'FAILED', scheduled: 'PENDING', waiting_catchup: 'PENDING',
  downloading: 'RECORDING', recording: 'RECORDING', finalizing: 'RECORDING',
};

const LOCAL_TIMER_STATE: Record<string, string> = {
  scheduled: 'SCHEDULED', waiting_catchup: 'SCHEDULED', downloading: 'RECORDING', recording: 'RECORDING',
  finalizing: 'RECORDING', done: 'COMPLETED', failed: 'ERROR',
};

const epochDate = (v: unknown): Date | undefined => {
  const n = num(v);
  return n === undefined ? undefined : new Date(n * 1000);
};

export function normalizeLocalRecording(raw: any, publicUrl: string): RecordingItem {
  const id = String(raw?.id ?? '');
  const provider = String(raw?.provider ?? '');
  const status = LOCAL_RECORDING_STATUS[String(raw?.status)] ?? 'PENDING';
  const start = num(raw?.start);
  const end = num(raw?.end);
  return {
    key: `local|${provider}|${id}`,
    source: 'local',
    provider,
    id,
    title: String(raw?.title ?? '') || 'Ohne Titel',
    thumbnail: str(raw?.thumbnail),
    episodeName: raw?.mode === 'live' ? 'Live-Aufnahme' : raw?.mode === 'catchup' ? 'Catchup' : undefined,
    recordedAt: epochDate(start),
    durationSeconds: start !== undefined && end !== undefined ? Math.max(0, end - start) : undefined,
    status,
    playCount: 0,
    lastPlayedPosition: 0,
    sizeInBytes: num(raw?.size) || undefined,
    note: str(raw?.reason),
    downloadUrl: status === 'COMPLETED' && publicUrl ? `${publicUrl}/api/v1/recordings/${encodeURIComponent(id)}/file.ts` : undefined,
  };
}

export function normalizeLocalTimer(raw: any): TimerItem {
  const id = String(raw?.id ?? '');
  const provider = String(raw?.provider ?? '');
  return {
    key: `local|${provider}|${id}`,
    source: 'local',
    provider,
    clientIndex: 0,
    localId: id,
    title: String(raw?.title ?? '') || 'Ohne Titel',
    state: LOCAL_TIMER_STATE[String(raw?.status)] ?? 'NEW',
    start: epochDate(raw?.start),
    end: epochDate(raw?.end),
    weekdays: 0,
    epgEventId: str(raw?.epg_event_id) ?? str(raw?.epg_id),
    repeating: false,
    channelId: str(raw?.channel_id),
    channelName: undefined,
    marginStart: num(raw?.padding_start) !== undefined ? Math.round(num(raw?.padding_start)! / 60) : undefined,
    marginEnd: num(raw?.padding_end) !== undefined ? Math.round(num(raw?.padding_end)! / 60) : undefined,
    thumbnail: str(raw?.thumbnail),
    localMode: ['auto', 'catchup', 'live'].includes(String(raw?.requested_mode))
      ? (raw.requested_mode as 'auto' | 'catchup' | 'live')
      : undefined,
    catchupWindowS: num(raw?.window_s),
  };
}

/** Body for POST /api/local-recordings/timers (and the query of .../timers/plan). Times in epoch seconds. */
export function buildLocalTimerBody(provider: string, d: TimerDraft): Record<string, unknown> {
  const mode = d.type.mode ?? 'auto';
  const body: Record<string, unknown> = {
    provider,
    channel_id: String(d.channelId),
    start: Math.floor(d.start.getTime() / 1000),
    end: Math.ceil(d.end.getTime() / 1000),
    title: d.title,
    mode,
  };
  const eventId = str(d.epgEventId);
  if (eventId) {
    body.epg_id = eventId; // simpli: the programme codename that catchup needs
    body.epg_event_id = eventId;
  }
  const uid = str(d.epgUid);
  if (uid) body.ultimate_epg_id = uid;
  if (d.catchupEnabled !== undefined) body.catchup_enabled = d.catchupEnabled;
  if (d.catchupHours && d.catchupHours > 0) body.catchup_window_s = Math.round(d.catchupHours * 3600);
  if (d.thumbnail && /^https?:\/\//i.test(d.thumbnail)) body.thumbnail = d.thumbnail;
  // Padding only exists for live captures (catchup is cut by the provider).
  if (mode !== 'catchup' && typeHas(d.type, TA.SUPPORTS_PADDING)) {
    body.padding_start = Math.max(0, Math.round(d.marginStart * 60));
    body.padding_end = Math.max(0, Math.round(d.marginEnd * 60));
  }
  return body;
}

export const RECORDING_STATUS_LABEL: Record<RecordingStatus, string> = {
  PENDING: 'Geplant',
  RECORDING: 'Läuft',
  COMPLETED: 'Fertig',
  FAILED: 'Fehlgeschlagen',
  DELETED: 'Gelöscht',
};

export const TIMER_STATE_LABEL: Record<string, string> = {
  NEW: 'Neu',
  SCHEDULED: 'Geplant',
  RECORDING: 'Läuft',
  COMPLETED: 'Fertig',
  ABORTED: 'Abgebrochen',
  CANCELLED: 'Abgebrochen',
  CONFLICT_OK: 'Konflikt',
  CONFLICT_NOK: 'Konflikt',
  ERROR: 'Fehler',
  DISABLED: 'Deaktiviert',
};

export const timerStateTone = (s: string): 'ok' | 'run' | 'bad' | 'idle' =>
  s === 'RECORDING' ? 'run' : s === 'SCHEDULED' || s === 'COMPLETED' ? 'ok' : ['ERROR', 'CONFLICT_NOK', 'CONFLICT_OK'].includes(s) ? 'bad' : 'idle';

const WEEKDAY_BITS: [number, string][] = [
  [0x01, 'Mo'], [0x02, 'Di'], [0x04, 'Mi'], [0x08, 'Do'], [0x10, 'Fr'], [0x20, 'Sa'], [0x40, 'So'],
];
export const weekdayLabel = (mask: number) =>
  WEEKDAY_BITS.filter(([b]) => mask & b).map(([, l]) => l).join(' ');

export function formatSize(bytes?: number): string | undefined {
  if (!bytes || bytes <= 0) return undefined;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}
