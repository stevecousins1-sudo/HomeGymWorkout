// Estimated 1RM (e1RM) — the strength metric the app uses for records, charts
// and plateau detection.
//
// Raw max weight ignores reps (a grindy single beats a clean triple), and
// single-set volume (weight × reps) rewards light high-rep work over heavy
// work. e1RM normalises both onto one comparable number.
//
// Not everything has a weight, though. Holds are measured in seconds, and work
// done with nothing added in reps. Pull-ups and dips lift the whole body, so
// once a body weight is logged they get an e1RM like anything else.

import { isTimedExercise } from './holds';

export const LB_PER_KG = 2.2046;

/** Convert any weight to pounds, the app's internal comparison unit. */
export function toLb(weight, unit) {
  const w = parseFloat(weight) || 0;
  return unit === 'kg' ? w * LB_PER_KG : w;
}

/** Convert pounds back into the given display unit. */
export function fromLb(lb, unit) {
  return unit === 'kg' ? lb / LB_PER_KG : lb;
}

// Beyond this, rep-max formulas diverge wildly and stop being meaningful.
const MAX_MODELLED_REPS = 20;

/**
 * Estimated 1RM from a single set.
 *
 * Blends Epley and Brzycki in the 2-12 rep range where both are well
 * validated, and falls back to Epley alone above that (Brzycki's linear
 * denominator degrades badly and blows up entirely at 37 reps).
 *
 * Returns 0 when the set can't be modelled, so callers can filter it out.
 */
export function e1rm(weight, reps) {
  const w = parseFloat(weight) || 0;
  const r = parseFloat(reps) || 0;
  if (w <= 0 || r <= 0) return 0;
  if (r === 1) return w;

  const capped  = Math.min(r, MAX_MODELLED_REPS);
  const epley   = w * (1 + capped / 30);
  if (capped > 12) return epley;

  const brzycki = w * 36 / (37 - capped);
  return (epley + brzycki) / 2;
}

/**
 * Drop sets. A set's own weight and reps are where it *started*; `drops` is the
 * chain of lighter mini-sets performed straight after it, each `{ weight, reps }`
 * in the exercise's unit. A set with drops is still one set — it counts once in
 * set totals — but the work done in the drops counts towards volume.
 *
 * Drops are deliberately left out of e1RM, records and progression: they're
 * performed fatigued, so a drop of 12 at a light weight says nothing about
 * what the lifter can do fresh, and would inflate every estimate.
 */

/** Drops with something entered, reduced to the stored `{ weight, reps }` shape. */
export function cleanDrops(drops) {
  return (drops || [])
    .filter(d => String(d?.weight ?? '').trim() !== '' || String(d?.reps ?? '').trim() !== '')
    .map(d => ({ weight: d.weight ?? '', reps: d.reps ?? '' }));
}

/** Volume of one set in pounds: weight × reps, plus every drop that followed it. */
export function setVolumeLb(set, unit) {
  const chain = [set, ...(set?.drops || [])];
  return chain.reduce((sum, s) => sum + toLb(s?.weight, unit) * (parseFloat(s?.reps) || 0), 0);
}

// ── Body weight ─────────────────────────────────────────────────────────────

const LIFTS_BODY = /\b(pull|chin|muscle)[- ]?ups?\b|\bdips?\b/i;
// Feet on the floor, or something else taking part of the load.
const PART_LOAD  = /australian|inverted|assisted|band|bench|machine|jumping|hip|plank/i;

/** Whether an exercise lifts (near enough) all of you: pull-ups, dips. */
export function usesBodyWeight(name) {
  return LIFTS_BODY.test(name) && !PART_LOAD.test(name);
}

/**
 * Body weight in pounds on a given day: the last entry up to then, or the first
 * one ever for days before logging began. 0 when nothing has been logged.
 */
export function bodyWeightLbOn(log, date) {
  if (!log?.length) return 0;
  const entry = log.findLast(e => e.date <= date) ?? log[0];
  return toLb(entry.weight, entry.unit);
}

