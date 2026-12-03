import type { AudioQuality, NativeAudioTrack, NativeTextTrack } from '@/lib/nativePlayer';

/** Preferred audio languages offered in the settings ('' = whatever the stream marks as default). */
export const AUDIO_LANGUAGES: { code: string; label: string }[] = [
  { code: '', label: 'Automatisch' },
  { code: 'de', label: 'Deutsch' },
  { code: 'en', label: 'Englisch' },
  { code: 'fr', label: 'Französisch' },
  { code: 'es', label: 'Spanisch' },
  { code: 'it', label: 'Italienisch' },
  { code: 'tr', label: 'Türkisch' },
  { code: 'pl', label: 'Polnisch' },
  { code: 'hr', label: 'Kroatisch' },
  { code: 'sr', label: 'Serbisch' },
  { code: 'sl', label: 'Slowenisch' },
  { code: 'sv', label: 'Schwedisch' },
  { code: 'nl', label: 'Niederländisch' },
];

export const AUDIO_QUALITIES: { value: AudioQuality; label: string }[] = [
  { value: 'auto', label: 'Automatisch' },
  { value: 'stereo', label: 'Stereo' },
  { value: 'ac3', label: 'Surround (AC-3)' },
];

/** ISO 639-2 codes some streams use instead of the two-letter ones. */
const ISO3: Record<string, string> = {
  deu: 'de',
  ger: 'de',
  eng: 'en',
  fra: 'fr',
  fre: 'fr',
  spa: 'es',
  ita: 'it',
  tur: 'tr',
  pol: 'pl',
  hrv: 'hr',
  srp: 'sr',
  slv: 'sl',
  swe: 'sv',
  nld: 'nl',
  dut: 'nl',
};

let names: Intl.DisplayNames | null | undefined;

function languageName(code: string): string {
  const base = code.toLowerCase().split(/[-_]/)[0];
  if (!base || base === 'und' || base === 'mul' || base === 'zxx') return '';
  const two = ISO3[base] ?? base;
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames(['de'], { type: 'language' });
    } catch {
      names = null;
    }
  }
  try {
    return names?.of(two) ?? two.toUpperCase();
  } catch {
    return two.toUpperCase();
  }
}

const CODECS: Record<string, string> = {
  'audio/ac3': 'Dolby Digital',
  'audio/eac3': 'Dolby Digital Plus',
  'audio/eac3-joc': 'Dolby Atmos',
  'audio/ac4': 'Dolby AC-4',
  'audio/mp4a-latm': 'AAC',
  'audio/mpeg': 'MP3',
  'audio/mpeg-l2': 'MP2',
  'audio/opus': 'Opus',
  'audio/vnd.dts': 'DTS',
  'audio/vnd.dts.hd': 'DTS-HD',
  'audio/vnd.dts.hd;profile=lbr': 'DTS Express',
};

function channelLabel(n: number): string {
  if (n <= 0) return '';
  if (n === 1) return 'Mono';
  if (n === 2) return 'Stereo';
  if (n === 6) return '5.1';
  if (n === 8) return '7.1';
  return `${n} Kanäle`;
}

export interface TrackLine {
  title: string;
  detail: string;
}

export function describeAudio(t: NativeAudioTrack): TrackLine {
  const name = languageName(t.language);
  let title = name || t.label || `Spur ${t.index + 1}`;
  if (t.descriptive) title += ' (Audiodeskription)';
  const detail = [
    // A label the stream gives on top of the language (e.g. "Original") is worth showing.
    t.label && name && !t.label.toLowerCase().includes(name.toLowerCase()) ? t.label : '',
    channelLabel(t.channels),
    CODECS[t.codec.toLowerCase()] ?? '',
  ]
    .filter(Boolean)
    .join(' · ');
  return { title, detail };
}

export function describeText(t: NativeTextTrack): TrackLine {
  const name = languageName(t.language);
  let title = name || t.label || `Untertitel ${t.index + 1}`;
  if (t.forced) title += ' (erzwungen)';
  if (t.hearingImpaired) title += ' (für Hörgeschädigte)';
  return { title, detail: '' };
}
