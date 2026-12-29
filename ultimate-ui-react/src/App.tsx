import { Routes, Route, Navigate } from 'react-router-dom';
import { Layout } from './components/layout/Layout';
import { EPGPage } from './pages/EPGPage';
import { ConfigPage } from './pages/ConfigPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { MonitoringPage } from './pages/MonitoringPage';
import { MappingPage } from './pages/MappingPage';
import { SearchPage } from './pages/SearchPage';
import { VodPage } from './pages/VodPage';
import { RecordingsPage } from './pages/RecordingsPage';
import { EventsPage } from './pages/EventsPage';
import { BookmarksPage } from './pages/BookmarksPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { UpdateBanner } from './components/native/UpdateBanner';
import { ThemeProvider } from './hooks/useTheme';
import { ToastProvider } from './lib/toast';

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <Layout>
          <Routes>
            <Route path="/" element={<EPGPage />} />
            <Route path="/events" element={<EventsPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/vod" element={<VodPage />} />
            <Route path="/bookmarks" element={<BookmarksPage />} />
            <Route path="/favorites" element={<FavoritesPage />} />
            <Route path="/recordings" element={<RecordingsPage />} />
            <Route path="/config" element={<ConfigPage />} />
            <Route path="/providers" element={<ProvidersPage />} />
            <Route path="/monitoring" element={<MonitoringPage />} />
            <Route path="/mapping" element={<MappingPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Layout>
        <UpdateBanner />
      </ToastProvider>
    </ThemeProvider>
  );
}
