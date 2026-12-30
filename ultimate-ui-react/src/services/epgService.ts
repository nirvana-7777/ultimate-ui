import { api } from '@/lib/api';
import type { Channel, Program } from '@/lib/types';
import { ProgramCache } from './programCache';
import {
  calculateDuration,
  calculateProgress,
  calculateTimeRemaining,
  formatDateTime,
  parseProgramTime,
  isSameDay,
} from '@/lib/time';
import { programKey } from '@/lib/programKey';
import { isRestartEligible, normalizeCatchup } from '@/lib/catchup';
import { formatEpisode, normalizeProgramFields } from '@/lib/programMeta';
import { mergeDuplicateSlots } from '@/lib/programMerge';
import { DRM_HEADER, parseDrmHeader, type DrmInfo } from '@/lib/drm';
import { fetchStreamUrl, resolveManifest } from '@/services/manifestService';
import { traceMark } from '@/lib/zapTrace';

export interface EPGServiceConfig {
  timezone: string;
  itemsPerPage: number;
  catchupMaxHours: number;
  ultimateBackendPublicUrl: string;
}

export const EPG_SERVICE_DEFAULTS: EPGServiceConfig = {
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  itemsPerPage: 50,
  catchupMaxHours: 168,
  ultimateBackendPublicUrl: '',
};

const MANIFEST_TTL_MS = 5 * 60 * 1000;

export class EPGService {
  cache = new ProgramCache();
  private channelMap = new Map<string, Channel>();
  readonly config: EPGServiceConfig;

  constructor(config: Partial<EPGServiceConfig> = {}) {
    this.config = { ...EPG_SERVICE_DEFAULTS, ...config };
  }

  setConfig(patch: Partial<EPGServiceConfig>) {
    Object.assign(this.config, patch);
  }

  /** Non-critical: the filter just stays empty if this fails. */
  async loadProviders(): Promise<any[]> {
    try {
      const data = await api.get<any>('/api/mapping/providers');
      return data.success ? data.providers?.providers || data.providers || [] : [];
    } catch {
      return [];
    }
  }

  /** Registers channels that did not come from loadProviderChannels (the TV start-up cache). */
  primeChannels(channels: Channel[]): void {
    for (const c of channels) this.channelMap.set(String(c.id), c);
  }

  /** Throws on network/HTTP/backend errors. Empty list = "provider has no channels". */
  async loadProviderChannels(providerId: string): Promise<Channel[]> {
    const data = await api.get<any>(`/api/mapping/channels/${providerId}`);
    if (!data?.success) {
      throw new Error(data?.error || 'Provider-Kanäle konnten nicht geladen werden');
    }
    const raw = data.channels?.channels ?? [];
    return raw.map((ch: any) => {
      ch.provider = providerId;
      ch.catchup = normalizeCatchup(ch);
      // IMPORTANT: raw spread FIRST, normalized LAST. Reversing this lets
      // the raw lowercase name/id overwrite the normalized fields, which
      // breaks channelMap lookups (see patch set 2).
      const normalized: Channel = {
        ...ch,
        id: ch.Id ?? ch.id,
        display_name: ch.Name ?? ch.name,
        name: String(ch.Id ?? ch.name),
        icon_url: ch.LogoUrl ?? ch.logo_url,
        streamUrl: ch.StreamUrl ?? ch.stream_url,
        provider: providerId,
        catchup: ch.catchup,
      };
      this.channelMap.set(String(normalized.id), normalized);
      return normalized;
    });
  }

  /** Throws on network/HTTP/backend errors. */
  async fetchChannels(page = 0): Promise<{ channels: Channel[]; hasMore: boolean }> {
    const url = `/api/epg/channels?page=${page}&limit=${this.config.itemsPerPage}`;
    const data = await api.get<any>(url);
    if (!data?.success || !Array.isArray(data.channels)) {
      throw new Error(data?.error || 'Ungültige Antwort vom EPG-Backend');
    }
    data.channels.forEach((c: Channel) => this.channelMap.set(String(c.id), c));
    return {
      channels: data.channels,
      hasMore: data.has_more || data.channels.length === this.config.itemsPerPage,
    };
  }

