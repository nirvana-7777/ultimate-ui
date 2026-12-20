import { api, getConfig, localRecordingsConfig } from '@/lib/api';
import type { DrmInfo } from '@/lib/drm';
import { resolveManifest } from '@/services/manifestService';
import {
  LOCAL_TIMER_TYPES,
  buildLocalTimerBody,
  buildTimerBody,
  normalizeLocalRecording,
  normalizeLocalTimer,
  normalizeRecording,
  normalizeTimer,
  normalizeTimerType,
  type RecordingItem,
  type RecordingSource,
  type TimerDraft,
  type TimerItem,
  type TimerTypeInfo,
} from '@/lib/recordings';

/** True when RECORDING_SERVICE_URL is set (config.recording_service.url). */
export const localRecordingsEnabled = (): boolean => localRecordingsConfig().enabled;

export class NotAvailableError extends Error {
  constructor(what = 'Lokale Recordings sind noch nicht verfügbar') {
    super(what);
    this.name = 'NotAvailableError';
  }
}

export interface PlaybackTarget {
  url: string;
  drm: DrmInfo | null;
}

type Opts = { signal?: AbortSignal };

/** One source of recordings (provider cloud today, a local service later). */
export interface RecordingBackend {
  readonly source: RecordingSource;
  readonly label: string;
  list(provider: string, opts?: Opts): Promise<RecordingItem[]>;
  remove(item: RecordingItem): Promise<void>;
  resolvePlayback(item: RecordingItem): Promise<PlaybackTarget>;
  timerTypes(provider: string, opts?: Opts): Promise<TimerTypeInfo[]>;
  timers(provider: string, includeInactive: boolean, opts?: Opts): Promise<TimerItem[]>;
  createTimer(provider: string, draft: TimerDraft): Promise<void>;
  updateTimer(timer: TimerItem, draft: TimerDraft): Promise<void>;
  deleteTimer(timer: TimerItem, force?: boolean): Promise<void>;
}

const seg = encodeURIComponent;
const asList = (data: any, key: string): any[] =>
  Array.isArray(data) ? data : Array.isArray(data?.[key]) ? data[key] : [];

export const cloudRecordings: RecordingBackend = {
  source: 'cloud',
  label: 'Cloud',

  async list(provider, opts) {
    const data = await api.get<any>(`/api/recordings/${seg(provider)}`, opts);
    return asList(data, 'recordings')
      .map((r) => normalizeRecording(r, provider))
      .filter((r) => r.id && r.status !== 'DELETED');
  },

  async remove(item) {
    await api.delete(`/api/recordings/${seg(item.provider)}/${seg(item.id)}`);
  },

  /**
   * Like live/catchup: the browser asks the Ultimate Backend directly (public URL),
   * because the DRM header and the stream URLs are meant for the player.
   * DRM recordings play from the unproxied URL (/manifest/url).
   */
  async resolvePlayback(item) {
    const { url, drm } = await resolveManifest('recordings', item.provider, item.id);
    if (!url) throw new Error('Kein Stream für diese Aufnahme verfügbar');
    return { url, drm };
  },

  async timerTypes(provider, opts) {
    const data = await api.get<any>(`/api/timers/${seg(provider)}/types`, opts);
    return asList(data, 'timer_types').map(normalizeTimerType);
  },

  async timers(provider, includeInactive, opts) {
    const data = await api.get<any>(
      `/api/timers/${seg(provider)}${includeInactive ? '?include_inactive=true' : ''}`,
      opts
    );
    return asList(data, 'timers').map((t) => normalizeTimer(t, provider));
  },

  async createTimer(provider, draft) {
    await api.post(`/api/timers/${seg(provider)}`, buildTimerBody(draft));
  },

  /** PUT keeps the timer's clientIndex; the body carries the (possibly new) epg_event_id. */
  async updateTimer(timer, draft) {
    await api.put(`/api/timers/${seg(timer.provider)}/${timer.clientIndex}`, buildTimerBody(draft));
  },

  async deleteTimer(timer, force) {
    // DELETE has no body: the provider event id travels as query parameter.
    const qs = new URLSearchParams();
    if (force) qs.set('force', 'true');
    if (timer.epgEventId) qs.set('epg_event_id', timer.epgEventId);
    const q = qs.toString();
    await api.delete(`/api/timers/${seg(timer.provider)}/${timer.clientIndex}${q ? `?${q}` : ''}`);
  },
};

