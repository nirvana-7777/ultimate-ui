import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Native-app helpers. The Android app is this same SPA inside a Capacitor
 * WebView. In a browser isNative() is false and apiUrl() returns its argument
 * unchanged, so the web build behaves exactly as before.
 *
 * @capacitor/core must be bundled: the bare window.Capacitor that the native
 * bridge injects has no registerPlugin(), so plugins cannot be looked up
 * through it.
 */

export function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/** Proxy for a native Capacitor plugin by name, or null outside the app. */
export function registerNativePlugin<T extends object>(name: string): T | null {
  if (!isNative()) return null;
  try {
    return registerPlugin<T>(name);
  } catch {
    return null;
  }
}

const SERVER_KEY = 'ultimate.serverUrl';

/**
 * "192.168.1.5:7779" -> "http://192.168.1.5:7779"; trailing slashes removed;
 * a path prefix (reverse proxy) is kept. Returns '' for anything unusable.
 */
export function normalizeServerUrl(input: string): string {
  let value = input.trim();
  if (!value) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function getServerUrl(): string {
  try {
    return localStorage.getItem(SERVER_KEY) || '';
  } catch {
    return '';
  }
}

export function setServerUrl(url: string): void {
  try {
    localStorage.setItem(SERVER_KEY, url);
  } catch {
    /* storage unavailable: the app asks again on next start */
  }
}

export function clearServerUrl(): void {
  try {
    localStorage.removeItem(SERVER_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Server-relative path ("/api/...") -> absolute URL in the app. Absolute URLs
 * and the browser build are returned untouched.
 */
export function apiUrl(path: string): string {
  if (!isNative() || !path.startsWith('/') || path.startsWith('//')) return path;
  return `${getServerUrl()}${path}`;
}
