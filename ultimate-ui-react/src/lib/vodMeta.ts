import type { CreditRole, PersonCredit } from './types';
import type { CreditsSource } from './people';

/**
 * Everything the Ultimate Backend knows about a VOD item beyond name and picture
 * (Content.to_dict() of GET /api/providers/<p>/vod/<content_id>), folded into one shape
 * for the web modal and the TV card. It is the VOD counterpart of lib/programMeta.ts:
 * the same labels (FSK, "Stereo", "Ton: DE/EN", "1 Std 25 Min") and the same credits
 * (-> lib/people.ts person lane) as the EPG details.
 *
 * Every field is optional and tolerant: a provider that does not deliver something simply
 * shows nothing for it.
 */
/** Artwork from the backend's `images` block; only some providers deliver it. */
export interface VodArt {
  clearlogo?: string;
  poster?: string;
  banner?: string;
  fanart?: string;
}

export interface VodMeta {
  art: VodArt;
  originalTitle?: string;
  /** The longer of description / long_description. */
  description?: string;
  year?: number;
  durationSeconds?: number;
  rating?: string;
  /** Minimum age in years (0 is a real value: "FSK 0"). */
  minAge?: number;
  kids: boolean;
  genres: string[];
  countries: string[];
  /** 0-5 community score. */
  communityRating?: number;
  copyright?: string;
  contentType?: string;
  trailerUrl?: string;
  availableFrom?: Date;
  availableUntil?: Date;
  videoQualities: string[];
  audioFormats: string[];
  audioLanguages: string[];
  subtitleLanguages: string[];
  /** Subscription tiers / bouquets that unlock it, e.g. "MagentaTV+". */
  requiredTiers: string[];
  pricingDescription?: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  credits: Partial<Record<CreditRole, PersonCredit[]>>;
}

// ---------------------------------------------------------------- helpers

