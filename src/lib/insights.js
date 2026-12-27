import { addDaysISO } from '../utils';
import { analyseTrend, entryVolumeLb } from './strength';

/** The Monday of the week a 'YYYY-MM-DD' date falls in. */
export function weekStart(iso) {
  const dow = new Date(iso + 'T12:00:00').getDay();
  return addDaysISO(iso, dow === 0 ? -6 : 1 - dow);
}

/** Workouts, sets and volume for each of the last `weeks` weeks, oldest first. */
export function weeklyTotals(history, today, { weeks = 8, bodyWeightLog } = {}) {
  const thisWeek = weekStart(today);
  const out = Array.from({ length: weeks }, (_, i) => ({
    week: addDaysISO(thisWeek, (i - weeks + 1) * 7), workouts: 0, sets: 0, volume: 0,
  }));
  const byWeek = new Map(out.map(w => [w.week, w]));
  for (const h of history) {
    const w = byWeek.get(weekStart(h.date));
    if (!w) continue;
    w.workouts += 1;
    w.sets += h.sets || 0;
    w.volume += entryVolumeLb(h, bodyWeightLog);
  }
  return out;
}

/**
 * Consecutive weeks with at least one workout. A week that has only just begun
 * doesn't break the run — it simply hasn't been added yet.
 */
export function weekStreak(history, today) {
  const trained = new Set(history.map(h => weekStart(h.date)));
  let week = weekStart(today);
  if (!trained.has(week)) week = addDaysISO(week, -7);
  let n = 0;
  while (trained.has(week)) { n += 1; week = addDaysISO(week, -7); }
  return n;
}

const URGENCY = { regressing: 0, plateau: 1, progressing: 2 };

/**
 * Trend (strength, reps or time) for every exercise with enough sessions to judge, those
 * needing attention first. Lifts not trained in the last eight weeks are left
 * out: "stalled" is meaningless for something you stopped doing.
 */
export function strengthTrends(history, today, bodyWeightLog) {
  const since = addDaysISO(today, -56);
  const names = new Set(history.filter(h => h.date >= since).flatMap(h => (h.exercises || []).map(e => e.name)));
  return [...names]
    .map(name => ({ name, ...analyseTrend(name, history, { bodyWeightLog }) }))
    .filter(t => t.status)
    .sort((a, b) => URGENCY[a.status] - URGENCY[b.status] || a.pct - b.pct);
}
