-- Індексовані стовпці досліджень: обчислюються з JSON самою базою (не розходяться з даними, заповнювати не треба).
-- Унікальний індекс по (тип, ID) створює сервер після того, як прибере наявні дублі (src/ids.rs).
ALTER TABLE records ADD COLUMN study_id TEXT
  GENERATED ALWAYS AS (CASE WHEN kind = 'study' THEN CAST(json_extract(data, '$.id') AS TEXT) END) VIRTUAL;
-- ID для порівняння: без пробілів по краях, великими латинськими літерами («ct-1 » = «CT-1»)
ALTER TABLE records ADD COLUMN study_id_norm TEXT
  GENERATED ALWAYS AS (CASE WHEN kind = 'study' THEN upper(trim(CAST(json_extract(data, '$.id') AS TEXT))) END) VIRTUAL;
ALTER TABLE records ADD COLUMN study_date TEXT
  GENERATED ALWAYS AS (CASE WHEN kind = 'study' THEN json_extract(data, '$.date') END) VIRTUAL;
-- тип: КТ історично зберігається як '' або без поля
ALTER TABLE records ADD COLUMN modality TEXT
  GENERATED ALWAYS AS (CASE WHEN kind = 'study' THEN coalesce(nullif(nullif(json_extract(data, '$.modality'), ''), 'ct'), 'ct') END) VIRTUAL;
ALTER TABLE records ADD COLUMN patient_name TEXT
  GENERATED ALWAYS AS (CASE WHEN kind = 'study' THEN json_extract(data, '$.patientName') END) VIRTUAL;
ALTER TABLE records ADD COLUMN owner TEXT
  GENERATED ALWAYS AS (CASE WHEN kind = 'study' THEN json_extract(data, '$.owner') END) VIRTUAL;

-- старий індекс за виразом (з 0001) замінюємо індексом за стовпцем
DROP INDEX IF EXISTS records_study_date;
CREATE INDEX records_study_date ON records(study_date) WHERE kind = 'study';
CREATE INDEX records_study_modality_date ON records(modality, study_date) WHERE kind = 'study';
CREATE INDEX records_study_patient ON records(patient_name) WHERE kind = 'study';
CREATE INDEX records_study_owner ON records(owner) WHERE kind = 'study';
CREATE INDEX records_study_id ON records(modality, study_id_norm) WHERE kind = 'study';
