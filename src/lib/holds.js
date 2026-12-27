import { splitPrescription } from './prescription';

// Timed work: planks, hangs, wall sits. A hold is stored like any other set,
// with its seconds in `reps`; `timed: true` on the exercise says so. Sessions
// logged before that flag existed are recognised by name or prescription.

const HOLD_NAME = /\b(plank|hold|hang|l-sit|wall sit)s?$/i;
const DURATION  = /^(\d+)(?:\s*-\s*\d+)?\s*(s|secs?|seconds?|m|mins?|minutes?)\b/i;

export const DEFAULT_HOLD_SECONDS = 30;

/** "60s" → 60, "30-45s" → 30, "1min" → 60; null when it isn't a duration. */
export function holdSeconds(target) {
  const m = String(target ?? '').match(DURATION);
  return m ? parseInt(m[1], 10) * (/^m/i.test(m[2]) ? 60 : 1) : null;
}

export const isHoldName = name => HOLD_NAME.test(name.trim());

/** `movement.timed` is the user's own choice for a movement they defined. */
export function isHold(name, prescription, movement) {
  if (holdSeconds(splitPrescription(prescription)?.target)) return true;
  return movement?.timed ?? isHoldName(name);
}

export function isTimedExercise(ex) {
  return ex.timed ?? isHold(ex.name, ex.prescription);
}

/**
 * The generators hand out rep targets without looking at the exercise, which
 * gives "Plank — 3×12". Restated in seconds; a number too big to be a sensible
 * rep target ("3×60") was meant as seconds already.
 */
export function holdPrescription(name, prescription, movement) {
  const split = splitPrescription(prescription);
  const n = parseInt(split?.target, 10);
  if (!n || holdSeconds(split.target) || !isHold(name, prescription, movement)) return prescription;
  return `${split.sets}×${n >= 20 ? n : DEFAULT_HOLD_SECONDS}s`;
}

/** 45 → "45s", 150 → "2:30". */
export function formatSeconds(seconds) {
  const n = Math.round(parseFloat(seconds) || 0);
  return n < 120 ? `${n}s` : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}
