import { useState, useRef, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import WorkoutOverlay from '../../components/WorkoutOverlay/WorkoutOverlay';
import MachinePrompt from '../../components/MachinePrompt/MachinePrompt';
import AccountSheet from '../../components/AccountSheet/AccountSheet';
import RecoverySheet from '../../components/RecoverySheet/RecoverySheet';
import { getExercisesForDay } from '../../data/exercises';
import { parseExercise, formatExercise } from '../../lib/prescription';
import { supersetLabel } from '../../lib/supersets';
import { buildMovementMap } from '../../lib/movementLookup';
import { weekStreak, weeklyTotals } from '../../lib/insights';
import { applyProgram, cyclePosition, describeSets, is531, programExercises, programLabel, sessionProgram } from '../../lib/fiveThreeOne';
import { describeMove, earliestMove, missedSessions } from '../../lib/planShift';
import TrainingMaxSheet from '../../components/TrainingMaxes/TrainingMaxSheet';
import { formatDate, getGreeting, todayISO, localISO, resolveUnit } from '../../utils';
import { loadDraft, clearDraft, confirmReplaceDraft } from '../../lib/draft';
import styles from './Today.module.css';

const MUSCLE_TARGETS = { Chest: 10, Back: 10, Legs: 10, Shoulders: 8, Arms: 6, Core: 6 };

function getWeekDates() {
  const today = new Date();
  const dow = today.getDay();
  const mon = new Date(today);
  mon.setDate(today.getDate() - (dow === 0 ? 6 : dow - 1));
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(mon);
    d.setDate(mon.getDate() + i);
    return localISO(d);
  });
}

function getTodayExercises(activePlan, dayName) {
  if (activePlan?.isCustom && activePlan.exerciseTemplates?.[dayName]) {
    return activePlan.exerciseTemplates[dayName];
  }
  return getExercisesForDay(dayName);
}

function formatShortDate(iso) {
  const d = new Date(iso + 'T00:00:00');
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return { dow: days[d.getDay()], day: d.getDate() };
}

const QUICK_STARTS = [
  { name: 'Push & Pull', desc: 'Chest, back, shoulders', dayName: 'Push A' },
  { name: 'Legs & Core', desc: 'Quads, hamstrings, abs', dayName: 'Legs A' },
  { name: 'Full Body', desc: 'Balanced full-body session', dayName: 'Full Body A' },
];

