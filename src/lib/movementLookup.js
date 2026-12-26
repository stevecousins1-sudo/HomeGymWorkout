import { MOVEMENTS } from '../data/movements';

// Built-in plans use shorthand and conditioning work that isn't in the movement
// library. Without this they have no muscle group (missing from the weekly
// totals and Records), can't be swapped, and demand a weight for a burpee.
//
// Looked up, never renamed: training history is filed under the name as logged.
const PLAN_NAMES = {
  Legs: {
    'Romanian deadlift': 'Barbell', RDL: 'Barbell', 'DB RDL': 'Dumbbell', 'Back squat': 'Barbell', OHS: 'Barbell',
    'Split squat': 'Bodyweight, Dumbbell', 'Single-leg work': 'Bodyweight', 'Hip hinge': 'Bodyweight',
    'Box jump': 'Bodyweight', 'Broad jump': 'Bodyweight', 'Power clean': 'Barbell', 'Power snatch': 'Barbell',
    'Snatch pull': 'Barbell', 'Clean pull': 'Barbell', Thrusters: 'Barbell', 'KB swing': 'Kettlebell', 'KB swings': 'Kettlebell',
  },
  Chest: { 'DB press': 'Dumbbell, Bench', 'Incline bench': 'Barbell, Rack', 'Incline DB': 'Dumbbell, Bench' },
  Back: { 'Ring row': 'Bodyweight' },
  Shoulders: { Shrug: 'Barbell', 'Reverse fly': 'Dumbbell', Jerk: 'Barbell', 'KB snatch': 'Kettlebell', 'Handstand push-up': 'Bodyweight' },
  Arms: {
    Curl: 'Dumbbell', 'Band curl': 'Resistance band', Tricep: 'Other', 'Tricep work': 'Other',
    'Tricep dips': 'Bodyweight', 'Overhead tricep': 'Cable machine', 'Skull crushers': 'Barbell, Bench',
  },
  Core: {
    Core: 'Bodyweight', Abs: 'Bodyweight', 'Abs circuit': 'Bodyweight', 'Core circuit': 'Bodyweight',
    'Core finisher': 'Bodyweight', 'Toes-to-bar': 'Pull-up bar', 'Mountain climber': 'Bodyweight',
  },
};

const planMovements = Object.entries(PLAN_NAMES).flatMap(([category, byName]) =>
  Object.entries(byName).map(([name, equipment]) => ({ name, category, equipment })));

/**
 * name → movement for everything the app knows about. The user's own come last
 * so that on a name clash their definition wins.
 */
export function buildMovementMap(customMovements = []) {
  return new Map([...planMovements, ...MOVEMENTS, ...customMovements].map(m => [m.name.toLowerCase(), m]));
}

const LOADED = /barbell|dumbbell|cable|machine|kettlebell|ez bar|belt/i;

// Listed with dumbbells or a machine, but just as often done with neither.
const WEIGHT_OPTIONAL = new Set([
  'walking lunge', 'reverse lunge', 'lateral lunge', 'curtsy lunge', 'bulgarian split squat',
  'step-up', 'calf raise', 'db calf raise', 'back extension',
]);

/**
 * Whether a set only makes sense with a weight on it. Anything done with your
 * own body, and anything we know nothing about, can be ticked off without one.
 */
export function needsWeight(movement) {
  if (!movement || movement.equipment.includes('Bodyweight')) return false;
  if (!movement.custom && WEIGHT_OPTIONAL.has(movement.name.toLowerCase())) return false;
  return LOADED.test(movement.equipment);
}
