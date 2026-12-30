import { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { resolveUnit } from '../../utils';
import { LIFTS, trainingMax } from '../../lib/fiveThreeOne';
import TrainingMaxFields from './TrainingMaxFields';
import { SETUP_HINT, useMaxSetup } from './useMaxSetup';
import styles from './TrainingMaxes.module.css';

const WHY = {
  up:   'Up from last cycle: you made your top sets',
  hold: 'Same as last cycle: top sets not all done',
  down: 'Down 10%: you missed a top set last cycle',
};

function Sheet({ title, hint, fields, disabled, onSave, onClose }) {
  return (
    <div className={styles.overlay} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className={styles.sheet} role="dialog" aria-label={title}>
        <div className={styles.title}>{title}</div>
        <div className={styles.scroll}>
          <div className={styles.hint}>{hint}</div>
          {fields}
        </div>
        <div className={styles.actions}>
          <button className={styles.cancel} onClick={onClose}>Cancel</button>
          <button className={styles.save} disabled={disabled} onClick={onSave}>Save</button>
        </div>
      </div>
    </div>
  );
}

/** For a 5/3/1 plan started before the app asked for maxes. */
function SetUp({ cycle, onClose }) {
  const { setTrainingMaxes } = useApp();
  const setup = useMaxSetup();
  return (
    <Sheet title="Your one-rep maxes" hint={SETUP_HINT} onClose={onClose} disabled={!setup.complete}
      fields={<TrainingMaxFields {...setup} />}
      onSave={() => { setTrainingMaxes(cycle, setup.maxes); onClose(); }} />
  );
}

function Edit({ cycle, onClose }) {
  const { activePlan, history, unitPrefs, setTrainingMaxes } = useApp();
  const [current] = useState(() => Object.fromEntries(LIFTS.map(l => [l.name, trainingMax(activePlan, history, l.name, cycle)])));
  const [initial] = useState(() => {
    const unit = current.Squat?.unit ?? resolveUnit('Squat', unitPrefs);
    return { unit, values: Object.fromEntries(LIFTS.map(l => [l.name, current[l.name] ? String(current[l.name].tm) : ''])) };
  });
  const [{ values, unit }, setForm] = useState(initial);

  function save() {
    // Only what was changed: the rest keep following from how training goes.
    const changed = LIFTS.filter(l => unit !== initial.unit || values[l.name] !== initial.values[l.name]);
    if (changed.length) {
      setTrainingMaxes(cycle, Object.fromEntries(changed.map(l => [l.name, { tm: parseFloat(values[l.name]), unit }])));
    }
    onClose();
  }

  return (
    <Sheet title={`Training maxes · cycle ${cycle + 1}`} onClose={onClose} onSave={save}
      hint="Your weights are percentages of these. They’re about 90% of what you could lift once."
      disabled={!LIFTS.every(l => parseFloat(values[l.name]) > 0)}
      fields={<TrainingMaxFields values={values} unit={unit}
        notes={Object.fromEntries(LIFTS.map(l => [l.name, WHY[current[l.name]?.change]]))}
        onChange={(next, nextUnit) => setForm({ values: next, unit: nextUnit })} />} />
  );
}

export default function TrainingMaxSheet(props) {
  const { activePlan } = useApp();
  const [settingUp] = useState(!activePlan?.program);
  return settingUp ? <SetUp {...props} /> : <Edit {...props} />;
}
