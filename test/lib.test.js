import { describe, it, expect } from 'vitest';
import { setCount, splitPrescription, parseExercise } from '../src/lib/prescription';
import { tidy, link, unlink, move, groupOf, supersetLabel, nextInRound } from '../src/lib/supersets';
import { formatExercise } from '../src/lib/prescription';
import { padToMinDuration } from '../src/lib/workoutPadder';
import { warmupSets } from '../src/lib/warmup';
import { weekStart, weekStreak, weeklyTotals, strengthTrends } from '../src/lib/insights';
import { buildMovementMap, needsWeight } from '../src/lib/movementLookup';
import { buildRecords, e1rm, setVolumeLb, e1rmSeries } from '../src/lib/strength';
import { getProgression, parseRepRange } from '../src/lib/progression';
import { calcPlates } from '../src/lib/plates';
import { generateSchedule, addDaysISO, resolveUnit, formatVolume, repairShiftedSchedule } from '../src/utils';
import { EXERCISE_MAP, getExercisesForDay } from '../src/data/exercises';
import { PLANS } from '../src/data/plans';
import { buildCustomPlan, GOALS } from '../src/data/planBuilder';

const sets = (...rows) => rows.map(([weight, reps, done = true, rpe]) => ({ weight: String(weight), reps: String(reps), done, rpe }));
const entry = (date, name, rows, unit = 'kg') => ({ date, sets: rows.length, volume: 100, exercises: [{ name, unit, sets: sets(...rows) }] });

describe('prescriptions', () => {
  it.each([['4×8-10', 4], ['3x12', 3], ['5/3/1 set', 3], ['5×FSL', 5], ['AMRAP 12min', 1], ['10min', 1], ['for time', 1], ['', 3], ['3×', 3]])(
    '%s is %i sets', (p, n) => expect(setCount(p)).toBe(n));
  it('splits sets from target', () => expect(splitPrescription('3×60s')).toEqual({ sets: 3, target: '60s' }));
  it('survives a missing prescription', () => expect(parseExercise('Squat')).toEqual({ name: 'Squat', prescription: '' }));
});

describe('padding short sessions', () => {
  it('never rewrites work that is not sets × reps', () => {
    const out = padToMinDuration(['Metcon — AMRAP 12min', 'Squat — 3×5']);
    expect(out[0]).toBe('Metcon — AMRAP 12min');
    expect(out[1]).toBe('Squat — 5×5');
  });
  it('leaves every built-in day parseable', () => {
    for (const list of Object.values(EXERCISE_MAP)) {
      for (const s of padToMinDuration(list)) {
        expect(s).not.toMatch(/undefined|null|NaN/);
        expect(setCount(parseExercise(s).prescription)).toBeGreaterThan(0);
      }
    }
  });
});

describe('movement lookup', () => {
  const map = buildMovementMap([{ name: 'Squat', category: 'Core', equipment: 'Other' }]);
  it('lets the user override the library', () => expect(map.get('squat').category).toBe('Core'));
  it.each([['pull-up', false], ['core', false], ['dips', false], ['weighted pull-up', true], ['bench press', true], ['rdl', true], ['walking lunge', false], ['step-up', false], ['goblet squat', true]])(
    '%s needs a weight: %s', (n, yes) => expect(needsWeight(map.get(n))).toBe(yes));
  it('asks nothing of unknown movements', () => expect(needsWeight(undefined)).toBe(false));
});

describe('warm-ups', () => {
  it('rises to but not past the working weight', () => {
    for (let n = 1; n <= 6; n++) {
      for (const unit of ['kg', 'lb']) {
        for (const w of [20, 45, 62.5, 140]) {
          const ws = warmupSets(n, w, unit, true).map(s => parseFloat(s.weight));
          expect(ws).toHaveLength(n);
          expect([...ws].sort((a, b) => a - b)).toEqual(ws);
          expect(Math.max(...ws)).toBeLessThanOrEqual(w);
        }
      }
    }
  });
  it('is blank with nothing to work from', () => expect(warmupSets(2, '', 'kg', true)[0].weight).toBe(''));
});

