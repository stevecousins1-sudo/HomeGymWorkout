import { convertWeight } from '../utils';
import { e1rm, fromLb, progressSeries, toLb } from './strength';

// Wendler's 5/3/1. Every weight is a percentage of a "training max" (TM), which
// is 90% of a true one-rep max. Each four-week cycle climbs from fives to a top
// single, then deloads; the last set of weeks 1-3 is as many reps as possible.
//
// Only the TMs a person typed in are stored, on the active plan:
//   program: { run, cycles: { 0: { Squat: { tm, unit }, … }, 2: { … } } }
// The TM of any later cycle is worked out from how the one before it went, so
// correcting or deleting a workout corrects the plan too. Logged exercises carry
// `program` ({ run, lift, kind, cycle, week, tm, unit }) to make that possible.

export const LIFTS = [
  { name: 'Squat',       day: 'Squat',    step: { kg: 5,   lb: 10 } },
  { name: 'Bench press', day: 'Bench',    step: { kg: 2.5, lb: 5 } },
  { name: 'Deadlift',    day: 'Deadlift', step: { kg: 5,   lb: 10 } },
  { name: 'OHP',         day: 'OHP',      step: { kg: 2.5, lb: 5 } },
];

const WEEKS = [
  { name: '5s week',    sets: [[65, 5], [75, 5], [85, 5, true]] },
  { name: '3s week',    sets: [[70, 3], [80, 3], [90, 3, true]] },
  { name: '5/3/1 week', sets: [[75, 5], [85, 3], [95, 1, true]] },
  { name: 'Deload',     sets: [[40, 5], [50, 5], [60, 5]] },
];
const WARMUP = [[40, 5], [50, 5], [60, 3]];
const DELOAD = 3;
const TM_SHARE = 0.9;

const PLATE_STEP = { kg: 2.5, lb: 5 };
const BAR = { kg: 20, lb: 45 };

export const is531 = plan => plan?.planId === '531';

/** To the nearest weight the smallest pair of plates can make. */
export function roundToPlates(weight, unit) {
  return Math.round(weight / PLATE_STEP[unit]) * PLATE_STEP[unit];
}

const loadFor = (tm, pct, unit) => Math.max(BAR[unit], roundToPlates(tm * pct / 100, unit));

export const maxToTrainingMax = (oneRepMax, unit) => roundToPlates(oneRepMax * TM_SHARE, unit);

/** Plan weeks count from 1; cycles and the weeks within them from 0. */
export function cyclePosition(planWeek) {
  return { cycle: Math.floor((planWeek - 1) / 4), week: (planWeek - 1) % 4 };
}

/** Estimated 1RM from recent sessions, to start from; null without any. */
export function estimatedMax(history, lift, unit) {
  const { metric, points } = progressSeries(lift, history, { limit: 6 });
  if (metric !== 'e1rm' || !points.length) return null;
  const best = points.reduce((a, b) => (b.value > a.value ? b : a));
  return { max: roundToPlates(fromLb(best.value, unit), unit), from: `${best.weight} ${best.unit} × ${best.reps}` };
}

/** This run's logged main work for a lift in one cycle, newest first. */
function mainWork(run, history, lift, cycle) {
  return (history || []).flatMap(h => h.exercises || []).filter(({ program: p }) =>
    p?.run === run && p.kind === 'main' && p.lift === lift && p.cycle === cycle);
}

/** 'up' when the cycle's top sets were made, 'down' when one was missed, else 'hold'. */
function verdict(logs) {
  const topSets = [0, 1, 2].map(week => {
    const ex = logs.find(l => l.program.week === week);
    const set = ex?.sets.find(s => s.plus && s.done);
    if (!set) return null;
    if ((parseFloat(set.reps) || 0) < Number(set.goal)) return 'missed';
    const { tm, unit } = ex.program;
    // Making the reps with less on the bar isn't grounds to add more.
    return toLb(set.weight, ex.unit) >= toLb(tm * set.pct / 100, unit) * 0.96 ? 'made' : 'light';
  });
  if (topSets.includes('missed')) return 'down';
  return topSets[2] === 'made' && !topSets.includes('light') ? 'up' : 'hold';
}

/**
 * The training max for a lift in a cycle: { tm, unit, change }, or null before
 * any have been set. `change` says how it follows from the previous cycle.
 */