  /** Throws on network/HTTP errors. Returns [] when the channel has no EPG data. */
  async fetchProgramsForChannel(
    channelId: string | number,
    startDate: Date,
    endDate: Date,
    provider?: string | null,
    opts?: { signal?: AbortSignal; bypassCache?: boolean }
  ): Promise<Program[]> {
    if (!opts?.bypassCache) {
      const cached = this.cache.getPrograms(channelId, startDate, endDate, provider);
      if (cached) return cached;
    }

    let url = `/api/channels/${channelId}/programs?start=${startDate.toISOString()}&end=${endDate.toISOString()}`;
    if (provider) url += `&provider=${encodeURIComponent(provider)}`;
    const data = await api.get<any>(url, { signal: opts?.signal });

    let programs: Program[] = [];
    if (data?.success && Array.isArray(data.programs)) programs = data.programs;
    else if (Array.isArray(data)) programs = data;

    // The EPG server can return the detailed row and the provider-event row of one
    // slot separately; only the latter carries epg_event_id. Fold them into one.
    programs = mergeDuplicateSlots(programs);
    programs.forEach((p) => this.enrichProgram(p, channelId));
    this.cache.setPrograms(channelId, startDate, endDate, provider, programs);
    return programs;
  }

  enrichProgram(program: Program, channelId: string | number): void {
    program.channel_id = channelId;
    normalizeProgramFields(program);
    program.stream_url = program.stream;
    const start = parseProgramTime(program.start_time);
    const end = parseProgramTime(program.end_time);
    if (start) program.start_time = start.toISOString();
    if (end) program.end_time = end.toISOString();

    program.duration =
      program.duration || calculateDuration(program.start_time, program.end_time);
    program.start_time_local = formatDateTime(program.start_time, 'time', this.config.timezone);
    program.end_time_local = formatDateTime(program.end_time, 'time', this.config.timezone);
    program.date_local = formatDateTime(program.start_time, 'date', this.config.timezone);

    program.episode_formatted = formatEpisode(
      program.season_num ?? program.season_number,
      program.episode_num ?? program.episode_number
    );
    this.updateLiveState(program);
  }

  /**
   * Recompute live/past state, progress and badge from the current time.
   * Returns true if anything the UI shows changed.
   */
  updateLiveState(program: Program): boolean {
    const start = parseProgramTime(program.start_time);
    const end = parseProgramTime(program.end_time);
    if (!start || !end) return false;

    const now = new Date();
    const wasLive = !!program.is_live;
    const wasPast = !!program.is_past;
    const prevBadge = program.time_badge?.type;

    // Half-open interval [start, end): at the exact end the next programme is live,
    // never both (otherwise two Play buttons show for one minute boundary).
    program.is_live = start <= now && now < end;
    program.is_past = end <= now;

    if (program.is_live) {
      program.progress =
        calculateProgress(program.start_time, program.end_time) ?? undefined;
      program.time_remaining = calculateTimeRemaining(program.end_time);
    } else {
      program.progress = undefined;
      program.time_remaining = undefined;
    }

    program.time_badge = this.getSmartTimeBadge(program.start_time, program.end_time);

    return (
      wasLive !== program.is_live ||
      wasPast !== program.is_past ||
      prevBadge !== program.time_badge?.type
    );
  }

