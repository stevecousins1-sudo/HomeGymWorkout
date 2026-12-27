import { useState, useEffect, useRef } from 'react';
import { formatTimer } from '../../utils';
import { playBeep } from '../../lib/beep';
import { useWakeLock } from '../../hooks/useWakeLock';
import styles from './HoldTimer.module.css';

const GET_READY_MS = 5000;

/**
 * Counts a plank or hang down, after a few seconds to get into position. Fills
 * the screen so it can be read from the floor. `onDone` gets the seconds
 * actually held, whether it ran out or was stopped early.
 */
export default function HoldTimer({ name, label, seconds, audioCtx, onDone, onCancel }) {
  const [goAt] = useState(() => Date.now() + GET_READY_MS);
  const [total, setTotal] = useState(seconds);
  const [now, setNow] = useState(() => Date.now());
  const begun = useRef(false);
  const finished = useRef(false);
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);
  useWakeLock();

  // Off the wall clock, like the rest timer: intervals stall in the background.
  useEffect(() => {
    const tick = () => {
      const t = Date.now();
      setNow(t);
      if (t >= goAt && !begun.current) {
        begun.current = true;
        playBeep(audioCtx, 660);
      }
      if (t < goAt + total * 1000 || finished.current) return;
      finished.current = true;
      playBeep(audioCtx);
      navigator.vibrate?.([200, 100, 200]);
      onDoneRef.current(total);
    };
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [goAt, total, audioCtx]);

  const ready = now < goAt;
  const left  = Math.max(0, Math.ceil(((ready ? goAt : goAt + total * 1000) - now) / 1000));

  function stop() {
    if (finished.current) return;
    finished.current = true;
    const held = Math.floor((Date.now() - goAt) / 1000);
    if (held > 0) onDone(Math.min(held, total));
    else onCancel();
  }

  return (
    <div className={`${styles.screen}${ready ? ' ' + styles.ready : ''}`} role="dialog" aria-label={`${name} timer`}>
      <div className={styles.name}>{name}</div>
      <div className={styles.label}>{label} · {total}s</div>
      <div className={styles.phase}>{ready ? 'Get ready' : 'Hold'}</div>
      <div className={styles.count}>{ready ? left : formatTimer(left)}</div>
      <div className={styles.track}>
        <div className={styles.fill} style={{ width: ready ? '100%' : `${(left / total) * 100}%` }} />
      </div>
      <div className={styles.actions}>
        <button className={styles.secondary} onClick={onCancel}>Cancel</button>
        <button className={styles.secondary} onClick={() => setTotal(t => t + 10)}>+10s</button>
        <button className={styles.primary} onClick={stop} disabled={ready}>Stop &amp; log</button>
      </div>
    </div>
  );
}
