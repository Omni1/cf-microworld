-- Track last chronicler timestamp in env_state
ALTER TABLE env_state ADD COLUMN last_chron_ts INTEGER NOT NULL DEFAULT 0;

-- Daily UTC Workers AI neuron budget guard
CREATE TABLE IF NOT EXISTS ai_quota (
  day_utc       TEXT    PRIMARY KEY,
  neurons_used  INTEGER NOT NULL DEFAULT 0,
  calls         INTEGER NOT NULL DEFAULT 0,
  exhausted     INTEGER NOT NULL DEFAULT 0,
  updated_ts    INTEGER NOT NULL DEFAULT 0
);

-- Literary chronicles archive
CREATE TABLE IF NOT EXISTS chronicles (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  created_ts     INTEGER NOT NULL,
  tick_from      INTEGER NOT NULL,
  tick_to        INTEGER NOT NULL,
  mood           TEXT    NOT NULL,
  tone_hint      TEXT    NOT NULL,
  focus_hint     TEXT    NOT NULL,
  trigger_reason TEXT    NOT NULL,
  model          TEXT    NOT NULL,
  neurons_est    INTEGER NOT NULL,
  body           TEXT    NOT NULL
);
