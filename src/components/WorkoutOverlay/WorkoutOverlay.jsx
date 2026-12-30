import { useState, useCallback, useRef, useMemo, useEffect, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import { useWorkoutTimer } from '../../hooks/useWorkoutTimer';
import { getExercisesForDay } from '../../data/exercises';
import { MOVEMENTS, searchMovements } from '../../data/movements';
import HoldTimer from '../HoldTimer/HoldTimer';
import RestTimer from '../RestTimer/RestTimer';
import WorkoutSummary from '../WorkoutSummary/WorkoutSummary';
import MovementForm from '../MovementForm/MovementForm';
import { calcPlates } from '../../lib/plates';
import { padToMinDuration } from '../../lib/workoutPadder';
import { saveDraft, clearDraft } from '../../lib/draft';
import { getProgression, ACTION_ICON } from '../../lib/progression';
import { parseExercise, formatExercise, setCount, splitPrescription } from '../../lib/prescription';
import { buildMovementMap, needsWeight } from '../../lib/movementLookup';
import { groupOf, link, move, nextInRound, supersetLabel, tidy, unlink } from '../../lib/supersets';
import { applyProgram, convertSetWeight, programLabel, repsToBeat } from '../../lib/fiveThreeOne';
import { warmupSets as rampSets, topWeight } from '../../lib/warmup';
import { bodyWeightLbOn, buildRecords, cleanDrops, exerciseVolumeLb, hasDoneSet, lastPerformed, recordBroken, setStats } from '../../lib/strength';
import { DEFAULT_HOLD_SECONDS, formatSeconds, holdPrescription, holdSeconds, isHold, isTimedExercise } from '../../lib/holds';
import { applyMachineSubs } from '../../data/machineSubs';
import { formatTimer, formatDate, formatDrops, formatSet, localISO, convertWeight, resolveUnit } from '../../utils';
import { getBuildLabel } from '../../lib/version';
import styles from './WorkoutOverlay.module.css';

const REST_DEFAULT   = 90;
const REST_STEP      = 15;
const REST_MIN       = 15;
const REST_MAX       = 300;
const SWIPE_LOCK_PX  = 60;
const SWIPE_DELETE_W = 72;
const MAX_DROPS      = 5;
const HOLD_ADJUST    = 5;   // seconds per tap of − / + on a hold

const RECORD_TOAST = {
  weight: '🏆 Heaviest ever!', strength: '🏆 Strength PR!', reps: '🏆 Most reps ever!', time: '🏆 Longest hold ever!',
};

const BUILD_LABEL    = getBuildLabel();
const MOV_CATEGORIES = ['All', 'Chest', 'Back', 'Legs', 'Shoulders', 'Arms', 'Core'];

function buildSets(prescription) {
  return Array.from({ length: setCount(prescription) }, makeSet);
}
function makeSet() { return { weight: '', reps: '', done: false }; }

/** A fresh card. Holds get their target in seconds whatever they were given. */
function newExercise(name, prescription, movement, superset) {
  const target = holdPrescription(name, prescription, movement);
  return {
    name, prescription: target, timed: isHold(name, target, movement),
    ...(superset && { superset }),
    sets: buildSets(target), warmupSets: [],
  };
}

function buildExercises(dayNameOrList, getMovement, program, unitPrefs) {
  const rawList = Array.isArray(dayNameOrList) ? dayNameOrList : getExercisesForDay(dayNameOrList);
  return tidy(rawList.map(str => {
    const { name, prescription, superset } = parseExercise(str);
    return applyProgram(newExercise(name, prescription, getMovement(name), superset), program, resolveUnit(name, unitPrefs));
  }));
}

function getExerciseHistory(exName, history, limit = 4) {
  return history.filter(h => h.exercises?.some(e => e.name === exName && hasDoneSet(e))).slice(0, limit);
}

export default function WorkoutOverlay({ workoutName, dayName, exercises: exercisesProp, isPlanWorkout, scheduleDate = null, hasMachines = true, draft = null, program = null, onComplete, onClose }) {
  const { addHistory, markScheduleEntry, unitPrefs, setUnitPref,
          restPrefs, setRestPref, history, customMovements, addCustomMovement, bodyWeightLog,
          exerciseNotes, setExerciseNote } = useApp();
  const navigate = useNavigate();
  // Owned here (not by the hook) so a resumed session keeps its original
  // start time and the timer doesn't reset to zero on reload.
  const [startedAt] = useState(() => draft?.startedAt ?? Date.now());
  const elapsed  = useWorkoutTimer(true, startedAt);

  const allMovements = useMemo(() => [...MOVEMENTS, ...customMovements], [customMovements]);
  const movMap = useMemo(() => buildMovementMap(customMovements), [customMovements]);
  // For pickers, show the user's own movements first — same as the builder.
  const pickerMovements = useMemo(() => [...customMovements, ...MOVEMENTS], [customMovements]);
  const getMovement   = name => movMap.get(name.toLowerCase()) ?? null;
  const isBarbell     = name => getMovement(name)?.equipment?.toLowerCase().includes('barbell') ?? false;

  // Compute (and pad) the initial exercise string list once, reused by all state initialisers.
  const _paddedStrings = useRef(null);
  function getPaddedStrings() {
    if (!_paddedStrings.current) {
      let raw = exercisesProp ?? getExercisesForDay(dayName);
      if (!hasMachines) raw = applyMachineSubs(raw);
      _paddedStrings.current = isPlanWorkout && !program ? padToMinDuration(raw, { customMovements }) : raw;
    }
    return _paddedStrings.current;
  }

  const initList = () => buildExercises(getPaddedStrings(), getMovement, program, unitPrefs);

  const [exercises, setExercises]         = useState(() => draft?.exercises ?? initList());
  const [units, setUnits]                 = useState(() => draft?.units ??
    initList().reduce((acc, ex) => ({ ...acc, [ex.name]: resolveUnit(ex.name, unitPrefs) }), {})
  );
  const [restDurations, setRestDurations] = useState(() => draft?.restDurations ??
    initList().reduce((acc, ex) => ({ ...acc, [ex.name]: restPrefs[ex.name] ?? REST_DEFAULT }), {})
  );
  const [restVisible, setRestVisible]               = useState(false);
  const [activeRestDuration, setActiveRestDuration] = useState(REST_DEFAULT);
  // Bumped on every completed set; used as the RestTimer's key so each one
  // starts a genuinely new countdown rather than inheriting the running one.
  const [restRunId, setRestRunId]                   = useState(0);
  const [swapIdx, setSwapIdx]                       = useState(null);
  // Exercise whose superset is being edited, and the set due next in a round.
  const [supersetIdx, setSupersetIdx]               = useState(null);
  const [nextUp, setNextUp]                         = useState(null);
  // The hold being timed: { exIdx, setIdx, seconds }. Covers the whole workout.
  const [noteIdx, setNoteIdx]                       = useState(null);
  const [hold, setHold]                             = useState(null);
  const [historyOpen, setHistoryOpen]               = useState(new Set());
  const [flashSet, setFlashSet]                     = useState(null);
  const [warmupPrompt, setWarmupPrompt]             = useState(null);
  const [lockedSwipe, setLockedSwipe]               = useState(null);
  const [prToast, setPrToast]                       = useState(null);
  const [addingExercise, setAddingExercise]         = useState(false);
  const [addFilter, setAddFilter]                   = useState('All');
  const [addSearch, setAddSearch]                   = useState('');
  const [swapSearch, setSwapSearch]                 = useState('');
  const [showSummary, setShowSummary]               = useState(false);
  const [sessionNotes, setSessionNotes]             = useState(draft?.notes ?? '');
  const [dragIdx, setDragIdx]                       = useState(null);
  const [dropLineIdx, setDropLineIdx]               = useState(null);
  // Index of an exercise picked up by tapping its handle, awaiting a destination.
  const [liftedIdx, setLiftedIdx]                   = useState(null);
  const [creatingExercise, setCreatingExercise]     = useState(false);
  const [reexpanding, setReexpanding]               = useState(false);

  const swipeRefs    = useRef({});
  const touchStartX  = useRef(0);
  const activeSwipeK = useRef(null);
  const audioCtxRef  = useRef(null);
  const cardRefs     = useRef([]);
  const dragActive   = useRef(null);

  function ensureAudioCtx() {
    if (audioCtxRef.current) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      // Unlock audio on iOS with a silent buffer
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start();
      audioCtxRef.current = ctx;
    } catch {}
  }

  const handleDismissRest = useCallback(() => setRestVisible(false), []);

  // ── Draft persistence ────────────────────────────────────────────────────────
  // The session lives in component state, and a backgrounded PWA can be evicted
  // at any moment. Snapshot it so a crash or reload never costs logged sets.
  const finishedRef = useRef(false);
  const draftRef    = useRef(null);

  useEffect(() => {
    if (finishedRef.current) return;
    draftRef.current = {
      workoutName, dayName, isPlanWorkout, scheduleDate, startedAt,
      exercises, units, restDurations, notes: sessionNotes,
    };
    const id = setTimeout(() => saveDraft(draftRef.current), 400);
    return () => clearTimeout(id);
  }, [exercises, units, restDurations, sessionNotes,
      workoutName, dayName, isPlanWorkout, scheduleDate, startedAt]);

  // Eviction comes with no warning, so don't let the debounce swallow the
  // last change when the app goes into the background.
  useEffect(() => {
    const flushDraft = () => {
      if (!finishedRef.current && draftRef.current) saveDraft(draftRef.current);
    };
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('visibilitychange', flushDraft);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      document.removeEventListener('visibilitychange', flushDraft);
    };
  }, []);

  function endSession() {
    finishedRef.current = true;
    clearDraft();
  }

  // ── All-time bests from history ──────────────────────────────────────────────
  const prsByExercise = useMemo(() => buildRecords(history, bodyWeightLog), [history, bodyWeightLog]);

  // Bests set earlier in *this* session, so a second PR set only celebrates if
  // it actually beats the first one rather than re-firing off stale history.
  const sessionBestRef = useRef({});

  // ── Unit toggle ──────────────────────────────────────────────────────────────
  // Units belong to the exercise name, so every card with that name converts.
  function toggleUnit(exName, newUnit) {
    const oldUnit = units[exName];
    if (oldUnit === newUnit) return;
    const convert = s => ({
      ...s,
      weight: convertSetWeight(s, oldUnit, newUnit),
      ...(s.drops && { drops: s.drops.map(d => ({ ...d, weight: convertWeight(d.weight, oldUnit, newUnit) })) }),
    });
    setExercises(prev => prev.map(ex =>
      ex.name !== exName ? ex : { ...ex, sets: ex.sets.map(convert), warmupSets: (ex.warmupSets ?? []).map(convert) }
    ));
    setUnits(prev => ({ ...prev, [exName]: newUnit }));
    setUnitPref(exName, newUnit);
  }

  // ── Rest duration ────────────────────────────────────────────────────────────
  function adjustRest(exName, delta) {
    const next = Math.max(REST_MIN, Math.min(REST_MAX, (restDurations[exName] ?? REST_DEFAULT) + delta));
    setRestDurations(prev => ({ ...prev, [exName]: next }));
    setRestPref(exName, next);
  }

  // ── History panel ────────────────────────────────────────────────────────────
  function toggleHistoryPanel(exName) {
    setHistoryOpen(prev => { const n = new Set(prev); n.has(exName) ? n.delete(exName) : n.add(exName); return n; });
  }

  // ── Working sets ─────────────────────────────────────────────────────────────
  function updateSet(exIdx, setIdx, field, value) {
    setExercises(prev => prev.map((ex, ei) => {
      if (ei !== exIdx) return ex;
      const prevValue = ex.sets[setIdx][field];
      return {
        ...ex,
        sets: ex.sets.map((s, si) => {
          if (si === setIdx) return { ...s, [field]: value };
          // Programmed sets each have their own rep goal, so one isn't copied to the next.
          if (field === 'reps' && s.goal) return s;
          if (si > setIdx && !s.done && (!s[field] || s[field] === prevValue)) return { ...s, [field]: value };
          return s;
        }),
      };
    }));
  }

  /**
   * What you did for this set last time, in the unit on screen — shown as the
   * hint and the greyed-out placeholders. Sets beyond last time's count follow
   * its final set.
   */
  function lastSet(ex, setIdx) {
    // A programme says what to do; last week's numbers would only mislead.
    const { goal } = ex.sets[setIdx] ?? {};
    if (goal) return { weight: '', reps: goal, drops: [] };
    const last = lastPerformed(ex.name, history);
    const s = last?.sets[setIdx] ?? last?.sets.at(-1);
    if (!s) return null;
    const unit = units[ex.name];
    return {
      weight: s.weight ? convertWeight(s.weight, last.unit, unit) : '',
      reps: s.reps || '',
      drops: (s.drops ?? []).map(d => ({ ...d, weight: d.weight ? convertWeight(d.weight, last.unit, unit) : '' })),
    };
  }

  /** What a hold is aiming for: typed in, else last time's, else the plan's. */
  function holdTarget(ex, setIdx) {
    return parseInt(ex.sets[setIdx].reps, 10)
      || parseInt(lastSet(ex, setIdx)?.reps, 10)
      || holdSeconds(splitPrescription(ex.prescription)?.target)
      || DEFAULT_HOLD_SECONDS;
  }

  function adjustReps(exIdx, setIdx, step) {
    const ex = exercises[exIdx];
    const timed = isTimedExercise(ex);
    const delta = timed ? step * HOLD_ADJUST : step;
    // From blank, start at the number already showing rather than at zero.
    const shown = timed ? holdTarget(ex, setIdx) : parseInt(lastSet(ex, setIdx)?.reps, 10) || 0;
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((s, si) => si !== setIdx ? s : {
          ...s, reps: String(Math.max(1, (parseInt(s.reps, 10) || shown) + delta)),
        }),
      }
    ));
  }

  function startHold(exIdx, setIdx) {
    ensureAudioCtx();
    setRestVisible(false);
    setHold({ exIdx, setIdx, seconds: holdTarget(exercises[exIdx], setIdx) });
  }

  function finishHold(seconds) {
    setHold(null);
    toggleDone(hold.exIdx, hold.setIdx, seconds);
  }

  /** `held` is the time from the hold timer, which beats whatever was typed. */
  function toggleDone(exIdx, setIdx, held) {
    const ex  = exercises[exIdx];
    let set = ex.sets[setIdx];
    // "As many as you can" has no number to assume.
    if (!set.done && set.plus && !set.reps) {
      setFlashSet(`${exIdx}-${setIdx}`);
      setTimeout(() => setFlashSet(null), 700);
      return;
    }
    if (!set.done) {
      // Ticking a blank set logs the numbers it's showing: same as last time,
      // or the plan's target when that's a single figure.
      const last = lastSet(ex, setIdx);
      const target = isTimedExercise(ex)
        ? holdTarget(ex, setIdx)
        : splitPrescription(ex.prescription)?.target.match(/^\d+$/)?.[0];
      set = { ...set, weight: set.weight || last?.weight || '', reps: String(held || set.reps || last?.reps || target || '') };
    }
    if (!set.done && needsWeight(getMovement(ex.name)) && (!set.weight || !set.reps)) {
      const key = `${exIdx}-${setIdx}`;
      setFlashSet(key);
      setTimeout(() => setFlashSet(null), 700);
      return;
    }
    ensureAudioCtx();
    // Side effects stay out of the updater: StrictMode runs updaters twice, and
    // this one used to fire the rest timer and PR toast from inside it.
    setExercises(prev => {
      const next = prev.map((e, ei) =>
        ei !== exIdx ? e : { ...e, sets: e.sets.map((s, si) => si !== setIdx ? s : { ...set, done: !s.done }) }
      );
      return next;
    });

    setNextUp(null);
    if (set.done) return;   // un-ticking a set shouldn't start a rest

    // Mid-round in a superset you go straight to the next exercise; the rest
    // comes once everyone in it has done this set.
    const next = nextInRound(exercises, exIdx, setIdx);
    if (next !== null) {
      setRestVisible(false);
      setNextUp({ exIdx: next, setIdx });
      swipeRefs.current[`${next}-${setIdx}`]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    // Every completed set starts a fresh rest, at whatever this exercise is set
    // to. Bumping the run id remounts the timer, so finishing a set while one is
    // already counting cancels it and starts over — including when the two
    // exercises share the same rest length, where the duration prop alone would
    // not have changed and the old countdown would have carried on.
    if (next === null) {
      setActiveRestDuration(restDurations[ex.name] ?? REST_DEFAULT);
      setRestVisible(true);
      setRestRunId(n => n + 1);
    }

    // Measured on estimated 1RM so a heavy triple can outrank a light set of
    // twelve, and on reps or seconds where there's no weight. A record set
    // earlier in this session counts as the one to beat.
    const stats = setStats(set, ex, units[ex.name], bodyWeightLbOn(bodyWeightLog, localISO(new Date(startedAt))));
    const best = { ...prsByExercise[ex.name], ...sessionBestRef.current[ex.name] };
    const record = recordBroken(stats, best);
    if (record) {
      sessionBestRef.current[ex.name] = Object.fromEntries(
        ['weight', 'e1rm', 'reps', 'seconds'].map(k => [k, Math.max(best[k] || 0, stats[k])]));
      setPrToast(RECORD_TOAST[record]);
      setTimeout(() => setPrToast(null), 3000);
    }
  }

  function addSet(exIdx) {
    setExercises(prev => prev.map((ex, i) => {
      if (i !== exIdx) return ex;
      const { weight, goal, pct } = ex.sets.at(-1);
      return { ...ex, sets: [...ex.sets, { ...makeSet(), ...(pct && { weight, goal, pct }) }] };
    }));
  }

  function updateRPE(exIdx, setIdx, rpe) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : { ...ex, sets: ex.sets.map((s, si) => si !== setIdx ? s : { ...s, rpe }) }
    ));
  }

  // ── Drop sets ────────────────────────────────────────────────────────────────
  // A drop is a lighter mini-set done straight after its parent, so it lives on
  // the parent set and is saved, unit-converted and deleted along with it.
  function addDrop(exIdx, setIdx) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((s, si) => si !== setIdx ? s : {
          ...s, drops: [...(s.drops ?? []), { weight: '', reps: '' }],
        }),
      }
    ));
  }

  function updateDrop(exIdx, setIdx, dropIdx, field, value) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((s, si) => si !== setIdx ? s : {
          ...s, drops: s.drops.map((d, di) => di !== dropIdx ? d : { ...d, [field]: value }),
        }),
      }
    ));
  }

  function removeDrop(exIdx, setIdx, dropIdx) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((s, si) => {
          if (si !== setIdx) return s;
          const { drops, ...rest } = s;
          const kept = drops.filter((_, di) => di !== dropIdx);
          return kept.length ? { ...rest, drops: kept } : rest;
        }),
      }
    ));
  }

  /** Prefill every not-yet-completed set with the suggested weight and reps. */
  function applyProgression(exIdx, prog) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map(s => s.done ? s : {
          ...s,
          weight: prog.weight != null ? String(prog.weight) : s.weight,
          reps:   prog.reps   != null ? String(prog.reps)   : s.reps,
        }),
      }
    ));
  }

  function getSuggestion(ex, unit) {
    if (ex.program) return null;
    return getProgression({
      exName: ex.name,
      prescription: ex.prescription,
      unit,
      history,
      isCompound: isBarbell(ex.name),
      timed: isTimedExercise(ex),
    });
  }

  function removeSet(exIdx, setIdx) {
    setExercises(prev => prev.map((ex, i) => {
      if (i !== exIdx || ex.sets.length <= 1) return ex;
      return { ...ex, sets: ex.sets.filter((_, si) => si !== setIdx) };
    }));
    resetSwipe(`${exIdx}-${setIdx}`);
  }

  // ── Delete / add exercise ────────────────────────────────────────────────────
  function deleteExercise(exIdx) {
    const ex = exercises[exIdx];
    if (hasDoneSet(ex) && !window.confirm(`Remove ${ex.name} and the sets you've logged for it?`)) return;
    setWarmupPrompt(null);
    setNextUp(null);
    if (lockedSwipe) resetSwipe(lockedSwipe);
    setExercises(prev => tidy(prev.filter((_, i) => i !== exIdx)));
  }

  // `unit` is passed explicitly when the movement was just created — the unit
  // preference won't have propagated through context state yet.
  function addExercise(movement, unit) {
    setExercises(prev => [...prev, newExercise(movement.name, '3×10', movement)]);
    setUnits(prev => ({
      ...prev,
      [movement.name]: unit ?? resolveUnit(movement.name, unitPrefs),
    }));
    setRestDurations(prev => ({ ...prev, [movement.name]: restPrefs[movement.name] ?? REST_DEFAULT }));
    setAddingExercise(false);
  }

  // ── Warmup sets ──────────────────────────────────────────────────────────────
  // Built up towards the weight you're about to lift: what's typed in, or else
  // the suggestion, or else last time's.
  function addWarmupSets(exIdx, count) {
    const ex   = exercises[exIdx];
    const unit = units[ex.name];
    const work = Math.max(0, ...ex.sets.map(s => parseFloat(s.weight) || 0))
      || getSuggestion(ex, unit)?.weight
      || topWeight(lastPerformed(ex.name, history), unit);
    const ramp = rampSets(count, work, unit, isBarbell(ex.name));
    setExercises(prev => prev.map((e, i) =>
      i !== exIdx ? e : { ...e, warmupSets: [...(e.warmupSets ?? []), ...ramp] }
    ));
  }

  function updateWarmupSet(exIdx, setIdx, field, value) {
    setExercises(prev => prev.map((ex, ei) => {
      if (ei !== exIdx) return ex;
      const prevValue = ex.warmupSets[setIdx][field];
      return {
        ...ex,
        warmupSets: ex.warmupSets.map((s, si) => {
          if (si === setIdx) return { ...s, [field]: value };
          if (si > setIdx && !s.done && (!s[field] || s[field] === prevValue)) return { ...s, [field]: value };
          return s;
        }),
      };
    }));
  }

  function adjustWarmupReps(exIdx, setIdx, delta) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : {
        ...ex,
        warmupSets: ex.warmupSets.map((s, si) => si !== setIdx ? s : {
          ...s, reps: String(Math.max(1, (parseInt(s.reps, 10) || 0) + delta)),
        }),
      }
    ));
  }

  function toggleWarmupDone(exIdx, setIdx) {
    setExercises(prev => prev.map((ex, ei) =>
      ei !== exIdx ? ex : {
        ...ex,
        warmupSets: ex.warmupSets.map((s, si) => si !== setIdx ? s : { ...s, done: !s.done }),
      }
    ));
  }

  function removeWarmupSet(exIdx, setIdx) {
    setExercises(prev => prev.map((ex, i) =>
      i !== exIdx ? ex : { ...ex, warmupSets: ex.warmupSets.filter((_, si) => si !== setIdx) }
    ));
    resetSwipe(`w-${exIdx}-${setIdx}`);
  }

  // ── Swipe-to-delete ──────────────────────────────────────────────────────────
  // Rows are keyed by position, so after a removal the next set takes over the
  // same element, and would inherit its slid-open transform.
  function resetSwipe(key) {
    const el = swipeRefs.current[key];
    if (el) { el.style.transition = 'none'; el.style.transform = ''; }
    setLockedSwipe(null);
  }

  function swipeStart(e, key) {
    if (lockedSwipe && lockedSwipe !== key) {
      const el = swipeRefs.current[lockedSwipe];
      if (el) { el.style.transition = 'transform 0.2s'; el.style.transform = 'translateX(0)'; }
      setLockedSwipe(null);
    }
    touchStartX.current = e.touches[0].clientX;
    activeSwipeK.current = key;
    const el = swipeRefs.current[key];
    if (el) el.style.transition = 'none';
  }

  function swipeMove(e) {
    const key = activeSwipeK.current;
    if (!key) return;
    const delta = touchStartX.current - e.touches[0].clientX;
    const el = swipeRefs.current[key];
    if (!el) return;
    if (delta > 0) el.style.transform = `translateX(-${Math.min(SWIPE_DELETE_W, delta)}px)`;
    else if (delta < -10) el.style.transform = 'translateX(0)';
  }

  function swipeEnd(key, isDone) {
    if (activeSwipeK.current !== key) return;
    activeSwipeK.current = null;
    const el = swipeRefs.current[key];
    if (!el) return;
    el.style.transition = 'transform 0.2s';
    if (isDone) { el.style.transform = 'translateX(0)'; return; }
    const m = el.style.transform.match(/translateX\(-(\d+)/);
    const offset = m ? parseInt(m[1]) : 0;
    if (offset >= SWIPE_LOCK_PX) {
      el.style.transform = `translateX(-${SWIPE_DELETE_W}px)`;
      setLockedSwipe(key);
    } else {
      el.style.transform = 'translateX(0)';
      if (lockedSwipe === key) setLockedSwipe(null);
    }
  }

  function closeSwipe(key) {
    const el = swipeRefs.current[key];
    if (el) { el.style.transition = 'transform 0.2s'; el.style.transform = 'translateX(0)'; }
    setLockedSwipe(null);
  }

  // ── Swap exercise ────────────────────────────────────────────────────────────
  function swapExercise(newMov) {
    if (swapIdx === null) return;
    const old = exercises[swapIdx];
    // Swapping a plank for crunches shouldn't leave you doing 60 seconds of them.
    const wasTime = holdSeconds(splitPrescription(old.prescription)?.target);
    const prescription = wasTime && !isHold(newMov.name, '', newMov) ? `${old.sets.length}×10` : old.prescription;
    const fresh = newExercise(newMov.name, prescription, newMov, old.superset);
    setExercises(prev => prev.map((ex, i) =>
      i !== swapIdx ? ex : { ...fresh, sets: old.sets.map(makeSet) }
    ));
    // Keep the unit if the movement is already on another card.
    setUnits(prev => ({ ...prev, [newMov.name]: prev[newMov.name] ?? resolveUnit(newMov.name, unitPrefs) }));
    setRestDurations(prev => ({ ...prev, [newMov.name]: restPrefs[newMov.name] ?? REST_DEFAULT }));
    setSwapIdx(null);
  }

  // ── Finish ───────────────────────────────────────────────────────────────────
  function handleFinish() {
    setShowSummary(true);
  }

  function handleSave() {
    const totalSets = exercises.reduce((acc, ex) => acc + ex.sets.filter(s => s.done).length, 0);
    // Without body weight, which is added on display (see entryVolumeLb).
    const totalVolume = exercises.reduce((acc, ex) => acc + exerciseVolumeLb(ex, units[ex.name]), 0);
    if (totalSets === 0) return;
    // The day it started: a session that runs past midnight belongs to the
    // evening it began. A plan session is ticked off by its own scheduled date,
    // which isn't today when it's done early or late.
    const date = localISO(new Date(startedAt));
    if (isPlanWorkout) {
      const planned = scheduleDate ?? date;
      markScheduleEntry(planned, 'done', true);
      markScheduleEntry(planned, 'skipped', false);
    }
    exercises.forEach(ex => { if (ex.note != null) setExerciseNote(ex.name, ex.note); });
    const exerciseData = exercises.map((ex, i) => ({
      name: ex.name, unit: units[ex.name], prescription: ex.prescription, timed: isTimedExercise(ex),
      ...(ex.program && { program: ex.program }),
      ...(ex.superset && { superset: ex.superset }),
      // Once, when a lift is on two cards.
      ...(ex.note?.trim() && exercises.findIndex(e => e.name === ex.name) === i && { note: ex.note.trim() }),
      // RPE is what lets the next session autoregulate — it has to survive the save.
      sets: ex.sets.map(s => {
        const drops = cleanDrops(s.drops);
        return { weight: s.weight, reps: s.reps, done: s.done, rpe: s.rpe, ...(s.goal && { goal: s.goal, pct: s.pct, plus: s.plus }), ...(drops.length > 0 && { drops }) };
      }),
      warmupSets: (ex.warmupSets ?? []).map(s => ({ weight: s.weight, reps: s.reps, done: s.done })),
    }));
    addHistory({
      date, name: workoutName, dayName: dayName || workoutName,
      duration: elapsed, volume: Math.round(totalVolume), sets: totalSets,
      notes: sessionNotes,
      exercises: exerciseData,
    });
    if (onComplete) {
      const exerciseStrings = exercises.map(ex => formatExercise(ex.name, ex.prescription, ex.superset));
      onComplete(exerciseStrings, dayName || workoutName);
    }
    endSession();
    onClose();
    navigate('/history');
  }

  function handleDiscard() {
    if (exercises.some(hasDoneSet) && !window.confirm('Discard this workout? The sets you logged will be lost.')) return;
    endSession();
    onClose();
  }

  function handleCancel() {
    if (window.confirm('Cancel workout? Progress will be lost.')) {
      endSession();
      onClose();
    }
  }

  // ── Exercise reordering ──────────────────────────────────────────────────────
  //
  // Two ways in, from the same handle:
  //
  //   drag — hold and move. Fine for nudging something a place or two, but a
  //          drag has to suppress native scrolling, so anything off-screen is
  //          out of reach on a long list.
  //   tap  — lifts the exercise and leaves the list scrollable. Scroll wherever
  //          you like, then tap the gap to drop it in. Every position stays
  //          reachable no matter how many exercises there are.

  /** Below this, a pointer-down on the handle is a tap rather than a drag. */
  const DRAG_THRESHOLD_PX = 6;

  function handleReorderPointerDown(e, idx) {
    // While something is lifted the handle toggles the selection instead, so a
    // stray drag can't start underneath the placement UI.
    if (liftedIdx !== null) {
      e.preventDefault();
      setLiftedIdx(liftedIdx === idx ? null : idx);
      return;
    }
    startExerciseDrag(e, idx);
  }

  function moveExercise(from, gap) {
    // `gap` is an insertion point between cards, so it shifts down by one once
    // the item is pulled out from above it.
    const to = gap > from ? gap - 1 : gap;
    if (to !== from) {
      setExercises(prev => move(prev, from, to));
      setNextUp(null);
    }
    setLiftedIdx(null);
    setWarmupPrompt(null);
    setReexpanding(true);
    setTimeout(() => setReexpanding(false), 220);
  }

  /** A gap either side of the lifted card would leave it exactly where it is. */
  const canPlaceAt = gap => liftedIdx !== null && gap !== liftedIdx && gap !== liftedIdx + 1;

  function startExerciseDrag(e, idx) {
    e.preventDefault();
    const startY = e.touches ? e.touches[0].clientY : e.clientY;
    let moved = false;

    setDragIdx(idx);
    setDropLineIdx(idx);
    dragActive.current = { startIdx: idx, currentDropLine: idx };

    const getY = ev => ev.touches ? ev.touches[0].clientY : ev.clientY;

    const onMove = ev => {
      if (!dragActive.current) return;
      const y = getY(ev);
      // Hold off on preventDefault until this is definitely a drag, so a tap
      // stays a tap.
      if (!moved && Math.abs(y - startY) < DRAG_THRESHOLD_PX) return;
      moved = true;
      if (ev.cancelable) ev.preventDefault();
      let dropLine = 0;
      for (let i = 0; i < cardRefs.current.length; i++) {
        const el = cardRefs.current[i];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (y > rect.top + rect.height / 2) dropLine = i + 1;
      }
      if (dropLine !== dragActive.current.currentDropLine) {
        dragActive.current.currentDropLine = dropLine;
        setDropLineIdx(dropLine);
      }
    };

    const unbind = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('mouseup', onEnd);
      window.removeEventListener('touchend', onEnd);
    };

    const onEnd = () => {
      if (!dragActive.current) return;
      const { startIdx: from, currentDropLine: dl } = dragActive.current;
      dragActive.current = null;
      setDragIdx(null);
      setDropLineIdx(null);
      unbind();

      // Never moved — this was a tap, so lift it and let the user scroll to
      // the destination instead of dropping it where it already is.
      if (!moved) {
        setLiftedIdx(from);
        return;
      }

      const to = dl > from ? dl - 1 : dl;
      if (from !== to) {
        setExercises(prev => move(prev, from, to));
        setNextUp(null);
        setWarmupPrompt(null);
      }
      setReexpanding(true);
      setTimeout(() => setReexpanding(false), 220);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchend', onEnd);
  }

  // ── Supersets ────────────────────────────────────────────────────────────────
  function toggleSuperset(other) {
    const inGroup = groupOf(exercises, supersetIdx).includes(other);
    const next = (inGroup ? unlink : link)(exercises, supersetIdx, other);
    setExercises(next.exercises);
    setSupersetIdx(next.anchor);
    setNextUp(null);
    setWarmupPrompt(null);
  }

  // ── Exercise notes ───────────────────────────────────────────────────────────
  // `ex.note` is what was written this session, and is logged with it. Whatever
  // was written last also stays with the movement and shows up next time.
  const noteFor = ex => ex.note ?? exerciseNotes[ex.name] ?? '';

  function editNote(name, note) {
    setExercises(prev => prev.map(ex => (ex.name === name ? { ...ex, note } : ex)));
  }

  // ── Create & add custom exercise ─────────────────────────────────────────────
  function handleCreateExercise(movement, unit) {
    addCustomMovement(movement);
    setUnitPref(movement.name, unit);
    addExercise(movement, unit);
    setCreatingExercise(false);
  }

  // ── 5/3/1 ────────────────────────────────────────────────────────────────────
  function renderProgram(ex) {
    const { program: p } = ex;
    if (p.kind === 'fsl') return <div className={styles.exercisePrescription}>5×5, back at your first weight</div>;
    const unit = units[ex.name];
    const top  = ex.sets.find(s => s.plus);
    const beat = top && repsToBeat(top.weight, unit, prsByExercise[ex.name]?.e1rm);
    return (
      <div className={styles.exercisePrescription}>
        {programLabel(p)} · training max {convertWeight(String(p.tm), p.unit, unit)} {unit}
        {top && !top.done && (
          <div className={styles.topSetHint}>
            Last set: {top.goal} or more.
            {beat > Number(top.goal) && beat <= 15 ? ` ${beat} beats your best.` : ''}
          </div>
        )}
      </div>
    );
  }

  // ── Set row renderer ─────────────────────────────────────────────────────────
  function renderSetRow(exIdx, setIdx, set, isWarmup) {
    const ex     = exercises[exIdx];
    const unit   = units[ex.name];
    const key    = isWarmup ? `w-${exIdx}-${setIdx}` : `${exIdx}-${setIdx}`;
    const label  = isWarmup ? `W${setIdx + 1}` : `Set ${setIdx + 1}`;

    const last     = !isWarmup ? lastSet(ex, setIdx) : null;
    const lastW    = last?.weight || null;
    // Nothing logged before? Show what the plan asks for ("8-10", "60s").
    const bodyweight = !needsWeight(getMovement(ex.name));
    const isNext   = !isWarmup && nextUp?.exIdx === exIdx && nextUp.setIdx === setIdx;
    const timed    = isTimedExercise(ex);
    const target   = !isWarmup ? splitPrescription(ex.prescription)?.target : null;

    const drops        = isWarmup ? [] : set.drops ?? [];
    const isCurrent    = !isWarmup && ex.sets.findIndex(x => !x.done) === setIdx;
    const canRemove    = isWarmup ? true : ex.sets.length > 1;
    const isFlash      = !isWarmup && flashSet === key;
    const isLocked     = lockedSwipe === key;
    const onUpdate     = isWarmup ? updateWarmupSet  : updateSet;
    const onAdjReps    = isWarmup ? adjustWarmupReps  : adjustReps;
    const onToggleDone = isWarmup ? toggleWarmupDone  : toggleDone;
    const onRemove     = isWarmup ? () => removeWarmupSet(exIdx, setIdx) : () => removeSet(exIdx, setIdx);

    return (
      <Fragment key={key}>
        <div className={styles.swipeWrapper}>
          {canRemove && (
            <div className={styles.deleteZone}>
              <button className={styles.deleteBtn} onClick={onRemove}>Remove</button>
            </div>
          )}
          <div
            ref={el => { if (el) swipeRefs.current[key] = el; }}
            className={[
              styles.setRow,
              set.done ? styles.done    : '',
              isWarmup ? styles.warmupRow : '',
              isFlash  ? styles.flashRow  : '',
              isNext   ? styles.nextRow   : '',
            ].filter(Boolean).join(' ')}
            onTouchStart={e => swipeStart(e, key)}
            onTouchMove={swipeMove}
            onTouchEnd={() => swipeEnd(key, set.done)}
            onClick={() => { if (isLocked) closeSwipe(key); }}
          >
            <div className={styles.setLabelCol}>
              <span className={`${styles.setLabel}${isWarmup ? ' ' + styles.warmupLabel : ''}`}>{label}</span>
              {set.pct && <span className={styles.lastHint}>{set.pct}%</span>}
              {!isWarmup && !set.pct && (lastW || bodyweight) && last?.reps && (
                <span className={styles.lastHint}>{timed ? formatSeconds(last.reps) : `${lastW ? `${lastW} ${unit}` : 'BW'} × ${last.reps}`}</span>
              )}
            </div>
            <input
              className={styles.weightInput}
              type="number" inputMode="decimal"
              aria-label={`${label} weight${bodyweight ? ' (optional)' : ''}`}
              placeholder={lastW || (bodyweight ? 'BW' : '—')}
              value={set.weight}
              onChange={e => onUpdate(exIdx, setIdx, 'weight', e.target.value)}
            />
            <span className={styles.unitLabel}>{timed && !set.weight ? '' : unit}</span>
            <span className={styles.times}>{timed && !set.weight ? '' : '×'}</span>
            <button className={styles.repAdj} onClick={() => onAdjReps(exIdx, setIdx, -1)}>−</button>
            <input
              className={styles.repsInput}
              type="number" inputMode="numeric"
              aria-label={`${label} ${timed ? 'seconds' : 'reps'}`}
              placeholder={(set.plus && `${set.goal}+`) || last?.reps || (timed && holdSeconds(target)) || target || '—'}
              value={set.reps}
              onChange={e => onUpdate(exIdx, setIdx, 'reps', e.target.value)}
            />
            <button className={styles.repAdj} onClick={() => onAdjReps(exIdx, setIdx, 1)}>+</button>
            {timed && <span className={styles.unitLabel}>sec</span>}
            <button
              className={`${styles.completeBtn}${set.done ? ' ' + styles.done : ''}`}
              onClick={() => onToggleDone(exIdx, setIdx)}
            >
              {set.done && (
                <svg className={styles.checkIcon} viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
              )}
            </button>
          </div>
        </div>
        {!isWarmup && drops.map((d, di) => {
          const lastD = last?.drops?.[di];
          return (
            <div key={`${key}-d${di}`} className={`${styles.dropRow}${set.done ? ' ' + styles.dropRowDone : ''}`}>
              <span className={styles.dropLabel}>↓ Drop{drops.length > 1 ? ` ${di + 1}` : ''}</span>
              <input
                className={styles.weightInput}
                type="number" inputMode="decimal"
                aria-label={`Drop ${di + 1} weight`}
                placeholder={lastD?.weight || '—'}
                value={d.weight}
                onChange={e => updateDrop(exIdx, setIdx, di, 'weight', e.target.value)}
              />
              <span className={styles.unitLabel}>{unit}</span>
              <span className={styles.times}>×</span>
              <input
                className={styles.weightInput}
                type="number" inputMode="numeric"
                aria-label={`Drop ${di + 1} reps`}
                placeholder={lastD?.reps || '—'}
                value={d.reps}
                onChange={e => updateDrop(exIdx, setIdx, di, 'reps', e.target.value)}
              />
              <button
                className={styles.dropRemove}
                aria-label={`Remove drop ${di + 1}`}
                onClick={() => removeDrop(exIdx, setIdx, di)}
              >✕</button>
            </div>
          );
        })}
        {!isWarmup && set.done && (
          <div className={styles.rpeBar}>
            <span className={styles.rpeLabel}>RPE</span>
            {[6, 7, 8, 9, 10].map(r => {
              const color = r <= 7 ? 'var(--green)' : r <= 9 ? 'var(--amber)' : 'var(--red)';
              return (
                <button
                  key={r}
                  className={`${styles.rpeBtn}${set.rpe === r ? ' ' + styles.rpeBtnActive : ''}`}
                  style={set.rpe === r ? { background: color, borderColor: color } : {}}
                  onClick={() => updateRPE(exIdx, setIdx, set.rpe === r ? undefined : r)}
                >
                  {r}
                </button>
              );
            })}
            {!timed && drops.length < MAX_DROPS && (
              <button className={styles.addDropBtn} onClick={() => addDrop(exIdx, setIdx)}>+ Drop</button>
            )}
          </div>
        )}
        {/* Offered only where it's about to be useful — the set being worked on,
            or one already carrying drops — so a long exercise isn't a column
            of identical buttons. Ticked sets get it in their RPE bar instead. */}
        {timed && isCurrent && (
          <button className={styles.startHoldRow} onClick={() => startHold(exIdx, setIdx)}>
            ▶ Start {formatSeconds(holdTarget(ex, setIdx))} timer
          </button>
        )}
        {!isWarmup && !timed && !set.done && drops.length < MAX_DROPS && (isCurrent || drops.length > 0) && (
          <button className={styles.addDropRow} onClick={() => addDrop(exIdx, setIdx)}>
            ↓ {drops.length > 0 ? 'Add another drop' : 'Add drop'}
          </button>
        )}
      </Fragment>
    );
  }

  const swapCategory = swapIdx !== null ? getMovement(exercises[swapIdx]?.name)?.category : null;
  // Something the library doesn't know could be anything, so offer everything.
  const swapOptions = swapIdx !== null
    ? searchMovements(
        pickerMovements.filter(m => (!swapCategory || m.category === swapCategory) && m.name !== exercises[swapIdx]?.name),
        swapSearch,
      )
    : [];

  const addOptions = searchMovements(
    pickerMovements.filter(m =>
      (addFilter === 'All' || m.category === addFilter) &&
      !exercises.find(e => e.name === m.name)
    ),
    addSearch,
  );

  return (
    <div className={styles.overlay}>
      <div className={styles.header}>
        <button className={styles.cancelBtn} onClick={handleCancel}>✕ Cancel</button>
        <div className={styles.centre}>
          <div className={styles.workoutName}>{workoutName}</div>
          <div className={styles.timer}>{formatTimer(elapsed)}</div>
          <div className={styles.buildLabel}>{BUILD_LABEL}</div>
        </div>
        <button className={styles.finishBtn} onClick={handleFinish}>Finish</button>
      </div>

      {liftedIdx !== null && (
        <div className={styles.moveBar}>
          <span className={styles.moveBarText}>
            Moving <strong>{exercises[liftedIdx]?.name}</strong> — scroll, then tap where it goes
          </span>
          {/* Not just "Cancel" — the header's ✕ Cancel abandons the whole
              workout, and the two must not read as the same action. */}
          <button className={styles.moveBarCancel} onClick={() => setLiftedIdx(null)}>Cancel move</button>
        </div>
      )}

      {prToast && <div className={styles.prToast}>{prToast}</div>}
      {restVisible && (
        <RestTimer
          key={restRunId}
          duration={activeRestDuration}
          onDone={handleDismissRest}
          audioCtx={audioCtxRef.current}
        />
      )}

      {nextUp && (
        <div className={styles.moveBar}>
          <span className={styles.moveBarText}>
            Superset — next: <strong>{exercises[nextUp.exIdx]?.name}</strong>, set {nextUp.setIdx + 1}
          </span>
        </div>
      )}

      <div className={styles.scrollArea}>
        {exercises.map((ex, exIdx) => {
          const unit         = units[ex.name];
          const restDur      = restDurations[ex.name] ?? REST_DEFAULT;
          const exHistory    = getExerciseHistory(ex.name, history);
          const showHistory  = historyOpen.has(ex.name);
          const showWarmupUi = warmupPrompt?.exIdx === exIdx;
          const warmupSets   = ex.warmupSets ?? [];

          // Plate calculator
          const maxWeight    = ex.sets.reduce((m, s) => Math.max(m, parseFloat(s.weight) || 0), 0);
          const plates       = isBarbell(ex.name) && maxWeight > 0 ? calcPlates(maxWeight, unit) : null;

          const ssLabel    = supersetLabel(exercises, exIdx);
          const linkedNext = ssLabel && groupOf(exercises, exIdx).at(-1) !== exIdx;
          const isDragging = dragIdx === exIdx;
          const isLifted   = liftedIdx === exIdx;
          const collapsedMode = dragIdx !== null || liftedIdx !== null;
          const isDnDNoOp  = collapsedMode && (dropLineIdx === dragIdx || dropLineIdx === dragIdx + 1);
          const showDropBefore = !isDnDNoOp && dropLineIdx === exIdx && collapsedMode;

          return (
            <Fragment key={exIdx}>
              {showDropBefore && <div className={styles.dropLine} />}
              {canPlaceAt(exIdx) && (
                <button className={styles.placeTarget} onClick={() => moveExercise(liftedIdx, exIdx)}>
                  <span className={styles.placeTargetLine} />
                  <span className={styles.placeTargetLabel}>Move here</span>
                  <span className={styles.placeTargetLine} />
                </button>
              )}
              <div
                ref={el => { cardRefs.current[exIdx] = el; }}
                className={[
                  styles.exerciseCard,
                  isDragging ? styles.draggingCard : '',
                  isLifted ? styles.liftedCard : '',
                  ssLabel ? styles.supersetCard : '',
                  linkedNext ? styles.supersetLinked : '',
                ].filter(Boolean).join(' ')}
              >
              <div className={[styles.exerciseHeader, collapsedMode ? styles.exerciseHeaderCollapsed : ''].filter(Boolean).join(' ')}>
                <div className={styles.exerciseTitleRow}>
                  <button
                    className={`${styles.dragHandle}${isLifted ? ' ' + styles.dragHandleLifted : ''}`}
                    onMouseDown={e => handleReorderPointerDown(e, exIdx)}
                    onTouchStart={e => handleReorderPointerDown(e, exIdx)}
                    aria-label={isLifted ? `Cancel moving ${ex.name}` : `Move ${ex.name}`}
                  >
                    ☰
                  </button>
                  <div className={styles.exerciseTitleInfo}>
                    {ssLabel && <span className={styles.supersetTag}>{ssLabel}</span>}
                    <div className={styles.exerciseName}>{ex.name}</div>
                    {!collapsedMode && (ex.program ? renderProgram(ex) : ex.prescription && <div className={styles.exercisePrescription}>{ex.prescription}</div>)}
                    {!collapsedMode && (() => {
                      const sug = getSuggestion(ex, units[ex.name]);
                      if (!sug) return null;
                      return (
                        <button
                          className={`${styles.overloadChip} ${styles['overload_' + sug.action] ?? ''}`}
                          onClick={() => applyProgression(exIdx, sug)}
                          title={sug.rationale}
                        >
                          <span className={styles.overloadLabel}>
                            {ACTION_ICON[sug.action]} {sug.label}
                          </span>
                          <span className={styles.overloadReason}>{sug.rationale}</span>
                        </button>
                      );
                    })()}
                  </div>
                  {!collapsedMode && (
                    <div className={styles.titleActions}>
                      <div className={styles.exUnitToggle}>
                        <button className={`${styles.exUnitBtn}${unit === 'lb' ? ' ' + styles.exUnitActive : ''}`} onClick={() => toggleUnit(ex.name, 'lb')}>lb</button>
                        <button className={`${styles.exUnitBtn}${unit === 'kg' ? ' ' + styles.exUnitActive : ''}`} onClick={() => toggleUnit(ex.name, 'kg')}>kg</button>
                      </div>
                      {exercises.length > 1 && (
                        <button className={styles.deleteExBtn} onClick={() => deleteExercise(exIdx)}>✕</button>
                      )}
                    </div>
                  )}
                </div>

                {!collapsedMode && noteIdx === exIdx && (
                  <textarea
                    className={styles.noteInput}
                    aria-label={`Note for ${ex.name}`}
                    placeholder="Seat height, grip, how it felt…"
                    rows={2} maxLength={300} autoFocus
                    value={noteFor(ex)}
                    onChange={e => editNote(ex.name, e.target.value)}
                    onBlur={() => { if (ex.note != null) setExerciseNote(ex.name, ex.note); setNoteIdx(null); }}
                  />
                )}
                {!collapsedMode && noteIdx !== exIdx && noteFor(ex).trim() && (
                  <button className={styles.noteText} onClick={() => setNoteIdx(exIdx)}>{noteFor(ex)}</button>
                )}

                {!collapsedMode && (
                  <>
                    <div className={styles.exerciseActions}>
                      <div className={styles.restControl}>
                        <span className={styles.restIcon}>⏱</span>
                        <button className={styles.restAdj} onClick={() => adjustRest(ex.name, -REST_STEP)} disabled={restDur <= REST_MIN}>−</button>
                        <span className={styles.restVal}>{restDur}s</span>
                        <button className={styles.restAdj} onClick={() => adjustRest(ex.name, REST_STEP)} disabled={restDur >= REST_MAX}>+</button>
                      </div>
                      <div className={styles.actionBtns}>
                        <button
                          className={`${styles.actionBtn}${showWarmupUi ? ' ' + styles.actionBtnActive : ''}`}
                          onClick={() => setWarmupPrompt(showWarmupUi ? null : { exIdx, count: 2 })}
                        >Warmup</button>
                        <button
                          className={`${styles.actionBtn}${showHistory ? ' ' + styles.actionBtnActive : ''}`}
                          onClick={() => toggleHistoryPanel(ex.name)}
                        >📈</button>
                        {exercises.length > 1 && (
                          <button
                            className={`${styles.actionBtn}${ssLabel ? ' ' + styles.actionBtnActive : ''}`}
                            aria-label={`Superset ${ex.name}`}
                            onClick={() => setSupersetIdx(exIdx)}
                          >🔗</button>
                        )}
                        <button
                          className={styles.actionBtn}
                          aria-label={`Note for ${ex.name}`}
                          onClick={() => setNoteIdx(exIdx)}
                        >📝</button>
                        <button className={styles.actionBtn} onClick={() => { setSwapSearch(''); setSwapIdx(exIdx); }}>Swap ↕</button>
                      </div>
                    </div>
                    {showWarmupUi && (
                      <div className={styles.warmupPrompt}>
                        <span className={styles.warmupPromptLabel}>Warmup sets:</span>
                        <button className={styles.warmupAdj} onClick={() => setWarmupPrompt(p => ({ ...p, count: Math.max(1, p.count - 1) }))}>−</button>
                        <span className={styles.warmupCount}>{warmupPrompt.count}</span>
                        <button className={styles.warmupAdj} onClick={() => setWarmupPrompt(p => ({ ...p, count: Math.min(6, p.count + 1) }))}>+</button>
                        <button className={styles.warmupAddBtn} onClick={() => { addWarmupSets(exIdx, warmupPrompt.count); setWarmupPrompt(null); }}>Add</button>
                        <button className={styles.warmupCancelBtn} onClick={() => setWarmupPrompt(null)}>✕</button>
                      </div>
                    )}
                  </>
                )}
              </div>

              {!collapsedMode && (
                <div className={reexpanding ? styles.reexpandContent : ''}>
                  {showHistory && (
                    <div className={styles.historyPanel}>
                      <div className={styles.historyPanelTitle}>PREVIOUS SESSIONS</div>
                      {exHistory.length === 0
                        ? <div className={styles.historyEmpty}>No previous sessions recorded</div>
                        : exHistory.map((session, si) => {
                            const sx    = session.exercises?.find(e => e.name === ex.name);
                            const sUnit = sx?.unit || 'lb';
                            const done  = sx?.sets?.filter(s => s.done) ?? [];
                            return (
                              <div key={si} className={styles.historySession}>
                                <div className={styles.historyDate}>{formatDate(session.date)}</div>
                                {done.length === 0
                                  ? <div className={styles.historySetRow}>No sets recorded</div>
                                  : done.map((s, di) => (
                                      <div key={di} className={styles.historySetRow}>
                                        <span className={styles.historySetNum}>Set {di + 1}</span>
                                        <span className={styles.historySetData}>
                                          {formatSet(s, sUnit, isTimedExercise(sx))}
                                          {s.drops?.length > 0 && (
                                            <span className={styles.historyDrops}> ↓ {formatDrops(s.drops)}</span>
                                          )}
                                        </span>
                                      </div>
                                    ))
                                }
                              </div>
                            );
                          })
                      }
                    </div>
                  )}
                  {warmupSets.map((set, si) => renderSetRow(exIdx, si, set, true))}
                  {ex.sets.map((set, si) => renderSetRow(exIdx, si, set, false))}
                  {plates && plates.length > 0 && (
                    <div className={styles.platePanel}>
                      <span className={styles.platePanelLabel}>Each side:</span>
                      {plates.map(({ plate, count }) => (
                        <span key={plate} className={styles.plateChip}>{count}×{plate}</span>
                      ))}
                    </div>
                  )}
                  <button className={styles.addSetBtn} onClick={() => addSet(exIdx)}>+ Add set</button>
                </div>
              )}
              </div>
            </Fragment>
          );
        })}
        {dragIdx !== null && !((dropLineIdx === dragIdx || dropLineIdx === dragIdx + 1)) && dropLineIdx === exercises.length && (
          <div className={styles.dropLine} />
        )}
        {canPlaceAt(exercises.length) && (
          <button className={styles.placeTarget} onClick={() => moveExercise(liftedIdx, exercises.length)}>
            <span className={styles.placeTargetLine} />
            <span className={styles.placeTargetLabel}>Move here</span>
            <span className={styles.placeTargetLine} />
          </button>
        )}

        {liftedIdx === null && (
        <div className={styles.notesSection}>
          <label className={styles.notesLabel}>Session notes</label>
          <textarea
            className={styles.notesArea}
            placeholder="How did it feel? Any observations…"
            value={sessionNotes}
            onChange={e => setSessionNotes(e.target.value)}
            rows={3}
          />
        </div>
        )}

        {liftedIdx === null && (
          <button className={styles.addExerciseBtn} onClick={() => { setAddSearch(''); setAddingExercise(true); }}>
            + Add exercise
          </button>
        )}
      </div>

      {hold && (
        <HoldTimer
          name={exercises[hold.exIdx].name}
          label={`Set ${hold.setIdx + 1}`}
          seconds={hold.seconds}
          audioCtx={audioCtxRef.current}
          onDone={finishHold}
          onCancel={() => setHold(null)}
        />
      )}

      {/* Workout summary */}
      {showSummary && (
        <WorkoutSummary
          workoutName={workoutName}
          elapsed={elapsed}
          exercises={exercises}
          units={units}
          prsByExercise={prsByExercise}
          notes={sessionNotes}
          onSave={handleSave}
          onBack={() => setShowSummary(false)}
          onDiscard={handleDiscard}
        />
      )}

      {/* Superset sheet */}
      {supersetIdx !== null && (
        <>
          <div className={styles.swapBackdrop} onClick={() => setSupersetIdx(null)} />
          <div className={styles.swapSheet}>
            <div className={styles.swapHeader}>
              <span className={styles.swapTitle}>Superset {exercises[supersetIdx].name}</span>
              <button className={styles.supersetDone} onClick={() => setSupersetIdx(null)}>Done</button>
            </div>
            <div className={styles.supersetHint}>
              Tap what to alternate it with. You'll rest once per round, not after every set.
            </div>
            <div className={styles.swapList}>
              {exercises.map((ex, i) => i !== supersetIdx && (
                <button
                  key={i}
                  className={styles.swapOption}
                  aria-pressed={groupOf(exercises, supersetIdx).includes(i)}
                  onClick={() => toggleSuperset(i)}
                >
                  <span className={styles.swapOptName}>{ex.name}</span>
                  <span className={groupOf(exercises, supersetIdx).includes(i) ? styles.supersetOn : styles.swapOptMeta}>
                    {groupOf(exercises, supersetIdx).includes(i) ? '✓ In superset' : supersetLabel(exercises, i) ?? '+ Add'}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Swap sheet */}
      {swapIdx !== null && (
        <>
          <div className={styles.swapBackdrop} onClick={() => setSwapIdx(null)} />
          <div className={styles.swapSheet}>
            <div className={styles.swapHeader}>
              <span className={styles.swapTitle}>Swap · {swapCategory ?? 'All movements'}</span>
              <button className={styles.swapClose} onClick={() => setSwapIdx(null)}>✕</button>
            </div>
            <div className={styles.sheetSearchRow}>
              <input
                className={styles.sheetSearch}
                type="search"
                placeholder={`Search ${swapCategory ?? 'all'} movements…`}
                value={swapSearch}
                onChange={e => setSwapSearch(e.target.value)}
              />
            </div>
            {swapOptions.length === 0 && (
              <div className={styles.sheetNoMatches}>
                No {swapCategory ?? ''} movements match “{swapSearch.trim()}”.
              </div>
            )}
            <div className={styles.swapList}>
              {swapOptions.map(m => (
                <button key={m.name} className={styles.swapOption} onClick={() => swapExercise(m)}>
                  <span className={styles.swapOptName}>
                    {m.name}
                    {m.custom && <span className={styles.customBadge}>custom</span>}
                  </span>
                  <span className={styles.swapOptMeta}>{m.equipment}</span>
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Add exercise sheet */}
      {addingExercise && (
        <>
          <div className={styles.swapBackdrop} onClick={() => { setAddingExercise(false); setCreatingExercise(false); }} />
          <div className={`${styles.swapSheet}${creatingExercise ? ' ' + styles.swapSheetTall : ''}`}>
            <div className={styles.swapHeader}>
              <span className={styles.swapTitle}>{creatingExercise ? 'New movement' : 'Add exercise'}</span>
              <button className={styles.swapClose} onClick={() => { setAddingExercise(false); setCreatingExercise(false); }}>✕</button>
            </div>

            {creatingExercise ? (
              <MovementForm
                initialCategory={addFilter === 'All' ? 'Chest' : addFilter}
                existing={allMovements}
                submitLabel="Create & add"
                onSave={handleCreateExercise}
                onCancel={() => setCreatingExercise(false)}
              />
            ) : (
              <button className={styles.createNewExBtn} onClick={() => setCreatingExercise(true)}>
                + Create new movement
              </button>
            )}

            {!creatingExercise && (
            <div className={styles.sheetSearchRow}>
              <input
                className={styles.sheetSearch}
                type="search"
                placeholder="Search movements…"
                value={addSearch}
                onChange={e => setAddSearch(e.target.value)}
              />
            </div>
            )}
            {!creatingExercise && (
            <div className={styles.addFilterRow}>
              {MOV_CATEGORIES.map(cat => (
                <button
                  key={cat}
                  className={`${styles.addFilterPill}${addFilter === cat ? ' ' + styles.addFilterActive : ''}`}
                  onClick={() => setAddFilter(cat)}
                >{cat}</button>
              ))}
            </div>
            )}
            {!creatingExercise && addOptions.length === 0 && (
              <div className={styles.sheetNoMatches}>
                No movements match “{addSearch.trim()}”
                {addFilter !== 'All' ? ` in ${addFilter}` : ''}.
              </div>
            )}
            {!creatingExercise && (
            <div className={styles.swapList}>
              {addOptions.map(m => (
                <button key={m.name} className={styles.swapOption} onClick={() => addExercise(m)}>
                  <span className={styles.swapOptName}>
                    {m.name}
                    {m.custom && <span className={styles.customBadge}>custom</span>}
                  </span>
                  <span className={styles.swapOptMeta}>{m.category} · {m.equipment}</span>
                </button>
              ))}
            </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
