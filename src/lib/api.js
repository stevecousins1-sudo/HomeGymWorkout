const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';
const TOKEN_KEY = 'hgw_token';
const USER_KEY = 'hgw_user';
const REQUEST_TIMEOUT_MS = 90000;

function parseJwtExp(token) {
  try {
    return JSON.parse(atob(token.split('.')[1])).exp;
  } catch {
    return 0;
  }
}

export const authStore = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  get model() {
    const u = localStorage.getItem(USER_KEY);
    return u ? JSON.parse(u) : null;
  },
  get isValid() {
    const t = this.token;
    return !!t && parseJwtExp(t) * 1000 > Date.now();
  },
  save(token, user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    this._notify(user);
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    this._notify(null);
  },
  _listeners: [],
  onChange(fn) {
    this._listeners.push(fn);
    return () => { this._listeners = this._listeners.filter(l => l !== fn); };
  },
  _notify(model) { this._listeners.forEach(fn => fn(null, model)); },
};

async function request(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (authStore.token) headers['Authorization'] = `Bearer ${authStore.token}`;
  // A request on a dead connection can hang for ever and block everything queued
  // behind it. Generous, because a sleeping server can take a minute to wake.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  let res, data;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      ...options,
      headers,
      signal: abort.signal,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    if (res.status === 204) return null;
    data = await res.json();
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const err = new Error(data.error || 'Request failed');
    err.status = res.status;
    err.response = { message: data.error, data: {} };
    throw err;
  }
  return data;
}

export const auth = {
  // Deliberately does NOT sign in. The response carries a recovery code that is
  // never retrievable again, so the caller shows it first and calls
  // authStore.save once the user has acknowledged it.
  register: (email, password) =>
    request('/api/auth/register', { method: 'POST', body: { email, password } }),
  async login(email, password) {
    const data = await request('/api/auth/login', { method: 'POST', body: { email, password } });
    authStore.save(data.token, data.user);
    return data;
  },
  async refresh() {
    const before = authStore.token;
    const data = await request('/api/auth/refresh', { method: 'POST' });
    // Signed out (or in as someone else) while this was in flight: saving it
    // now would undo that.
    if (authStore.token === before) authStore.save(data.token, data.user);
    return data;
  },
  // Same deal as register: hands back a replacement code to be shown first.
  resetPassword: (email, code, password) =>
    request('/api/auth/reset-password', { method: 'POST', body: { email, code, password } }),
  // Signs out every other device; the new token keeps this one in.
  async changePassword(currentPassword, password) {
    const data = await request('/api/auth/change-password', { method: 'POST', body: { currentPassword, password } });
    authStore.save(data.token, data.user);
  },
  deleteAccount: (password) => request('/api/auth/delete-account', { method: 'POST', body: { password } }),
  // Issues a replacement code, invalidating the old one.
  newRecoveryCode: () => request('/api/auth/recovery-code', { method: 'POST' }),
};

export const historyApi = {
  list: () => request('/api/history'),
  create: (body) => request('/api/history', { method: 'POST', body }),
  update: (id, body) => request(`/api/history/${id}`, { method: 'PUT', body }),
  remove: (id) => request(`/api/history/${id}`, { method: 'DELETE' }),
};

export const settingsApi = {
  get: () => request('/api/settings'),
  create: (body) => request('/api/settings', { method: 'POST', body }),
  patch: (body) => request('/api/settings', { method: 'PATCH', body }),
};
