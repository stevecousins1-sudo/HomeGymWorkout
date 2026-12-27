import { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { formatTimer, formatVolume, todayISO } from '../../utils';
import { bodyVolumeLb, bodyWeightLbOn, exerciseVolumeLb, fromLb, recordBroken, setStats } from '../../lib/strength';
import { formatSeconds, isTimedExercise } from '../../lib/holds';
import { supersetLabel } from '../../lib/supersets';
import styles from './WorkoutSummary.module.css';

const RECORD_LABEL = {
  weight: 'Heaviest ever 🏆', strength: 'Strength PR 🏆', reps: 'Most reps ever 🏆', time: 'Longest hold 🏆',
};

/** The best of what was done, in whatever it's measured in: "80 kg", "12 reps", "60s". */
function bestDone(ex, unit) {
  const done = ex.sets.filter(s => s.done);
  const max = field => Math.max(0, ...done.map(s => parseFloat(s[field]) || 0));
  if (isTimedExercise(ex)) return max('reps') > 0 ? formatSeconds(max('reps')) : null;
  if (max('weight') > 0) return `${max('weight')} ${unit}`;
  return max('reps') > 0 ? `${max('reps')} reps` : null;
}

function buildShareText(workoutName, elapsed, exercises, units, totalVolume, prsHit, volumeUnit) {
  const lines = [
    `💪 ${workoutName}`,
    `⏱ ${formatTimer(elapsed)}  |  📦 ${formatVolume(totalVolume, volumeUnit)} volume`,
    '',
  ];
  exercises.forEach(ex => {
    const unit = units[ex.name] || 'lb';
    const doneSets = ex.sets.filter(s => s.done);
    const best = bestDone(ex, unit);
    const dropSets = doneSets.filter(s => s.drops?.length > 0).length;
    lines.push(`• ${ex.name} — ${doneSets.length} set${doneSets.length === 1 ? '' : 's'}${best ? ` @ ${best}` : ''}${dropSets > 0 ? ` (${dropSets} with drops)` : ''}`);
  });
  if (prsHit.length) {
    lines.push('', '🏆 PRs: ' + prsHit.map(p => p.name).join(', '));
  }
  lines.push('', 'Logged with HomeGym Workout');
  return lines.join('\n');
}

export default function WorkoutSummary({
  workoutName, elapsed, exercises, units, prsByExercise, notes, onSave, onDiscard, onBack,
}) {
  const { saveTemplate, globalUnit, bodyWeightLog } = useApp();
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [templateName, setTemplateName]     = useState(workoutName);
  const [templateSaved, setTemplateSaved]   = useState(false);
  const [shareStatus, setShareStatus]       = useState(null); // null | 'copied'

  const doneSetsTotal = exercises.reduce((a, ex) => a + ex.sets.filter(s => s.done).length, 0);

  const bodyLb = bodyWeightLbOn(bodyWeightLog, todayISO());
  const totalVolume = exercises.reduce((acc, ex) => acc + exerciseVolumeLb(ex, units[ex.name] || 'lb'), 0)
    + bodyVolumeLb(exercises, bodyLb);

  // A PR is a new best estimated 1RM, the heaviest weight ever handled, or the
  // most reps or seconds without one — not a bigger weight × reps number, which
  // just rewards switching to lighter, higher-rep sets.
  const prsHit = exercises.flatMap(ex => {
    const unit  = units[ex.name] || 'lb';
    const stats = ex.sets.filter(s => s.done).map(s => setStats(s, ex, unit, bodyLb));
    const broken = stats.map(s => recordBroken(s, prsByExercise[ex.name]));
    const record = ['weight', 'strength', 'time', 'reps'].find(kind => broken.includes(kind));
    if (!record) return [];
    const top = key => Math.max(...stats.map(s => s[key]));
    return [{
      name: ex.name,
      label: RECORD_LABEL[record],
      detail: record === 'time' ? formatSeconds(top('seconds'))
        : record === 'reps' ? `${top('reps')} reps`
        : `est. 1RM ${Math.round(fromLb(top('e1rm'), unit))} ${unit}`,
    }];
  });

  async function handleShare() {
    const text = buildShareText(workoutName, elapsed, exercises, units, totalVolume, prsHit, globalUnit);
    if (navigator.share) {
      try { await navigator.share({ title: workoutName, text }); } catch { /* user cancelled */ }
    } else {
      try { await navigator.clipboard.writeText(text); } catch { return; }
      setShareStatus('copied');
      setTimeout(() => setShareStatus(null), 2500);
    }
  }

  function handleSaveTemplate() {
    if (!templateName.trim()) return;
    saveTemplate({
      name: templateName.trim(),
      exercises: exercises.map(ex => ({
        name: ex.name,
        ...(ex.superset && { superset: ex.superset }),
        prescription: ex.prescription || `${ex.sets.length}×10`,
      })),
    });
    setSavingTemplate(false);
    setTemplateSaved(true);
  }

  return (
    <div className={styles.overlay}>
      <div className={styles.header}>
        <button className={styles.backBtn} onClick={onBack}>← Back to workout</button>
        <div className={styles.completedLabel}>{doneSetsTotal > 0 ? 'Workout Complete' : 'Nothing logged yet'}</div>
        <div className={styles.workoutName}>{workoutName}</div>
        <button className={styles.shareBtn} onClick={handleShare}>
          {shareStatus === 'copied' ? '✓ Copied!' : '↑ Share'}
        </button>
      </div>

      <div className={styles.scrollArea}>
        <div className={styles.statRow}>
          <div className={styles.stat}>
            <div className={styles.statValue}>{formatTimer(elapsed)}</div>
            <div className={styles.statLabel}>Duration</div>
          </div>
          <div className={styles.stat}>
            <div className={styles.statValue}>{formatVolume(totalVolume, globalUnit)}</div>
            <div className={styles.statLabel}>Volume</div>
          </div>
          <div className={styles.stat}>
            <div className={styles.statValue}>{doneSetsTotal}</div>
            <div className={styles.statLabel}>Sets done</div>
          </div>
        </div>

        {prsHit.length > 0 && (
          <div className={styles.prSection}>
            <div className={styles.sectionTitle}>PERSONAL RECORDS</div>
            {prsHit.map((pr, i) => (
              <div key={i} className={styles.prRow}>
                <span className={styles.prName}>
                  {pr.name}
                  {pr.detail && <span className={styles.prDetail}> · {pr.detail}</span>}
                </span>
                <span className={styles.prType}>{pr.label}</span>
              </div>
            ))}
          </div>
        )}

        <div className={styles.sectionTitle}>EXERCISES</div>
        <div className={styles.exList}>
          {exercises.map((ex, i) => {
            const unit     = units[ex.name] || 'lb';
            const doneSets = ex.sets.filter(s => s.done);
            const best     = bestDone(ex, unit);
            const dropSets = doneSets.filter(s => s.drops?.length > 0).length;
            return (
              <div key={i} className={styles.exRow}>
                <div className={styles.exName}>
                  {supersetLabel(exercises, i) && <span className={styles.supersetTag}>{supersetLabel(exercises, i)}</span>}
                  {ex.name}
                </div>
                <div className={styles.exMeta}>
                  {doneSets.length} set{doneSets.length === 1 ? '' : 's'}{best ? ` · ${best} max` : ''}
                  {dropSets > 0 ? ` · ${dropSets} with drops` : ''}
                </div>
              </div>
            );
          })}
        </div>

        {notes?.trim() && (
          <>
            <div className={styles.sectionTitle}>NOTES</div>
            <div className={styles.notesBlock}>{notes}</div>
          </>
        )}

        <div className={styles.templateSection}>
          {templateSaved ? (
            <div className={styles.templateSaved}>Template saved!</div>
          ) : savingTemplate ? (
            <div className={styles.templateForm}>
              <input
                className={styles.templateInput}
                value={templateName}
                onChange={e => setTemplateName(e.target.value)}
                placeholder="Template name"
              />
              <button className={styles.templateConfirm} onClick={handleSaveTemplate}>Save</button>
              <button className={styles.templateCancel} onClick={() => setSavingTemplate(false)}>✕</button>
            </div>
          ) : (
            <button className={styles.saveTemplateBtn} onClick={() => setSavingTemplate(true)}>
              Save as template
            </button>
          )}
        </div>
      </div>

      <div className={styles.actionRow}>
        <button className={styles.discardBtn} onClick={onDiscard}>Discard</button>
        <button className={styles.saveBtn} onClick={onSave} disabled={doneSetsTotal === 0}>
          {doneSetsTotal > 0 ? 'Save & Close' : 'Tick a set to save'}
        </button>
      </div>
    </div>
  );
}
