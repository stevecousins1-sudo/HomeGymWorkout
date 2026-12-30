import { describe, it, expect } from 'vitest';
import { setCount, splitPrescription, parseExercise } from '../src/lib/prescription';
import { describeMove, earliestMove, missedSessions, movePlan } from '../src/lib/planShift';
import { tidy, split, link, unlink, move, groupOf, supersetLabel, nextInRound } from '../src/lib/supersets';
import { formatExercise } from '../src/lib/prescription';
import { padToMinDuration } from '../src/lib/workoutPadder';
import { warmupSets } from '../src/lib/warmup';
import { weekStart, weekStreak, weeklyTotals, strengthTrends } from '../src/lib/insights';
import { buildMovementMap, needsWeight } from '../src/lib/movementLookup';
import { buildRecords, e1rm, setVolumeLb, progressSeries, analyseTrend, setStats, recordBroken, entryVolumeLb, exerciseVolumeLb, usesBodyWeight, bodyWeightLbOn } from '../src/lib/strength';
import { getProgression, parseRepRange } from '../src/lib/progression';
import { holdSeconds, isHold, holdPrescription, isTimedExercise, formatSeconds } from '../src/lib/holds';
import { applyProgram, convertSetWeight, cyclePosition, describeSets, estimatedMax, programExercises, repsToBeat, sessionProgram, trainingMax } from '../src/lib/fiveThreeOne';
import { buildBackup, describeRestore, mergeSettings, readBackup } from '../src/lib/backup';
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
    const t = weeklyTotals([entry('2026-04-01', 'Squat', [[1, 1]])], '2026-04-06', { weeks: 2 });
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
    expect(progressSeries('A', h).points[0].value).toBe(90);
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

describe('holds', () => {
  it('reads durations', () => expect(['60s', '30-45s', '1min', '12', '8-10', 'max', undefined].map(holdSeconds)).toEqual([60, 30, 60, null, null, null, null]));
  it('knows what is timed', () => {
    for (const [n, p, want] of [['Plank', '3×12', true], ['Side plank', '', true], ['Hollow hold', '3×10', true], ['Balance', '3×30s', true],
      ['Plank shoulder tap', '3×10', false], ['Hang clean', '3×5', false], ['Metcon', 'AMRAP 12min', false]]) expect(isHold(n, p), n).toBe(want);
    expect(isHold('My plank', '3×10', { timed: false })).toBe(false);
    expect(isHold('Farmer carry', '3×10', { timed: true })).toBe(true);
    expect(isTimedExercise({ name: 'Plank', timed: false })).toBe(false);
  });
  it('restates rep targets in seconds, for holds only', () => {
    expect(['3×12', '3×60', '3×45s', '5×max'].map(p => holdPrescription('Plank', p))).toEqual(['3×30s', '3×60s', '3×45s', '5×max']);
    expect(holdPrescription('Crunch', '3×12')).toBe('3×12');
  });
  it('is never handed reps by the padder', () => {
    const out = padToMinDuration(['Crunch — 3×12'], { targetMinutes: 60 });
    expect(out.find(s => s.startsWith('Plank — '))).toMatch(/×30s$/);
  });
  it('formats', () => expect([45, 90, 150].map(formatSeconds)).toEqual(['45s', '90s', '2:30']));
  it('suggests longer holds', () => {
    const go = (secs, prescription) => getProgression({ exName: 'Plank', prescription, unit: 'lb', timed: true, history: [entry('2026-01-05', 'Plank', secs.map(s => ['', s]))] })?.reps;
    expect([go([60, 60], '2×60s'), go([57, 60], '2×60s'), go([30], '3×60s')]).toEqual([65, 60, 35]);
  });
  it('has no volume or 1RM, only a longest time', () => {
    const e = entry('2026-01-05', 'Plank', [[20, 60], [20, 45]]);
    expect(exerciseVolumeLb(e.exercises[0])).toBe(0);
    expect(buildRecords([e]).Plank).toMatchObject({ seconds: 60, e1rm: 0, weight: 0, reps: 0 });
    expect(progressSeries('Plank', [e])).toMatchObject({ metric: 'time', points: [{ value: 60 }] });
  });
});