  getSmartTimeBadge(startTime: string, endTime: string): Program['time_badge'] {
    const now = new Date();
    const start = parseProgramTime(startTime);
    const end = parseProgramTime(endTime);
    if (!start || !end) {
      return { type: 'future', text: '', timeRange: '', class: 'time-badge future' };
    }
    const isToday = isSameDay(now, start);
    const isTomorrow = isSameDay(new Date(now.getTime() + 86400000), start);
    const isYesterday = isSameDay(new Date(now.getTime() - 86400000), start);
    const isCurrentlyAiring = start <= now && now < end;
    const t = (s: string | Date) => formatDateTime(s, 'time', this.config.timezone);
    const sd = (s: string | Date) => formatDateTime(s, 'short-date', this.config.timezone);

    if (isCurrentlyAiring) {
      return {
        type: 'live',
        text: 'LIVE',
        timeRange: `${t(startTime)} - ${t(endTime)}`,
        class: 'time-badge live',
      };
    }
    if (isToday) {
      return {
        type: 'today',
        text: `${t(startTime)} - ${t(endTime)}`,
        timeRange: '',
        class: 'time-badge today',
      };
    }
    if (isTomorrow) {
      return {
        type: 'tomorrow',
        text: `Morgen ${t(startTime)} - ${t(endTime)}`,
        timeRange: '',
        class: 'time-badge tomorrow',
      };
    }
    if (isYesterday) {
      return {
        type: 'yesterday',
        text: `Gestern ${t(startTime)} - ${t(endTime)}`,
        timeRange: '',
        class: 'time-badge yesterday',
      };
    }
    if (start < now) {
      return {
        type: 'past',
        text: `${sd(startTime)} ${t(startTime)} - ${t(endTime)}`,
        timeRange: '',
        class: 'time-badge past',
      };
    }
    return {
      type: 'future',
      text: `${sd(startTime)} ${t(startTime)} - ${t(endTime)}`,
      timeRange: '',
      class: 'time-badge future',
    };
  }

  async loadDailyProgramsForChannel(
    channelId: string | number,
    date: Date,
    opts?: { signal?: AbortSignal }
  ): Promise<Program[]> {
    const startDate = new Date(date);
    startDate.setHours(0, 0, 0, 0);
    const endDate = new Date(date);
    endDate.setHours(23, 59, 59, 999);

    const now = new Date();
    if (endDate.getTime() <= now.getTime()) {
      const channel = this.getChannel(channelId);
      const allowedHours = channel?.catchup?.enabled ? channel.catchup.hours : 0;
      if ((now.getTime() - endDate.getTime()) / 3600000 > allowedHours) {
        return [];
      }
    }

    const provider = this.getChannel(channelId)?.provider || null;
    const programs = await this.fetchProgramsForChannel(
      channelId,
      startDate,
      endDate,
      provider,
      { signal: opts?.signal }
    );
    this.cache.setDailyPrograms(channelId, startDate, programs);
    return programs;
  }

  getChannel(channelId: string | number): Channel | undefined {
    return this.channelMap.get(String(channelId));
  }

  getProgram(channelId: string | number, programKeyStr: string): Program | null {
    return this.cache.findProgram(channelId, programKeyStr, (p) =>
      programKey(channelId, p)
    );
  }

  /**
   * Fetch (and cache) the backend manifest of one channel directly from the
   * browser-facing Ultimate Backend URL. `error` says why it failed so the UI
   * can show something more useful than "no stream".
   */
  private async loadManifest(
    channel: Channel
  ): Promise<{ manifest: any | null; error?: string }> {
    const base = this.config.ultimateBackendPublicUrl;
    if (!base) return { manifest: null, error: 'no-backend-url' };
    if (!channel?.provider) return { manifest: null, error: 'no-provider' };

    // License tokens inside the DRM header expire, so the cached manifest
    // is only trusted for a few minutes.
    const cached = this.cache.getManifest(channel.provider, channel.id);
    if (cached && Date.now() - (cached.__fetched_at || 0) < MANIFEST_TTL_MS) {
      traceMark(`${channel.provider}|${channel.id}`, 'cached');
      return { manifest: cached };
    }

    const url = `${base.replace(/\/+$/, '')}/api/providers/${encodeURIComponent(
      channel.provider
    )}/channels/${encodeURIComponent(String(channel.id))}/manifest`;
    try {
      const resp = await fetch(url, { credentials: 'omit' });
      if (!resp.ok) {
        console.error(`Manifest request failed: HTTP ${resp.status} ${url}`);
        return { manifest: null, error: `http-${resp.status}` };
      }
      const manifest = await resp.json();
      traceMark(`${channel.provider}|${channel.id}`, 'manifest');
      // DRM-protected streams carry their license config in a response
      // header; unencrypted ones do not. Keep the raw value with the manifest.
      manifest.__drm_header = resp.headers.get(DRM_HEADER);
      // Encrypted stream: ask the same route plus /url for the unproxied
      // URL (the license info stays the one from this first call).
      let encrypted = false;
      try {
        encrypted = !!parseDrmHeader(manifest.__drm_header);
      } catch {
        // unusable header: getDrmInfo() reports it later
      }
      if (encrypted) {
        manifest.__stream_url = await fetchStreamUrl(url, base.replace(/\/+$/, ''));
        traceMark(`${channel.provider}|${channel.id}`, 'url');
      }
      manifest.__fetched_at = Date.now();
      this.cache.setManifest(channel.provider, channel.id, manifest);
      return { manifest };
    } catch (e) {
      console.error(`Manifest request failed (network/CORS): ${url}`, e);
      return { manifest: null, error: 'network' };
    }
  }