const L = '/api/local-recordings';

const requireLocal = () => {
  const c = localRecordingsConfig();
  if (!c.enabled) throw new NotAvailableError('Lokale Aufnahmen sind nicht konfiguriert (RECORDING_SERVICE_URL)');
  return c;
};

/** What a timer with these settings would do at the service (no timer is created). */
export interface LocalPlan {
  mode: 'catchup' | 'live';
  reason: string;
  readyAt: Date;
  deadline: Date;
}

export async function planLocalTimer(provider: string, draft: TimerDraft, opts?: Opts): Promise<LocalPlan> {
  requireLocal();
  const body = buildLocalTimerBody(provider, draft);
  const qs = new URLSearchParams();
  for (const k of ['provider', 'channel_id', 'start', 'end', 'mode', 'padding_start', 'padding_end', 'catchup_enabled', 'catchup_window_s']) {
    if (body[k] !== undefined) qs.set(k, String(body[k]));
  }
  const p = await api.get<any>(`${L}/timers/plan?${qs}`, opts);
  return {
    mode: p.mode === 'live' ? 'live' : 'catchup',
    reason: String(p.reason ?? ''),
    readyAt: new Date(Number(p.ready_at) * 1000),
    deadline: new Date(Number(p.deadline) * 1000),
  };
}

/** ultimate-recording: JSON via Flask, files straight from its public URL. */
export const localRecordings: RecordingBackend = {
  source: 'local',
  label: 'Lokal',

  async list(provider, opts) {
    const { publicUrl } = requireLocal();
    const data = await api.get<any>(`${L}/recordings`, opts);
    return asList(data, 'recordings')
      .filter((r) => String(r?.provider) === provider)
      .map((r) => normalizeLocalRecording(r, publicUrl));
  },

  async remove(item) {
    requireLocal();
    await api.delete(`${L}/recordings/${seg(item.id)}`);
  },

  async resolvePlayback(item) {
    const { publicUrl } = requireLocal();
    if (item.status !== 'COMPLETED') throw new Error('Die Aufnahme ist noch nicht fertig');
    // Byte-range HLS over the recording's .ts (built by ultimate-recording): seeks and plays in browsers
    // and on Android. The raw file stays available as downloadUrl for VLC/Kodi.
    return { url: `${publicUrl}/api/v1/recordings/${seg(item.id)}/index.m3u8`, drm: null };
  },

  async timerTypes() {
    requireLocal();
    return LOCAL_TIMER_TYPES;
  },

  async timers(provider, includeInactive, opts) {
    requireLocal();
    const data = await api.get<any>(`${L}/${includeInactive ? 'recordings' : 'timers'}`, opts);
    return asList(data, 'timers')
      .filter((t) => String(t?.provider) === provider)
      .map(normalizeLocalTimer);
  },

  async createTimer(provider, draft) {
    requireLocal();
    await api.post(`${L}/timers`, buildLocalTimerBody(provider, draft));
  },

  /** The service has no edit: replace the timer (delete, then create). */
  async updateTimer(timer, draft) {
    await localRecordings.deleteTimer(timer, true);
    await localRecordings.createTimer(timer.provider, draft);
  },

  /** DELETE also aborts a running capture and removes its files. */
  async deleteTimer(timer) {
    requireLocal();
    if (!timer.localId) throw new Error('Timer ohne ID');
    await api.delete(`${L}/timers/${seg(timer.localId)}`);
  },
};

export const recordingBackend = (source: RecordingSource): RecordingBackend =>
  source === 'local' ? localRecordings : cloudRecordings;

export interface RecordingProvider {
  key: string;
  label: string;
  /** Provider logo (backend field "logo"); not every provider has one. */
  logo?: string;
}

/** Providers of the Ultimate Backend (same list the EPG tab uses). Empty on failure. */
export async function loadRecordingProviders(): Promise<RecordingProvider[]> {
  try {
    const data = await api.get<any>('/api/mapping/providers');
    const raw: any[] = data?.success ? data.providers?.providers || data.providers || [] : [];
    return raw
      .map((p) => ({
        key: String(p.name ?? p.id ?? ''),
        label: String(p.label || p.name || `Provider ${p.id}`),
        logo: typeof p.logo === 'string' && p.logo.trim() ? p.logo.trim() : undefined,
      }))
      .filter((p) => p.key);
  } catch {
    return [];
  }
}
