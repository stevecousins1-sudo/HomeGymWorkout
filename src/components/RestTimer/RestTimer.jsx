import { useState, useEffect, useRef } from 'react';
import { formatTimer } from '../../utils';
import { playBeep } from '../../lib/beep';
import { useWakeLock } from '../../hooks/useWakeLock';
import styles from './RestTimer.module.css';

export default function RestTimer({ duration = 90, onDone, audioCtx }) {
  const [remaining, setRemaining] = useState(duration);
  // Length of this rest, which "+15s" extends without touching the saved setting.
  const [total, setTotal] = useState(duration);
  const [startedAt] = useState(() => Date.now());
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);

  useWakeLock();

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
