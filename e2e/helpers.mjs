import assert from 'node:assert/strict';
export { assert };

let n = 0;
/** A new account, via the API, with whatever settings and history it needs. */
export async function account(API, { settings = {}, history = [] } = {}) {
  const email = `t${Date.now()}_${n++}@example.com`;
  const call = async (path, method, body, token) => {
    const r = await fetch(API + path, {
      method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    return r.status === 204 ? null : r.json();
  };
  const { token, user } = await call('/api/auth/register', 'POST', { email, password: 'password1' });
  const api = (path, method = 'GET', body) => call(path, method, body, token);
  await api('/api/settings', 'POST', { unit_prefs: {}, rest_prefs: {} });
  await api('/api/settings', 'PATCH', { has_machines: true, ...settings });
  for (const h of history) await api('/api/history', 'POST', h);
  return { email, token, user, api };
}

/** Put the session in the browser directly; the sign-in form has its own test. */
export async function signIn(page, WEB, acc, path = '/') {
  await page.addInitScript(([t, u]) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('hgw_token', t);
    localStorage.setItem('hgw_user', u);
  }, [acc.token, JSON.stringify(acc.user)]);
  await page.goto(WEB + path);
  await page.locator('nav').waitFor();
}

export const day = (offset = 0) => {
  const d = new Date(Date.now() + offset * 864e5);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(d);
};

export const session = (name, date, exercises) => ({
  entry_date: date, name, day_name: name, duration: 1800, volume: 1000,
  sets: exercises.reduce((a, e) => a + e.sets.length, 0), exercises,
});
export const ex = (name, unit, sets, prescription = `${sets.length}×8-10`) => ({
  name, unit, prescription, sets: sets.map(([weight, reps, done = true]) => ({ weight: String(weight), reps: String(reps), done })),
});

/** Start an ad-hoc workout with exactly these exercises, via a template. */
export const template = (...exercises) => [{ id: 1, name: 'T', exercises: exercises.map(([name, prescription = '3×8-10']) => ({ name, prescription })) }];

export const poll = async (fn, ms = 6000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { return await fn(); } catch (e) { last = e; await new Promise(r => setTimeout(r, 100)); }
  }
  throw last;
};
