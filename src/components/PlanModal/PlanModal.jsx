import { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { generateSchedule, todayISO } from '../../utils';
import TrainingMaxFields from '../TrainingMaxes/TrainingMaxFields';
import { SETUP_HINT, useMaxSetup } from '../TrainingMaxes/useMaxSetup';
import styles from './PlanModal.module.css';

export default function PlanModal({ plan, onClose }) {
  const { setActivePlan, setTrainingMaxes } = useApp();
  const needsMaxes = plan.id === '531';
  const setup = useMaxSetup();
  const [startDate, setStartDate] = useState(todayISO());

  function handleGenerate() {
    const schedule = generateSchedule(plan, startDate);
    setActivePlan({
      planId: plan.id,
      planName: plan.name,
      startDate,
      schedule,
      ...(plan.isCustom ? { isCustom: true, exerciseTemplates: plan.exerciseTemplates } : {}),
    });
    if (needsMaxes) setTrainingMaxes(0, setup.maxes);
    onClose();
  }

  return (
    <div className={styles.overlay} onClick={e => e.target === e.currentTarget && onClose()}>
      <div className={styles.sheet}>
        <div className={styles.handle} />
        <div className={styles.title}>{plan.name}</div>
        <div className={styles.sub}>{plan.weeks} weeks · {plan.daysPerWeek} days/week</div>

        <div className={styles.fields}>
        {needsMaxes && (
          <div className={styles.field}>
            <label>Your one-rep maxes</label>
            <div className={styles.hint}>{SETUP_HINT}</div>
            <TrainingMaxFields {...setup} />
          </div>
        )}
        <div className={styles.field}>
          <label>Start date</label>
          <input
            type="date"
            value={startDate}
            min={todayISO()}
            onChange={e => setStartDate(e.target.value)}
          />
        </div>
        </div>

        <div className={styles.actions}>
          <button className={styles.cancel} onClick={onClose}>Cancel</button>
          <button className={styles.generate} disabled={!startDate || (needsMaxes && !setup.complete)} onClick={handleGenerate}>Generate schedule</button>
        </div>
      </div>
    </div>
  );
}
