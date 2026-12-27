const crypto = require('crypto');
const { pool } = require('./db');

// Limits on guessing passwords and recovery codes. Counted in Postgres so that
// a deploy, or the server going to sleep, doesn't hand out a fresh allowance.
//
// Two counters. The tight one is per account *and* address, so somebody
// hammering your account from elsewhere can't lock you out of it. The looser
// one is per account alone, for guesses spread over many addresses; it also
// holds if the address is forged. One address used up can't reach it: 10 per
// 15 minutes is 40 an hour.
const PER_ADDRESS = { limit: 10, minutes: 15 };
const PER_ACCOUNT = { limit: 50, minutes: 60 };

const keyFor = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

// Render's proxy sits in front, so the socket address is never the client's.
function clientAddress(req) {
  return req.get('cf-connecting-ip')
    || (req.get('x-forwarded-for') || '').split(',')[0].trim()
    || req.socket.remoteAddress;
}

/** Count an attempt. Returns the seconds to wait, or 0 if it's allowed. */
async function count(key, { limit, minutes }) {
  const { rows: [row] } = await pool.query(`
    INSERT INTO auth_attempts AS a (key) VALUES ($1)
    ON CONFLICT (key) DO UPDATE SET
      count        = CASE WHEN a.window_start < NOW() - make_interval(mins => $2) THEN 1 ELSE a.count + 1 END,
      window_start = CASE WHEN a.window_start < NOW() - make_interval(mins => $2) THEN NOW() ELSE a.window_start END
    RETURNING count, EXTRACT(EPOCH FROM window_start + make_interval(mins => $2) - NOW()) AS wait`,
  [key, minutes]);
  if (row.count === 1) await pool.query("DELETE FROM auth_attempts WHERE window_start < NOW() - INTERVAL '2 hours'");
  return row.count > limit ? Math.max(1, Math.ceil(Number(row.wait))) : 0;
}

/**
 * Call before checking a secret: attempts are counted up front, so a burst sent
 * all at once can't slip past before the first failure is recorded.
 *
 * Answers the request itself and returns null when there have been too many.
 * Otherwise returns a function to call once the secret proves right.
 */
async function allowAttempt(req, res, action, email) {
  const address = keyFor(action, email, clientAddress(req));
  const account = keyFor(action, email);
  const wait = await count(address, PER_ADDRESS) || await count(account, PER_ACCOUNT);
  if (wait) {
    const minutes = Math.ceil(wait / 60);
    res.set('Retry-After', String(wait));
    res.status(429).json({ error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
    return null;
  }
  // Getting in clears your own slate, but only takes your own attempt off the
  // account's: a guesser elsewhere shouldn't be reset by the owner signing in.
  return async () => {
    await pool.query('DELETE FROM auth_attempts WHERE key = $1', [address]);
    await pool.query('UPDATE auth_attempts SET count = GREATEST(count - 1, 0) WHERE key = $1', [account]);
  };
}

module.exports = { allowAttempt };