/** Pounds lifted across an exercise's done sets, not counting body weight. */
export function exerciseVolumeLb(ex, unit = ex.unit || 'lb') {
  if (isTimedExercise(ex)) return 0;   // its "reps" are seconds
  return ex.sets.filter(s => s.done).reduce((a, s) => a + setVolumeLb(s, unit), 0);
}

/** The body weight moved on top of that, by pull-ups and dips. */
export function bodyVolumeLb(exercises, bodyLb) {
  if (!bodyLb) return 0;
  return (exercises || [])
    .filter(ex => usesBodyWeight(ex.name) && !isTimedExercise(ex))
    .flatMap(ex => (ex.sets || []).filter(s => s.done))
    .flatMap(s => [s, ...(s.drops || [])])
    .reduce((a, s) => a + bodyLb * (parseFloat(s.reps) || 0), 0);
}

/**
 * A workout's volume as shown. `entry.volume` is stored without body weight, so
 * that logging one later counts for past workouts as well.
 */
export function entryVolumeLb(entry, bodyWeightLog) {
  return (entry.volume || 0) + bodyVolumeLb(entry.exercises, bodyWeightLbOn(bodyWeightLog, entry.date));
}

// ── Records ─────────────────────────────────────────────────────────────────

/** What one set is worth on every scale it can be measured on (weights in lb). */
export function setStats(set, ex, unit, bodyLb = 0) {
  const n = parseFloat(set?.reps) || 0;
  const none = { e1rm: 0, weight: 0, reps: 0, seconds: 0, body: false };
  if (n <= 0) return none;
  if (isTimedExercise(ex)) return { ...none, seconds: n };
  const added = Math.max(0, toLb(set.weight, unit));
  const body  = usesBodyWeight(ex.name) ? bodyLb : 0;
  return { e1rm: e1rm(added + body, n), weight: added, reps: added > 0 ? 0 : n, seconds: 0, body: body > 0 };
}

/**
 * Which record a set breaks: 'weight', 'strength', 'reps', 'time' or null.
 * The first time you ever do something unweighted is not a record.
 */
export function recordBroken(stats, best) {
  if (stats.weight > (best?.weight || 0)) return 'weight';
  // Your own weight drifts from day to day; that alone isn't getting stronger.
  const margin = stats.body ? 1.01 : 1;
  if (stats.weight > 0 && stats.e1rm > (best?.e1rm || 0) * margin) return 'strength';
  if (best?.reps > 0 && stats.reps > best.reps) return 'reps';
  if (best?.seconds > 0 && stats.seconds > best.seconds) return 'time';
  return null;
}

/**
 * All-time bests per exercise name, derived from history: the best e1RM and the
 * heaviest weight added (in lb, plus the raw value and unit they were logged
 * in), the most reps with nothing added — in one set and in one workout — and
 * the longest hold.
 */
export function buildRecords(history, bodyWeightLog) {
  const recs = {};
  for (const entry of history || []) {
    const bodyLb = bodyWeightLbOn(bodyWeightLog, entry.date);
    const repsToday = {};
    for (const ex of (entry.exercises || [])) {
      const unit = ex.unit || 'lb';
      const rec = recs[ex.name] ||= {
        name: ex.name,
        e1rm: 0, e1rmDate: null, e1rmReps: 0, e1rmWeight: 0, e1rmBody: false,
        weight: 0, rawWeight: 0, rawUnit: unit, unit,
        reps: 0, workoutReps: 0, seconds: 0,
      };
      for (const set of (ex.sets || [])) {
        if (!set.done) continue;
        const stats = setStats(set, ex, unit, bodyLb);
        if (stats.e1rm > rec.e1rm) {
          rec.e1rm       = stats.e1rm;
          rec.e1rmDate   = entry.date;
          rec.e1rmReps   = parseFloat(set.reps) || 0;
          rec.e1rmWeight = parseFloat(set.weight) || 0;
          rec.e1rmBody   = stats.body;
          rec.unit       = unit;
        }
        if (stats.weight > rec.weight) {
          rec.weight    = stats.weight;
          rec.rawWeight = parseFloat(set.weight) || 0;
          rec.rawUnit   = unit;
        }
        rec.reps    = Math.max(rec.reps, stats.reps);
        rec.seconds = Math.max(rec.seconds, stats.seconds);
        repsToday[ex.name] = (repsToday[ex.name] || 0) + stats.reps;
        rec.workoutReps = Math.max(rec.workoutReps, repsToday[ex.name]);
      }
    }
  }
  return recs;
}

