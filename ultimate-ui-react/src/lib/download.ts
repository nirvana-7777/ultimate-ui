import { apiUrl, isNative } from '@/lib/platform';
import { downloadNative } from '@/lib/nativePlayer';

type Toast = (message: string, type: 'success' | 'warning' | 'error') => void;

/**
 * Saves a .ts file from one of the Flask download proxies (catchup, VOD): a HEAD
 * pre-flight first, so a refusal shows as a message instead of an error page.
 */
export async function downloadTs(path: string, filename: string, showToast: Toast, unavailable: string) {
  const url = apiUrl(path);
  try {
    const head = await fetch(url, { method: 'HEAD' });
    if (!head.ok) {
      showToast(
        head.status === 503
          ? unavailable
          : head.status === 403
          ? 'DRM-geschützt – Download nicht möglich'
          : head.status === 400
          ? 'Ungültige Download-Anfrage'
          : 'Download nicht verfügbar',
        'warning'
      );
      return;
    }
    if (isNative()) {
      // A WebView cannot save a navigation as a file: Android's DownloadManager does.
      await downloadNative(url, `${filename}.ts`);
      showToast('Download gestartet (siehe Benachrichtigung)', 'success');
    } else {
      window.location.href = url;
    }
  } catch {
    showToast('Download-Verbindung fehlgeschlagen', 'error');
  }
}

export const safeFilename = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, '_');
