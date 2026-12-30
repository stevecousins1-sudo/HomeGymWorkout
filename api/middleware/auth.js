const jwt = require('jsonwebtoken');
const { pool } = require('../db');

async function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  let claims;
  try {
    claims = jwt.verify(header.slice(7), process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
  try {
    // A token outlives a password change or a deleted account by up to 30 days,
    // so the account has the last word. Tokens from before versions count as 0.
    const { rows: [user] } = await pool.query('SELECT token_version FROM users WHERE id = $1', [claims.id]);
    if (!user || user.token_version !== (claims.v ?? 0)) {
      return res.status(401).json({ error: 'Please sign in again' });
    }
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
  req.user = claims;
  next();
}

module.exports = { requireAuth };