describe('bodyweight progress', () => {
  const log = [{ date: '2026-01-10', weight: 180, unit: 'lb' }, { date: '2026-02-10', weight: 100, unit: 'kg' }];
  it('knows which exercises lift all of you', () => {
    for (const n of ['Pull-up', 'Chin-up', 'Weighted pull-up', 'Dips', 'Ring dip', 'Muscle-up']) expect(usesBodyWeight(n), n).toBe(true);
    for (const n of ['Push-up', 'Australian pull-up', 'Bench dip', 'Assisted pull-up', 'Hip dips', 'Bench press']) expect(usesBodyWeight(n), n).toBe(false);
  });
  it('uses the body weight of the day', () => {
    expect(['2026-01-01', '2026-01-20', '2026-02-10'].map(d => Math.round(bodyWeightLbOn(log, d)))).toEqual([180, 180, 220]);
    expect(bodyWeightLbOn([], '2026-01-01')).toBe(0);
  });
  it('records reps in a set and a workout', () => {
    const h = [entry('2026-01-02', 'Push-up', [['', 12], ['', 10]]), entry('2026-01-01', 'Push-up', [['', 15]])];
    expect(buildRecords(h)['Push-up']).toMatchObject({ reps: 15, workoutReps: 22, e1rm: 0 });
  });
  it('adds body weight to pull-ups once it is known', () => {
    const h = [entry('2026-01-20', 'Pull-up', [[20, 5]], 'lb')];
    expect(buildRecords(h, [])['Pull-up'].e1rm).toBeCloseTo(e1rm(20, 5));
    expect(buildRecords(h, log)['Pull-up']).toMatchObject({ e1rm: e1rm(200, 5), rawWeight: 20, e1rmBody: true });
    expect(entryVolumeLb({ ...h[0], volume: 100 }, log)).toBe(100 + 180 * 5);
    expect(entryVolumeLb({ ...h[0], volume: 100 }, [])).toBe(100);
  });
  it('trends on reps without a weight, and on load with one', () => {
    const h = [12, 11, 11, 10, 9, 9].map((r, i) => entry(`2026-01-2${9 - i}`, 'Pull-up', [['', r]]));
    expect(analyseTrend('Pull-up', h)).toMatchObject({ metric: 'reps', status: 'progressing', prev: 10, now: 12 });
    expect(analyseTrend('Pull-up', h, { bodyWeightLog: log })).toMatchObject({ metric: 'e1rm', status: 'progressing' });
  });
  it('celebrates the right records', () => {
    const ex = { name: 'Pull-up' };
    const is = (set, best, bw = 0) => recordBroken(setStats(set, ex, 'lb', bw), best);
    expect(is({ weight: '', reps: 12 }, { reps: 11 })).toBe('reps');
    expect(is({ weight: '', reps: 11 }, { reps: 11 })).toBeNull();
    expect(is({ weight: '', reps: 11 }, undefined)).toBeNull();
    expect(is({ weight: 10, reps: 1 }, { reps: 11 }, 180)).toBe('weight');
    // Same set at half a pound heavier is not a strength record.
    expect(is({ weight: 10, reps: 5 }, { weight: 10, e1rm: e1rm(190, 5) }, 180.5)).toBeNull();
    expect(is({ weight: 10, reps: 6 }, { weight: 10, e1rm: e1rm(190, 5) }, 180)).toBe('strength');
  });
  it('keeps suggesting reps past the top of the range', () =>
    expect(getProgression({ exName: 'Push-up', prescription: '3×8-10', unit: 'lb', history: [entry('2026-01-05', 'Push-up', [['', 10]])] }).reps).toBe(11));
});

