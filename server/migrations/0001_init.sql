-- Журнал КТ: початкова схема бази.
-- Усі дати — рядки UTC фіксованого формату «РРРР-ММ-ДДTгг:хх:сс.мссZ», тож їх можна порівнювати як текст.

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  login         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'doctor')),
  pw_hash       TEXT NOT NULL,
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,               -- SHA-256 токена; сам токен лише в cookie браузера
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent   TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Записи, що синхронізуються з браузерами: дослідження, довідники, спільні налаштування, кеш і навчання Gemini.
-- data — JSON об'єкта так, як його зберігає сайт; rev — номер останньої зміни (з таблиці changes).
CREATE TABLE records (
  kind       TEXT NOT NULL,
  key        TEXT NOT NULL,
  data       TEXT NOT NULL,
  rev        INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  deleted    INTEGER NOT NULL DEFAULT 0,       -- 1 = у кошику
  PRIMARY KEY (kind, key)
) WITHOUT ROWID;
CREATE INDEX records_rev ON records(rev);
CREATE INDEX records_study_date ON records(json_extract(data, '$.date')) WHERE kind = 'study';

-- Журнал змін: кожна зміна запису — рядок; rowid і є номером зміни (rev).
CREATE TABLE changes (
  rev     INTEGER PRIMARY KEY AUTOINCREMENT,
  kind    TEXT NOT NULL,
  key     TEXT NOT NULL,
  op      TEXT NOT NULL CHECK (op IN ('put', 'delete', 'restore')),
  before  TEXT,                                 -- JSON до зміни (NULL для нового)
  after   TEXT,                                 -- JSON після зміни
  user_id INTEGER REFERENCES users(id),
  at      TEXT NOT NULL
);
CREATE INDEX changes_key ON changes(kind, key, rev);

-- Файли протоколів: зберігаються на диску під іменем-хешем, однаковий файл — один раз.
CREATE TABLE files (
  sha256      TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  path        TEXT NOT NULL,                    -- відносно теки даних
  created_at  TEXT NOT NULL,
  created_by  INTEGER REFERENCES users(id),
  pdf_status  TEXT CHECK (pdf_status IN ('queued', 'processing', 'ready', 'failed')),
  pdf_sha256  TEXT,
  pdf_pages   INTEGER,
  pdf_error   TEXT
) WITHOUT ROWID;
CREATE INDEX files_pdf_queue ON files(pdf_status, created_at) WHERE pdf_status IN ('queued', 'processing');

-- Налаштування сервера. secret = 1 — значення ніколи не віддається в браузер (ключі Gemini, Telegram).
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  secret     INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id)
) WITHOUT ROWID;

-- Telegram (заповнюється на етапі 3).
CREATE TABLE telegram_queue (
  id          INTEGER PRIMARY KEY,
  study_key   TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT NOT NULL,
  last_error  TEXT,
  created_at  TEXT NOT NULL,
  created_by  INTEGER REFERENCES users(id)
);
CREATE INDEX telegram_queue_due ON telegram_queue(status, next_try_at);

CREATE TABLE telegram_log (
  id          INTEGER PRIMARY KEY,
  study_key   TEXT NOT NULL,
  file_sha256 TEXT,
  message_id  INTEGER,
  sent_at     TEXT NOT NULL,
  sent_by     INTEGER REFERENCES users(id)
);
CREATE INDEX telegram_log_study ON telegram_log(study_key);