  private async fetchManifest(channel: Channel): Promise<any | null> {
    return (await this.loadManifest(channel)).manifest;
  }

  /**
   * Live stream URL for a channel. Order of preference:
   *   1. manifest_url (DASH/HLS - the native stream, preferred)
   *   2. a StreamUrl the channel list already carried
   *   3. ts_stream_url (converted MPEG-TS, last resort)
   */
  async resolveLiveStreamUrl(
    channel: Channel
  ): Promise<{ url: string | null; error?: string }> {
    const { manifest, error } = await this.loadManifest(channel);
    const url =
      manifest?.__stream_url ||
      manifest?.manifest_url ||
      channel?.StreamUrl ||
      channel?.streamUrl ||
      manifest?.ts_stream_url ||
      null;
    return { url, error: url ? undefined : error || 'no-stream' };
  }

  /**
   * DRM config for a channel's stream, or null when it is unencrypted.
   * Throws (German message) if the header exists but cannot be used.
   */
  async getDrmInfo(channel: Channel): Promise<DrmInfo | null> {
    const { manifest } = await this.loadManifest(channel);
    return parseDrmHeader(manifest?.__drm_header);
  }

  /**
   * Catchup of an encrypted channel: the event's own manifest route gives the
   * license info, its /url the unproxied stream. null = not possible, the
   * caller keeps the template URL.
   */
  async resolveEventStream(
    channel: Channel,
    program: Program
  ): Promise<{ url: string; drm: DrmInfo } | null> {
    if (!channel?.provider || !program.epg_event_id) return null;
    try {
      const { url, drm, originalMissing } = await resolveManifest('events', channel.provider, program.epg_event_id);
      return url && drm && !originalMissing ? { url, drm } : null;
    } catch (e) {
      console.warn('[drm] event manifest failed, using catchup template URL', e);
      return null;
    }
  }

  /**
   * Seconds of live TV the provider keeps seekable (0 = no timeshift). Read
   * from the manifest the live stream was resolved with.
   */
  async getTimeshiftSeconds(channel: Channel): Promise<number> {
    const { manifest } = await this.loadManifest(channel);
    const seconds = Number(manifest?.timeshift_seconds);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  }

  /**
   * The channel's live stream as the provider's DVR-window variant (pause /
   * rewind). Same two-step lookup as live: unencrypted streams use the
   * manifest's timeshift_manifest_url, encrypted ones the unproxied URL from
   * /manifest/url?timeshift=true plus the license info of the first call.
   * null = not available. Throws (German message) on an unusable DRM header.
   */
  async resolveTimeshiftStream(
    channel: Channel
  ): Promise<{ url: string; drm: DrmInfo | null } | null> {
    const { manifest } = await this.loadManifest(channel);
    const tsUrl: string | undefined = manifest?.timeshift_manifest_url;
    const base = (this.config.ultimateBackendPublicUrl || '').replace(/\/+$/, '');
    if (!tsUrl || !base || !channel?.provider) return null;
    const drm = parseDrmHeader(manifest.__drm_header);
    if (!drm) return { url: tsUrl, drm: null };
    const endpoint = `${base}/api/providers/${encodeURIComponent(
      channel.provider
    )}/channels/${encodeURIComponent(String(channel.id))}/manifest`;
    const direct = await fetchStreamUrl(endpoint, base, '?timeshift=true');
    return direct ? { url: direct, drm } : null;
  }