describe('insights', () => {
  it('starts weeks on Monday, including from a Sunday', () => {
    expect(weekStart('2026-03-29')).toBe('2026-03-23');
    expect(weekStart('2026-03-23')).toBe('2026-03-23');
  });
  it('counts a streak across the clocks changing and a week just begun', () => {
    const h = ['2026-03-31', '2026-03-26', '2026-03-17'].map(date => ({ date }));
    expect(weekStreak(h, '2026-04-06')).toBe(3);
    expect(weekStreak(h, '2026-04-13')).toBe(0);
  });
  it('totals the right weeks', () => {
    const t = weeklyTotals([entry('2026-04-01', 'Squat', [[1, 1]])], '2026-04-06', 2);
    expect(t.map(w => [w.week, w.workouts])).toEqual([['2026-03-30', 1], ['2026-04-06', 0]]);
  });
  it('puts lifts that need attention first and drops abandoned ones', () => {
    const run = (name, from, step) => Array.from({ length: 6 }, (_, i) => entry(addDaysISO('2026-04-01', -i * 3 - from), name, [[100 + (5 - i) * step, 5]]));
    const h = [...run('Up', 0, 5), ...run('Flat', 0, 0), ...run('Old', 200, 5)];
    expect(strengthTrends(h, '2026-04-01').map(t => [t.name, t.status])).toEqual([['Flat', 'plateau'], ['Up', 'progressing']]);
  });
});

describe('strength', () => {
  it('counts drops as volume but not as records', () => {
    const s = { weight: '100', reps: '5', done: true, drops: [{ weight: '50', reps: '10' }] };
    expect(setVolumeLb(s, 'lb')).toBe(1000);
    expect(buildRecords([{ exercises: [{ name: 'A', unit: 'lb', sets: [s] }] }]).A.e1rm).toBeCloseTo(e1rm(100, 5));
  });
  it('keeps the unit of each record separately', () => {
    const r = buildRecords([entry('2026-01-02', 'A', [[100, 10]], 'kg'), entry('2026-01-01', 'A', [[230, 1]], 'lb')]).A;
    expect([r.e1rmWeight, r.unit, r.rawWeight, r.rawUnit]).toEqual([100, 'kg', 230, 'lb']);
  });
  it('charts the best of two cards for one exercise', () => {
    const h = [{ date: '2026-01-01', exercises: [{ name: 'A', unit: 'lb', sets: sets([50, 1]) }, { name: 'A', unit: 'lb', sets: sets([90, 1]) }] }];
    expect(e1rmSeries('A', h)[0].e1rm).toBe(90);
  });
});

describe('progression', () => {
  const next = (rows, more = []) => getProgression({ exName: 'A', prescription: '3×8-10', unit: 'kg', isCompound: true, history: [entry('2026-01-05', 'A', rows), ...more] });
  it('adds load at the top of the range', () => expect(next([[100, 10], [100, 10]])).toMatchObject({ weight: 102.5, reps: 8 }));
  it('adds a rep inside it', () => expect(next([[100, 8]])).toMatchObject({ weight: 100, reps: 9 }));
  it('backs off after two misses', () => expect(next([[100, 6]], [entry('2026-01-01', 'A', [[100, 6]])])).toMatchObject({ action: 'deload', weight: 90 }));
  it('looks past a session where it was skipped', () => expect(next([['', '', false]], [entry('2026-01-01', 'A', [[100, 9]])])).toMatchObject({ reps: 10 }));
  it('ignores timed work', () => expect(parseRepRange('3×60s')).toBeNull());
});

describe('dates and units', () => {
  it('schedules on local calendar days across a clock change', () => {
    const s = generateSchedule({ weeks: 2, schedule: [0, 6], dayNames: ['A', 'B'] }, '2026-03-23');
    expect(s.map(e => e.date)).toEqual(['2026-03-23', '2026-03-29', '2026-03-30', '2026-04-05']);
  });
  it('repairs a shifted plan and leaves a good one alone', () => {
    const def = PLANS[0];
    const good = { startDate: '2026-06-01', schedule: generateSchedule(def, '2026-06-01') };
    expect(repairShiftedSchedule(good, def)).toBe(good);
    const bad = { ...good, schedule: good.schedule.map(e => ({ ...e, date: addDaysISO(e.date, -1) })) };
    expect(repairShiftedSchedule(bad, def).schedule).toEqual(good.schedule);
  });
  it('prefers a movement’s own unit, then the unit for all, then the default', () => {
    expect(resolveUnit('Squat', { Squat: 'lb', '*': 'kg' })).toBe('lb');
    expect(resolveUnit('DB row', { '*': 'kg' })).toBe('kg');
    expect(resolveUnit('Squat', {})).toBe('kg');
  });
  it('shows volume in either unit', () => {
    expect(formatVolume(2204.6, 'kg')).toBe('1,000 kg');
    expect(formatVolume(0)).toBe('—');
  });
  it('loads plates per side', () => expect(calcPlates(100, 'kg')).toEqual([{ plate: 20, count: 2 }]));
});

