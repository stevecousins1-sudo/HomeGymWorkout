import { createContext, useContext, useCallback, useState, useEffect, useRef } from 'react';
import { authStore, auth, historyApi, settingsApi } from '../lib/api';
import { enqueue, flush, retryParked, unsyncedWorkouts, pendingSettings, pendingHistoryEdits,
         discardParkedWorkout, subscribe as subscribeOutbox, onOpSynced, onOpFailed } from '../lib/outbox';
import { readCache, writeCache, clearCache } from '../lib/cache';
import { movePlan } from '../lib/planShift';
import { mergeSettings } from '../lib/backup';
import { PLANS } from '../data/plans';
import { repairShiftedSchedule } from '../utils';

const AppContext = createContext(null);

// What a new account starts with, keyed as the API stores it.
const DEFAULT_SETTINGS = {
  active_plan: null,
  unit_prefs: {},
  global_unit: 'lb',
  rest_prefs: {},
  custom_movements: [],
  templates: [],
  custom_plans: [],
  body_weight_log: [],
  has_machines: null,
  exercise_notes: {},
};

function toSettings(row) {
  return Object.fromEntries(
    Object.entries(DEFAULT_SETTINGS).map(([key, fallback]) => [key, row?.[key] ?? fallback])
  );
}

function recordToEntry(r) {
  return {
    id: r.id,
    clientId: r.client_id ?? undefined,
    date: r.entry_date,
    name: r.name,
    dayName: r.day_name,
    duration: Number(r.duration),
    volume: Number(r.volume),
    sets: Number(r.sets),
    exercises: r.exercises || [],
    notes: r.notes || '',
  };
}

function entryToRecord(entry) {
  return {
    entry_date: entry.date,
    name: entry.name,
    day_name: entry.dayName || entry.name,
    duration: entry.duration || 0,
    volume: entry.volume || 0,
    sets: entry.sets || 0,
    exercises: entry.exercises || [],
    notes: entry.notes || null,
  };
}

/** `run` ties logged sessions to this time through the plan, not an earlier one. */
function withMaxes(program, cycle, maxes) {
  return {
    run: program?.run ?? Date.now(),
    cycles: { ...program?.cycles, [cycle]: { ...program?.cycles?.[cycle], ...maxes } },
  };
}

const newestFirst = (a, b) => b.date.localeCompare(a.date);

let clientSeq = 0;
function nextClientId() {
  clientSeq += 1;
  return `local_${Date.now()}_${clientSeq}_${Math.random().toString(36).slice(2, 8)}`;
}

function queueWorkout(entry, clientId) {
  enqueue('history.create', { ...entryToRecord(entry), client_id: clientId }, { clientId });
}

