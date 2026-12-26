import { useEffect } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext';
import BottomNav from './components/BottomNav/BottomNav';
import Today from './screens/Today/Today';
import Workout from './screens/Workout/Workout';
import Movements from './screens/Movements/Movements';
import Plans from './screens/Plans/Plans';
import History from './screens/History/History';
import Auth from './screens/Auth/Auth';
import ErrorBoundary from './components/ErrorBoundary/ErrorBoundary';
import RotateGuard from './components/RotateGuard/RotateGuard';
import styles from './App.module.css';

// Apply saved theme immediately, before React renders, so there's no flash
const _savedTheme = localStorage.getItem('gymTheme');
if (_savedTheme && _savedTheme !== 'auto') {
  document.documentElement.dataset.theme = _savedTheme;
}

function AppShell() {
  const { user, loading, loadError, ready, retryLoad, theme, syncState, retrySync } = useApp();

  // Keep DOM attribute in sync whenever theme changes after login
  useEffect(() => {
    if (!theme || theme === 'auto') {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = theme;
    }
  }, [theme]);

  if (loading) {
    return (
      <div className={styles.loading}>
        <div className={styles.spinner} />
      </div>
    );
  }

  if (!user) return <Auth />;

  // Nothing loaded and nothing saved from last time. Showing an empty app here
  // would invite edits that overwrite the real data on the server.
  if (!ready) {
    return (
      <div className={styles.unavailable}>
        <div className={styles.unavailableTitle}>Can't reach the server</div>
        <p>Your data is safe, but it isn't on this device yet. Check your connection and try again.</p>
        <button className={styles.retryBtn} onClick={retryLoad}>Retry</button>
      </div>
    );
  }

  return (
    <div className={styles.layout}>
      {loadError && (
        <div className={styles.syncBanner}>
          <span className={styles.syncText}>Offline — showing your saved data. Changes will sync later.</span>
          <button className={styles.syncRetryBtn} onClick={retryLoad}>Retry</button>
        </div>
      )}
      {syncState?.pendingWorkouts > 0 && (
        <div className={styles.syncBanner}>
          <span className={styles.syncDot} />
          <span className={styles.syncText}>
            {syncState.pendingWorkouts} workout{syncState.pendingWorkouts > 1 ? 's' : ''} saved on this device,
            {syncState.syncing ? ' syncing…' : ' waiting to sync.'}
          </span>
          {!syncState.syncing && (
            <button className={styles.syncRetryBtn} onClick={retrySync}>Sync now</button>
          )}
        </div>
      )}
      {syncState?.failedWorkouts > 0 && (
        <div className={styles.errorBanner}>
          <span className={styles.syncText}>
            {syncState.failedWorkouts} workout{syncState.failedWorkouts > 1 ? 's' : ''} couldn't be
            saved to your account. {syncState.failedWorkouts > 1 ? "They're" : "It's"} kept on this device.
          </span>
          <button className={styles.syncRetryBtn} onClick={retrySync}>Retry</button>
        </div>
      )}
      {syncState?.failedChanges > 0 && (
        <div className={styles.errorBanner}>
          <span className={styles.syncText}>Some changes couldn't be saved to your account. They're kept on this device.</span>
          <button className={styles.syncRetryBtn} onClick={retrySync}>Retry</button>
        </div>
      )}
      <main className={styles.content}>
        <Routes>
          <Route path="/" element={<Today />} />
          <Route path="/workout" element={<Workout />} />
          <Route path="/movements" element={<Movements />} />
          <Route path="/plans" element={<Plans />} />
          <Route path="/history" element={<History />} />
        </Routes>
      </main>
      <BottomNav />
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <ErrorBoundary>
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      </ErrorBoundary>
      {/* Outside the shell so it also covers the loading and sign-in screens. */}
      <RotateGuard />
    </AppProvider>
  );
}
