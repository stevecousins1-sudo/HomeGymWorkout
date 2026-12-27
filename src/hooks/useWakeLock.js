import { useEffect } from 'react';

/**
 * Hold the screen awake while mounted.
 *
 * Safari implements push notifications but not local ones, and a suspended
 * PWA cannot run a timer, so there is no way to schedule an alert for a phone
 * that has gone to sleep. Keeping the screen on is what actually makes the
 * beep arrive — the phone sitting on the bench stays awake until time is up.
 * (Installed web apps need iOS 18.4+; earlier versions ignore this.)
 */
export function useWakeLock() {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let lock = null;
    let released = false;

    const acquire = async () => {
      try {
        lock = await navigator.wakeLock.request('screen');
        if (released) lock.release().catch(() => {});
      } catch {
        // Denied, battery saver, or not permitted here — the timer is unaffected.
      }
    };
    acquire();

    // The system drops the lock whenever the page is hidden, so take it again
    // on the way back rather than silently losing it part-way through.
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !released) acquire();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisibility);
      lock?.release?.().catch(() => {});
    };
  }, []);
}
