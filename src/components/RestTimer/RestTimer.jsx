import { useState, useEffect, useRef } from 'react';
import { formatTimer } from '../../utils';
import styles from './RestTimer.module.css';

function playBeep(audioCtx) {
  if (!audioCtx) return;
  try {
    const play = () => {
      const osc  = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.4, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.5);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.5);
    };
    if (audioCtx.state === 'suspended') audioCtx.resume().then(play).catch(() => {});
    else play();
  } catch {}
}

export default function RestTimer({ duration = 90, onDone, audioCtx }) {
  const [remaining, setRemaining] = useState(duration);
  // Length of this rest, which "+15s" extends without touching the saved setting.
  const [total, setTotal] = useState(duration);
  const [startedAt] = useState(() => Date.now());
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);

  // Hold the screen awake for the length of the rest.
  //
  // Safari implements push notifications but not local ones, and a suspended
  // PWA cannot run a timer, so there is no way to schedule an alert for a phone
  // that has gone to sleep. Keeping the screen on is what actually makes the
  // beep arrive — the phone sitting on the bench stays awake until rest is up.
  // (Installed web apps need iOS 18.4+; earlier versions ignore this.)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let lock = null;
    let released = false;

    const acquire = async () => {
      try {
        lock = await navigator.wakeLock.request('screen');
      } catch {
        // Denied, battery saver, or not permitted here — the timer is unaffected.
      }
    };
    acquire();

    // The system drops the lock whenever the page is hidden, so take it again
    // on the way back rather than silently losing it for the rest of the set.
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

  // Counted off a wall-clock deadline rather than by decrementing once a
  // second: browsers throttle timers in backgrounded tabs, and a rest timer
  // that pauses while the phone is locked is worse than no timer at all.
  useEffect(() => {
    const deadline = startedAt + total * 1000;
    let fired = false;

    const tick = () => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      setRemaining(Math.max(0, left));
      if (left > 0 || fired) return;
      fired = true;
      playBeep(audioCtx);
      navigator.vibrate?.([200, 100, 200]);
      onDoneRef.current();
    };

    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [startedAt, total, audioCtx]);

  const pct = (remaining / total) * 100;

  return (
    <div className={styles.bar}>
      <span className={styles.label}>Rest</span>
      <div className={styles.track}>
        <div className={styles.fill} style={{ width: `${pct}%` }} />
      </div>
      <span className={styles.countdown}>{formatTimer(remaining)}</span>
      <button className={styles.skip} aria-label="Rest 15 seconds longer" onClick={() => setTotal(t => t + 15)}>+15s</button>
      <button className={styles.skip} onClick={onDone}>Skip</button>
    </div>
  );
}
