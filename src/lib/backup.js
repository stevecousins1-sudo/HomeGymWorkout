// A backup file holds everything in the account: { app, version, exportedAt,
// history, settings }. Files from before settings were included are a bare
// array of workouts, and still import.
//
// Restoring only ever adds. Where the account already has something, such as a
// note on the same movement, the account's own version is kept, so importing an
// old backup (or the same one twice) can't undo anything newer.

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isName   = v => typeof v === 'string' && v.trim() !== '';
const isDate   = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
const isUnit   = v => v === 'kg' || v === 'lb';

export function buildBackup(history, settings) {
  return { app: 'HomeGymWorkout', version: 2, exportedAt: new Date().toISOString(), history, settings };
}

/** Imported rows we can actually show, with every field the app relies on. */
function readWorkouts(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(e => isDate(e?.date) && isName(e.name))
    .map(e => ({
      id: e.id,
      date: e.date,
      name: e.name,
      dayName: e.dayName || e.name,
      duration: Number(e.duration) || 0,
      volume: Number(e.volume) || 0,
      sets: Number(e.sets) || 0,
      notes: typeof e.notes === 'string' ? e.notes : '',
      exercises: (Array.isArray(e.exercises) ? e.exercises : [])
        .filter(x => typeof x?.name === 'string')
        .map(x => ({ ...x, sets: Array.isArray(x.sets) ? x.sets.filter(Boolean) : [] })),
    }));
}

const isSession = e => isDate(e?.date) && isName(e.dayName);
const isPlanDef = p => isObject(p) && p.id != null && isName(p.name)
  && Array.isArray(p.schedule) && Array.isArray(p.dayNames) && p.weeks > 0 && isObject(p.exerciseTemplates);

// Which entries of each list are usable, and what makes two the same.
const LISTS = {
  custom_movements: [m => isName(m?.name) && isName(m.category) && typeof m.equipment === 'string', m => m.name.toLowerCase()],
  templates:        [t => isName(t?.name) && Array.isArray(t.exercises) && t.exercises.every(x => isName(x?.name)), t => String(t.id ?? t.name)],
  custom_plans:     [isPlanDef, p => String(p.id)],
  body_weight_log:  [w => isDate(w?.date) && Number(w.weight) > 0 && isUnit(w.unit), w => w.date],
};
const MAPS = {
  exercise_notes: isName,
  unit_prefs:     isUnit,
  rest_prefs:     v => Number.isFinite(v) && v > 0,
};

/** Throws on something that isn't a backup at all. */
export function readBackup(parsed) {
  if (Array.isArray(parsed)) return { workouts: readWorkouts(parsed), settings: {} };
  if (!isObject(parsed) || !Array.isArray(parsed.history)) throw new Error('Not a backup');
  return { workouts: readWorkouts(parsed.history), settings: isObject(parsed.settings) ? parsed.settings : {} };
}

/** The changes that add a backup's settings to the current ones. */
export function mergeSettings(current, backup) {
  const patch = {};
  for (const [key, [usable, idOf]] of Object.entries(LISTS)) {
    const have = new Set(current[key].map(idOf));
    const extra = (Array.isArray(backup[key]) ? backup[key] : []).filter(item => {
      if (!usable(item) || have.has(idOf(item))) return false;
      have.add(idOf(item));
      return true;
    });
    if (extra.length) patch[key] = [...current[key], ...extra];
  }
  patch.body_weight_log?.sort((a, b) => a.date.localeCompare(b.date));

  for (const [key, usable] of Object.entries(MAPS)) {
    const extra = Object.entries(isObject(backup[key]) ? backup[key] : {})
      .filter(([name, value]) => usable(value) && !Object.hasOwn(current[key], name));
    if (extra.length) patch[key] = { ...current[key], ...Object.fromEntries(extra) };
  }
  // The unit picked for everything is recorded in both places.
  if (patch.unit_prefs?.['*'] && !current.unit_prefs['*']) patch.global_unit = patch.unit_prefs['*'];

  const plan = backup.active_plan;
  if (!current.active_plan && isObject(plan) && isName(plan.planName)
    && Array.isArray(plan.schedule) && plan.schedule.length > 0 && plan.schedule.every(isSession)) {
    patch.active_plan = plan;
    if (current.has_machines === null && typeof backup.has_machines === 'boolean') patch.has_machines = backup.has_machines;
  }
  return patch;
}

const LABELS = {
  active_plan: 'plan', custom_movements: 'movements', templates: 'templates', custom_plans: 'custom plans',
  body_weight_log: 'body weight', exercise_notes: 'exercise notes', unit_prefs: 'units', rest_prefs: 'rest times',
};

/** "Restored 3 workouts, movements and exercise notes" */
export function describeRestore(workouts, settingKeys) {
  const parts = [
    workouts > 0 && `${workouts} workout${workouts === 1 ? '' : 's'}`,
    ...Object.keys(LABELS).filter(k => settingKeys.includes(k)).map(k => LABELS[k]),
  ].filter(Boolean);
  if (!parts.length) return 'Everything in that backup is already here';
  const last = parts.pop();
  return `Restored ${parts.length ? `${parts.join(', ')} and ${last}` : last}`;
}

/**
 * Hand a file to the user. On a phone that's the share sheet, which can save to
 * Files; downloads from a home-screen app are unreliable on iOS.
 */
export async function saveFile(name, text) {
  const file = new File([text], name, { type: 'application/json' });
  const phone = window.matchMedia('(pointer: coarse)').matches;
  if (phone && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;   // closed the share sheet
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
