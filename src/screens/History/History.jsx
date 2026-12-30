import { useState, useRef, useMemo, Fragment } from 'react';
import { useApp } from '../../context/AppContext';
import { getExercisesForDay } from '../../data/exercises';
import { buildMovementMap } from '../../lib/movementLookup';
import { supersetLabel } from '../../lib/supersets';
import { programLabel } from '../../lib/fiveThreeOne';
import { confirmReplaceDraft } from '../../lib/draft';
import { parseExercise, formatExercise, splitPrescription, setCount as parseSetCount } from '../../lib/prescription';
import InsightsPanel from '../../components/InsightsPanel/InsightsPanel';
import WorkoutOverlay from '../../components/WorkoutOverlay/WorkoutOverlay';
import ProgressChart from '../../components/ProgressChart/ProgressChart';
import BodyWeightChart from '../../components/BodyWeightChart/BodyWeightChart';
import { formatDate, formatDuration, formatVolume, formatSet, todayISO } from '../../utils';
import { buildRecords, fromLb, exerciseVolumeLb, entryVolumeLb, cleanDrops, progressSeries, usesBodyWeight } from '../../lib/strength';
import { formatSeconds, isTimedExercise } from '../../lib/holds';
import styles from './History.module.css';

const METRIC_TITLE = { e1rm: 'estimated 1RM', reps: 'most reps in a set', time: 'longest hold' };
const CAT_ORDER = ['Chest', 'Back', 'Legs', 'Shoulders', 'Arms', 'Core'];

/** Same exercises and rep targets, with as many sets as were actually laid out. */
function entryToExerciseStrings(entry) {
  if (!entry.exercises?.length) return null;
  return entry.exercises.map(ex => {
    const split = splitPrescription(ex.prescription);
    const n = ex.sets.length || split?.sets || 3;
    return formatExercise(ex.name, split || !ex.prescription ? `${n}×${split?.target ?? ''}` : ex.prescription, ex.superset);
  });
}

