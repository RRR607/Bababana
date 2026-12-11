-- Папки досліджень: Дослідження/<Тип>/<Рік>/<ID кличка>/ — що де лежить на диску.
-- Файли в папках — жорсткі посилання на сховище files/ (місце не дублюється).
CREATE TABLE study_dirs (
  key  TEXT PRIMARY KEY,          -- uid дослідження (records.key)
  dir  TEXT NOT NULL UNIQUE       -- відносно теки даних
) WITHOUT ROWID;

CREATE TABLE study_files (
  key      TEXT NOT NULL,
  path     TEXT NOT NULL,         -- відносно теки даних
  sha256   TEXT NOT NULL,
  current  INTEGER NOT NULL,      -- 1 — поточна версія, 0 — у _попередні/
  PRIMARY KEY (key, path)
) WITHOUT ROWID;
CREATE INDEX study_files_sha ON study_files(sha256);
