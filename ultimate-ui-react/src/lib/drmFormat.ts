/**
 * Custom license request/response formats, same semantics as inputstream.adaptive:
 * req_data template + wrapper for the request, unwrapper for the response.
 * Pure functions, no imports. The Android counterpart is LicenseFormat.java.
 */
export interface LicenseFormat {
  /** Request body template, e.g. "widevine2Challenge={CHA-B64U}" ({CHA-RAW} if absent). */
  reqData: string;
  wrapper: string[];
  unwrapper: string[];
  pathData: string;
  traverse: boolean;
}

const PLACEHOLDERS = ['{CHA-RAW}', '{CHA-B64}', '{CHA-B64U}'];
const WRAPPERS = ['none', 'base64', 'urlenc'];
const UNWRAPPERS = ['none', 'base64', 'json'];

// "Binary strings" (one char per byte) keep the raw challenge intact.
const toBin = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');
const fromBin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const utf8Bin = (s: string) => toBin(new TextEncoder().encode(s));

const list = (v: unknown) =>
  String(v ?? '')
    .toLowerCase()
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && x !== 'none');

/** null = plain raw license (the player default). Throws on anything we cannot do. */
export function licenseFormat(lic: any, reqData: string): LicenseFormat | null {
  const template = reqData || '{CHA-RAW}';
  const wrapper = list(lic.wrapper);
  const unwrapper = list(lic.unwrapper);
  const unknown = [
    ...(template.match(/\{(CHA|SID|KID|PSSH)-[A-Z0-9]+\}/g) || []).filter((p) => !PLACEHOLDERS.includes(p)),
    ...wrapper.filter((w) => !WRAPPERS.includes(w)),
    ...unwrapper.filter((u) => !UNWRAPPERS.includes(u)),
  ];
  if (unknown.length) throw new Error(`nicht unterstützt: ${unknown.join(', ')}`);
  const pathData = String(lic.unwrapper_params?.path_data ?? '');
  if (unwrapper.includes('json') && !pathData) throw new Error('unwrapper json ohne path_data');
  if (template === '{CHA-RAW}' && !wrapper.length && !unwrapper.length) return null;
  const traverse = String(lic.unwrapper_params?.path_data_traverse ?? '').toLowerCase() === 'true';
  return { reqData: template, wrapper, unwrapper, pathData, traverse };
}

export function wrapChallenge(f: LicenseFormat, challenge: Uint8Array): Uint8Array {
  const raw = toBin(challenge);
  // Split/join on one placeholder only, so bytes of the challenge are never re-interpreted.
  const ph = PLACEHOLDERS.find((p) => f.reqData.includes(p));
  let data = utf8Bin(f.reqData);
  if (ph) {
    const value = ph === '{CHA-RAW}' ? raw : ph === '{CHA-B64}' ? btoa(raw) : encodeURIComponent(btoa(raw));
    data = data.split(ph).join(value);
  }
  for (const w of f.wrapper) data = w === 'base64' ? btoa(data) : encodeURIComponent(data);
  return fromBin(data);
}

function findKey(node: any, key: string): unknown {
  if (!node || typeof node !== 'object') return undefined;
  if (typeof node[key] === 'string') return node[key];
  for (const child of Object.values(node)) {
    const hit = findKey(child, key);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

export function unwrapLicense(f: LicenseFormat, response: Uint8Array): Uint8Array {
  let data = response;
  for (const u of f.unwrapper) {
    if (u === 'base64') {
      data = fromBin(atob(new TextDecoder().decode(data).trim()));
      continue;
    }
    const text = new TextDecoder().decode(data);
    let value: any;
    try {
      const json = JSON.parse(text);
      value = f.traverse
        ? findKey(json, f.pathData)
        : f.pathData.split('/').filter(Boolean).reduce((n: any, k) => n?.[k], json);
    } catch {}
    // Services report errors as JSON with HTTP 200: show the start of it.
    if (typeof value !== 'string') throw new Error(`Keine Lizenz in der Antwort: ${text.slice(0, 300)}`);
    data = new TextEncoder().encode(value);
  }
  return data;
}