/** Imported rows we can actually show, with every field the app relies on. */
function readBackup(parsed) {
  return (Array.isArray(parsed) ? parsed : [])
    .filter(e => /^\d{4}-\d{2}-\d{2}$/.test(e?.date) && typeof e.name === 'string' && e.name)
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

const sameWorkoutKey = e => [e.date, e.name, e.duration, e.volume, e.sets].join('|');

export default function History() {
  const { history, importHistory, bodyWeightLog, addBodyWeightEntry, deleteBodyWeightEntry, globalUnit, customMovements,
          updateHistoryEntry, deleteHistoryEntry } = useApp();
  const [activeTab, setActiveTab]       = useState('history');
  const [openEntry, setDetail]          = useState(null);
  // Always the live row: it changes underneath when a sync completes, taking
  // the server's id in place of the local one.
  const detail = openEntry && (history.find(h =>
    h.id === openEntry.id || (openEntry.clientId && h.clientId === openEntry.clientId)) ?? null);
  // A working copy of the entry being corrected; null when not editing.
  const [editing, setEditing]           = useState(null);
  const [overlay, setOverlay]           = useState(null);
  const [importStatus, setImportStatus] = useState(null);
  const [exSearch, setExSearch]         = useState('');
  const [selectedEx, setSelectedEx]     = useState(null);
  const [exDropOpen, setExDropOpen]     = useState(false);
  const [bwInput, setBwInput]           = useState('');
  const [bwDate, setBwDate]             = useState(todayISO());
  const fileInputRef = useRef(null);

  // All unique exercise names that appear in history
  const allExerciseNames = useMemo(() => {
    const set = new Set();
    for (const h of history) {
      for (const ex of (h.exercises || [])) set.add(ex.name);
    }
    return [...set].sort();
  }, [history]);

  // Custom movements are real movements — group their records by the category
  // the user gave them rather than dumping them all in "Other".
  const movMap = useMemo(() => buildMovementMap(customMovements), [customMovements]);

  // All-time records grouped by muscle category, ranked by estimated 1RM
  const groupedRecords = useMemo(() => {
    const recs = buildRecords(history, bodyWeightLog);
    const grouped = {};
    for (const [name, rec] of Object.entries(recs)) {
      if (!rec.e1rm && !rec.reps && !rec.seconds) continue;   // only ever skipped
      const cat = movMap.get(name.toLowerCase())?.category || 'Other';
      if (!grouped[cat]) grouped[cat] = [];
      grouped[cat].push({ name, ...rec });
    }
    for (const cat of Object.keys(grouped)) {
      grouped[cat].sort((a, b) => b.e1rm - a.e1rm);
    }
    return grouped;
  }, [history, movMap, bodyWeightLog]);

  const filteredExNames = useMemo(() => {
    const q = exSearch.trim().toLowerCase();
    return q ? allExerciseNames.filter(n => n.toLowerCase().includes(q)) : allExerciseNames;
  }, [allExerciseNames, exSearch]);

  const selectedSeries = useMemo(
    () => selectedEx && progressSeries(selectedEx, history, { bodyWeightLog }),
    [selectedEx, history, bodyWeightLog]);

  function handleExport() {
    const data = JSON.stringify(history, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workout-history-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const text = await file.text();
      const entries = readBackup(JSON.parse(text));
      // By id first, so a workout corrected since the backup isn't added again;
      // then by content, for a backup taken from another account.
      const ids  = new Set(history.map(h => h.id));
      const seen = new Set(history.map(sameWorkoutKey));
      const fresh = entries.filter(e => !ids.has(e.id) && !seen.has(sameWorkoutKey(e)));
      if (entries.length === 0) setImportStatus({ error: 'No workouts found in that file' });
      else setImportStatus({ count: fresh.length ? importHistory(fresh) : 0 });
    } catch {
      setImportStatus({ error: 'Invalid backup file' });
    }
    setTimeout(() => setImportStatus(null), 4000);
  }

  const totalWorkouts = history.length;
  const totalVolume   = history.reduce((a, h) => a + entryVolumeLb(h, bodyWeightLog), 0);
  const avgSets       = history.length > 0
    ? Math.round(history.reduce((a, h) => a + h.sets, 0) / history.length)
    : 0;

  // Volume and set count are derived, so they have to be recomputed from the
  // corrected sets — otherwise the stats keep reporting the typo.
  function recalc(entry) {
    const done = ex => (ex.sets || []).filter(s => s.done);
    const sets = (entry.exercises || []).reduce((a, ex) => a + done(ex).length, 0);
    const volume = (entry.exercises || []).reduce((a, ex) => a + exerciseVolumeLb(ex), 0);
    return { ...entry, sets, volume: Math.round(volume) };
  }

  function startEdit() {
    setEditing(JSON.parse(JSON.stringify(detail)));
  }

  function editSet(exIdx, setIdx, field, value) {
    setEditing(prev => recalc({
      ...prev,
      exercises: prev.exercises.map((ex, i) => i !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((s, j) => j !== setIdx ? s : { ...s, [field]: value }),
      }),
    }));
  }

  // Drops can be added, corrected or removed after the fact, same as sets. One
  // that ends up empty is dropped on save rather than kept as a blank row.
  function mapSet(prev, exIdx, setIdx, fn) {
    return recalc({
      ...prev,
      exercises: prev.exercises.map((ex, i) => i !== exIdx ? ex : {
        ...ex,
        sets: ex.sets.map((s, j) => j !== setIdx ? s : fn(s)),
      }),
    });
  }

  function addDropToSet(exIdx, setIdx) {
    setEditing(prev => mapSet(prev, exIdx, setIdx, s => ({ ...s, drops: [...(s.drops ?? []), { weight: '', reps: '' }] })));
  }

  function editDrop(exIdx, setIdx, dropIdx, field, value) {
    setEditing(prev => mapSet(prev, exIdx, setIdx, s => ({
      ...s, drops: s.drops.map((d, k) => k !== dropIdx ? d : { ...d, [field]: value }),
    })));
  }

  function removeDropFromSet(exIdx, setIdx, dropIdx) {
    setEditing(prev => mapSet(prev, exIdx, setIdx, s => {
      const { drops, ...rest } = s;
      const kept = drops.filter((_, k) => k !== dropIdx);
      return kept.length ? { ...rest, drops: kept } : rest;
    }));
  }

  function saveEdit() {
    const next = recalc({
      ...editing,
      exercises: editing.exercises.map(ex => ({
        ...ex,
        sets: ex.sets.map(({ drops, ...s }) => {
          const kept = cleanDrops(drops);
          return kept.length ? { ...s, drops: kept } : s;
        }),
      })),
    });
    updateHistoryEntry(next.id, next);
    setEditing(null);
  }

  function removeEntry() {
    if (!window.confirm('Delete this workout permanently?')) return;
    deleteHistoryEntry(detail);
    setEditing(null);
    setDetail(null);
  }

  function startRedo(entry) {
    if (!confirmReplaceDraft()) return;
    const exercises = entryToExerciseStrings(entry);
    setOverlay({ name: entry.name, dayName: entry.dayName || entry.name, exercises });
  }

  // ── Detail view ──────────────────────────────────────────────────────────────
  if (detail) {
    const hasExerciseData = detail.exercises?.length > 0;
    const planExercises   = hasExerciseData
      ? null
      : getExercisesForDay(detail.dayName || detail.name);
    // The server doesn't know this entry's id yet, so there is nothing for an
    // edit to be applied to.
    const awaitingSync = !!detail.pending;
    const shown = editing ?? detail;

    return (
      <>
        <div className={styles.screen}>
          <button className={styles.backBtn} onClick={() => { setEditing(null); setDetail(null); }}>← Back</button>
          <div className={styles.detailName}>{detail.name}</div>
          <div className={styles.detailDate}>{formatDate(detail.date)}</div>

          <div className={styles.chips}>
            <div className={styles.chip}>
              <div className={styles.chipValue}>{formatDuration(detail.duration)}</div>
              <div className={styles.chipLabel}>Duration</div>
            </div>
            <div className={styles.chip}>
              <div className={styles.chipValue}>{formatVolume(entryVolumeLb(shown, bodyWeightLog), globalUnit)}</div>
              <div className={styles.chipLabel}>Volume</div>
            </div>
            <div className={styles.chip}>
              <div className={styles.chipValue}>{shown.sets}</div>
              <div className={styles.chipLabel}>Sets done</div>
            </div>
          </div>

          <div className={styles.editRow}>
            {detail.syncFailed ? (
              <>
                <span className={styles.editHint}>Not saved to your account yet — tap Retry above.</span>
                <button className={styles.deleteEntryBtn} onClick={removeEntry}>Delete</button>
              </>
            ) : awaitingSync ? (
              <span className={styles.editHint}>Still syncing — editable once saved to the server.</span>
            ) : editing ? (
              <>
                <button className={styles.editCancelBtn} onClick={() => setEditing(null)}>Cancel</button>
                <button className={styles.editSaveBtn} onClick={saveEdit}>Save changes</button>
              </>
            ) : (
              <>
                {hasExerciseData && <button className={styles.editBtn} onClick={startEdit}>✎ Edit sets</button>}
                <button className={styles.deleteEntryBtn} onClick={removeEntry}>Delete</button>
              </>
            )}
          </div>

          {detail.notes?.trim() && (
            <div className={styles.detailNotes}>
              <div className={styles.detailNotesLabel}>NOTES</div>
              <div className={styles.detailNotesText}>{detail.notes}</div>
            </div>
          )}

          <div className={styles.sectionTitle}>MOVEMENTS</div>

          {hasExerciseData
            ? shown.exercises.map((ex, i) => {
                const doneSets = ex.sets.filter(s => s.done);
                return (
                  <div key={i} className={styles.exCard}>
                    <div className={styles.exHeader}>
                      <div className={styles.exName}>
                        {supersetLabel(shown.exercises, i) && <span className={styles.supersetTag}>{supersetLabel(shown.exercises, i)}</span>}
                        {ex.name}
                        {ex.program && <div className={styles.exPrescription}>{ex.program.kind === 'fsl' ? 'Back-off sets' : `${programLabel(ex.program)} · training max ${ex.program.tm} ${ex.program.unit}`}</div>}
                        {ex.note && <div className={styles.exPrescription}>{ex.note}</div>}
                      </div>
                      <span className={styles.setBadge}>{doneSets.length}/{ex.sets.length} sets</span>
                    </div>
                    {ex.sets.map((s, si) => (
                      <Fragment key={si}>
                        {editing ? (
                          <div className={`${styles.setRowDetail}${s.done ? ' ' + styles.setDone : ''}`}>
                            <span className={styles.setNumDetail}>Set {si + 1}</span>
                            <input
                              className={styles.editInput}
                              type="number" inputMode="decimal"
                              value={s.weight ?? ''}
                              onChange={e => editSet(i, si, 'weight', e.target.value)}
                            />
                            <span className={styles.editUnit}>{ex.unit}</span>
                            <span className={styles.editTimes}>{isTimedExercise(ex) ? 'sec' : '×'}</span>
                            <input
                              className={styles.editInput}
                              type="number" inputMode="numeric"
                              value={s.reps ?? ''}
                              onChange={e => editSet(i, si, 'reps', e.target.value)}
                            />
                            <button
                              className={`${styles.checkCircle}${s.done ? ' ' + styles.checkDone : ''}`}
                              aria-label={s.done ? 'Mark set not done' : 'Mark set done'}
                              onClick={() => editSet(i, si, 'done', !s.done)}
                            />
                          </div>
                        ) : (
                          <div className={`${styles.setRowDetail}${s.done ? ' ' + styles.setDone : ''}`}>
                            <span className={styles.setNumDetail}>Set {si + 1}</span>
                            <span className={styles.setData}>
                              {formatSet(s, ex.unit, isTimedExercise(ex))}
                            </span>
                            <div className={`${styles.checkCircle}${s.done ? ' ' + styles.checkDone : ''}`} />
                          </div>
                        )}
                        {(s.drops ?? []).map((d, di) => editing ? (
                          <div key={di} className={`${styles.dropRowDetail}${s.done ? ' ' + styles.setDone : ''}`}>
                            <span className={styles.setNumDetail}>↓ Drop</span>
                            <input
                              className={styles.editInput}
                              type="number" inputMode="decimal"
                              aria-label={`Set ${si + 1} drop ${di + 1} weight`}
                              value={d.weight ?? ''}
                              onChange={e => editDrop(i, si, di, 'weight', e.target.value)}
                            />
                            <span className={styles.editUnit}>{ex.unit}</span>
                            <span className={styles.editTimes}>×</span>
                            <input
                              className={styles.editInput}
                              type="number" inputMode="numeric"
                              aria-label={`Set ${si + 1} drop ${di + 1} reps`}
                              value={d.reps ?? ''}
                              onChange={e => editDrop(i, si, di, 'reps', e.target.value)}
                            />
                            <button
                              className={styles.dropRemoveBtn}
                              aria-label={`Remove set ${si + 1} drop ${di + 1}`}
                              onClick={() => removeDropFromSet(i, si, di)}
                            >✕</button>
                          </div>
                        ) : (
                          <div key={di} className={`${styles.dropRowDetail}${s.done ? ' ' + styles.setDone : ''}`}>
                            <span className={styles.setNumDetail}>↓ Drop</span>
                            <span className={styles.setData}>
                              {d.weight || '—'} {ex.unit} × {d.reps || '—'} reps
                            </span>
                          </div>
                        ))}
                        {editing && (s.drops?.length ?? 0) < 5 && (
                          <div className={styles.addDropRow}>
                            <button className={styles.addDropBtn} onClick={() => addDropToSet(i, si)}>+ Drop</button>
                          </div>
                        )}
                      </Fragment>
                    ))}
                  </div>
                );
              })
            : planExercises.map((str, i) => {
                const { name, prescription } = parseExercise(str);
                const setCount = parseSetCount(prescription);
                return (
                  <div key={i} className={styles.exCard}>
                    <div className={styles.exHeader}>
                      <div>
                        <div className={styles.exName}>{name}</div>
                        {prescription && <div className={styles.exPrescription}>{prescription}</div>}
                      </div>
                      <span className={styles.setBadge}>{setCount} sets</span>
                    </div>
                    {Array.from({ length: setCount }).map((_, si) => (
                      <div key={si} className={styles.setRowDetail}>
                        <span className={styles.setNumDetail}>Set {si + 1}</span>
                        <span className={styles.setData}>— × —</span>
                        <div className={styles.checkCircle} />
                      </div>
                    ))}
                  </div>
                );
              })
          }

          <button className={styles.redoBottomBtn} onClick={() => startRedo(detail)}>
            ↺ Redo this workout
          </button>
        </div>

        {overlay && (
          <WorkoutOverlay
            workoutName={overlay.name}
            dayName={overlay.dayName}
            exercises={overlay.exercises ?? undefined}
            onClose={() => setOverlay(null)}
          />
        )}
      </>
    );
  }

  // ── Main view ────────────────────────────────────────────────────────────────
  return (
    <>
      <div className={styles.screen}>
        <div className={styles.headingRow}>
          <div className={styles.heading}>History</div>
          <div className={styles.backupBtns}>
            <button className={styles.backupBtn} onClick={handleExport} disabled={history.length === 0}>
              Export
            </button>
            <button className={styles.backupBtn} onClick={() => fileInputRef.current?.click()}>
              Import
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={handleImportFile}
            />
          </div>
        </div>

        {importStatus && (
          <div className={`${styles.importBanner}${importStatus.error ? ' ' + styles.importError : ''}`}>
            {importStatus.error
              ? importStatus.error
              : importStatus.count === 0
                ? 'All entries already present — nothing imported'
                : `Imported ${importStatus.count} workout${importStatus.count !== 1 ? 's' : ''}`
            }
          </div>
        )}

        <div className={styles.statsRow}>
          <div className={styles.statChip}>
            <div className={styles.statValue}>{totalWorkouts}</div>
            <div className={styles.statLabel}>Workouts</div>
          </div>
          <div className={styles.statChip}>
            <div className={styles.statValue}>{formatVolume(totalVolume, globalUnit)}</div>
            <div className={styles.statLabel}>Total volume</div>
          </div>
          <div className={styles.statChip}>
            <div className={styles.statValue}>{avgSets}</div>
            <div className={styles.statLabel}>Avg sets</div>
          </div>
        </div>

        {/* Tab bar */}
        <div className={styles.tabBar}>
          {['history', 'progress', 'records', 'weight'].map(t => (
            <button
              key={t}
              className={`${styles.tabBtn}${activeTab === t ? ' ' + styles.tabBtnActive : ''}`}
              onClick={() => setActiveTab(t)}
            >
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>

        {/* History tab */}
        {activeTab === 'history' && (
          <>
            {history.length === 0 && (
              <div className={styles.empty}>No workouts yet. Start one to see history.</div>
            )}
            <div className={styles.list}>
              {history.map(entry => (
                <div key={entry.id} className={styles.card} onClick={() => setDetail(entry)}>
                  <div className={styles.cardTop}>
                    <div>
                      <div className={styles.cardName}>{entry.name}</div>
                      <div className={styles.cardDate}>{formatDate(entry.date)}</div>
                    </div>
                    <span className={styles.viewLink}>View →</span>
                  </div>
                  <div className={styles.cardMeta}>
                    <span className={styles.metaItem}>{formatDuration(entry.duration)}</span>
                    <span className={styles.metaItem}>{formatVolume(entryVolumeLb(entry, bodyWeightLog), globalUnit)}</span>
                    <span className={styles.metaItem}>{entry.sets} sets</span>
                  </div>
                  {entry.notes?.trim() && (
                    <div className={styles.cardNotes}>{entry.notes}</div>
                  )}
                  <button
                    className={styles.redoBtn}
                    onClick={e => { e.stopPropagation(); startRedo(entry); }}
                  >
                    ↺ Redo
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Progress tab */}
        {activeTab === 'progress' && (
          <div className={styles.progressSection}>
            {allExerciseNames.length === 0 ? (
              <div className={styles.empty}>Complete some workouts to track progress.</div>
            ) : (
              <>
                <div className={styles.exPickerWrap}>
                  <input
                    className={styles.exPickerInput}
                    placeholder="Search exercise…"
                    value={selectedEx ? selectedEx : exSearch}
                    onFocus={() => { setExDropOpen(true); if (selectedEx) { setExSearch(''); setSelectedEx(null); } }}
                    onChange={e => { setExSearch(e.target.value); setSelectedEx(null); setExDropOpen(true); }}
                  />
                  {selectedEx && (
                    <button className={styles.exPickerClear} onClick={() => { setSelectedEx(null); setExSearch(''); }}>✕</button>
                  )}
                  {exDropOpen && !selectedEx && filteredExNames.length > 0 && (
                    <div className={styles.exDropdown}>
                      {filteredExNames.map(name => (
                        <button
                          key={name}
                          className={styles.exDropOption}
                          onClick={() => { setSelectedEx(name); setExDropOpen(false); setExSearch(''); }}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {selectedEx ? (
                  <>
                    <div className={styles.chartTitle}>{selectedEx} — {METRIC_TITLE[selectedSeries.metric]}</div>
                    <ProgressChart series={selectedSeries} />
                    {usesBodyWeight(selectedEx) && bodyWeightLog.length === 0 && (
                      <button className={styles.bwPrompt} onClick={() => setActiveTab('weight')}>
                        Log your body weight to count it here →
                      </button>
                    )}
                  </>
                ) : (
                  <InsightsPanel history={history} bodyWeightLog={bodyWeightLog} unit={globalUnit} onSelect={name => { setSelectedEx(name); setExDropOpen(false); }} />
                )}
              </>
            )}
          </div>
        )}
        {/* Records tab */}
        {activeTab === 'records' && (
          <div className={styles.recordsSection}>
            {Object.keys(groupedRecords).length === 0 ? (
              <div className={styles.empty}>Complete some workouts to see your records.</div>
            ) : (
              [...CAT_ORDER, 'Other'].filter(c => groupedRecords[c]).map(cat => (
                <div key={cat} className={styles.recordGroup}>
                  <div className={styles.recordGroupTitle}>{cat.toUpperCase()}</div>
                  {groupedRecords[cat].map(rec => (
                    <div key={rec.name} className={styles.recordRow}>
                      <div className={styles.recordName}>
                        {rec.name}
                        {rec.e1rm > 0 && (rec.e1rmReps > 1 || rec.e1rmBody) && (
                          <span className={styles.recordSource}>
                            from {[rec.e1rmBody && 'body weight', rec.e1rmWeight > 0 && `${rec.e1rmWeight} ${rec.unit}`].filter(Boolean).join(' + ')} × {rec.e1rmReps}
                          </span>
                        )}
                      </div>
                      <div className={styles.recordBests}>
                        {rec.e1rm > 0 && (
                          <span className={styles.recordBest}>
                            💪 {Math.round(fromLb(rec.e1rm, rec.unit))} {rec.unit} <span className={styles.recordBestLabel}>est. 1RM</span>
                          </span>
                        )}
                        {rec.rawWeight > 0 && (
                          <span className={styles.recordSecondary}>
                            🏆 {rec.rawWeight} {rec.rawUnit} {usesBodyWeight(rec.name) ? 'most added' : 'heaviest'}
                          </span>
                        )}
                        {rec.reps > 0 && (
                          <span className={rec.e1rm > 0 ? styles.recordSecondary : styles.recordBest}>
                            🔁 {rec.reps} reps <span className={styles.recordBestLabel}>best set</span>
                          </span>
                        )}
                        {rec.workoutReps > rec.reps && (
                          <span className={styles.recordSecondary}>{rec.workoutReps} reps in a workout</span>
                        )}
                        {rec.seconds > 0 && (
                          <span className={styles.recordBest}>
                            ⏱ {formatSeconds(rec.seconds)} <span className={styles.recordBestLabel}>longest</span>
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
        )}

        {/* Weight tab */}
        {activeTab === 'weight' && (
          <div className={styles.weightSection}>
            <div className={styles.bwLogForm}>
              <input
                type="date"
                className={styles.bwDateInput}
                value={bwDate}
                max={todayISO()}
                onChange={e => setBwDate(e.target.value)}
              />
              <input
                type="number"
                inputMode="decimal"
                className={styles.bwInput}
                placeholder={`Weight (${globalUnit})`}
                value={bwInput}
                onChange={e => setBwInput(e.target.value)}
              />
              <button
                className={styles.bwLogBtn}
                disabled={!bwDate || !(parseFloat(bwInput) > 0)}
                onClick={() => {
                  addBodyWeightEntry({ date: bwDate, weight: parseFloat(bwInput), unit: globalUnit });
                  setBwInput('');
                }}
              >
                Log
              </button>
            </div>

            {bodyWeightLog.length === 0 ? (
              <div className={styles.empty}>No body weight entries yet.</div>
            ) : (
              <>
                <BodyWeightChart log={bodyWeightLog} unit={globalUnit} />
                <div className={styles.bwList}>
                  {[...bodyWeightLog].reverse().slice(0, 20).map(e => (
                    <div key={e.date} className={styles.bwEntry}>
                      <span className={styles.bwEntryDate}>{formatDate(e.date)}</span>
                      <span className={styles.bwEntryWeight}>{e.weight} {e.unit}</span>
                      <button
                        className={styles.bwEntryDelete}
                        aria-label={`Delete weight for ${formatDate(e.date)}`}
                        onClick={() => { if (window.confirm('Delete this body weight entry?')) deleteBodyWeightEntry(e.date); }}
                      >✕</button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {overlay && (
        <WorkoutOverlay
          workoutName={overlay.name}
          dayName={overlay.dayName}
          exercises={overlay.exercises ?? undefined}
          onClose={() => setOverlay(null)}
        />
      )}
    </>
  );
}
