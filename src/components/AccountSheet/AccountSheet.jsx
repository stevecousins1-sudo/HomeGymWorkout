import { useState } from 'react';
import { auth, authStore } from '../../lib/api';
import { flush, forgetMine } from '../../lib/outbox';
import { clearDraft, loadDraft } from '../../lib/draft';
import styles from './AccountSheet.module.css';

const TITLES = { menu: 'Account', password: 'Change password', delete: 'Delete account' };

export default function AccountSheet({ email, onRecovery, onClose }) {
  const [view, setView]       = useState('menu');
  const [current, setCurrent] = useState('');
  const [next, setNext]       = useState('');
  const [again, setAgain]     = useState('');
  const [busy, setBusy]       = useState(false);
  const [error, setError]     = useState('');
  const [changed, setChanged] = useState(false);

  function show(to) {
    setView(to);
    setCurrent(''); setNext(''); setAgain('');
    setError(''); setChanged(false);
  }

  async function run(action) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err?.status ? err.message : 'Cannot reach the server. This needs a connection.');
    } finally {
      setBusy(false);
    }
  }

  function changePassword(e) {
    e.preventDefault();
    if (next !== again) { setError('The new passwords do not match'); return; }
    run(async () => {
      await auth.changePassword(current, next);
      show('menu');
      setChanged(true);
      flush();   // anything refused while the old session was ending
    });
  }

  function deleteAccount(e) {
    e.preventDefault();
    if (!window.confirm('Delete your account and all your training history? This cannot be undone.')) return;
    run(async () => {
      await auth.deleteAccount(current);
      forgetMine();
      if (loadDraft()) clearDraft();   // null when the draft is someone else's
      authStore.clear();
    });
  }

  const field = (label, value, set, autoComplete) => (
    <label className={styles.field}>
      {label}
      <input type="password" required minLength={autoComplete === 'new-password' ? 8 : undefined}
        autoComplete={autoComplete} value={value} onChange={e => set(e.target.value)} />
    </label>
  );

  return (
    <div className={styles.overlay} onClick={e => e.target === e.currentTarget && !busy && onClose()}>
      <div className={styles.sheet} role="dialog" aria-label={TITLES[view]}>
        <div className={styles.header}>
          <span className={styles.title}>{TITLES[view]}</span>
          <button className={styles.close} onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </div>

        {view === 'menu' && (
          <div className={styles.body}>
            <div className={styles.email}>{email}</div>
            {changed && <div className={styles.success}>Password changed. Any other devices have been signed out.</div>}
            <button className={styles.row} onClick={() => show('password')}>Change password</button>
            <button className={styles.row} onClick={onRecovery}>Recovery code</button>
            <button className={`${styles.row} ${styles.danger}`} onClick={() => show('delete')}>Delete account</button>
          </div>
        )}

        {view !== 'menu' && (
          <form className={styles.form} onSubmit={view === 'password' ? changePassword : deleteAccount}>
            <div className={styles.body}>
              {/* Lets a password manager file the new password under the right account. */}
              <input type="text" autoComplete="username" value={email} readOnly hidden />
              {view === 'delete' && (
                <p className={styles.intro}>
                  This deletes your workouts, plans, movements and notes for good.
                  To keep a copy, tap Back up in History first.
                </p>
              )}
              {field(view === 'delete' ? 'Your password' : 'Current password', current, setCurrent, 'current-password')}
              {view === 'password' && field('New password (8 characters or more)', next, setNext, 'new-password')}
              {view === 'password' && field('New password again', again, setAgain, 'new-password')}
              {error && <div className={styles.error} role="alert">{error}</div>}
            </div>
            <div className={styles.actions}>
              <button type="button" className={styles.back} disabled={busy} onClick={() => show('menu')}>Back</button>
              <button type="submit" disabled={busy} className={`${styles.submit}${view === 'delete' ? ' ' + styles.submitDanger : ''}`}>
                {busy ? 'Please wait…' : view === 'delete' ? 'Delete my account' : 'Save password'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