describe('5/3/1', () => {
  const plan = { planId: '531', program: { run: 7, cycles: { 0: { Squat: { tm: 100, unit: 'kg' }, 'Bench press': { tm: 150, unit: 'lb' } } } } };
  const build = (planWeek, prescription = '5/3/1 set', unit = 'kg', name = 'Squat') =>
    applyProgram({ name, prescription, sets: [], warmupSets: [] }, sessionProgram(plan, [], { dayName: name === 'Squat' ? 'Squat' : 'Bench', week: planWeek }), unit);
  const row = ex => ex.sets.map(s => `${s.weight}x${s.goal}${s.plus ? '+' : ''}`).join(' ');
  /** A logged top set: week 0-2 of a cycle. */
  const log = (cycle, week, reps, { tm = 100, weight, run = 7 } = {}) => {
    const [pct, goal] = [[85, 5], [90, 3], [95, 1]][week];
    return { date: `2026-0${cycle + 1}-0${week + 1}`, exercises: [{ name: 'Squat', unit: 'kg', program: { run, lift: 'Squat', kind: 'main', cycle, week, tm, unit: 'kg' },
      sets: [{ weight: String(weight ?? tm * pct / 100), reps: String(reps), done: true, pct, goal: String(goal), plus: true }] }] };
  };
  const next = history => trainingMax(plan, history, 'Squat', 1);

  it('has the right percentages each week', () => {
    expect([1, 2, 3, 4].map(w => row(build(w)))).toEqual(['65x5 75x5 85x5+', '70x3 80x3 90x3+', '75x5 85x3 95x1+', '40x5 50x5 60x5']);
    expect(row(build(5))).toBe('65x5 75x5 85x5+');
    expect(row(build(2, '5×FSL'))).toBe('70x5 70x5 70x5 70x5 70x5');
    expect(build(1).warmupSets.map(s => `${s.weight}x${s.reps}`)).toEqual(['40x5', '50x5', '60x3']);
    expect(build(4).warmupSets).toEqual([]);
  });
  it('rounds to loadable plates, in either unit, never under the bar', () => {
    expect(row(build(1, '5/3/1 set', 'lb', 'Bench press'))).toBe('100x5 115x5 130x5+');
    expect(row(build(1, '5/3/1 set', 'kg', 'Bench press'))).toBe('45x5 50x5 57.5x5+');
    const light = applyProgram({ name: 'OHP', prescription: '5/3/1 set' }, { lift: 'OHP', cycle: 0, week: 0, tm: 25, unit: 'kg' }, 'kg');
    expect(light.sets.map(s => s.weight)).toEqual(['20', '20', '22.5']);
    expect(light.warmupSets).toHaveLength(1);
    expect(convertSetWeight({ weight: '70', pct: 65, done: false }, 'kg', 'lb')).toBe('155');
  });
  it('leaves other exercises alone, and cuts work on a deload', () => {
    expect(build(1, '5×10', 'kg').sets).toEqual([]);
    expect(programExercises(EXERCISE_MAP.Squat, { week: 3 })).toEqual(['Squat — 5/3/1 set', 'Leg press — 3×10', 'Leg curl — 3×10', 'Abs — 3×10']);
    expect(programExercises(EXERCISE_MAP.Squat, { week: 0 })).toBe(EXERCISE_MAP.Squat);
  });
  it('adds weight after a good cycle, holds an unfinished one, backs off a missed one', () => {
    expect(next([log(0, 0, 8), log(0, 1, 5), log(0, 2, 3)])).toMatchObject({ tm: 105, change: 'up' });
    expect(next([log(0, 2, 1)])).toMatchObject({ tm: 105 });
    expect(next([log(0, 0, 8)])).toMatchObject({ tm: 100, change: 'hold' });
    expect(next([])).toMatchObject({ tm: 100, change: 'hold' });
    expect(next([log(0, 0, 8), log(0, 1, 2), log(0, 2, 1)])).toMatchObject({ tm: 90, change: 'down' });
    expect(next([log(0, 2, 5, { weight: 80 })])).toMatchObject({ tm: 100, change: 'hold' });
    expect(next([log(0, 2, 3, { run: 6 })])).toMatchObject({ tm: 100 });
  });
  it('carries on from cycle to cycle, and from a max typed in later', () => {
    const h = [log(0, 2, 3), log(1, 2, 3, { tm: 105 })];
    expect(trainingMax(plan, h, 'Squat', 2).tm).toBe(110);
    const edited = { ...plan, program: { run: 7, cycles: { ...plan.program.cycles, 1: { Squat: { tm: 95, unit: 'kg' } } } } };
    expect(trainingMax(edited, h, 'Squat', 1)).toMatchObject({ tm: 95, change: 'set' });
    expect(trainingMax(edited, [], 'Squat', 2).tm).toBe(95);
  });
  it('does not move the weights once a cycle has begun', () =>
    expect(next([log(1, 0, 5, { tm: 100 }), log(0, 2, 3)]).tm).toBe(100));
  it('works for a plan set up part-way through', () => {
    const late = { planId: '531', program: { run: 1, cycles: { 2: { Squat: { tm: 100, unit: 'kg' } } } } };
    expect([0, 2, 3].map(c => trainingMax(late, [], 'Squat', c).tm)).toEqual([100, 100, 100]);
    expect(sessionProgram({ planId: '531' }, [], { dayName: 'Squat', week: 1 })).toBeNull();
  });
  it('positions, estimates and describes', () => {
    expect([1, 4, 5, 16].map(cyclePosition)).toEqual([{ cycle: 0, week: 0 }, { cycle: 0, week: 3 }, { cycle: 1, week: 0 }, { cycle: 3, week: 3 }]);
    expect(estimatedMax([entry('2026-01-01', 'Squat', [[100, 1]], 'kg')], 'Squat', 'kg')).toMatchObject({ max: 100, from: '100 kg × 1' });
    expect(estimatedMax([], 'Squat', 'kg')).toBeNull();
    expect(describeSets(build(1), 'kg')).toBe('65×5, 75×5, 85×5+ kg');
    const n = repsToBeat(85, 'lb', e1rm(80, 8));
    expect(e1rm(85, n)).toBeGreaterThan(e1rm(80, 8));
    expect(e1rm(85, n - 1)).toBeLessThanOrEqual(e1rm(80, 8));
  });
  it('starts the rotation at squats whatever the weekday, with whole weeks', () => {
    const def = PLANS.find(p => p.id === '531');
    for (const start of ['2026-03-02', '2026-03-04', '2026-03-08']) {
      const s = generateSchedule(def, start);
      expect(s).toHaveLength(64);
      expect(s.slice(0, 5).map(e => `${e.dayName}${e.week}`)).toEqual(['Squat1', 'Bench1', 'Deadlift1', 'OHP1', 'Squat2']);
      expect(s[0].date >= start).toBe(true);
      expect(new Set(s.map(e => e.date)).size).toBe(64);
    }
  });
});

