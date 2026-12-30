import { addDaysISO } from '../utils';

// Moving a plan when life gets in the way. Sessions keep their order and land
// on the weekdays the plan already trains, so rest days survive the move.

const weekday = iso => new Date(iso + 'T00:00:00').getDay();
const outstanding = e => !e.done && !e.skipped;

/** Sessions missed since the last one that was done or skipped, oldest first. */
export function missedSessions(plan, today) {
  const run = [];
  for (const entry of (plan?.schedule ?? []).filter(e => e.date <= today).reverse()) {
    if (!outstanding(entry)) break;
    if (entry.date < today) run.unshift(entry);
  }
  return run;
}

/** Earliest day the session on `from` can move to without overtaking another. */
export function earliestMove(plan, from, today) {
  const before = plan.schedule.filter(e => outstanding(e) && e.date >= today && e.date < from).at(-1);
  return before ? addDaysISO(before.date, 1) : today;
}

/**
 * The session on `from`, and every outstanding one after it, moved to training
 * days from `start` onwards. Sessions done or skipped stay where they are.
 */
export function movePlan(plan, from, start) {
  const moving = plan.schedule.filter(e => e.date >= from && outstanding(e));
  if (!moving.length) return plan;
  const staying  = plan.schedule.filter(e => !moving.includes(e));
  const taken    = new Set(staying.map(e => e.date));   // sessions are looked up by date
  const weekdays = new Set(plan.schedule.map(e => weekday(e.date)));

  let date = start;
  const moved = moving.map(entry => {
    while (taken.has(date) || !weekdays.has(weekday(date))) date = addDaysISO(date, 1);
    const placed = { ...entry, date };
    date = addDaysISO(date, 1);
    return placed;
  });
  return {
    ...plan,
    moved: true,   // the dates no longer follow from startDate
    schedule: [...staying, ...moved].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/** Where a move would put the first session and the end of the plan. */
export function describeMove(plan, from, start) {
  const next = movePlan(plan, from, start);
  const before = new Set(plan.schedule);
  const moved = next.schedule.filter(e => !before.has(e));
  return { count: moved.length, first: moved[0], last: next.schedule.at(-1) };
}
