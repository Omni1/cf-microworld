CREATE TABLE IF NOT EXISTS tg_subscribers (
  chat_id    TEXT    PRIMARY KEY,
  first_name TEXT    NOT NULL DEFAULT '',
  active     INTEGER NOT NULL DEFAULT 1,
  joined_ts  INTEGER NOT NULL DEFAULT 0
);
