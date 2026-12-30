import { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { resolveUnit } from '../../utils';
import { LIFTS, estimatedMax, maxToTrainingMax } from '../../lib/fiveThreeOne';

/** State for entering one-rep maxes, starting from what the log suggests. */
export function useMaxSetup() {
  const { history, unitPrefs } = useApp();
  const [unit, setUnit] = useState(() => resolveUnit('Squat', unitPrefs));
  const [estimates] = useState(() =>
    Object.fromEntries(LIFTS.map(l => [l.name, estimatedMax(history, l.name, unit)])));
  const [values, setValues] = useState(() =>
    Object.fromEntries(LIFTS.map(l => [l.name, estimates[l.name] ? String(estimates[l.name].max) : ''])));

  const maxes = Object.fromEntries(LIFTS.map(l => [l.name, { tm: maxToTrainingMax(parseFloat(values[l.name]) || 0, unit), unit }]));
  return {
    unit, values, maxes,
    complete: LIFTS.every(l => maxes[l.name].tm > 0),
    notes: Object.fromEntries(LIFTS.map(({ name }) => [name, [
      maxes[name].tm > 0 && `Training max ${maxes[name].tm} ${unit}`,
      estimates[name] && `from ${estimates[name].from}`,
    ].filter(Boolean).join(' · ')])),
    onChange: (next, nextUnit) => { setValues(next); setUnit(nextUnit); },
  };
}

export const SETUP_HINT = 'The most you could lift once. If you’re not sure, guess low: the weights adjust every cycle.';
