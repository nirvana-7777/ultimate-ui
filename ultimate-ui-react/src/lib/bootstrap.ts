import type { BackendConfig } from '@/lib/api';

/**
 * In the browser Flask embeds the SPA settings as window.__ULTIMATE_CONFIG__
 * (templates/spa.html). The Android app has no template, so it loads the same
 * data from GET /api/ui-config before the app is mounted.
 */
export async function fetchRemoteConfig(serverUrl: string, timeoutMs = 8000): Promise<BackendConfig> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${serverUrl}/api/ui-config`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const cfg = await resp.json();
    if (!cfg || typeof cfg !== 'object' || !cfg.ultimate_backend) {
      throw new Error('Antwort ist keine Ultimate-UI-Konfiguration');
    }
    return cfg as BackendConfig;
  } finally {
    clearTimeout(timer);
  }
}

export function installConfig(cfg: BackendConfig): void {
  (window as unknown as { __ULTIMATE_CONFIG__?: BackendConfig }).__ULTIMATE_CONFIG__ = cfg;
}