describe('moving a plan', () => {
  const def = PLANS.find(p => p.id === '531');          // Mon Tue Thu Fri
  const make = (...done) => {
    const schedule = generateSchedule(def, '2026-03-02');
    return { startDate: '2026-03-02', schedule: schedule.map((e, i) => ({ ...e, done: done.includes(i) })) };
  };
  const brief = p => p.schedule.map(e => `${e.dayName}${e.week}`);

  it('finds only what was missed since the last session', () => {
    expect(missedSessions(make(0, 1), '2026-03-10').map(e => e.date)).toEqual(['2026-03-05', '2026-03-06', '2026-03-09']);
    expect(missedSessions(make(0, 2, 3), '2026-03-07')).toEqual([]);
    expect(missedSessions(make(0), '2026-03-03')).toEqual([]);       // today isn't missed yet
    expect(missedSessions(make(2), '2026-03-05')).toEqual([]);       // today's done
    expect(missedSessions(null, '2026-03-05')).toEqual([]);
  });
  it('keeps the order, the training days and every session', () => {
    const plan = make(0, 1), moved = movePlan(plan, '2026-03-05', '2026-03-11');   // a Wednesday
    expect(brief(moved)).toEqual(brief(plan));
    expect(moved.schedule.slice(0, 5).map(e => e.date)).toEqual(['2026-03-02', '2026-03-03', '2026-03-12', '2026-03-13', '2026-03-16']);
    expect(new Set(moved.schedule.map(e => e.date)).size).toBe(64);
    expect(new Set(moved.schedule.map(e => new Date(e.date + 'T00:00:00').getDay()))).toEqual(new Set([1, 2, 4, 5]));
  });
  it('works across a clock change', () => {
    const dates = movePlan(make(), '2026-03-02', '2026-03-27').schedule.slice(0, 4).map(e => e.date);
    expect(dates).toEqual(['2026-03-27', '2026-03-30', '2026-03-31', '2026-04-02']);
  });
  it('never lands on a session that stays put', () => {
    const plan = make(0, 5);                                         // done early: Tue 10th
    const moved = movePlan(plan, '2026-03-03', '2026-03-09');
    expect(moved.schedule.filter(e => e.date === '2026-03-10')).toEqual([plan.schedule[5]]);
    expect(moved.schedule).toHaveLength(64);
    expect(earliestMove(make(), '2026-03-06', '2026-03-03')).toBe('2026-03-06');
    expect(earliestMove(make(), '2026-03-03', '2026-03-03')).toBe('2026-03-03');
  });
  it('describes the move, and is not undone by the date repair', () => {
    const d = describeMove(make(0), '2026-03-03', '2026-03-09');
    expect([d.count, d.first.date, d.first.dayName]).toEqual([63, '2026-03-09', 'Bench']);
    const shifted = { ...make(), schedule: make().schedule.map(e => ({ ...e, date: addDaysISO(e.date, -1) })) };
    expect(repairShiftedSchedule(shifted, def)).not.toBe(shifted);
    const moved = { ...shifted, moved: true };
    expect(repairShiftedSchedule(moved, def)).toBe(moved);
  });
  it('splits a superset without moving anything', () => {
    const four = tidy(['a', 'b', 'c', 'd'].map(name => ({ name, superset: 'A' })));
    const show = l => l.map(e => e.name + (e.superset ?? '-')).join(' ');
    expect(show(split(four, 1))).toBe('aA bA cB dB');
    expect(show(split(four, 0))).toBe('a- bA cA dA');
    expect(show(split(tidy(four.slice(0, 2)), 0))).toBe('a- b-');
  });
});