export function AppProvider({ children }) {
  const [user, setUser] = useState(() => authStore.model);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // False until the settings are known, from the server or the local cache.
  // Settings are saved as whole lists, so letting anyone edit the empty
  // defaults would overwrite everything they have.
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [history, setHistory] = useState([]);
  const [theme, setThemeState] = useState(() => localStorage.getItem('gymTheme') || 'auto');
  const [syncState, setSyncState] = useState({ pending: 0, pendingWorkouts: 0, failedWorkouts: 0, failedChanges: 0, syncing: false, lastError: null });

  // The current settings, readable synchronously: two changes in the same tick
  // must build on each other rather than both on the last render.
  const settingsRef = useRef(DEFAULT_SETTINGS);
  // Whose data is in state, so a late write or response can't cross accounts.
  const ownerRef = useRef(null);
  const loadSeq  = useRef(0);
  // Everything changed locally that a response already on its way may not
  // reflect: queued when the load began, or made since.
  const local = useRef({ settings: {}, updates: new Map(), removes: new Set(), created: [] });

  const showSettings = useCallback((next) => {
    settingsRef.current = next;
    setSettings(next);
  }, []);

  /** Apply a change to the settings, and queue exactly that change. */
  const change = useCallback((make) => {
    const patch = make(settingsRef.current);
    if (!patch) return;
    showSettings({ ...settingsRef.current, ...patch });
    local.current.settings = { ...local.current.settings, ...patch };
    enqueue('settings.patch', patch);
  }, [showSettings]);

  useEffect(() => {
    const unsub = authStore.onChange((_, model) => {
      setUser(model);
      if (!model) {
        loadSeq.current += 1;
        ownerRef.current = null;
        clearCache();
        setLoading(false);
        setLoadError(false);
        setReady(false);
        setHistory([]);
        showSettings(DEFAULT_SETTINGS);
      }
    });
    return unsub;
  }, [showSettings]);

  // Mirror the outbox into React state, and reconcile optimistic rows once
  // their queued write actually lands on the server.
  useEffect(() => {
    const unsubState = subscribeOutbox(setSyncState);
    const unsubSynced = onOpSynced((op, result) => {
      if (op.kind !== 'history.create' || !result) return;
      const clientId = op.meta?.clientId ?? op.id;
      const row = { ...recordToEntry(result), clientId };
      local.current.created.push(row);
      setHistory(prev => prev
        .filter(h => h.id !== row.id || h.clientId === clientId)
        .map(h => (h.clientId === clientId ? row : h)));
    });
    const unsubFailed = onOpFailed((op) => {
      if (op.kind !== 'history.create') return;
      setHistory(prev => prev.map(h =>
        h.clientId === op.meta?.clientId ? { ...h, pending: false, syncFailed: true } : h
      ));
    });
    return () => { unsubState(); unsubSynced(); unsubFailed(); };
  }, []);

  /** Rows from the server or the cache, with everything local laid over them. */
  function showHistory(rows) {
    const { updates, removes, created } = local.current;
    const merged = rows
      .filter(r => !removes.has(r.id))
      .map(r => (updates.has(r.id) ? { ...recordToEntry(updates.get(r.id)), id: r.id, clientId: r.clientId } : r));
    const ids = new Set(merged.map(r => r.id));
    const clientIds = new Set(merged.map(r => r.clientId).filter(Boolean));
    const justSynced = created.filter(r => !ids.has(r.id) && !removes.has(r.id));
    justSynced.forEach(r => clientIds.add(r.clientId));
    // Workouts still in the outbox aren't on the server yet. Rebuild their rows
    // from the outbox itself, so they survive a reload rather than vanishing
    // from History until they sync.
    const unsynced = unsyncedWorkouts()
      .map(({ op, parked }) => {
        const clientId = op.meta?.clientId ?? op.id;
        return { ...recordToEntry({ ...op.body, id: clientId }), clientId, pending: !parked, syncFailed: parked };
      })
      .filter(r => !clientIds.has(r.clientId));
    setHistory([...unsynced.reverse(), ...justSynced.reverse(), ...merged].sort(newestFirst));
  }

  function applySettings(row) {
    const next = { ...toSettings(row), ...local.current.settings };
    showSettings(next);
    setReady(true);
    // Plans generated before local-date handling can have every session stored
    // a day early. Fix them once, on the way in, and save the fix.
    const def = next.active_plan && [...PLANS, ...next.custom_plans].find(p => p.id === next.active_plan.planId);
    const repaired = repairShiftedSchedule(next.active_plan, def);
    if (repaired !== next.active_plan) change(() => ({ active_plan: repaired }));
  }

  async function loadUserData() {
    const uid = authStore.model?.id;
    if (!uid) return;
    const seq = ++loadSeq.current;
    const current = () => seq === loadSeq.current && authStore.model?.id === uid;
    const firstLoad = ownerRef.current !== uid;

    local.current = { settings: pendingSettings(), ...pendingHistoryEdits(), created: [] };
    setLoadError(false);

    // Show what we had last time straight away, then bring it up to date.
    if (firstLoad) {
      setLoading(true);
      const cached = await readCache(uid);
      if (!current()) return;
      if (cached?.settings) {
        ownerRef.current = uid;
        showHistory(cached.history || []);
        applySettings(cached.settings);
        setLoading(false);
      }
    }

    const [histRes, settingsRes] = await Promise.allSettled([
      historyApi.list(),
      settingsApi.get().catch(err => {
        if (err?.status === 404) return settingsApi.create({});   // first sign-in
        throw err;
      }),
    ]);
    if (!current()) return;

    const failed = [histRes, settingsRes].filter(r => r.status === 'rejected').map(r => r.reason);
    if (failed.some(err => err?.status === 401)) {
      authStore.clear();
      return;
    }
    if (settingsRes.status === 'fulfilled') {
      applySettings(settingsRes.value);
      ownerRef.current = uid;
    }
    if (histRes.status === 'fulfilled') showHistory(histRes.value.map(recordToEntry));
    else if (ownerRef.current !== uid) showHistory([]);
    if (failed.length) {
      console.error('Failed to load user data:', failed[0]);
      setLoadError(true);
    }
    setLoading(false);
    flush(); // push anything queued from a previous offline session
  }

  useEffect(() => {
    if (!authStore.isValid) {
      authStore.clear();
      setLoading(false);
      return;
    }
    auth.refresh().catch(err => {
      if (err?.status === 401 || err?.status === 403) authStore.clear();
    });
    loadUserData();
  }, [user?.id]);

  // Catch up by itself once the connection is back.
  useEffect(() => {
    if (!loadError) return;
    const retry = () => { if (document.visibilityState === 'visible') loadUserData(); };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [loadError]);

  // Keep the local copy current. Unsynced rows are left out: they're rebuilt
  // from the outbox, which knows whether they have been sent since.
  useEffect(() => {
    const uid = ownerRef.current;
    if (!ready || !uid) return;
    const id = setTimeout(() => {
      if (ownerRef.current !== uid) return;
      writeCache(uid, { settings, history: history.filter(h => !h.pending && !h.syncFailed) });
    }, 250);
    return () => clearTimeout(id);
  }, [ready, settings, history]);

  // ── Plans ──────────────────────────────────────────────────────────────────
  const setActivePlan = useCallback((plan) => {
    change(() => ({ active_plan: plan, has_machines: null })); // re-ask the machine question for each new plan
  }, [change]);

  // Persisted, so a reload doesn't re-ask a question the user already answered.
  const setHasMachines = useCallback((val) => change(() => ({ has_machines: val })), [change]);

  const cancelPlan = useCallback(() => change(() => ({ active_plan: null })), [change]);

  const saveCustomPlan = useCallback((plan) => change(s => ({
    custom_plans: [...s.custom_plans.filter(p => p.id !== plan.id), plan],
  })), [change]);

  const deleteCustomPlan = useCallback((id) => change(s => ({
    custom_plans: s.custom_plans.filter(p => p.id !== id),
  })), [change]);

  const updatePlanDayTemplate = useCallback((dayName, exerciseStrings) => change(s => s.active_plan?.isCustom && {
    active_plan: {
      ...s.active_plan,
      exerciseTemplates: { ...s.active_plan.exerciseTemplates, [dayName]: exerciseStrings },
    },
  }), [change]);

  /** 5/3/1 training maxes typed in for a cycle: { lift: { tm, unit } }. */
  const setTrainingMaxes = useCallback((cycle, maxes) => change(s => s.active_plan && {
    active_plan: { ...s.active_plan, program: withMaxes(s.active_plan.program, cycle, maxes) },
    // The lifts should come up in the unit their maxes were given in.
    unit_prefs: { ...s.unit_prefs, ...Object.fromEntries(Object.entries(maxes).map(([lift, m]) => [lift, m.unit])) },
  }), [change]);

  const markScheduleEntry = useCallback((date, field, value) => change(s => s.active_plan && {
    active_plan: {
      ...s.active_plan,
      schedule: s.active_plan.schedule.map(e => (e.date === date ? { ...e, [field]: value } : e)),
    },
  }), [change]);

  /** Move the session on `from` and all after it to training days from `start`. */
  const shiftPlan = useCallback((from, start) => change(s => s.active_plan && {
    active_plan: movePlan(s.active_plan, from, start),
  }), [change]);

  // ── History ────────────────────────────────────────────────────────────────
  // The workout is committed to the outbox synchronously, so finishing a
  // session can never fail — the set data is durable before the network is
  // ever involved.
  const addHistory = useCallback((entry) => {
    const clientId = nextClientId();
    setHistory(prev => [{ ...entry, id: clientId, clientId, pending: true }, ...prev].sort(newestFirst));
    queueWorkout(entry, clientId);
  }, []);

  // A mistyped set poisons every derived number — records, PR toasts, the
  // progress chart and the next session's suggestion all key off best e1RM —
  // so a logged session has to be correctable after the fact.
  const updateHistoryEntry = useCallback((id, entry) => {
    const record = entryToRecord(entry);
    setHistory(prev => prev.map(h => (h.id === id ? { ...h, ...entry } : h)));
    local.current.updates.set(id, record);
    enqueue('history.update', { id, entry: record });
  }, []);

  const deleteHistoryEntry = useCallback((entry) => {
    setHistory(prev => prev.filter(h => h.id !== entry.id));
    // Never reached the server, so there is nothing there to delete.
    if (entry.syncFailed) { discardParkedWorkout(entry.clientId); return; }
    local.current.removes.add(entry.id);
    enqueue('history.remove', { id: entry.id });
  }, []);

  // Imports go through the outbox too, so a restore performed on a flaky
  // connection can't silently drop half the file.
  const importHistory = useCallback((entries) => {
    const rows = entries.map(entry => ({ entry, clientId: nextClientId() }));
    setHistory(prev => [
      ...rows.map(({ entry, clientId }) => ({ ...entry, id: clientId, clientId, pending: true })),
      ...prev,
    ].sort(newestFirst));
    rows.forEach(({ entry, clientId }) => queueWorkout(entry, clientId));
    return rows.length;
  }, []);

  /** Add whatever a backup has that's missing here. Returns the settings changed. */
  const restoreSettings = useCallback((backup) => {
    let restored = [];
    change(s => {
      const patch = mergeSettings(s, backup);
      restored = Object.keys(patch);
      return restored.length ? patch : null;
    });
    return restored;
  }, [change]);

  // ── Preferences ────────────────────────────────────────────────────────────
  const setUnitPref = useCallback((name, unit) => change(s => ({
    unit_prefs: { ...s.unit_prefs, [name]: unit },
  })), [change]);

  // '*' is what the user picked for every movement they haven't set one by one.
  // The global unit alone can't say that: it defaults to lb, so it doesn't show
  // whether anyone chose it.
  const setGlobalUnit = useCallback((unit) => change(s => ({
    global_unit: unit, unit_prefs: { ...s.unit_prefs, '*': unit },
  })), [change]);

  const setRestPref = useCallback((name, duration) => change(s => ({
    rest_prefs: { ...s.rest_prefs, [name]: duration },
  })), [change]);

  // One note per movement, shown every time it comes up until it's changed.
  const setExerciseNote = useCallback((name, text) => change(s => {
    const note = text.trim();
    if (note === (s.exercise_notes[name] ?? '')) return null;
    const notes = { ...s.exercise_notes, [name]: note };
    if (!note) delete notes[name];
    return { exercise_notes: notes };
  }), [change]);

  const setTheme = useCallback((t) => {
    setThemeState(t);
    localStorage.setItem('gymTheme', t);
    enqueue('settings.patch', { theme: t });
  }, []);

  // ── Movements, templates, body weight ──────────────────────────────────────
  const addCustomMovement = useCallback((movement) => change(s => ({
    custom_movements: [...s.custom_movements, { ...movement, custom: true }],
  })), [change]);

  const updateCustomMovement = useCallback((name, fields) => change(s => ({
    custom_movements: s.custom_movements.map(m => (m.name === name ? { ...m, ...fields, name } : m)),
  })), [change]);

  const deleteCustomMovement = useCallback((name) => change(s => ({
    custom_movements: s.custom_movements.filter(m => m.name !== name),
  })), [change]);

  const saveTemplate = useCallback((template) => change(s => ({
    templates: [...s.templates, { ...template, id: Date.now() }],
  })), [change]);

  const deleteTemplate = useCallback((id) => change(s => ({
    templates: s.templates.filter(t => t.id !== id),
  })), [change]);

  const addBodyWeightEntry = useCallback(({ date, weight, unit }) => change(s => ({
    body_weight_log: [...s.body_weight_log.filter(e => e.date !== date), { date, weight, unit }]
      .sort((a, b) => a.date.localeCompare(b.date)),
  })), [change]);

  const deleteBodyWeightEntry = useCallback((date) => change(s => ({
    body_weight_log: s.body_weight_log.filter(e => e.date !== date),
  })), [change]);

  // "Sync now" / "Retry": re-queue anything the server previously rejected as
  // well as nudging the queue, and show those workouts as pending again.
  const retrySync = useCallback(() => {
    const requeued = new Set(retryParked().map(op => op.meta?.clientId).filter(Boolean));
    if (requeued.size) {
      setHistory(prev => prev.map(h =>
        requeued.has(h.clientId) ? { ...h, pending: true, syncFailed: false } : h
      ));
    }
  }, []);

  const logout = useCallback(() => {
    authStore.clear();
  }, []);

  return (
    <AppContext.Provider value={{
      user,
      loading,
      loadError,
      ready,
      activePlan: settings.active_plan,
      history,
      unitPrefs: settings.unit_prefs,
      globalUnit: settings.global_unit,
      restPrefs: settings.rest_prefs,
      setActivePlan,
      cancelPlan,
      addHistory,
      updateHistoryEntry,
      deleteHistoryEntry,
      importHistory,
      settings,
      restoreSettings,
      customMovements: settings.custom_movements,
      addCustomMovement,
      updateCustomMovement,
      deleteCustomMovement,
      templates: settings.templates,
      saveTemplate,
      deleteTemplate,
      customPlans: settings.custom_plans,
      saveCustomPlan,
      deleteCustomPlan,
      updatePlanDayTemplate,
      theme,
      setTheme,
      bodyWeightLog: settings.body_weight_log,
      addBodyWeightEntry,
      deleteBodyWeightEntry,
      setUnitPref,
      setGlobalUnit,
      setRestPref,
      markScheduleEntry,
      shiftPlan,
      setTrainingMaxes,
      exerciseNotes: settings.exercise_notes,
      setExerciseNote,
      hasMachines: settings.has_machines,
      setHasMachines,
      retryLoad: loadUserData,
      syncState,
      retrySync,
      logout,
    }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
