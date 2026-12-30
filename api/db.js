const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false,
});

// On Render's private network a database's host is a bare name; from outside it
// is a full domain. Logged because only the first still works once outside
// access to the database is closed.
function networkOf(url) {
  if (!url) return 'local';
  try {
    return new URL(url).hostname.includes('.') ? 'public address' : 'private network';
  } catch {
    return 'unknown address';
  }
}

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS history (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      entry_date TEXT NOT NULL,
      name TEXT NOT NULL,
      day_name TEXT,
      duration INTEGER DEFAULT 0,
      volume NUMERIC DEFAULT 0,
      sets INTEGER DEFAULT 0,
      exercises JSONB DEFAULT '[]',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      active_plan JSONB,
      unit_prefs JSONB DEFAULT '{}',
      global_unit TEXT DEFAULT 'lb',
      rest_prefs JSONB DEFAULT '{}',
      custom_movements JSONB DEFAULT '[]',
      templates JSONB DEFAULT '[]'
    );
    ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS custom_movements JSONB DEFAULT '[]';
    ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS templates JSONB DEFAULT '[]';
    ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS custom_plans JSONB DEFAULT '[]';
    ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS body_weight_log JSONB DEFAULT '[]';
    ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS theme TEXT DEFAULT 'auto';
    ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS has_machines JSONB;
    ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS exercise_notes JSONB DEFAULT '{}';
    ALTER TABLE history ADD COLUMN IF NOT EXISTS notes TEXT;
    -- Chosen by the client when a workout is saved, so a create that is retried
    -- because its response got lost returns the first row instead of adding another.
    ALTER TABLE history ADD COLUMN IF NOT EXISTS client_id TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS history_user_client_idx ON history (user_id, client_id);
    CREATE INDEX IF NOT EXISTS history_user_date_idx ON history (user_id, entry_date DESC);
    -- bcrypt hash of the one-time recovery code; the code itself is shown to
    -- the user once and never stored.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_code_hash TEXT;
    -- Goes up when the password changes, which signs out every other device.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
    -- Recent sign-in and recovery attempts, see loginLimit.js.
    CREATE TABLE IF NOT EXISTS auth_attempts (
      key TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 1,
      window_start TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS auth_attempts_window_idx ON auth_attempts (window_start);
  `);
  console.log(`Database ready (${networkOf(process.env.DATABASE_URL)})`);
}

module.exports = { pool, initDb };
