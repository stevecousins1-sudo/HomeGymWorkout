import { useMemo } from 'react';
import { strengthTrends, weeklyTotals } from '../../lib/insights';
import { formatVolume, todayISO } from '../../utils';
import styles from './InsightsPanel.module.css';

const VERDICT = {
  regressing:  { icon: '↓', label: 'Slipping' },
  plateau:     { icon: '→', label: 'Stalled' },
  progressing: { icon: '↑', label: 'Improving' },
};

/** What the training log says overall: weekly volume and which lifts are moving. */
export default function InsightsPanel({ history, bodyWeightLog, unit, onSelect }) {
  const today  = todayISO();
  const weeks  = useMemo(() => weeklyTotals(history, today, { bodyWeightLog }), [history, today, bodyWeightLog]);
  const trends = useMemo(() => strengthTrends(history, today, bodyWeightLog), [history, today, bodyWeightLog]);
  const peak   = Math.max(1, ...weeks.map(w => w.volume));
  const current = weeks[weeks.length - 1];

  return (
    <div className={styles.panel}>
      <section className={styles.card}>
        <div className={styles.title}>Weekly volume</div>
        <div className={styles.sub}>
          This week: {formatVolume(current.volume, unit)} over {current.workouts} workout{current.workouts === 1 ? '' : 's'}
        </div>
        <div className={styles.bars}>
          {weeks.map((w, i) => {
            const [, m, d] = w.week.split('-').map(Number);
            return (
              <div key={w.week} className={styles.barCol}
                role="img" aria-label={`Week of ${d}/${m}: ${formatVolume(w.volume, unit)}, ${w.workouts} workouts`}>
                <div className={styles.barTrack}>
                  <div
                    className={`${styles.bar}${i === weeks.length - 1 ? ' ' + styles.barNow : ''}`}
                    style={{ height: w.volume > 0 ? `${Math.max(3, (w.volume / peak) * 100)}%` : 0 }}
                  />
                </div>
                <div className={styles.barLabel}>{d}/{m}</div>
              </div>
            );
          })}
        </div>
      </section>

      <section className={styles.card}>
        <div className={styles.title}>Strength trends</div>
        <div className={styles.sub}>
          {trends.length
            ? 'Your best in the last 3 sessions against the 3 before'
            : 'Log an exercise six times to see whether it’s improving or stalling.'}
        </div>
        {trends.map(t => (
          <button key={t.name} className={styles.trend} onClick={() => onSelect(t.name)}>
            <span className={styles.trendName}>{t.name}{t.metric === 'reps' ? ' · reps' : t.metric === 'time' ? ' · time' : ''}</span>
            <span className={`${styles.verdict} ${styles[t.status]}`}>
              {VERDICT[t.status].icon} {VERDICT[t.status].label} {t.pct > 0 ? '+' : ''}{t.pct}%
            </span>
          </button>
        ))}
      </section>
    </div>
  );
}