/** Skipped exercises are saved too, with nothing ticked. */
export function hasDoneSet(ex) {
  return !!ex?.sets?.some(s => s.done);
}

/** The most recent time an exercise was actually done: { sets, unit }, or null. */
export function lastPerformed(exerciseName, history) {
  for (const entry of history || []) {
    const ex = entry.exercises?.find(e => e.name === exerciseName && hasDoneSet(e));
    if (ex) return { sets: ex.sets, unit: ex.unit || 'lb' };
  }
  return null;
}

/**
 * How an exercise has gone, session by session (oldest first), on whichever
 * scale suits it: 'time' for holds, 'e1rm' when there's a load to go by, or
 * else 'reps' — the best set done with nothing added.
 *
 * `history` is newest-first, as stored in AppContext. Values are in lb, reps or
 * seconds.
 */
export function progressSeries(exerciseName, history, { bodyWeightLog, limit = 12 } = {}) {
  const sessions = (history || [])
    .filter(h => h.exercises?.some(e => e.name === exerciseName && hasDoneSet(e)))
    .slice(0, limit)
    .reverse()
    .map(session => {
      const bodyLb = bodyWeightLbOn(bodyWeightLog, session.date);
      // The same exercise can appear twice in a session (top sets, then volume).
      const sets = session.exercises
        .filter(e => e.name === exerciseName)
        .flatMap(ex => ex.sets.filter(s => s.done)
          .map(set => ({ set, unit: ex.unit || 'lb', ...setStats(set, ex, ex.unit || 'lb', bodyLb) })));
      const best = key => sets.reduce((a, b) => (b[key] > a[key] ? b : a), sets[0]);
      return { date: session.date, sets, best };
    });

  const having = key => sessions.filter(s => s.best(key)[key] > 0);
  const latest = sessions.at(-1);
  const loaded = having('e1rm');
  const metric = latest?.best('seconds').seconds > 0 ? 'time'
    : loaded.length > 0 && loaded.length * 2 >= sessions.length ? 'e1rm'
    : 'reps';
  const key = { time: 'seconds', e1rm: 'e1rm', reps: 'reps' }[metric];

  return {
    metric,
    points: having(key).map(({ date, sets, best }) => {
      const top = best(key);
      return {
        date,
        value: Math.round(top[key] * 10) / 10,
        total: sets.reduce((a, s) => a + s[key], 0),
        unit: top.unit,
        weight: parseFloat(top.set.weight) || 0,
        reps: parseFloat(top.set.reps) || 0,
        body: top.body,
      };
    }),
  };
}

/**
 * Classify recent movement for an exercise.
 *
 * Compares the best of the most recent `window` sessions against the `window`
 * before it, so a single bad day doesn't read as a plateau. Returns null when
 * there isn't enough data to say anything honest.
 */
export function analyseTrend(exerciseName, history, { bodyWeightLog, window = 3 } = {}) {
  const { metric, points } = progressSeries(exerciseName, history, { bodyWeightLog, limit: window * 2 });
  if (points.length < window * 2) return null;

  const bestOf = arr => Math.max(...arr.map(p => p.value));
  const prev = bestOf(points.slice(0, -window));
  const now  = bestOf(points.slice(-window));

  const pct = (now - prev) / prev * 100;
  const status = pct >= 2 ? 'progressing' : pct <= -2 ? 'regressing' : 'plateau';
  return { metric, status, pct: Math.round(pct * 10) / 10, prev, now, sessions: points.length };
}