export function trainingMax(plan, history, lift, cycle) {
  const { run, cycles = {} } = plan?.program ?? {};
  const set = Object.keys(cycles).map(Number).filter(c => cycles[c][lift]).sort((a, b) => a - b);
  if (!set.length) return null;
  if (cycles[cycle]?.[lift] || cycle < set[0]) return { ...(cycles[cycle]?.[lift] ?? cycles[set[0]][lift]), change: 'set' };

  const previous = trainingMax(plan, history, lift, cycle - 1);
  const { step } = LIFTS.find(l => l.name === lift);
  const { tm, unit } = previous;
  const change = verdict(mainWork(run, history, lift, cycle - 1));
  // Once a cycle is under way its weights stay put.
  const underWay = mainWork(run, history, lift, cycle)[0]?.program;
  if (underWay) return { tm: underWay.tm, unit: underWay.unit, change };
  return {
    tm: change === 'up' ? tm + step[unit] : change === 'down' ? roundToPlates(tm * 0.9, unit) : tm,
    unit, change,
  };
}

/** What a scheduled session calls for, or null if it isn't set-up 5/3/1. */
export function sessionProgram(plan, history, entry) {
  if (!is531(plan) || !entry) return null;
  const lift = LIFTS.find(l => l.day === entry.dayName)?.name;
  const { cycle, week } = cyclePosition(entry.week);
  const max = lift && trainingMax(plan, history, lift, cycle);
  return max ? { run: plan.program.run, lift, cycle, week, ...max } : null;
}

export function programLabel({ cycle, week }) {
  return `Cycle ${cycle + 1} · ${WEEKS[week].name}`;
}

/** The day's exercise strings; a deload drops the back-off sets and some assistance. */
export function programExercises(strings, { week }) {
  if (week !== DELOAD) return strings;
  return strings.filter(s => !s.includes('×FSL')).map(s => s.replace('— 5×', '— 3×'));
}

/** Fill in one exercise's sets, if it's the lift being programmed. */
export function applyProgram(ex, program, unit) {
  if (!program || ex.name !== program.lift) return ex;
  const { run, lift, cycle, week, tm, unit: tmUnit } = program;
  const max = tmUnit === unit ? tm : fromLb(toLb(tm, tmUnit), unit);
  const makeSet = ([pct, reps, plus]) => ({
    weight: String(loadFor(max, pct, unit)), reps: '', done: false,
    pct, goal: String(reps), ...(plus && { plus: true }),
  });
  const { sets } = WEEKS[week];
  const tag = kind => ({ run, lift, kind, cycle, week, tm, unit: tmUnit });

  if (ex.prescription.startsWith('5/3/1')) {
    const warmups = week === DELOAD ? [] : WARMUP.map(([pct, reps]) => ({ ...makeSet([pct]), goal: undefined, reps: String(reps) }));
    return {
      ...ex, program: tag('main'), sets: sets.map(makeSet),
      // A light lifter's first few all round to the empty bar; once is enough.
      warmupSets: warmups.filter((s, i) => s.weight !== warmups[i - 1]?.weight),
    };
  }
  if (ex.prescription.endsWith('×FSL')) {   // "first set last"
    return { ...ex, prescription: '5×5', program: tag('fsl'), sets: Array.from({ length: 5 }, () => makeSet([sets[0][0], 5])) };
  }
  return ex;
}

/** "65 × 5, 75 × 5, 85 × 5+ kg", for showing a session before it's started. */
export function describeSets(ex, unit) {
  if (!ex.program) return ex.prescription;
  const [first] = ex.sets;
  if (ex.program.kind === 'fsl') return `${ex.sets.length}×${first.goal} at ${first.weight} ${unit}`;
  return `${ex.sets.map(s => `${s.weight}×${s.goal}${s.plus ? '+' : ''}`).join(', ')} ${unit}`;
}

/** Fewest reps at this weight that would beat a best e1RM (in lb); null if out of reach. */
export function repsToBeat(weight, unit, bestLb) {
  const w = toLb(weight, unit);
  if (!(w > 0) || !(bestLb > 0)) return null;
  for (let r = 1; r <= 20; r++) if (e1rm(w, r) > bestLb) return r;
  return null;
}

/** Convert a set, keeping programmed weights loadable. */
export function convertSetWeight(set, from, to) {
  const weight = convertWeight(set.weight, from, to);
  return set.pct && !set.done && weight ? String(Math.max(BAR[to], roundToPlates(parseFloat(weight), to))) : weight;
}
