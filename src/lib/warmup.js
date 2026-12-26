import { convertWeight } from '../utils';

// Share of the working weight and reps for each warm-up set. Reps fall as the
// load climbs, so the ramp primes the lift without tiring it.
const RAMPS = {
  1: [[0.6, 6]],
  2: [[0.5, 8], [0.75, 4]],
  3: [[0.4, 10], [0.6, 6], [0.8, 3]],
  4: [[0.4, 10], [0.55, 6], [0.7, 4], [0.85, 2]],
  5: [[0.4, 10], [0.5, 8], [0.65, 5], [0.75, 3], [0.85, 2]],
  6: [[0.4, 10], [0.5, 8], [0.6, 5], [0.7, 4], [0.8, 2], [0.9, 1]],
};

/**
 * Warm-up sets leading to `workWeight`, rounded to something loadable and, on a
 * barbell, never lighter than the bar. Blank sets when there's no weight to
 * work from.
 */
export function warmupSets(count, workWeight, unit, isBarbell) {
  const work = parseFloat(workWeight) || 0;
  const step = isBarbell ? (unit === 'kg' ? 2.5 : 5) : (unit === 'kg' ? 1 : 2.5);
  const bar  = isBarbell ? (unit === 'kg' ? 20 : 45) : 0;
  return (RAMPS[count] ?? RAMPS[3]).map(([share, reps]) => {
    if (work <= 0) return { weight: '', reps: '', done: false };
    const w = Math.min(work, Math.max(bar, Math.round((work * share) / step) * step));
    return { weight: w > 0 ? String(w) : '', reps: String(reps), done: false };
  });
}

/** Heaviest completed weight of a past session, in `unit`. */
export function topWeight(last, unit) {
  const top = Math.max(0, ...(last?.sets ?? []).filter(s => s.done).map(s => parseFloat(s.weight) || 0));
  return top > 0 ? convertWeight(String(top), last.unit || 'lb', unit) : '';
}