describe('plans', () => {
  it('has exercises for every day of every built-in plan', () => {
    for (const p of PLANS) for (const d of p.dayNames) expect(EXERCISE_MAP[d], `${p.id}: ${d}`).toBe(getExercisesForDay(d));
  });
  it('builds a full plan for every combination', () => {
    for (const { id: goal } of GOALS) {
      for (const daysPerWeek of [2, 3, 4, 5, 6]) {
        for (const hasMachines of [true, false]) {
          const p = buildCustomPlan({ goal, focus: ['Back'], daysPerWeek, weeks: 4, name: 'x', hasMachines });
          expect(p.schedule).toHaveLength(daysPerWeek);
          for (const d of p.dayNames) {
            const list = p.exerciseTemplates[d];
            expect(list.length).toBeGreaterThan(0);
            expect(new Set(list.map(s => parseExercise(s).name)).size).toBe(list.length);
          }
        }
      }
    }
  });
});

describe('supersets', () => {
  const mk = str => str.split(' ').map(t => ({ name: t[0], ...(t[1] && { superset: t[1] }), sets: [{ done: false }, { done: false }] }));
  const show = l => l.map(e => e.name + (e.superset ?? '')).join(' ');
  it('drops groups of one and relabels in order', () => expect(show(tidy(mk('aB b cC dC eC fD gD')))).toBe('a b cA dA eA fB gB'));
  it('links forwards and backwards, moving members together', () => {
    let r = link(mk('a b c d'), 0, 2);
    expect([show(r.exercises), r.anchor]).toEqual(['aA cA b d', 0]);
    r = link(mk('a b c d'), 2, 0);
    expect([show(r.exercises), r.anchor]).toEqual(['b cA aA d', 1]);
  });
  it('can take a member from another superset, dissolving it', () => expect(show(link(mk('aA bA cB dB'), 0, 3).exercises)).toBe('aA bA dA c'));
  it('grows to three and unlinks again', () => {
    const three = link(link(mk('a b c'), 0, 1).exercises, 0, 2).exercises;
    expect(show(three)).toBe('aA bA cA');
    const r = unlink(three, 1, 0);
    expect([show(r.exercises), r.anchor]).toEqual(['bA cA a', 0]);
    expect(show(unlink(mk('aA bA'), 0, 1).exercises)).toBe('a b');
  });
  it('joins when dropped inside, leaves when dragged away', () => {
    expect(show(move(mk('aA bA c'), 2, 1))).toBe('aA cA bA');
    expect(show(move(mk('aA bA c'), 0, 2))).toBe('b c a');
  });
  it('labels members', () => expect([0, 1, 2].map(i => supersetLabel(mk('a bA cA'), i))).toEqual([null, 'A1', 'A2']));
  it('rests only once the round is complete, whatever the order', () => {
    const l = mk('aA bA c');
    expect(nextInRound(l, 0, 0)).toBe(1);
    expect(nextInRound(l, 1, 0)).toBe(0);
    l[0].sets[0].done = true;
    expect(nextInRound(l, 1, 0)).toBeNull();
    expect(nextInRound(l, 2, 0)).toBeNull();
    l[1].sets.pop();
    expect(nextInRound(l, 0, 1)).toBeNull();
    expect(groupOf(l, 1)).toEqual([0, 1]);
  });
  it('survives the string form, padding included', () => {
    const s = formatExercise('Squat', '3×5', 'A');
    expect(parseExercise(s)).toEqual({ name: 'Squat', prescription: '3×5', superset: 'A' });
    expect(parseExercise(formatExercise('Squat', '', 'A'))).toEqual({ name: 'Squat', prescription: '', superset: 'A' });
    expect(parseExercise(padToMinDuration([s])[0])).toMatchObject({ prescription: '5×5', superset: 'A' });
  });
});
