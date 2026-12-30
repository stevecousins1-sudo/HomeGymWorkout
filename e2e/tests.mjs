import { assert, account, signIn, day, session, ex, template, poll } from './helpers.mjs';

const card = (page, name) => page.locator('[class*="exerciseCard"]').filter({ has: page.locator('[class*="exerciseName"]', { hasText: new RegExp(`^${name}$`) }) });
const weights = c => c.locator('[class*="setRow"] input[class*="weightInput"]');
const reps = c => c.locator('[class*="setRow"] input[class*="repsInput"]');
const ticks = c => c.locator('button[class*="completeBtn"]');
const names = page => page.locator('[class*="exerciseName"]').allTextContents();

async function startTemplate(page, WEB, acc) {
  await signIn(page, WEB, acc, '/workout');
  await page.getByText(/My Templates/).click();
  await page.locator('[class*="templateStartBtn"]').first().click();
  await page.getByText('Finish', { exact: true }).waitFor();
}
async function save(page) {
  await page.getByText('Finish', { exact: true }).click();
  await page.getByText('Save & Close').click();
}
const synced = (acc, n = 1) => poll(async () => { const h = await acc.api('/api/history'); assert.equal(h.length, n, 'workouts on server'); return h; }, 20000);   // the password-guessing test keeps the API busy
const planToday = (dayName, extra = [], more = {}) => ({
  planId: 'x', planName: 'My plan', startDate: day(-7),
  schedule: [{ date: day(0), dayName, week: 1, skipped: false, done: false }, ...extra], ...more,
});