  /** Short German explanation for a resolveLiveStreamUrl() error code. */
  describeLiveError(error?: string): string {
    const base = this.config.ultimateBackendPublicUrl;
    if (error === 'no-backend-url')
      return 'Kein Stream: Backend-URL fehlt (ULTIMATE_BACKEND_URL bzw. ULTIMATE_BACKEND_PUBLIC_URL)';
    if (error === 'network')
      return `Backend ${base} aus dem Browser nicht erreichbar (Erreichbarkeit/CORS prüfen)`;
    if (error?.startsWith('http-'))
      return `Backend hat die Stream-Anfrage abgelehnt (HTTP ${error.slice(5)})`;
    return 'Kein Stream verfügbar';
  }

  /**
   * Restart of the RUNNING programme: the catchup template with the scheduled
   * end still in the future. The backend then leaves `end` off, so the origin
   * answers with a manifest that follows the live edge.
   */
  async buildRestartStreamUrl(
    channel: Channel,
    program: Program
  ): Promise<string | null> {
    if (!isRestartEligible(program, channel)) return null;
    const start = parseProgramTime(program.start_time);
    const end = parseProgramTime(program.end_time);
    if (!start || !end) return null;
    const manifest = await this.fetchManifest(channel);
    const template = manifest?.catchup_stream_url_template;
    if (!template) return null;
    return template
      .replace('{start_time}', String(Math.floor(start.getTime() / 1000)))
      .replace('{end_time}', String(Math.floor(end.getTime() / 1000)));
  }

  /**
   * Encrypted channels play the origin's manifest directly (like live and catchup). For a restart that
   * is the unproxied begin= URL of the running programme, from /manifest/url?start_time=&end_time=
   * (the scheduled end may still be ahead). Not the `events` route: that resolves the EPG event id as
   * a playback id, which for a running programme is not the programme from its start. null = keep
   * the proxied catchup URL.
   */
  async resolveRestartDirectUrl(channel: Channel, program: Program): Promise<string | null> {
    const base = (this.config.ultimateBackendPublicUrl || '').replace(/\/+$/, '');
    const start = parseProgramTime(program.start_time);
    const end = parseProgramTime(program.end_time);
    if (!base || !channel?.provider || !start || !end) return null;
    const endpoint = `${base}/api/providers/${encodeURIComponent(
      channel.provider
    )}/channels/${encodeURIComponent(String(channel.id))}/manifest`;
    const query = `?start_time=${Math.floor(start.getTime() / 1000)}&end_time=${Math.floor(end.getTime() / 1000)}`;
    return fetchStreamUrl(endpoint, base, query);
  }

  async buildCatchupStreamUrl(
    channel: Channel,
    program: Program
  ): Promise<string | null> {
    if (!channel?.catchup?.enabled) return null;
    const start = parseProgramTime(program.start_time);
    const end = parseProgramTime(program.end_time);
    if (!start || !end) return null;
    const now = new Date();
    if (end > now) return null;
    const ageHours = (now.getTime() - start.getTime()) / 3600000;
    if (ageHours > (channel.catchup.hours || 0)) return null;

    const manifest = await this.fetchManifest(channel);
    if (!manifest) return null;
    const template = manifest.catchup_stream_url_template;
    if (!template) return null;
    return template
      .replace('{start_time}', String(Math.floor(start.getTime() / 1000)))
      .replace('{end_time}', String(Math.floor(end.getTime() / 1000)));
  }
}
