import { useState, useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { MOVEMENTS, searchMovements } from '../../data/movements';
import { DEFAULT_HOLD_SECONDS, isHold } from '../../lib/holds';
import { formatExercise } from '../../lib/prescription';
import { groupOf, link, move, split, supersetLabel, tidy } from '../../lib/supersets';
import MovementForm from '../MovementForm/MovementForm';
import styles from './WorkoutBuilder.module.css';

const CATEGORIES = [
  { name: 'Chest',     muscles: 'Pectorals · Front deltoid · Tricep' },
  { name: 'Back',      muscles: 'Lats · Rhomboids · Rear deltoid' },
  { name: 'Legs',      muscles: 'Quads · Hamstrings · Glutes · Calves' },
  { name: 'Shoulders', muscles: 'Deltoids · Traps' },
  { name: 'Arms',      muscles: 'Biceps · Triceps · Forearms' },
  { name: 'Core',      muscles: 'Abs · Obliques · Lower back' },
];

const MAX_SETS = 10;

// A minute a set, 90 seconds between rounds (a superset shares its rests), and
// two minutes to set up each exercise after the first.
function estimateMinutes(items) {
  const work = items.reduce((total, item) => total + item.sets, 0);
  const rest = items.reduce((total, item, i) => {
    const group = groupOf(items, i);
    return group[0] === i ? total + (Math.max(...group.map(k => items[k].sets)) - 1) * 1.5 : total;
  }, 0);
  return Math.round(work + rest + Math.max(0, items.length - 1) * 2);
}

const newItem = movement => {
  const timed = isHold(movement.name, '', movement);
  return { name: movement.name, category: movement.category, timed, sets: 3, reps: timed ? DEFAULT_HOLD_SECONDS : 10 };
};

function workoutName(items) {
  const categories = [...new Set(items.map(item => item.category))];
  return categories.length <= 2 ? `${categories.join(' & ')} Day` : 'Custom Workout';
}

export default function WorkoutBuilder({ onStart, onClose }) {
  const { customMovements, addCustomMovement, setUnitPref } = useApp();
  const [category, setCategory] = useState(null);
  const [selected, setSelected] = useState([]); // { name, category, timed, sets, reps, superset? }
  const [arranging, setArranging] = useState(false);
  const [creating, setCreating] = useState(false);
  const [search, setSearch]     = useState('');

  // Saved to the library and selected straight away — you opened this to build
  // a workout, not to manage a movement list.
  function handleCreateMovement(movement, unit) {
    addCustomMovement(movement);
    setUnitPref(movement.name, unit);
    setSelected(prev => [...prev, newItem(movement)]);
    setCreating(false);
  }

  function toggleExercise(movement) {
    setSelected(prev => {
      const exists = prev.some(m => m.name === movement.name);
      return exists
        ? tidy(prev.filter(m => m.name !== movement.name))
        : [...prev, newItem(movement)];
    });
  }

  function handleStart() {
    if (selected.length === 0) return;
    onStart({
      name: workoutName(selected),
      dayName: workoutName(selected),
      exercises: selected.map(m => formatExercise(m.name, `${m.sets}×${m.reps || (m.timed ? DEFAULT_HOLD_SECONDS : 10)}${m.timed ? 's' : ''}`, m.superset)),
    });
  }

  const update = (i, fields) => setSelected(prev => prev.map((m, k) => (k === i ? { ...m, ...fields } : m)));

  function remove(i) {
    const next = tidy(selected.filter((_, k) => k !== i));
    setSelected(next);
    if (!next.length) setArranging(false);
  }

  const count = `${selected.length} exercise${selected.length !== 1 ? 's' : ''}`;

  const est = estimateMinutes(selected);

  // Movements the user added themselves belong here just as much as the
  // built-in library — this list is "everything I can train", not "everything
  // that shipped with the app".
  //
  // Theirs come first: the library runs to 40+ entries per category, and
  // someone who just added a movement is usually opening this screen to use it.
  // Full list, for rejecting duplicate names when creating a movement — a clash
  // in any category shadows the original in every name-keyed lookup.
  const allMovements = useMemo(() => [...customMovements, ...MOVEMENTS], [customMovements]);

  // Search narrows within the chosen muscle group, the same way search and the
  // category pills combine on the Workout and Movements screens.
  const movList = useMemo(() => {
    if (!category) return [];
    return searchMovements(allMovements.filter(m => m.category === category), search);
  }, [category, allMovements, search]);

  const nextBar = selected.length > 0 && (
    <div className={styles.bottomBar}>
      <button className={styles.startFullBtn} onClick={() => setArranging(true)}>
        Sets, reps & supersets · {count}
      </button>
    </div>
  );

  // ── Step 3: sets, reps, order and supersets ─────────────────
  if (arranging) {
    return (
      <div className={styles.overlay}>
        <div className={styles.header}>
          <button className={styles.backBtn} onClick={() => setArranging(false)}>← Back</button>
          <span className={styles.headerTitle}>{workoutName(selected)}</span>
          <div className={styles.spacer} />
        </div>
        <div className={styles.scrollArea}>
          {selected.map((m, i) => {
            const label  = supersetLabel(selected, i);
            const linked = groupOf(selected, i).includes(i + 1);
            const step   = m.timed ? 5 : 1;
            const reps   = parseInt(m.reps, 10) || 0;
            const unit   = m.timed ? 'seconds' : 'reps';
            return (
              <div key={m.name}>
                <div className={`${styles.planCard}${label ? ' ' + styles.planCardLinked : ''}`}>
                  <div className={styles.planTop}>
                    <span className={styles.planName}>
                      {label && <span className={styles.supersetTag}>{label}</span>}
                      {m.name}
                    </span>
                    <button className={styles.planIcon} aria-label={`Move ${m.name} up`} disabled={i === 0} onClick={() => setSelected(move(selected, i, i - 1))}>↑</button>
                    <button className={styles.planIcon} aria-label={`Move ${m.name} down`} disabled={i === selected.length - 1} onClick={() => setSelected(move(selected, i, i + 1))}>↓</button>
                    <button className={styles.planIcon} aria-label={`Remove ${m.name}`} onClick={() => remove(i)}>✕</button>
                  </div>
                  <div className={styles.planNumbers}>
                    <button className={styles.stepBtn} aria-label={`Fewer sets of ${m.name}`} disabled={m.sets <= 1} onClick={() => update(i, { sets: m.sets - 1 })}>−</button>
                    <span className={styles.stepVal}><b>{m.sets}</b> set{m.sets === 1 ? '' : 's'}</span>
                    <button className={styles.stepBtn} aria-label={`More sets of ${m.name}`} disabled={m.sets >= MAX_SETS} onClick={() => update(i, { sets: m.sets + 1 })}>+</button>
                    <span className={styles.planTimes}>×</span>
                    <button className={styles.stepBtn} aria-label={`Fewer ${unit} of ${m.name}`} disabled={reps <= step} onClick={() => update(i, { reps: reps - step })}>−</button>
                    <label className={styles.stepVal}>
                      <input
                        className={styles.repsInput}
                        type="number" inputMode="numeric" min="1"
                        aria-label={`${m.name} ${unit}`}
                        value={m.reps}
                        onChange={e => update(i, { reps: e.target.value === '' ? '' : Math.min(999, Math.max(0, parseInt(e.target.value, 10) || 0)) })}
                      />
                      {m.timed ? 'sec' : 'reps'}
                    </label>
                    <button className={styles.stepBtn} aria-label={`More ${unit} of ${m.name}`} onClick={() => update(i, { reps: reps + step })}>+</button>
                  </div>
                </div>
                {i < selected.length - 1 && (
                  <button
                    className={`${styles.linkBtn}${linked ? ' ' + styles.linkBtnOn : ''}`}
                    aria-pressed={linked}
                    onClick={() => setSelected(linked ? split(selected, i) : link(selected, i, i + 1).exercises)}
                  >
                    {linked ? '🔗 Superset · tap to split' : '+ Superset these two'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <div className={styles.bottomBar}>
          <button className={styles.startFullBtn} onClick={handleStart}>
            Start Workout · {count} · ~{est} min
          </button>
        </div>
      </div>
    );
  }

  // ── Step 1: category selection ──────────────────────────────
  if (!category) {
    return (
      <div className={styles.overlay}>
        <div className={styles.header}>
          <button className={styles.closeBtn} onClick={onClose}>✕</button>
          <span className={styles.headerTitle}>Custom Workout</span>
          <div className={styles.spacer} />
        </div>
        <div className={styles.scrollArea}>
          <div className={styles.stepHint}>Choose a muscle group</div>
          <div className={styles.categoryGrid}>
            {CATEGORIES.map(cat => (
              <button
                key={cat.name}
                className={styles.catCard}
                onClick={() => { setCategory(cat.name); setSearch(''); }}
              >
                <div className={styles.catName}>
                  {cat.name}
                  {selected.some(m => m.category === cat.name) && (
                    <span className={styles.customBadge}>{selected.filter(m => m.category === cat.name).length} picked</span>
                  )}
                </div>
                <div className={styles.catMuscles}>{cat.muscles}</div>
              </button>
            ))}
          </div>
        </div>
        {nextBar}
      </div>
    );
  }

  // ── Step 2: exercise multi-select ───────────────────────────
  return (
    <div className={styles.overlay}>
      <div className={styles.header}>
        <button className={styles.backBtn} onClick={() => { setCategory(null); setCreating(false); }}>
          ← Back
        </button>
        <span className={styles.headerTitle}>{category}</span>
        <button
          className={styles.startHeaderBtn}
          disabled={selected.length === 0}
          onClick={handleStart}
        >
          Start
        </button>
      </div>

      <div className={styles.estimateBar}>
        {selected.length === 0
          ? <span className={styles.estimateHint}>Tap exercises to add them to your workout</span>
          : (
            <>
              <span className={styles.estimatePill}>{count}</span>
              <span className={styles.estimateDot}>·</span>
              <span className={styles.estimatePill}>~{est} min incl. rest</span>
            </>
          )
        }
      </div>

      <div className={styles.scrollArea}>
        {creating ? (
          <MovementForm
            initialCategory={category}
            existing={allMovements}
            submitLabel="Create & add"
            onSave={handleCreateMovement}
            onCancel={() => setCreating(false)}
          />
        ) : (
          <button className={styles.createNewBtn} onClick={() => setCreating(true)}>
            + Create new movement
          </button>
        )}

        {!creating && (
          <input
            className={styles.searchInput}
            type="search"
            placeholder={`Search ${category} movements…`}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        )}

        {!creating && movList.length === 0 && (
          <div className={styles.noMatches}>
            No {category} movements match “{search.trim()}”.
          </div>
        )}

        {!creating && movList.map(m => {
          const isSelected = selected.some(s => s.name === m.name);
          return (
            <button
              key={m.name}
              className={`${styles.exRow}${isSelected ? ' ' + styles.exRowSelected : ''}`}
              onClick={() => toggleExercise(m)}
            >
              <div className={styles.exInfo}>
                <div className={styles.exName}>
                  {m.name}
                  {m.custom && <span className={styles.customBadge}>custom</span>}
                </div>
                <div className={styles.exMeta}>{m.equipment}</div>
              </div>
              <div className={`${styles.checkBox}${isSelected ? ' ' + styles.checkBoxActive : ''}`}>
                {isSelected && (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"
                    strokeLinecap="round" strokeLinejoin="round" className={styles.checkIcon}>
                    <polyline points="20 6 9 17 4 12"/>
                  </svg>
                )}
              </div>
            </button>
          );
        })}
        <div className={styles.listPad} />
      </div>

      {nextBar}
    </div>
  );
}