export default function Today() {
  const { activePlan, markScheduleEntry, updatePlanDayTemplate, history, theme, setTheme, user, logout, hasMachines, setHasMachines, customMovements, unitPrefs, shiftPlan } = useApp();
  // Start date being picked for a move of the previewed session and those after.
  const [moveTo, setMoveTo] = useState(null);
  const [maxesOpen, setMaxesOpen] = useState(false);
  const [overlay, setOverlay] = useState(null);
  const [previewEntry, setPreviewEntry] = useState(null);
  const [pendingWorkout, setPendingWorkout] = useState(null);
  // A session interrupted by a reload, a crash or an OS eviction. Its age is
  // stamped once on load rather than recomputed on every render.
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [resumable, setResumable] = useState(() => {
    const d = loadDraft();
    if (!d) return null;
    return { ...d, ageMin: Math.round((Date.now() - (d.startedAt || Date.now())) / 60000) };
  });
  const stripRef = useRef(null);
  const today = todayISO();

  const todayEntry = activePlan?.schedule.find(e => e.date === today);
  const doneCount = activePlan?.schedule.filter(e => e.done).length ?? 0;
  const totalCount = activePlan?.schedule.length ?? 0;
  const progressPct = totalCount > 0 ? (doneCount / totalCount) * 100 : 0;

  // Custom movements count towards the heatmap too — they're often exactly the
  // ones a user does most.
  const movMap = useMemo(() => buildMovementMap(customMovements), [customMovements]);
  const thisWeek = useMemo(() => weeklyTotals(history, today, { weeks: 1 })[0], [history, today]);
  const streak   = useMemo(() => weekStreak(history, today), [history, today]);

  // Weekly volume per muscle group
  const weeklyVolume = useMemo(() => {
    const weekDates = new Set(getWeekDates());
    const counts = {};
    for (const entry of history) {
      if (!weekDates.has(entry.date)) continue;
      for (const ex of (entry.exercises || [])) {
        const cat = movMap.get(ex.name.toLowerCase())?.category;
        if (!cat) continue;
        const done = (ex.sets || []).filter(s => s.done).length;
        counts[cat] = (counts[cat] || 0) + done;
      }
    }
    return counts;
  }, [history, movMap]);

  const nextSession = activePlan?.schedule.find(
    e => !e.done && !e.skipped && e.date > today
  );

  // Sessions for the strip: from today going forward, up to 12 entries
  const upcomingEntries = activePlan?.schedule.filter(e => e.date >= today).slice(0, 12) ?? [];
  // Also include the last 3 past entries so you can see recent history in context
  const pastEntries = activePlan?.schedule.filter(e => e.date < today).slice(-3) ?? [];
  const stripEntries = [...pastEntries, ...upcomingEntries];

  // Auto-scroll the strip so today is visible
  useEffect(() => {
    if (!stripRef.current) return;
    const todayEl = stripRef.current.querySelector('[data-today="true"]');
    if (todayEl) {
      const stripLeft = stripRef.current.getBoundingClientRect().left;
      const elLeft = todayEl.getBoundingClientRect().left;
      stripRef.current.scrollLeft += elLeft - stripLeft - 16;
    }
  }, [activePlan?.planId]);

  function handleSkip() {
    markScheduleEntry(today, 'skipped', true);
  }

  function resumeWorkout() {
    setOverlay({
      name: resumable.workoutName,
      dayName: resumable.dayName,
      exercises: resumable.exercises.map(ex => formatExercise(ex.name, ex.prescription, ex.superset)),
      isPlanWorkout: resumable.isPlanWorkout,
      scheduleDate: resumable.scheduleDate,
      draft: resumable,
    });
    setResumable(null);
  }

  function discardResumable() {
    clearDraft();
    setResumable(null);
  }

  // `scheduleDate` is the plan session being done, which isn't always today's.
  function startSession(entry) {
    const program = sessionProgram(activePlan, history, entry);
    const exercises = activePlan.isCustom || program ? getSessionExercises(entry) : undefined;
    startOverlay(entry.dayName, entry.dayName, exercises, entry.date, program);
  }

  function startOverlay(name, dayName, exercises, scheduleDate = null, program = null) {
    if (!confirmReplaceDraft()) return;
    const isPlanWorkout = scheduleDate !== null;
    setResumable(null);
    setPreviewEntry(null);
    if (hasMachines === null) {
      setPendingWorkout({ name, dayName, exercises, isPlanWorkout, scheduleDate, program });
    } else {
      setOverlay({ name, dayName, exercises, isPlanWorkout, scheduleDate, program });
    }
  }

  function handleMachineAnswer(answer) {
    setHasMachines(answer);
    if (pendingWorkout) {
      setOverlay(pendingWorkout);
      setPendingWorkout(null);
    }
  }

  function handleStripTap(entry) {
    setMoveTo(null);
    if (previewEntry?.date === entry.date) {
      setPreviewEntry(null);
    } else {
      setPreviewEntry(entry);
    }
  }

  // A workout in progress ticks its session off by date, so leave the dates be.
  const canMove = !resumable?.isPlanWorkout;
  const missed  = canMove ? missedSessions(activePlan, today) : [];

  function movePreviewed() {
    shiftPlan(previewEntry.date, moveTo);
    setMoveTo(null);
    setPreviewEntry(null);
  }

  function getSessionExercises(entry) {
    const exercises = getTodayExercises(activePlan, entry.dayName);
    const program = sessionProgram(activePlan, history, entry);
    return program ? programExercises(exercises, program) : exercises;
  }

  /** Exercises for display, with 5/3/1 weights worked out. */
  function previewExercises(entry) {
    const program = sessionProgram(activePlan, history, entry);
    return getSessionExercises(entry).map(parseExercise).map(ex => {
      const unit = resolveUnit(ex.name, unitPrefs);
      const planned = applyProgram(ex, program, unit);
      return { ...planned, prescription: describeSets(planned, unit) };
    });
  }

  const planWeekLabel = entry => {
    const program = sessionProgram(activePlan, history, entry);
    return program ? programLabel(program) : `Week ${entry.week}`;
  };

  // Training maxes are for the cycle being trained: the next session's.
  const maxesCycle = is531(activePlan)
    ? cyclePosition((activePlan.schedule.find(e => e.date >= today && !e.done && !e.skipped) ?? activePlan.schedule.at(-1))?.week ?? 1).cycle
    : null;

  return (
    <>
      <div className={styles.screen}>
        {/* Header */}
        <div className={styles.dateRow}>
          <div>
            <div className={styles.greeting}>{getGreeting()}</div>
            <div className={styles.date}>{formatDate(today)}</div>
            {(thisWeek.workouts > 0 || streak > 0) && (
              <div className={styles.streak}>
                {streak > 1 ? `🔥 ${streak}-week streak · ` : ''}{thisWeek.workouts} workout{thisWeek.workouts === 1 ? '' : 's'} this week
              </div>
            )}
          </div>
          <div className={styles.headerActions}>
            <div className={styles.iconRow}>
              <button
                className={styles.themeBtn}
                onClick={() => setTheme(theme === 'dark' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'auto' : 'light') : theme === 'light' ? 'auto' : 'dark')}
                title={`Theme: ${theme}`}
              >
                {theme === 'dark' ? '☀️' : theme === 'light' ? '🌙' : '🌓'}
              </button>
              <button
                className={styles.themeBtn}
                onClick={() => setAccountOpen(true)}
                aria-label="Account"
                title="Account"
              >
                👤
              </button>
            </div>
            <button className={styles.signOutBtn} onClick={logout} title={user?.email}>
              Sign out
            </button>
          </div>
        </div>

        {/* ── No recovery code ────────────────────────────────────────────── */}
        {/* `=== false` rather than falsy: a user object cached before this field
            existed is undefined until the refresh on load fills it in, and
            shouldn't flash a warning at someone who may well have a code. */}
        {user?.hasRecoveryCode === false && (
          <div className={`${styles.card} ${styles.cardAmber}`}>
            <div className={styles.cardTitle}>Set up a recovery code</div>
            <div className={styles.cardMeta}>
              Without one, a forgotten password means losing access to your
              training history for good.
            </div>
            <div className={styles.actions}>
              <button className={styles.btnPrimary} onClick={() => setRecoveryOpen(true)}>
                Create code
              </button>
            </div>
          </div>
        )}

        {/* ── Interrupted session ─────────────────────────────────────────── */}
        {resumable && !overlay && (() => {
          const setsDone = resumable.exercises.reduce(
            (a, ex) => a + (ex.sets || []).filter(s => s.done).length, 0
          );
          const mins = resumable.ageMin;
          return (
            <div className={`${styles.card} ${styles.cardPurple}`}>
              <div className={styles.scheduledLabel}>WORKOUT IN PROGRESS</div>
              <div className={styles.cardTitle}>{resumable.workoutName}</div>
              <div className={styles.cardMeta}>
                {setsDone} set{setsDone === 1 ? '' : 's'} logged · started {mins < 1 ? 'just now' : `${mins} min ago`}
              </div>
              <div className={styles.actions}>
                <button className={styles.btnPrimary} onClick={resumeWorkout}>Resume</button>
                <button className={styles.btnOutline} onClick={discardResumable}>Discard</button>
              </div>
            </div>
          );
        })()}

        {/* ── No plan ─────────────────────────────────────────────────────── */}
        {!activePlan && (
          <div className={`${styles.card} ${styles.cardGrey}`}>
            <div className={styles.cardTitle}>No active plan</div>
            <div className={styles.cardMeta}>
              Choose a plan to get structured workouts each day.
            </div>
            <Link to="/plans" className={styles.noPlanCta}>Browse plans →</Link>
          </div>
        )}

        {/* ── Active plan progress bar ─────────────────────────────────────── */}
        {activePlan && (
          <div className={styles.planHeader}>
            <div className={styles.planHeaderTop}>
              <span className={styles.planName}>{activePlan.planName}</span>
              <span className={styles.planSessions}>{doneCount}/{totalCount} sessions</span>
            </div>
            <div className={styles.planTrack}>
              <div className={styles.planFill} style={{ width: `${progressPct}%` }} />
            </div>
            {is531(activePlan) && activePlan.program && (
              <button className={styles.maxesBtn} onClick={() => setMaxesOpen(true)}>Training maxes →</button>
            )}
          </div>
        )}

        {is531(activePlan) && !activePlan.program && (
          <div className={`${styles.card} ${styles.cardAmber}`}>
            <div className={styles.cardTitle}>Set your one-rep maxes</div>
            <div className={styles.cardMeta}>5/3/1 can now work out every weight for you.</div>
            <div className={styles.actions}>
              <button className={styles.btnPrimary} onClick={() => setMaxesOpen(true)}>Set maxes</button>
            </div>
          </div>
        )}

        {/* ── Missed sessions ─────────────────────────────────────────────── */}
        {missed.length > 0 && (() => {
          const { first, last } = describeMove(activePlan, missed[0].date, today);
          return (
            <div className={`${styles.card} ${styles.cardAmber}`}>
              <div className={styles.cardTitle}>
                {missed.length === 1 ? `You missed ${missed[0].dayName}` : `You missed ${missed.length} sessions`}
              </div>
              <div className={styles.cardMeta}>
                Pick up where you left off: {first.dayName} {first.date === today ? 'today' : `on ${formatDate(first.date)}`}, and
                the plan ends {formatDate(last.date)}. Or skip {missed.length === 1 ? 'it' : 'them'} and keep your dates.
              </div>
              <div className={styles.actions}>
                <button className={styles.btnPrimary} onClick={() => { shiftPlan(missed[0].date, today); setPreviewEntry(null); }}>Move my plan</button>
                <button className={styles.btnOutline} onClick={() => { missed.forEach(e => markScheduleEntry(e.date, 'skipped', true)); setPreviewEntry(null); }}>
                  Skip {missed.length === 1 ? 'it' : 'them'}
                </button>
              </div>
            </div>
          );
        })()}

        {/* ── Today: scheduled & pending ───────────────────────────────────── */}
        {activePlan && todayEntry && !todayEntry.done && !todayEntry.skipped && (() => {
          const exercises = previewExercises(todayEntry);
          const preview = exercises.slice(0, 3);
          const more = exercises.length - 3;
          return (
            <div className={`${styles.card} ${styles.cardPurple}`}>
              <div className={styles.scheduledLabel}>SCHEDULED TODAY</div>
              <div className={styles.cardTitle}>{todayEntry.dayName}</div>
              <div className={styles.cardMeta}>{exercises.length} exercises · {planWeekLabel(todayEntry)}</div>
              <ul className={styles.exerciseList}>
                {preview.map((ex, i) => (
                  <li key={i} className={styles.exerciseItem}>{ex.name}{ex.program ? ` — ${ex.prescription}` : ''}</li>
                ))}
                {more > 0 && <li className={styles.more}>+{more} more</li>}
              </ul>
              <div className={styles.actions}>
                <button
                  className={styles.btnPrimary}
                  onClick={() => startSession(todayEntry)}
                >
                  Start workout
                </button>
                <button className={styles.btnOutline} onClick={handleSkip}>Skip</button>
              </div>
            </div>
          );
        })()}

        {activePlan && todayEntry?.done && (
          <div className={`${styles.card} ${styles.cardGreen}`}>
            <div className={styles.scheduledLabel} style={{ color: 'var(--green-text)' }}>COMPLETED TODAY</div>
            <div className={styles.cardTitle}>{todayEntry.dayName}</div>
            {nextSession && (
              <div className={styles.cardMeta}>Next: <strong>{nextSession.dayName}</strong> on {formatDate(nextSession.date)}</div>
            )}
          </div>
        )}

        {activePlan && todayEntry?.skipped && (
          <div className={`${styles.card} ${styles.cardGrey}`}>
            <div className={styles.scheduledLabel} style={{ color: 'var(--text-secondary)' }}>SKIPPED</div>
            <div className={styles.cardTitle}>{todayEntry.dayName}</div>
            {nextSession && (
              <div className={styles.cardMeta}>Next: <strong>{nextSession.dayName}</strong> on {formatDate(nextSession.date)}</div>
            )}
          </div>
        )}

        {activePlan && todayEntry?.skipped && (
          <button className={styles.undoSkipBtn} onClick={() => markScheduleEntry(today, 'skipped', false)}>
            Undo skip
          </button>
        )}

        {activePlan && !todayEntry && (
          <div className={`${styles.card} ${styles.cardGrey}`}>
            <div className={styles.cardTitle}>Rest day</div>
            {nextSession && (
              <div className={styles.cardMeta}>Next: <strong>{nextSession.dayName}</strong> on {formatDate(nextSession.date)}</div>
            )}
          </div>
        )}

        {/* ── Plan schedule strip ──────────────────────────────────────────── */}
        {activePlan && stripEntries.length > 0 && (
          <div className={styles.scheduleSection}>
            <div className={styles.scheduleSectionTitle}>PLAN SCHEDULE</div>
            <div className={styles.strip} ref={stripRef}>
              {stripEntries.map(entry => {
                const isToday = entry.date === today;
                const isPast = entry.date < today;
                const isSelected = previewEntry?.date === entry.date;
                const { dow, day } = formatShortDate(entry.date);

                let chipClass = styles.stripChip;
                if (isSelected) chipClass += ' ' + styles.stripChipSelected;
                else if (entry.done) chipClass += ' ' + styles.stripChipDone;
                else if (entry.skipped) chipClass += ' ' + styles.stripChipSkipped;
                else if (isToday) chipClass += ' ' + styles.stripChipToday;
                else if (isPast) chipClass += ' ' + styles.stripChipPast;
                else chipClass += ' ' + styles.stripChipFuture;

                return (
                  <button
                    key={entry.date}
                    className={chipClass}
                    data-today={isToday ? 'true' : 'false'}
                    onClick={() => handleStripTap(entry)}
                  >
                    <span className={styles.stripDow}>{dow}</span>
                    <span className={styles.stripDay}>{day}</span>
                    <span className={styles.stripName}>{entry.dayName.split(' ').slice(0, 2).join(' ')}</span>
                    {entry.done && <span className={styles.stripBadge}>✓</span>}
                    {entry.skipped && <span className={styles.stripBadge}>✗</span>}
                    {isToday && !entry.done && !entry.skipped && <span className={styles.stripDot} />}
                  </button>
                );
              })}
            </div>

            {/* Session preview card (shown when a strip item is tapped) */}
            {previewEntry && (() => {
              const exercises = previewExercises(previewEntry);
              const isToday = previewEntry.date === today;
              const isPast = previewEntry.date < today;
              const canStart = !previewEntry.done && !previewEntry.skipped;
              return (
                <div className={styles.previewCard}>
                  <div className={styles.previewTop}>
                    <div>
                      <div className={styles.previewName}>{previewEntry.dayName}</div>
                      <div className={styles.previewMeta}>
                        {formatDate(previewEntry.date)} · {planWeekLabel(previewEntry)} · {exercises.length} exercises
                      </div>
                    </div>
                    <button className={styles.previewClose} onClick={() => setPreviewEntry(null)}>✕</button>
                  </div>
                  {previewEntry.done && <div className={styles.previewStatus + ' ' + styles.previewStatusDone}>Completed</div>}
                  {previewEntry.skipped && <div className={styles.previewStatus + ' ' + styles.previewStatusSkipped}>Skipped</div>}
                  <ul className={styles.previewExList}>
                    {exercises.map((ex, i, all) => (
                      <li key={i} className={styles.previewEx}>
                        <span>
                          {supersetLabel(all, i) && <span className={styles.supersetTag}>{supersetLabel(all, i)}</span>}
                          {ex.name}
                        </span>
                        <span className={styles.previewPrescription}>{ex.prescription}</span>
                      </li>
                    ))}
                  </ul>
                  {canStart && (
                    <button
                      className={styles.previewStartBtn}
                      onClick={() => startSession(previewEntry)}
                    >
                      {isToday ? 'Start workout' : isPast ? 'Do it now' : 'Start early'}
                    </button>
                  )}
                  {canStart && canMove && moveTo === null && (
                    <button className={styles.moveBtn} onClick={() => setMoveTo(previewEntry.date < today ? today : previewEntry.date)}>
                      Move this and later sessions
                    </button>
                  )}
                  {canStart && canMove && moveTo !== null && (() => {
                    const min = earliestMove(activePlan, previewEntry.date, today);
                    const valid = moveTo >= min;
                    const move = valid && describeMove(activePlan, previewEntry.date, moveTo);
                    return (
                      <div className={styles.moveForm}>
                        <label className={styles.moveLabel}>
                          Restart from
                          <input type="date" value={moveTo} min={min} onChange={e => setMoveTo(e.target.value)} />
                        </label>
                        <div className={styles.moveHint}>
                          {move
                            ? `${move.first.dayName} moves to ${formatDate(move.first.date)}. The plan ends ${formatDate(move.last.date)}.`
                            : `Pick ${formatDate(min)} or later.`}
                        </div>
                        <div className={styles.actions}>
                          <button className={styles.btnOutline} onClick={() => setMoveTo(null)}>Cancel</button>
                          <button className={styles.btnPrimary} disabled={!valid} onClick={movePreviewed}>
                            Move {move ? `${move.count} session${move.count === 1 ? '' : 's'}` : 'plan'}
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                  {previewEntry.skipped && (
                    <button className={styles.moveBtn} onClick={() => { markScheduleEntry(previewEntry.date, 'skipped', false); setPreviewEntry(null); }}>
                      Undo skip
                    </button>
                  )}
                  {isPast && !previewEntry.done && !previewEntry.skipped && (
                    <div className={styles.previewMissed}>This session was missed</div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* ── Weekly volume heatmap ────────────────────────────────────────── */}
        <div className={styles.sectionTitle}>THIS WEEK'S VOLUME</div>
        <div className={styles.heatmapGrid}>
          {Object.entries(MUSCLE_TARGETS).map(([muscle, target]) => {
            const sets = weeklyVolume[muscle] || 0;
            const pct = Math.min(1, sets / target);
            const color = sets === 0 ? 'var(--red)' : sets >= target ? 'var(--green)' : 'var(--amber)';
            return (
              <div key={muscle} className={styles.heatmapCell}>
                <div className={styles.heatmapBar}>
                  <div className={styles.heatmapFill} style={{ height: `${pct * 100}%`, background: color }} />
                </div>
                <div className={styles.heatmapSets} style={{ color }}>{sets}</div>
                <div className={styles.heatmapLabel}>{muscle}</div>
              </div>
            );
          })}
        </div>

        {/* ── Quick start ──────────────────────────────────────────────────── */}
        <div className={styles.sectionTitle}>QUICK START</div>
        <div className={styles.quickGrid}>
          {QUICK_STARTS.map(qs => (
            <div key={qs.name} className={styles.quickCard}>
              <div className={styles.quickInfo}>
                <span className={styles.quickName}>{qs.name}</span>
                <span className={styles.quickDesc}>{qs.desc}</span>
              </div>
              <button className={styles.quickStart} onClick={() => startOverlay(qs.name, qs.dayName)}>
                Start
              </button>
            </div>
          ))}
        </div>
      </div>

      {maxesOpen && <TrainingMaxSheet cycle={maxesCycle} onClose={() => setMaxesOpen(false)} />}

      {pendingWorkout && <MachinePrompt onAnswer={handleMachineAnswer} />}

      {accountOpen && (
        <AccountSheet
          email={user?.email ?? ''}
          onRecovery={() => { setAccountOpen(false); setRecoveryOpen(true); }}
          onClose={() => setAccountOpen(false)}
        />
      )}

      {recoveryOpen && (
        <RecoverySheet
          hasCode={user?.hasRecoveryCode === true}
          onClose={() => setRecoveryOpen(false)}
        />
      )}

      {overlay && (
        <WorkoutOverlay
          workoutName={overlay.name}
          dayName={overlay.dayName}
          exercises={overlay.exercises}
          isPlanWorkout={!!overlay.isPlanWorkout}
          scheduleDate={overlay.scheduleDate}
          hasMachines={hasMachines !== false}
          program={overlay.program}
          draft={overlay.draft}
          onComplete={(exerciseStrings, dayName) => {
            if (overlay.isPlanWorkout && activePlan?.isCustom && dayName) {
              updatePlanDayTemplate(dayName, exerciseStrings);
            }
          }}
          onClose={() => setOverlay(null)}
        />
      )}
    </>
  );
}
