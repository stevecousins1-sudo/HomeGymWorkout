import { convertWeight } from '../../utils';
import { LIFTS } from '../../lib/fiveThreeOne';
import styles from './TrainingMaxes.module.css';

/**
 * One weight per main lift. `values` is { lift: text }, `notes` a line under each.
 */
export default function TrainingMaxFields({ values, unit, notes, onChange }) {
  function switchUnit(to) {
    if (to === unit) return;
    onChange(Object.fromEntries(LIFTS.map(({ name }) => [name, convertWeight(values[name], unit, to)])), to);
  }

  return (
    <div>
      <div className={styles.unitRow}>
        {['lb', 'kg'].map(u => (
          <button key={u} className={`${styles.unit}${u === unit ? ' ' + styles.unitOn : ''}`}
            aria-pressed={u === unit} onClick={() => switchUnit(u)}>{u}</button>
        ))}
      </div>
      {LIFTS.map(({ name }) => (
        <label key={name} className={styles.row}>
          <span className={styles.lift}>
            {name}
            {notes[name] && <span className={styles.note}>{notes[name]}</span>}
          </span>
          <input
            className={styles.input}
            type="number" inputMode="decimal" min="0"
            aria-label={`${name} max`}
            placeholder={unit}
            value={values[name]}
            onChange={e => onChange({ ...values, [name]: e.target.value }, unit)}
          />
        </label>
      ))}
    </div>
  );
}
