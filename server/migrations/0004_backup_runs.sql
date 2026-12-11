-- Журнал резервних копій: кожен запуск (за розкладом чи вручну), результат і звіт.
CREATE TABLE backup_runs (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL,                -- daily | day | manual
  started_at   TEXT NOT NULL,                -- UTC
  started_local TEXT NOT NULL,               -- «2026-12-10 02:30» за часом Pi — для розкладу
  finished_at  TEXT,
  ok           INTEGER,                      -- NULL — ще йде
  report       TEXT,                         -- JSON звіту
  error        TEXT
);
CREATE INDEX backup_runs_started ON backup_runs(started_at);
