import './lib/polyfills';
import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NowProvider } from './lib/now';
import { NativeGate } from './components/native/NativeGate';
import { isNative } from './lib/platform';
import { detectTv } from './lib/nativePlayer';
import './styles/index.css';

// Safety net: if the entry module is ever evaluated twice (same file loaded
// under two URLs), do not mount a second app over the first one.
const started = window as unknown as { __ULTIMATE_UI_STARTED__?: boolean };
if (started.__ULTIMATE_UI_STARTED__) {
  console.warn('[ultimate-ui] entry evaluated twice; skipping second mount');
} else {
  started.__ULTIMATE_UI_STARTED__ = true;
  // Android TV only (or ?tv=1 for development): its own interface, loaded on demand.
  const TvApp = lazy(() => import('./tv/TvApp'));

  const mount = (tv: boolean) => {
    if (tv) {
      const root = document.documentElement;
      root.classList.add('tv-mode');
      if (isNative()) root.classList.add('tv-native');
      root.dataset.theme = 'dark';
    }
    const app = tv ? (
      <Suspense fallback={null}>
        <TvApp />
      </Suspense>
    ) : (
      <BrowserRouter>
        <NowProvider>
          <App />
        </NowProvider>
      </BrowserRouter>
    );
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <ErrorBoundary>
          {/* Android app: server address + settings are loaded before the app mounts. */}
          {isNative() ? <NativeGate>{app}</NativeGate> : app}
        </ErrorBoundary>
      </React.StrictMode>
    );
  };

  void detectTv().then(mount, () => mount(false));
}
