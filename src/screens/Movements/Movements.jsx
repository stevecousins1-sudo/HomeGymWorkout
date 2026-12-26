import { useState, useCallback, useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import { MOVEMENTS, searchMovements } from '../../data/movements';
import MovementForm from '../../components/MovementForm/MovementForm';
import { resolveUnit } from '../../utils';
import styles from './Movements.module.css';

const CATEGORIES = ['All', 'Chest', 'Back', 'Legs', 'Shoulders', 'Arms', 'Core'];

function UnitToggle({ name, unit, onToggle }) {
  return (
    <div className={styles.unitToggle}>
      <button
        className={`${styles.unitBtn}${unit === 'lb' ? ' ' + styles.active : ''}`}
        onClick={() => onToggle(name, 'lb')}
      >
        lb
      </button>
      <button
        className={`${styles.unitBtn}${unit === 'kg' ? ' ' + styles.active : ''}`}
        onClick={() => onToggle(name, 'kg')}
      >
        kg
      </button>
    </div>
  );
}

export default function Movements() {
  const { unitPrefs, globalUnit, setUnitPref, setGlobalUnit, customMovements, addCustomMovement, updateCustomMovement, deleteCustomMovement } = useApp();
  const [filter, setFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  // The unit picked for everything; nothing is highlighted until one has been,
  // because the defaults are a mix (barbell lifts in kg, the rest in lb).
  const chosenUnit = unitPrefs['*'] ?? (globalUnit === 'kg' ? 'kg' : null);

  function closeForm() {
    setAdding(false);
    setEditing(null);
  }

  const handleToggle = useCallback((name, unit) => {
    setUnitPref(name, unit);
  }, [setUnitPref]);

  // Your own movements first — the built-in library is long enough to bury them.
  const allMovements = useMemo(() => [...customMovements, ...MOVEMENTS], [customMovements]);

  const visible = useMemo(() => {
    const list = filter === 'All' ? allMovements : allMovements.filter(m => m.category === filter);
    return searchMovements(list, search);
  }, [allMovements, filter, search]);

  function handleSave(movement, unit) {
    if (editing) updateCustomMovement(editing.name, movement);
    else addCustomMovement(movement);
    setUnitPref(movement.name, unit);
    closeForm();
  }

  return (
    <>
      <div className={styles.screen}>
        <div className={styles.topRow}>
          <div className={styles.heading}>Movements</div>
          <div className={styles.globalToggle}>
            <button
              className={`${styles.globalBtn}${chosenUnit === 'lb' ? ' ' + styles.active : ''}`}
              onClick={() => setGlobalUnit('lb')}
            >
              lb
            </button>
            <button
              className={`${styles.globalBtn}${chosenUnit === 'kg' ? ' ' + styles.active : ''}`}
              onClick={() => setGlobalUnit('kg')}
            >
              kg
            </button>
          </div>
        </div>

        <div className={styles.searchRow}>
          <input
            className={styles.search}
            type="search"
            placeholder="Search movements…"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <button className={styles.addBtn} onClick={() => setAdding(true)}>+ Add</button>
        </div>

        <div className={styles.filters}>
          {CATEGORIES.map(cat => (
            <button
              key={cat}
              className={`${styles.pill}${filter === cat ? ' ' + styles.active : ''}`}
              onClick={() => setFilter(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className={styles.list}>
          {visible.map(m => {
            const unit = resolveUnit(m.name, unitPrefs);
            return (
              <div key={m.name} className={styles.card}>
                <div className={styles.info}>
                  <div className={styles.name}>
                    {m.name}
                    {m.custom && <span className={styles.customBadge}>custom</span>}
                  </div>
                  <div className={styles.meta}>{m.category} · {m.equipment}</div>
                </div>
                <div className={styles.cardRight}>
                  <UnitToggle name={m.name} unit={unit} onToggle={handleToggle} />
                  {m.custom && (
                    <button
                      className={styles.deleteBtn}
                      onClick={() => setEditing({ ...m, unit })}
                      aria-label={`Edit ${m.name}`}
                    >
                      ✎
                    </button>
                  )}
                  {m.custom && (
                    <button
                      className={styles.deleteBtn}
                      onClick={() => { if (window.confirm(`Delete ${m.name}? Workouts you've logged with it are kept.`)) deleteCustomMovement(m.name); }}
                      aria-label={`Delete ${m.name}`}
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {(adding || editing) && (
        <>
          <div className={styles.modalBackdrop} onClick={closeForm} />
          <div className={styles.modalSheet}>
            <div className={styles.modalHeader}>
              <span className={styles.modalTitle}>{editing ? 'Edit movement' : 'Add movement'}</span>
              <button className={styles.modalClose} onClick={closeForm}>✕</button>
            </div>

            <MovementForm
              existing={allMovements}
              editing={editing}
              submitLabel="Save movement"
              onSave={handleSave}
            />
          </div>
        </>
      )}
    </>
  );
}