describe('backups', () => {
  const empty = { active_plan: null, unit_prefs: {}, global_unit: 'lb', rest_prefs: {}, custom_movements: [], templates: [], custom_plans: [], body_weight_log: [], has_machines: null, exercise_notes: {} };
  const full = {
    active_plan: { planId: '531', planName: 'Wendler', schedule: [{ date: '2026-01-05', dayName: 'Squat' }], program: { run: 1, cycles: {} } },
    unit_prefs: { '*': 'kg', Squat: 'lb' }, global_unit: 'kg', rest_prefs: { Squat: 180 },
    custom_movements: [{ name: 'Yoke walk', category: 'Legs', equipment: 'Other', custom: true }],
    templates: [{ id: 5, name: 'T', exercises: [{ name: 'Squat', prescription: '3×5' }] }],
    custom_plans: [{ id: 'c1', name: 'Mine', weeks: 4, schedule: [0], dayNames: ['A'], exerciseTemplates: { A: ['Squat — 3×5'] } }],
    body_weight_log: [{ date: '2026-01-01', weight: 80, unit: 'kg' }], has_machines: false, exercise_notes: { Squat: 'Pins on 4' },
  };
  it('puts everything back into an empty account, once', () => {
    const { workouts, settings } = readBackup(JSON.parse(JSON.stringify(buildBackup([{ id: 'a', date: '2026-01-01', name: 'W', exercises: [] }], full))));
    expect(workouts).toHaveLength(1);
    expect({ ...empty, ...mergeSettings(empty, settings) }).toEqual(full);
    expect(mergeSettings(full, settings)).toEqual({});
  });
  it('never replaces what is already there', () => {
    const mine = { ...empty, active_plan: { planName: 'Now' }, unit_prefs: { '*': 'lb' }, exercise_notes: { Squat: 'Pins on 6' },
      custom_movements: [{ name: 'yoke walk', category: 'Back', equipment: 'Barbell' }], body_weight_log: [{ date: '2026-01-01', weight: 82, unit: 'kg' }, { date: '2026-02-01', weight: 81, unit: 'kg' }] };
    const patch = mergeSettings(mine, { ...full, body_weight_log: [...full.body_weight_log, { date: '2026-01-15', weight: 79, unit: 'kg' }] });
    expect(Object.keys(patch).sort()).toEqual(['body_weight_log', 'custom_plans', 'rest_prefs', 'templates', 'unit_prefs']);
    expect(patch.unit_prefs).toEqual({ '*': 'lb', Squat: 'lb' });
    expect(patch.body_weight_log.map(w => w.weight)).toEqual([82, 79, 81]);
  });
  it('ignores rubbish, and still reads old files', () => {
    const junk = { custom_movements: [null, {}, 'x', { name: 'A' }], templates: {}, custom_plans: [{ id: 1 }], body_weight_log: [{ date: 'x' }], exercise_notes: [1], unit_prefs: { a: 'stone' }, rest_prefs: { a: 'long' }, active_plan: { planName: 'x', schedule: [{}] } };
    expect(mergeSettings(empty, junk)).toEqual({});
    expect(readBackup([{ date: '2026-01-01', name: 'W' }, {}])).toMatchObject({ workouts: [{ name: 'W' }], settings: {} });
    for (const bad of [null, 5, {}, { settings: {} }]) expect(() => readBackup(bad)).toThrow();
  });
  it('says what came back', () => {
    expect(describeRestore(2, ['exercise_notes', 'custom_movements', 'global_unit'])).toBe('Restored 2 workouts, movements and exercise notes');
    expect(describeRestore(1, [])).toBe('Restored 1 workout');
    expect(describeRestore(0, [])).toMatch(/already here/);
  });
});