export default {
  // ── Data safety ───────────────────────────────────────────────────────────
  'settings that fail to load are never overwritten': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { custom_movements: [{ name: 'Yoke walk', category: 'Legs', equipment: 'Other', custom: true }] } });
    await page.route('**/api/settings', r => r.request().method() === 'GET' ? r.abort() : r.continue());
    await signIn(page, WEB, acc, '/movements').catch(() => {});
    const add = page.getByText('+ Add', { exact: true });
    if (await add.isVisible().catch(() => false)) {
      await add.click();
      await page.getByPlaceholder('e.g. Landmine squat').fill('Sled push');
      await page.getByText('Save movement').click();
      await page.waitForTimeout(1500);
    }
    const s = await acc.api('/api/settings');
    assert.ok(s.custom_movements.some(m => m.name === 'Yoke walk'), 'existing custom movement was wiped');
  },

  'a queued settings change survives a reload and a second edit': async ({ page, API, WEB }) => {
    const acc = await account(API);
    let block = true;
    await page.route('**/api/settings', r => r.request().method() === 'PATCH' && block ? r.abort() : r.continue());
    await signIn(page, WEB, acc, '/movements');
    const add = async n => {
      await page.getByText('+ Add', { exact: true }).click();
      await page.getByPlaceholder('e.g. Landmine squat').fill(n);
      await page.getByText('Save movement').click();
    };
    await add('Alpha lift');
    await page.waitForTimeout(300);
    await page.reload();
    await page.getByText('+ Add', { exact: true }).waitFor();
    await add('Beta lift');
    block = false;
    await poll(async () => {
      const got = (await acc.api('/api/settings')).custom_movements.map(m => m.name).sort();
      assert.deepEqual(got, ['Alpha lift', 'Beta lift']);
    }, 12000);
  },

  'a workout whose response is lost is not saved twice': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press']) } });
    let dropped = false;
    await page.route('**/api/history', async r => {
      if (r.request().method() === 'POST' && !dropped) { dropped = true; await r.fetch(); return r.abort(); }
      return r.continue();
    });
    await startTemplate(page, WEB, acc);
    await weights(card(page, 'Bench press')).first().fill('80');
    await reps(card(page, 'Bench press')).first().fill('8');
    await ticks(card(page, 'Bench press')).first().click();
    await save(page);
    await poll(async () => assert.ok(await page.evaluate(() => JSON.parse(localStorage.hgw_outbox || '[]').length === 0)), 12000);
    assert.equal((await acc.api('/api/history')).length, 1);
  },

  'a workout deleted offline stays deleted after a reload': async ({ page, API, WEB }) => {
    const acc = await account(API, { history: [session('Old day', day(-1), [ex('Squat', 'kg', [[100, 5]])])] });
    await page.route('**/api/history/*', r => r.request().method() === 'DELETE' ? r.abort() : r.continue());
    await signIn(page, WEB, acc, '/history');
    page.on('dialog', d => d.accept());
    await page.getByText('Old day').click();
    await page.getByText('Delete', { exact: true }).click();
    await page.reload();
    await page.getByText('Workouts', { exact: true }).waitFor();
    await page.waitForTimeout(800);
    assert.equal(await page.getByText('Old day').count(), 0);
  },

  'the app opens with your data when the server is unreachable': async ({ page, API, WEB }) => {
    const acc = await account(API, { history: [session('Leg day', day(-1), [ex('Squat', 'kg', [[100, 5]])])] });
    await signIn(page, WEB, acc, '/history');
    await page.getByText('Leg day').waitFor();
    await page.waitForTimeout(500);
    await page.route('**/api/**', r => r.abort());
    await page.reload();
    await page.getByText('Leg day').waitFor();
  },

  'signing out during a slow token refresh stays signed out': async ({ page, API, WEB }) => {
    const acc = await account(API);
    await page.route('**/api/auth/refresh', async r => { await new Promise(s => setTimeout(s, 1500)); await r.continue().catch(() => {}); });
    await signIn(page, WEB, acc);
    await page.getByText('Sign out').click();
    await page.waitForTimeout(2500);
    assert.equal(await page.evaluate(() => localStorage.hgw_token ?? null), null);
  },

  'importing a malformed backup does not crash': async ({ page, API, WEB }) => {
    const acc = await account(API, { history: [session('Leg day', day(-1), [ex('Squat', 'kg', [[100, 5]])])] });
    await signIn(page, WEB, acc, '/history');
    const file = [{ name: 'No date' }, { date: day(-3), name: 'Good one', exercises: [{ name: 'Squat' }] }];
    await page.locator('input[type=file]').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await page.getByText('Good one').click();
    await page.getByText('MOVEMENTS', { exact: true }).waitFor();
  },

  'importing keeps two same-named workouts from one day': async ({ page, API, WEB }) => {
    const acc = await account(API);
    await signIn(page, WEB, acc, '/history');
    const e = (id, w) => ({ id, date: day(-3), name: 'Double', duration: 100, volume: w, sets: 1, exercises: [ex('Squat', 'kg', [[w, 5]])] });
    const up = () => page.locator('input[type=file]').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([e('a', 50), e('b', 60)])) });
    await up();
    await synced(acc, 2);
    await up();
    await page.getByText(/already here/).waitFor();
    assert.equal((await acc.api('/api/history')).length, 2);
  },

  // ── Workout screen ────────────────────────────────────────────────────────
  'tapping a handle by touch lifts the exercise and it stays lifted': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press'], ['Squat'], ['Deadlift']) } });
    await startTemplate(page, WEB, acc);
    await page.getByLabel('Move Bench press').tap();
    await page.waitForTimeout(400);
    await page.getByText('Move here').last().tap();
    assert.deepEqual(await names(page), ['Squat', 'Deadlift', 'Bench press']);
  },

  'removing a set does not leave the next one swiped open': async ({ page, API, WEB, context }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press']) } });
    await startTemplate(page, WEB, acc);
    const row = card(page, 'Bench press').locator('[class*="setRow"]').nth(1);
    const b = await row.boundingBox();
    const cdp = await context.newCDPSession(page);
    const t = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: b.y + 8 }] });
    await t('touchStart', b.x + 60); for (const d of [20, 40, 55]) await t('touchMove', b.x + 60 - d);
    await t('touchMove', b.x - 30 < 1 ? 1 : b.x - 30); await t('touchEnd');
    // Narrow start point may not reach the lock distance; drive the rest from the right.
    await t('touchStart', b.x + 250); for (const d of [30, 60, 90]) await t('touchMove', b.x + 250 - d); await t('touchEnd');
    await page.waitForTimeout(300);
    await card(page, 'Bench press').getByText('Remove').nth(1).click();
    await page.waitForTimeout(400);
    assert.equal(await weights(card(page, 'Bench press')).count(), 2);
    const after = await card(page, 'Bench press').locator('[class*="setRow"]').nth(1).boundingBox();
    assert.ok(Math.abs(after.x - b.x) < 2, `next row is shifted by ${after.x - b.x}px`);
  },

  'switching units converts warm-ups and every copy of the exercise': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Squat', '1×5'], ['Squat', '1×10']), unit_prefs: { Squat: 'kg' } } });
    await startTemplate(page, WEB, acc);
    const cards = card(page, 'Squat');
    await weights(cards.nth(0)).first().fill('100');
    await weights(cards.nth(1)).first().fill('60');
    await cards.nth(0).getByText('Warmup', { exact: true }).click();
    await cards.nth(0).locator('[class*="warmupAddBtn"]').click();
    await weights(cards.nth(0)).first().fill('40');
    await cards.nth(0).getByText('lb', { exact: true }).first().click();
    assert.equal(await weights(cards.nth(0)).first().inputValue(), '88.2');
    assert.equal(await weights(cards.nth(1)).first().inputValue(), '132.3');
  },

  'exercises done without weight can be ticked': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Pull-up'], ['Core'], ['Dips'], ['Walking lunge']) } });
    await startTemplate(page, WEB, acc);
    for (const n of ['Pull-up', 'Core', 'Dips', 'Walking lunge']) {
      await reps(card(page, n)).first().fill('10');
      await ticks(card(page, n)).first().click();
      assert.equal(await card(page, n).locator('[class*="rpeBar"]').count(), 1, `${n} was not ticked`);
    }
  },

  'an exercise outside the library can be swapped': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Metcon']) } });
    await startTemplate(page, WEB, acc);
    await page.getByText('Swap ↕').click();
    assert.equal(await page.getByText(/null/).count(), 0);
    assert.ok(await page.locator('[class*="swapOption"]').count() > 0);
  },

  'finishing by accident can be undone': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press']) } });
    await startTemplate(page, WEB, acc);
    await weights(card(page, 'Bench press')).first().fill('80');
    await page.getByText('Finish', { exact: true }).click();
    await page.getByText(/Back to workout/).click();
    assert.equal(await weights(card(page, 'Bench press')).first().inputValue(), '80');
  },

  'a workout with nothing ticked is not saved': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press']) } });
    await startTemplate(page, WEB, acc);
    await page.getByText('Finish', { exact: true }).click();
    const s = page.getByText('Save & Close');
    if (await s.isEnabled().catch(() => false)) await s.click();
    await page.waitForTimeout(800);
    assert.equal((await acc.api('/api/history')).length, 0);
  },

  'a redo keeps the rep target, so it still suggests progress': async ({ page, API, WEB }) => {
    const acc = await account(API, { history: [session('Leg day', day(-1), [ex('Squat', 'kg', [[100, 10], [100, 10]])])] });
    await signIn(page, WEB, acc, '/history');
    await page.getByText('↺ Redo').click();
    await page.getByText('102.5 kg × 8').waitFor();
  },

  'a skipped exercise does not hide what you last lifted': async ({ page, API, WEB }) => {
    const acc = await account(API, {
      settings: { templates: template(['Squat']), unit_prefs: { Squat: 'kg' } },
      history: [session('A', day(-5), [ex('Squat', 'kg', [[100, 9]])]), session('B', day(-1), [ex('Squat', 'kg', [['', '', false]])])],
    });
    await startTemplate(page, WEB, acc);
    await page.getByText('100 kg × 10').waitFor();
  },

  // ── Plans ─────────────────────────────────────────────────────────────────
  "an unrelated workout does not tick off today's plan session": async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { active_plan: planToday('Legs B'), templates: template(['Bench press', '1×5']) } });
    await startTemplate(page, WEB, acc);
    await weights(card(page, 'Bench press')).first().fill('80');
    await reps(card(page, 'Bench press')).first().fill('5');
    await ticks(card(page, 'Bench press')).first().click();
    await save(page);
    await synced(acc);
    await page.waitForTimeout(500);
    assert.equal((await acc.api('/api/settings')).active_plan.schedule[0].done, false);
  },

  'starting a later session early ticks off that session': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { active_plan: planToday('Legs B', [{ date: day(2), dayName: 'Push A', week: 1, skipped: false, done: false }]) } });
    await signIn(page, WEB, acc);
    await page.locator('[class*="stripChip"]').nth(1).click();
    await page.getByText('Start early').click();
    const c = page.locator('[class*="exerciseCard"]').first();
    await weights(c).first().fill('80'); await reps(c).first().fill('8'); await ticks(c).first().click();
    await save(page);
    await poll(async () => assert.deepEqual((await acc.api('/api/settings')).active_plan.schedule.map(e => e.done), [false, true]));
  },

  'a quick start does not rewrite a custom plan day of the same name': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { active_plan: planToday('Push A', [], { isCustom: true, exerciseTemplates: { 'Push A': ['OHP — 3×5'] } }) } });
    await signIn(page, WEB, acc);
    await page.locator('[class*="quickStart"]').first().click();
    const c = page.locator('[class*="exerciseCard"]').first();
    await weights(c).first().fill('80'); await reps(c).first().fill('8'); await ticks(c).first().click();
    await save(page);
    await synced(acc);
    await page.waitForTimeout(500);
    assert.deepEqual((await acc.api('/api/settings')).active_plan.exerciseTemplates['Push A'], ['OHP — 3×5']);
  },

  'a plan cannot be started without a date': async ({ page, API, WEB }) => {
    const acc = await account(API);
    await signIn(page, WEB, acc, '/plans');
    await page.locator('[class*="planCard"]').first().click();
    await page.getByText('Start this plan').click();
    await page.locator('input[type=date]').fill('');
    const go = page.getByText('Generate schedule');
    if (await go.isEnabled()) await go.click();
    await page.waitForTimeout(600);
    const plan = (await acc.api('/api/settings')).active_plan;
    assert.ok(!plan || /^\d{4}-/.test(plan.schedule[0].date), 'saved a schedule with no real dates');
  },

  // ── History ───────────────────────────────────────────────────────────────
  'records show each lift in the unit it was done in': async ({ page, API, WEB }) => {
    const acc = await account(API, { history: [
      session('A', day(-5), [ex('Squat', 'lb', [[230, 1]])]), session('B', day(-1), [ex('Squat', 'kg', [[100, 10]])]),
    ] });
    await signIn(page, WEB, acc, '/history');
    await page.getByText('Records', { exact: true }).click();
    await page.getByText(/from 100 kg × 10/).waitFor();
    await page.getByText(/230 lb heaviest/).waitFor();
  },

  'body weight in mixed units is charted on one scale': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { global_unit: 'kg', body_weight_log: [{ date: day(-2), weight: 176.4, unit: 'lb' }, { date: day(-1), weight: 80, unit: 'kg' }, { date: day(0), weight: 81, unit: 'kg' }] } });
    await signIn(page, WEB, acc, '/history');
    await page.getByText('Weight', { exact: true }).click();
    const labels = (await page.locator('svg text').allTextContents()).map(parseFloat).filter(n => n > 40);
    assert.ok(labels.length && Math.max(...labels) < 90, `axis runs to ${Math.max(...labels)}`);
  },

  'an open workout updates once it finishes syncing': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press', '1×5']) } });
    let hold = true;
    await page.route('**/api/history', async r => { if (r.request().method() === 'POST') while (hold) await new Promise(s => setTimeout(s, 50)); await r.continue(); });
    await startTemplate(page, WEB, acc);
    await weights(card(page, 'Bench press')).first().fill('80');
    await reps(card(page, 'Bench press')).first().fill('5');
    await ticks(card(page, 'Bench press')).first().click();
    await save(page);
    await page.locator('[class*="cardName"]').first().click();
    await page.getByText(/Still syncing/).waitFor();
    hold = false;
    await page.getByText('✎ Edit sets').waitFor();
  },

  'shared text states the volume unit once': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press', '1×5']), unit_prefs: { 'Bench press': 'kg' } } });
    await page.addInitScript(() => { Object.defineProperty(navigator, 'share', { value: d => { window.__shared = d.text; return Promise.resolve(); } }); });
    await startTemplate(page, WEB, acc);
    await weights(card(page, 'Bench press')).first().fill('81');
    await reps(card(page, 'Bench press')).first().fill('5');
    await ticks(card(page, 'Bench press')).first().click();
    await page.getByText('Finish', { exact: true }).click();
    await page.getByText('↑ Share').click();
    const text = await page.evaluate(() => window.__shared);
    assert.ok(!/lb lb/.test(text) && !/\d\.\d+ lb/.test(text.split('\n')[1]), text.split('\n')[1]);
  },

  // ── Features ──────────────────────────────────────────────────────────────
  'an account can be created, signed out of and signed back in to': async ({ page, WEB }) => {
    const email = `ui${Date.now()}@example.com`;
    await page.goto(WEB);
    await page.locator('[class*="tab"]', { hasText: /create|register|sign up/i }).first().click();
    await page.locator('input[type=email]').fill(email);
    for (const p of await page.locator('input[type=password]').all()) await p.fill('password1');
    await page.locator('button[type=submit]').click();
    await page.getByText(/I've saved it/).click();
    await page.getByText('No active plan').waitFor();
    await page.getByText('Sign out').click();
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').first().fill('password1');
    await page.locator('button[type=submit]').click();
    await page.getByText('No active plan').waitFor();
  },

  'ticking a blank set logs the same as last time': async ({ page, API, WEB }) => {
    const acc = await account(API, {
      settings: { templates: template(['Squat', '2×8-10']), unit_prefs: { Squat: 'kg' } },
      history: [session('A', day(-5), [ex('Squat', 'kg', [[100, 9]])])],
    });
    await startTemplate(page, WEB, acc);
    const c = card(page, 'Squat');
    await ticks(c).nth(0).tap();
    await ticks(c).nth(1).tap();
    await save(page);
    const [latest] = await synced(acc, 2);
    assert.deepEqual(latest.exercises[0].sets.map(s => [s.weight, s.reps, s.done]), [['100', '9', true], ['100', '9', true]]);
  },

  'a first-time weighted set still needs its numbers': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press']) } });
    await startTemplate(page, WEB, acc);
    await ticks(card(page, 'Bench press')).first().click();
    assert.equal(await page.locator('[class*="rpeBar"]').count(), 0);
  },

  'warm-ups ramp up to the working weight': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Squat', '1×5']), unit_prefs: { Squat: 'kg' } } });
    await startTemplate(page, WEB, acc);
    const c = card(page, 'Squat');
    await weights(c).first().fill('100');
    await c.getByText('Warmup', { exact: true }).click();
    await c.locator('[class*="warmupAddBtn"]').click();
    assert.deepEqual([await weights(c).nth(0).inputValue(), await weights(c).nth(1).inputValue()], ['50', '75']);
  },

  'drop sets are saved and count towards volume': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press', '1×8']), unit_prefs: { 'Bench press': 'lb' } } });
    await startTemplate(page, WEB, acc);
    const c = card(page, 'Bench press');
    await weights(c).first().fill('100'); await reps(c).first().fill('8');
    await c.getByText('↓ Add drop').click();
    await c.getByLabel('Drop 1 weight').fill('60'); await c.getByLabel('Drop 1 reps').fill('10');
    await ticks(c).first().click();
    await save(page);
    const [h] = await synced(acc);
    assert.equal(Number(h.volume), 1400);
    assert.deepEqual(h.exercises[0].sets[0].drops, [{ weight: '60', reps: '10' }]);
  },

  'rest can be extended, and a new set restarts it': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Core', '3×12']) } });
    await startTemplate(page, WEB, acc);
    const left = async () => { const [m, s] = (await page.locator('[class*="countdown"]').textContent()).split(':').map(Number); return m * 60 + s; };
    await ticks(card(page, 'Core')).first().click();
    await page.getByLabel('Rest 15 seconds longer').click();
    await poll(async () => assert.ok(await left() > 95));
    await ticks(card(page, 'Core')).nth(1).click();
    await poll(async () => assert.ok(await left() <= 90));
  },

  'an interrupted workout can be resumed and still ticks its own plan day': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { active_plan: planToday('Legs B', [{ date: day(2), dayName: 'Push A', week: 1, skipped: false, done: false }]) } });
    await signIn(page, WEB, acc);
    await page.locator('[class*="stripChip"]').nth(1).click();
    await page.getByText('Start early').click();
    const c = page.locator('[class*="exerciseCard"]').first();
    await weights(c).first().fill('80'); await reps(c).first().fill('8'); await ticks(c).first().click();
    await page.waitForTimeout(600);
    await page.reload();
    await page.getByText('Resume', { exact: true }).click();
    assert.equal(await weights(page.locator('[class*="exerciseCard"]').first()).first().inputValue(), '80');
    await save(page);
    await poll(async () => assert.deepEqual((await acc.api('/api/settings')).active_plan.schedule.map(e => e.done), [false, true]));
  },

  'a skipped session can be un-skipped': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { active_plan: planToday('Legs B') } });
    await signIn(page, WEB, acc);
    await page.getByText('Skip', { exact: true }).click();
    await page.getByText('Undo skip').click();
    await page.getByText('SCHEDULED TODAY').waitFor();
  },

  'a custom movement can be edited and reaches the workout builder': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { custom_movements: [{ name: 'Yoke walk', category: 'Legs', equipment: 'Other', custom: true }] } });
    await signIn(page, WEB, acc, '/movements');
    await page.getByLabel('Edit Yoke walk').click();
    await page.locator('[class*="optionPill"]', { hasText: /^Back$/ }).click();
    await page.getByText('Save movement').click();
    await poll(async () => assert.equal((await acc.api('/api/settings')).custom_movements[0].category, 'Back'));
    await page.locator('nav').getByText('Workout', { exact: true }).click();
    await page.getByText('Build custom workout').click();
    await page.locator('[class*="catCard"]').nth(1).click();
    await page.locator('[class*="exRow"]', { hasText: 'Yoke walk' }).waitFor();
  },

  'the unit picked for all movements is the one workouts use': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press'], ['DB row']) } });
    await signIn(page, WEB, acc, '/movements');
    await page.locator('[class*="globalBtn"]', { hasText: 'kg' }).click();
    await page.locator('nav').getByText('Workout', { exact: true }).click();
    await page.getByText(/My Templates/).click();
    await page.locator('[class*="templateStartBtn"]').click();
    assert.equal(await card(page, 'DB row').locator('[class*="unitLabel"]').first().textContent(), 'kg');
  },

  'progress shows weekly volume and stalled lifts': async ({ page, API, WEB }) => {
    const acc = await account(API, { history: [-36, -29, -22, -15, -8, -1].map(d => session('A', day(d), [ex('Squat', 'kg', [[100, 5]])])) });
    await signIn(page, WEB, acc, '/history');
    await page.getByText('Progress', { exact: true }).click();
    await page.getByText(/Stalled/).click();
    await page.getByText(/estimated 1RM/).waitFor();
  },

  'editing a workout keeps the correction after a reload': async ({ page, API, WEB }) => {
    const acc = await account(API, { history: [session('Leg day', day(-1), [ex('Squat', 'lb', [[1000, 5]])])] });
    await signIn(page, WEB, acc, '/history');
    await page.getByText('Leg day').click();
    await page.getByText('✎ Edit sets').click();
    await page.locator('[class*="editInput"]').first().fill('100');
    await page.getByText('Save changes').click();
    await page.getByText('500 lb').waitFor();
    await poll(async () => assert.equal(Number((await acc.api('/api/history'))[0].volume), 500));
  },

  'nothing overflows sideways on a small phone': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { active_plan: planToday('Legs B') }, history: [session('A', day(-1), [ex('Squat', 'kg', [[100, 5]])])] });
    await signIn(page, WEB, acc);
    for (const p of ['/', '/workout', '/movements', '/plans', '/history']) {
      await page.goto(WEB + p);
      await page.locator('nav').waitFor();
      await page.waitForTimeout(200);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 0, `${p} is ${over}px too wide`);
    }
  },

  'a superset alternates exercises and rests once per round': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Push-up', '2×10'], ['Plank', '2×60s'], ['Pull-up', '2×8']) } });
    await startTemplate(page, WEB, acc);
    await page.getByLabel('Superset Push-up').click();
    await page.locator('[class*="swapOption"]', { hasText: 'Pull-up' }).click();
    await page.getByText('✓ In superset').waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/ss-sheet.png' });
    await page.getByText('Done', { exact: true }).click();
    assert.deepEqual(await names(page), ['Push-up', 'Pull-up', 'Plank']);
    const rest = page.locator('[class*="countdown"]');
    await reps(card(page, 'Push-up')).first().fill('10');
    await ticks(card(page, 'Push-up')).first().click();
    await page.getByText(/next: Pull-up, set 1/).waitFor();
    assert.equal(await rest.count(), 0, 'rested mid-round');
    await page.waitForTimeout(500);
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/ss-round.png' });
    await ticks(card(page, 'Pull-up')).first().click();
    await rest.waitFor();
    assert.equal(await page.getByText(/next:/).count(), 0);
    await save(page);
    const [h] = await synced(acc);
    assert.deepEqual(h.exercises.map(e => e.superset ?? null), ['A', 'A', null]);
    await page.locator('[class*="cardName"]').first().click();
    await page.getByText('A2', { exact: true }).waitFor();
    await page.getByText('BW × 8 reps').waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/ss-history.png' });
    await page.getByText('Redo this workout').click();
    await card(page, 'Pull-up').getByText('A2', { exact: true }).waitFor();
  },

  'a superset in a saved template and a custom plan comes back': async ({ page, API, WEB }) => {
    const plan = planToday('Day 1', [], { isCustom: true, exerciseTemplates: { 'Day 1': ['Push-up — 3×10', 'Pull-up — 3×8', 'Plank — 3×60s'] } });
    const acc = await account(API, { settings: { active_plan: plan } });
    await signIn(page, WEB, acc);
    await page.getByText('Start workout').click();
    await page.getByLabel('Superset Pull-up').click();
    await page.locator('[class*="swapOption"]', { hasText: 'Push-up' }).first().click();
    await page.getByText('Done', { exact: true }).click();
    await reps(card(page, 'Pull-up')).first().fill('8');
    await ticks(card(page, 'Pull-up')).first().click();
    await page.getByText('Finish', { exact: true }).click();
    await page.getByText('Save as template').click();
    await page.getByText('Save', { exact: true }).click();
    await page.getByText('Save & Close').click();
    await poll(async () => {
      const s = await acc.api('/api/settings');
      assert.equal(s.templates[0].exercises.filter(e => e.superset === 'A').length, 2);
      assert.equal(s.active_plan.exerciseTemplates['Day 1'].filter(e => /superset A/.test(e)).length, 2);
    });
    await page.locator('nav').getByText('Workout', { exact: true }).click();
    await page.getByText(/My Templates/).click();
    await page.locator('[class*="templateStartBtn"]').click();
    await page.getByText('A2', { exact: true }).waitFor();
  },

  'a hold is counted down, ticked off and recorded': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Plank', '3×12'], ['Crunch', '3×12']) },
      history: [session('Core', day(-2), [ex('Plank', 'lb', [['', 6]], '1×6s')])] });
    await startTemplate(page, WEB, acc);
    const c = card(page, 'Plank');
    await c.getByText('3×30s', { exact: true }).waitFor();   // not 12 reps of plank
    await c.getByLabel('Set 1 seconds').fill('7');
    await weights(c).first().fill('102.5');   // the widest a hold row gets
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/hold-weight.png' });
    await weights(c).first().fill('');
    await c.getByText('Start 7s timer').click();
    await page.getByText('Get ready').waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/hold.png' });
    await page.locator('[class*="countdown"]').waitFor({ timeout: 15000 });   // done, and resting
    await page.getByText('Longest hold ever!').waitFor();
    assert.equal(await c.locator('[class*="rpeBar"]').count(), 1);
    // Stopping early logs what was held; cancelling logs nothing.
    await c.getByText('Start 7s timer').click();
    await page.getByText('Hold', { exact: true }).waitFor();
    await page.waitForTimeout(2200);
    await page.getByText('Stop & log').click();
    assert.equal(await c.getByLabel('Set 2 seconds').inputValue(), '2');
    await c.getByText('Start 7s timer').click();
    await page.getByRole('dialog').getByText('Cancel').click();
    assert.equal(await c.locator('[class*="rpeBar"]').count(), 2);
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/hold-card.png' });
    await save(page);
    const h = (await synced(acc, 2)).find(w => w.name === 'T');
    assert.equal(h.exercises[0].timed, true);
    assert.deepEqual(h.exercises[0].sets.map(s => s.done && s.reps), ['7', '2', false]);
    assert.equal(Number(h.volume), 0);
    await page.getByText('Records', { exact: true }).click();
    await page.getByText(/⏱ 7s/).waitFor();
  },

  'swapping a hold for rep work gives it reps': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Plank', '3×60s']) } });
    await startTemplate(page, WEB, acc);
    await page.getByText('Swap ↕').click();
    await page.locator('[class*="swapOption"]', { hasText: /^Crunch/ }).click();
    await card(page, 'Crunch').getByText('3×10', { exact: true }).waitFor();
    assert.equal(await page.getByText(/Start .* timer/).count(), 0);
  },

  'a movement of your own can be timed': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Crunch']) } });
    await startTemplate(page, WEB, acc);
    await page.getByText('+ Add exercise').click();
    await page.getByText(/[Cc]reate/).first().click();
    await page.getByPlaceholder(/Landmine/).fill('Bear crawl');
    await page.getByText('Bodyweight', { exact: true }).click();
    await page.getByText('Seconds', { exact: true }).click();
    await page.getByText('Create & add').click();
    await card(page, 'Bear crawl').getByText('Start 30s timer').waitFor();
    await poll(async () => assert.equal((await acc.api('/api/settings')).custom_movements[0].timed, true));
  },

  'bodyweight work gets records, trends and volume': async ({ page, API, WEB }) => {
    const hist = [12, 11, 11, 10, 9, 9].map((r, i) => ({ ...session('Pull', day(-3 * i - 1), [
      ex('Pull-up', 'kg', [['', r], ['', 8]]), ex('Push-up', 'lb', [['', r * 2]])]), volume: 0 }));
    const acc = await account(API, { settings: { global_unit: 'kg', templates: template(['Pull-up', '2×8-10'], ['Push-up', '2×20']) }, history: hist });
    await signIn(page, WEB, acc, '/history');
    const row = name => page.locator('[class*="recordRow"]', { hasText: name });
    await page.getByText('Records', { exact: true }).click();
    await row('Pull-up').getByText(/12 reps/).waitFor();
    await row('Pull-up').getByText('20 reps in a workout').waitFor();
    await page.getByText('Progress', { exact: true }).click();
    await page.getByText(/Pull-up · reps/).click();
    await page.getByText('Pull-up — most reps in a set').waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/bw-chart.png' });
    await page.getByText(/Log your body weight to count it/).click();
    await page.getByPlaceholder('Weight (kg)').fill('80');
    await page.getByText('Log', { exact: true }).click();
    // Counted for workouts done before it was logged: 110 pull-ups at 80 kg.
    await page.getByText('8,800 kg').waitFor();
    await page.getByText('Records', { exact: true }).click();
    await row('Pull-up').getByText(/from body weight × 12/).waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/bw-records.png' });
    await page.locator('nav').getByText('Workout', { exact: true }).click();
    await page.getByText(/My Templates/).click();
    await page.locator('[class*="templateStartBtn"]').click();
    await reps(card(page, 'Pull-up')).first().fill('13');
    await ticks(card(page, 'Pull-up')).first().click();
    await page.getByText('Most reps ever!').waitFor();
    await page.getByText('Finish', { exact: true }).click();
    await page.getByText('1,040 kg').waitFor();
    await page.getByText(/Most reps ever/).last().waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/bw-summary.png' });
  },

  'password and recovery guesses run out': async ({ page, API, WEB }) => {
    const acc = await account(API);
    const post = (path, body, ip) => fetch(API + '/api/auth/' + path, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ email: acc.email, ...body }) });
    const wrong = { password: 'not-it-at-all' }, right = { password: 'password1' };
    // A burst sent all at once is still held to ten.
    const burst = await Promise.all(Array.from({ length: 14 }, () => post('login', wrong, '203.0.113.1')));
    assert.deepEqual([401, 429].map(c => burst.filter(r => r.status === c).length), [10, 4]);
    const blocked = await post('login', right, '203.0.113.1');
    assert.equal(blocked.status, 429, 'the right password must not get through either');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    assert.match((await blocked.json()).error, /Try again in 15 minutes/);
    assert.equal((await post('login', right, '203.0.113.2')).status, 200, 'the owner elsewhere is not locked out');
    // Spread over many addresses, the account's own limit stops it.
    const spread = [];
    for (let i = 0; i < 5; i++) spread.push(...await Promise.all(Array.from({ length: 9 }, () => post('login', wrong, `198.51.100.${i}`))));
    assert.equal(spread.filter(r => r.status === 401).length, 40);
    // Codes are counted separately, so there's still a way in.
    const code = { code: 'AAAAA-AAAAA-AAAAA-AAAAA', password: 'password2' };
    const resets = await Promise.all(Array.from({ length: 12 }, () => post('reset-password', code, '203.0.113.1')));
    assert.deepEqual([401, 429].map(c => resets.filter(r => r.status === c).length), [10, 2]);
    assert.equal((await post('login', { email: { a: 1 }, ...right }, '203.0.113.9')).status, 400);
    // And the form says so.
    await page.goto(WEB);
    await page.getByPlaceholder('you@example.com').fill(acc.email);
    await page.locator('input[type="password"]').fill('password1');
    await page.locator('button[type="submit"]').click();
    await page.getByText(/Too many attempts. Try again in \d+ minutes/).waitFor();
  },

  '5/3/1 works out the weights and moves them up': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { unit_prefs: { '*': 'kg' } }, history: [session('Legs', day(-3), [ex('Squat', 'kg', [[100, 1]])])] });
    await signIn(page, WEB, acc, '/plans');
    await page.locator('[class*="planCard"]', { hasText: 'Wendler' }).click();
    await page.getByText('Start this plan').click();
    const go = page.getByText('Generate schedule');
    assert.equal(await page.getByLabel('Squat max').inputValue(), '100');   // from history
    assert.ok(await go.isDisabled());
    for (const [lift, w] of [['Bench press', 80], ['Deadlift', 140], ['OHP', 50]]) await page.getByLabel(`${lift} max`).fill(String(w));
    await page.getByText('Training max 72.5 kg').waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/531-setup.png' });
    await go.click();
    await poll(async () => assert.equal((await acc.api('/api/settings')).active_plan.program.cycles[0].Squat.tm, 90));

    // Put week 3 on today, so one session decides the next cycle.
    const plan = (await acc.api('/api/settings')).active_plan;
    const lifts = ['Squat', 'Bench', 'Deadlift', 'OHP'];
    plan.schedule = [{ date: day(0), dayName: 'Squat', week: 3, done: false, skipped: false },
      ...lifts.map((dayName, i) => ({ date: day(i + 1), dayName, week: 5, done: false, skipped: false }))];
    await acc.api('/api/settings', 'PATCH', { active_plan: plan, has_machines: true });
    await page.goto(WEB + '/');
    await page.getByText('Cycle 1 · 5/3/1 week').first().waitFor();
    await page.getByText('Squat — 67.5×5, 77.5×3, 85×1+ kg').waitFor();
    await page.getByText('Squat — 5×5 at 67.5 kg').waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/531-today.png' });
    await page.getByText('Start workout').click();
    const c = card(page, 'Squat').first();
    const work = c.locator('[class*="setRow"]:not([class*="warmupRow"])');
    const values = () => work.locator('input[class*="weightInput"]').evaluateAll(els => els.map(e => e.value));
    assert.deepEqual(await values(), ['67.5', '77.5', '85']);
    assert.equal(await c.locator('[class*="warmupRow"]').count(), 3);
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/531-workout.png' });
    await c.getByText('lb', { exact: true }).first().click();
    assert.deepEqual(await values(), ['150', '170', '185']);
    assert.equal(await weights(card(page, 'Squat').nth(1)).first().inputValue(), '150', 'both cards for the lift convert');
    await c.getByText('kg', { exact: true }).first().click();
    const w = work.locator('button[class*="completeBtn"]'), r = work.locator('input[class*="repsInput"]');
    await w.nth(0).click(); await w.nth(1).click();
    assert.deepEqual([await r.nth(0).inputValue(), await r.nth(1).inputValue(), await r.nth(2).inputValue()], ['5', '3', '']);
    await w.nth(2).click();
    assert.equal(await c.locator('[class*="rpeBar"]').count(), 2, 'an open-ended set needs its reps');
    await r.nth(2).fill('4');
    await w.nth(2).click();
    await page.waitForTimeout(600);
    await page.reload();                                       // the programme survives an eviction
    await page.getByText('Resume', { exact: true }).click();
    await card(page, 'Squat').first().getByText(/training max 90 kg/).waitFor();
    await save(page);
    await synced(acc, 2);
    await page.locator('[class*="cardName"]').first().click();
    await page.getByText(/Cycle 1 · 5\/3\/1 week · training max 90 kg/).waitFor();

    // Next cycle: squat up 5 kg, bench untrained so unchanged.
    await page.locator('nav').getByText('Today', { exact: true }).click();
    await page.getByText('Training maxes →').click();
    assert.equal(await page.getByLabel('Squat max').inputValue(), '95');
    assert.equal(await page.getByLabel('Bench press max').inputValue(), '72.5');
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/531-maxes.png' });
    await page.getByLabel('Bench press max').fill('80');
    await page.getByText('Save', { exact: true }).click();
    await page.locator('[class*="stripChip"]').nth(2).click();
    await page.getByText('52.5×5, 60×5, 67.5×5+ kg').waitFor();
    await poll(async () => assert.deepEqual((await acc.api('/api/settings')).active_plan.program.cycles[1], { 'Bench press': { tm: 80, unit: 'kg' } }));
    await page.locator('[class*="stripChip"]').nth(1).click();
    await page.getByText('62.5×5, 72.5×5, 80×5+ kg').waitFor();
  },

  'a 5/3/1 plan from before asks for maxes, and works without': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { active_plan: { ...planToday('Bench'), planId: '531', planName: 'Wendler 5/3/1' } } });
    await signIn(page, WEB, acc);
    await page.getByText('Start workout').click();
    await card(page, 'Bench press').first().getByText('5/3/1 set').waitFor();
    page.once('dialog', d => d.accept());
    await page.getByText('✕ Cancel').click();
    await page.getByText('Set maxes', { exact: true }).click();
    for (const lift of ['Squat', 'Bench press', 'Deadlift', 'OHP']) await page.getByLabel(`${lift} max`).fill('100');
    await page.getByText('Save', { exact: true }).click();
    await page.getByText(/Bench press — 57.5×5, 67.5×5, 77.5×5\+ kg/).waitFor();
    assert.equal(await page.getByText('Set maxes', { exact: true }).count(), 0);
  },

  'missed sessions can push the plan back': async ({ page, API, WEB }) => {
    const at = (n, dayName) => ({ date: day(n), dayName, week: 1, done: false, skipped: false });
    // Training every day, so the dates here don't depend on today's weekday.
    const acc = await account(API, { settings: { active_plan: { planId: 'x', planName: 'My plan', startDate: day(-3),
      schedule: [{ ...at(-3, 'Push A'), done: true }, at(-2, 'Pull A'), at(-1, 'Legs A'), at(0, 'Push B'), at(1, 'Pull B'), at(2, 'Legs B'), at(3, 'Upper A')] } } });
    await signIn(page, WEB, acc);
    await page.getByText('You missed 2 sessions').waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/move-missed.png' });
    await page.getByText('Move my plan').click();
    const plan = async () => (await acc.api('/api/settings')).active_plan.schedule.map(e => `${e.date} ${e.dayName}`);
    await poll(async () => assert.deepEqual(await plan(), [`${day(-3)} Push A`, ...['Pull A', 'Legs A', 'Push B', 'Pull B', 'Legs B', 'Upper A'].map((n, i) => `${day(i)} ${n}`)]));
    assert.equal(await page.getByText(/You missed/).count(), 0);
    await page.locator('[class*="cardTitle"]', { hasText: 'Pull A' }).waitFor();

    // Off for a few days from tomorrow's session.
    await page.locator('[class*="stripChip"]').nth(2).click();
    await page.getByText('Move this and later sessions').click();
    await page.locator('input[type=date]').fill(day(4));
    if (process.env.SHOTS) await page.locator('[class*="moveForm"]').screenshot({ path: process.env.SHOTS + '/move-form.png' });
    await page.getByText('Move 5 sessions').click();
    await poll(async () => assert.deepEqual((await plan()).slice(0, 3), [`${day(-3)} Push A`, `${day(0)} Pull A`, `${day(4)} Legs A`]));
  },

  'missed sessions can be skipped, and un-skipped': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { active_plan: { ...planToday('Push A'), schedule: [{ date: day(-1), dayName: 'Legs A', week: 1, done: false, skipped: false }, ...planToday('Push A').schedule] } } });
    await signIn(page, WEB, acc);
    await page.getByText('You missed Legs A').waitFor();
    await page.getByText('Skip it', { exact: true }).click();
    await poll(async () => assert.deepEqual((await acc.api('/api/settings')).active_plan.schedule.map(e => e.skipped), [true, false]));
    await page.locator('[class*="stripChip"]').first().click();
    await page.getByText('Undo skip').click();
    await page.getByText('You missed Legs A').waitFor();
  },

  'the builder sets sets, reps and supersets across muscle groups': async ({ page, API, WEB }) => {
    const acc = await account(API);
    await signIn(page, WEB, acc, '/workout');
    await page.getByText('Build custom workout').click();
    const pick = async (group, name) => {
      await page.locator('[class*="catCard"]', { hasText: group }).click();
      await page.getByPlaceholder(/^Search [A-Z]/).fill(name);
      await page.locator('[class*="exRow"]', { has: page.getByText(name, { exact: true }) }).click();
      await page.getByText('← Back').click();
    };
    await pick('Chest', 'Bench press');
    await pick('Lats', 'Barbell row');
    await pick('Obliques', 'Plank');
    await page.getByText(/Sets, reps & supersets/).click();
    await page.getByLabel('More sets of Bench press').click();
    await page.getByLabel('Bench press reps').fill('6');
    await page.getByLabel('More seconds of Plank').click();
    await page.getByLabel('Move Plank up').click();
    await page.getByText('+ Superset these two').first().click();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0);
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/builder.png' });
    await page.getByText(/^Start Workout/).click();
    await page.getByText('Finish', { exact: true }).waitFor();
    assert.deepEqual(await names(page), ['Bench press', 'Plank', 'Barbell row']);
    assert.deepEqual(await page.locator('[class*="exercisePrescription"]').allTextContents(), ['4×6', '3×35s', '3×10']);
    assert.deepEqual(await page.locator('[class*="exerciseCard"] [class*="supersetTag"]').allTextContents(), ['A1', 'A2']);
  },

  'a note on an exercise comes back next time': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press', '1×5'], ['Barbell row', '1×5']), rest_prefs: { 'Bench press': 300 } } });
    await startTemplate(page, WEB, acc);
    const c = card(page, 'Bench press');
    const [row, last] = await Promise.all([c.locator('[class*="exerciseActions"]').boundingBox(), c.getByText('Swap ↕').boundingBox()]);
    assert.ok(last.x + last.width <= row.x + row.width + 1 && row.height < 40, `action row doesn't fit: ${JSON.stringify([row, last])}`);
    await c.getByLabel('Note for Bench press').click();
    await page.locator('textarea[aria-label="Note for Bench press"]').fill('Pins on 4');
    await weights(c).first().click();
    await c.getByText('Pins on 4').waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/note.png' });
    await poll(async () => assert.deepEqual((await acc.api('/api/settings')).exercise_notes, { 'Bench press': 'Pins on 4' }));
    await weights(c).first().fill('80'); await reps(c).first().fill('5'); await ticks(c).first().click();
    await save(page);
    assert.equal((await synced(acc))[0].exercises[0].note, 'Pins on 4');
    await page.locator('[class*="cardName"]').first().click();
    await page.getByText('Pins on 4').waitFor();

    await page.reload();
    await startTemplate(page, WEB, acc);
    await card(page, 'Bench press').getByText('Pins on 4').click();
    await page.locator('textarea[aria-label="Note for Bench press"]').fill('');
    await weights(card(page, 'Bench press')).first().click();
    await poll(async () => assert.deepEqual((await acc.api('/api/settings')).exercise_notes, {}));
  },

  'a backup made on one account restores everything to another': async ({ page, context, API, WEB }) => {
    const settings = {
      custom_movements: [{ name: 'Yoke walk', category: 'Legs', equipment: 'Other', custom: true }], exercise_notes: { Squat: 'Pins on 4' },
      templates: template(['Squat', '3×5']), body_weight_log: [{ date: day(-2), weight: 80, unit: 'kg' }],
      active_plan: planToday('Push A'), unit_prefs: { '*': 'kg' },
    };
    const from = await account(API, { settings, history: [session('Leg day', day(-1), [ex('Squat', 'kg', [[100, 5]])])] });
    // The phone's share sheet, standing in for iOS.
    await page.addInitScript(() => {
      navigator.canShare = () => true;
      navigator.share = async ({ files }) => { window.shared = { name: files[0].name, text: await files[0].text() }; };
      const real = window.matchMedia.bind(window);
      window.matchMedia = q => (q.includes('pointer') ? { matches: true } : real(q));
    });
    await signIn(page, WEB, from, '/history');
    await page.getByText('Leg day').waitFor();
    await page.getByText('Back up', { exact: true }).click();
    const file = await page.waitForFunction(() => window.shared).then(h => h.jsonValue());
    assert.match(file.name, /^home-gym-backup-\d{4}-\d\d-\d\d\.json$/);

    const to = await account(API);
    const ctx = await context.browser().newContext({ viewport: { width: 375, height: 667 }, timezoneId: 'Europe/London' });
    try {
      const other = await ctx.newPage();
      await signIn(other, WEB, to, '/history');
      const up = () => other.locator('input[type=file]').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(file.text) });
      await up();
      await other.getByText('Restored 1 workout, plan, movements, templates, body weight, exercise notes and units').waitFor();
      if (process.env.SHOTS) await other.screenshot({ path: process.env.SHOTS + '/restore.png' });
      await synced(to);
      await poll(async () => {
        const got = await to.api('/api/settings');
        for (const key of Object.keys(settings)) assert.deepEqual(got[key], settings[key], key);
      });
      await up();
      await other.getByText(/already here/).waitFor();
      assert.equal((await to.api('/api/history')).length, 1);
      const [download] = await Promise.all([other.waitForEvent('download'), other.getByText('Back up', { exact: true }).click()]);
      assert.match(download.suggestedFilename(), /^home-gym-backup-/);
    } finally {
      await ctx.close();
    }
  },

  'changing the password signs out other devices but not this one': async ({ page, API, WEB }) => {
    const acc = await account(API, { settings: { templates: template(['Bench press', '1×5']) } });
    const login = password => fetch(API + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: acc.email, password }) }).then(r => r.status);
    await signIn(page, WEB, acc);
    await page.getByLabel('Account', { exact: true }).click();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/account.png' });
    await page.getByText('Change password').click();
    const fill = async (now, next, again = next) => {
      const boxes = page.locator('[role=dialog] input[type=password]');
      await boxes.nth(0).fill(now); await boxes.nth(1).fill(next); await boxes.nth(2).fill(again);
      await page.getByText('Save password').click();
    };
    await fill('password1', 'new-password', 'different-one');
    await page.getByText('do not match').waitFor();
    await fill('wrong-one', 'new-password');
    await page.getByText(/isn.t your current password/).waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/password.png' });
    await fill('password1', 'new-password');
    await page.getByText(/Password changed/).waitFor();
    assert.deepEqual([await login('password1'), await login('new-password')], [401, 200]);
    assert.deepEqual(await acc.api('/api/history'), { error: 'Please sign in again' });   // the old token
    // Still signed in here, and still saving.
    await page.reload();
    await startTemplate(page, WEB, acc);
    const c = card(page, 'Bench press');
    await weights(c).first().fill('80'); await reps(c).first().fill('5'); await ticks(c).first().click();
    await save(page);
    const token = await page.evaluate(() => localStorage.getItem('hgw_token'));
    await poll(async () => {
      const rows = await fetch(API + '/api/history', { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
      assert.equal(rows.length, 1);
    });
  },

  'deleting the account needs the password and leaves nothing behind': async ({ page, API, WEB }) => {
    const acc = await account(API, { history: [session('Leg day', day(-1), [ex('Squat', 'kg', [[100, 5]])])] });
    const bystander = await account(API, { history: [session('Leg day', day(-1), [ex('Squat', 'kg', [[100, 5]])])] });
    await signIn(page, WEB, acc);
    page.on('dialog', d => d.accept());
    await page.getByLabel('Account', { exact: true }).click();
    await page.getByText('Delete account').click();
    const box = page.locator('[role=dialog] input[type=password]');
    await box.fill('wrong-one');
    await page.getByText('Delete my account').click();
    await page.getByText(/isn.t your current password/).waitFor();
    assert.equal((await acc.api('/api/history')).length, 1);
    await box.fill('password1');
    await page.getByText('Delete my account').click();
    await page.getByText('Forgot your password?').waitFor();
    assert.deepEqual(await acc.api('/api/history'), { error: 'Please sign in again' });
    assert.equal((await bystander.api('/api/history')).length, 1);
    const again = await fetch(API + '/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: acc.email, password: 'password1' }) }).then(r => r.json());
    assert.deepEqual(await fetch(API + '/api/history', { headers: { Authorization: `Bearer ${again.token}` } }).then(r => r.json()), []);
  },
};