const pick = (o: any, ...keys: string[]) => {
  for (const k of keys) if (o?.[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
};
const str = (v: unknown): string | undefined => {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s || undefined;
};
const posNum = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const strList = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((x) => str(typeof x === 'object' && x ? (x as any).name ?? (x as any).title : x)).filter((x): x is string => !!x)
    : [];

/** The backend sends naive timestamps ("2026-10-31T23:01:00"); they are UTC (00:01 in Germany). */
function parseUtc(v: unknown): Date | undefined {
  const s = str(v);
  if (!s) return undefined;
  const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}Z`);
  return isNaN(d.getTime()) ? undefined : d;
}

/** gnp_-style person lists: [{id, name, image, character_name}] -> PersonCredit[]. */
function persons(v: unknown): PersonCredit[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x): PersonCredit | null => {
      if (typeof x === 'string') return str(x) ? { name: x.trim() } : null;
      const name = str(pick(x, 'name', 'Name'));
      if (!name) return null;
      return {
        id: str(x.id),
        name,
        character_name: str(pick(x, 'character_name', 'character')),
        image: str(x.image),
      };
    })
    .filter((x): x is PersonCredit => !!x);
}

/** "a, b" strings of the older fields (cast, director) as plain credits. */
function namesFrom(v: unknown): PersonCredit[] {
  if (Array.isArray(v)) return persons(v);
  const s = str(v);
  return s ? s.split(/\s*,\s*/).filter(Boolean).map((name) => ({ name })) : [];
}

const LANG_NAMES: Record<string, string> = {
  deu: 'DE', ger: 'DE', de: 'DE', eng: 'EN', en: 'EN', fra: 'FR', fre: 'FR', fr: 'FR',
  spa: 'ES', es: 'ES', ita: 'IT', it: 'IT', tur: 'TR', tr: 'TR', pol: 'PL', pl: 'PL', rus: 'RU', ru: 'RU',
};
const langCode = (v: unknown): string | undefined => {
  const s = str(v)?.toLowerCase();
  if (!s || s === 'und' || s === 'zxx') return undefined;
  return LANG_NAMES[s] ?? s.toUpperCase();
};

// ------------------------------------------------------------- normaliser

export function parseVodMeta(raw: any): VodMeta {
  const r = raw ?? {};
  const pricing = r.Pricing ?? r.pricing ?? {};

  const tracks: any[] = Array.isArray(r.media_tracks) ? r.media_tracks : [];
  const langs = (...kinds: string[]) =>
    Array.from(new Set(tracks.filter((t) => kinds.includes(String(t?.kind ?? '').toLowerCase())).map((t) => langCode(t?.language)).filter((x): x is string => !!x)));

  const genres = strList(r.genres);
  const genre = str(pick(r, 'genre', 'Genre'));
  if (!genres.length && genre) genres.push(genre);

  const minutes = posNum(r.duration_minutes);
  const description = [str(r.long_description), str(pick(r, 'description', 'Description'))]
    .filter((x): x is string => !!x)
    .sort((a, b) => b.length - a.length)[0];

  const minAgeRaw = r.min_age;
  const minAge = typeof minAgeRaw === 'number' && minAgeRaw >= 0 ? minAgeRaw : undefined;

  const original = str(r.original_title);
  const title = str(pick(r, 'name', 'Name', 'title'));

  const img = (k: string) => str(raw?.images?.[k]);

  return {
    art: { clearlogo: img('clearlogo'), poster: img('poster'), banner: img('banner'), fanart: img('fanart') },
    originalTitle: original && original !== title ? original : undefined,
    description: description?.replace(/\s*\.{3}\s*$/, '…').replace(/\r?\n+$/g, '').trim() || undefined,
    year: posNum(r.release_year),
    durationSeconds: posNum(r.duration_seconds) ?? (minutes ? minutes * 60 : undefined),
    rating: str(r.rating),
    minAge,
    kids: r.is_kids_content === true,
    genres,
    countries: strList(r.countries),
    communityRating: posNum(r.community_rating),
    copyright: str(r.copyright),
    contentType: str(pick(r, 'ContentType', 'content_type')),
    trailerUrl: str(r.trailer_url),
    availableFrom: parseUtc(r.available_from),
    availableUntil: parseUtc(r.available_until),
    videoQualities: strList(r.video_qualities),
    audioFormats: strList(r.audio_formats),
    audioLanguages: langs('audio'),
    subtitleLanguages: langs('subtitle', 'subtitles', 'text'),
    requiredTiers: [...strList(pricing.required_tiers), ...strList(pricing.required_bouquets)],
    pricingDescription: str(pricing.description),
    seriesTitle: str(r.series_title),
    season: posNum(r.season_number),
    episode: posNum(r.episode_number),
    credits: {
      actors: persons(r.cast_details).length ? persons(r.cast_details) : namesFrom(r.cast),
      directors: persons(r.directors_details).length ? persons(r.directors_details) : namesFrom(r.director),
      writers: persons(r.writers_details),
      producers: persons(r.producers_details),
      presenters: persons(r.presenter_details),
    },
  };
}

/** Credits in the shape lib/people.ts reads (lanePeople / textCredits), same as for programmes. */
export const vodCredits = (m: VodMeta): CreditsSource => ({ credits: m.credits });

// ----------------------------------------------------------------- labels

/**
 * Short technical labels like the EPG's techLabels(): ["HD", "Dolby Digital", "Ton: DE/EN", "UT: DE"].
 * The best picture quality only (HD beats SD), languages only when there is something to choose.
 */
export function vodTechLabels(m: VodMeta): string[] {
  const out: string[] = [];
  const q = m.videoQualities.map((x) => x.toUpperCase());
  const best = ['UHD', '4K', 'HD', 'SD'].find((x) => q.includes(x)) ?? q[0];
  if (best) out.push(best);
  out.push(...m.audioFormats.slice(0, 2));
  if (m.audioLanguages.length > 1) out.push(`Ton: ${m.audioLanguages.join('/')}`);
  if (m.subtitleLanguages.length) out.push(`UT: ${m.subtitleLanguages.join('/')}`);
  return out;
}

const dayFmt = (d: Date) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });

export interface Availability {
  text: string;
  /** Ends within two weeks: highlighted. */
  soon: boolean;
}

/** "Verfügbar bis 31.01.2027", "Ab 01.11.2026" - nothing when the window is unknown or already open-ended. */
export function availability(m: VodMeta, now: number = Date.now()): Availability | null {
  if (m.availableUntil) {
    const left = m.availableUntil.getTime() - now;
    if (left <= 0) return { text: 'Nicht mehr verfügbar', soon: true };
    const days = Math.ceil(left / 86_400_000);
    return {
      text: days <= 14 ? `Noch ${days} ${days === 1 ? 'Tag' : 'Tage'} verfügbar` : `Verfügbar bis ${dayFmt(m.availableUntil)}`,
      soon: days <= 14,
    };
  }
  if (m.availableFrom && m.availableFrom.getTime() > now) return { text: `Ab ${dayFmt(m.availableFrom)}`, soon: false };
  return null;
}

/** "★ 2,5" - the community score. */
export const communityLabel = (m: VodMeta): string | undefined =>
  m.communityRating ? `★ ${m.communityRating.toFixed(1).replace('.', ',')}` : undefined;

/** Subscription hint for the badge: "MagentaTV+" (the tier that unlocks the title). */
export const tierLabel = (m: VodMeta): string | undefined => (m.requiredTiers.length ? m.requiredTiers.join(', ') : undefined);

/** Text version of the credits, for places without portraits: "Regie: A\nBesetzung: B (Figur), C". */
export function creditText(m: VodMeta, maxCast = 8): string {
  const fmt = (list: PersonCredit[]) =>
    list.map((p) => (p.character_name && p.character_name !== p.name ? `${p.name} (${p.character_name})` : p.name));
  const lines: [string, string[]][] = [
    ['Regie', fmt(m.credits.directors ?? [])],
    ['Moderation', fmt(m.credits.presenters ?? [])],
    ['Besetzung', fmt(m.credits.actors ?? []).slice(0, maxCast)],
  ];
  return lines.filter(([, v]) => v.length).map(([k, v]) => `${k}: ${v.join(', ')}`).join('\n');
}
