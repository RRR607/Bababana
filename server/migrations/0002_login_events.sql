-- Журнал входів: кожна спроба (вдала чи ні) — хто, коли, звідки. Зберігається 180 днів.
CREATE TABLE login_events (
  id          INTEGER PRIMARY KEY,
  at          TEXT NOT NULL,
  login       TEXT NOT NULL,
  ip          TEXT NOT NULL,
  ok          INTEGER NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',     -- '' | 'bad-password' | 'throttled'
  user_agent  TEXT NOT NULL DEFAULT '',
  ts_login    TEXT NOT NULL DEFAULT ''      -- обліковий запис Tailscale, з якого прийшов запит
);
CREATE INDEX login_events_at ON login_events(at);
