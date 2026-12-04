-- No backfill: la inicialización de avisos existentes es una operación separada.
CREATE TABLE suggestion_rules (
  version integer PRIMARY KEY,
  definition jsonb NOT NULL
);
INSERT INTO suggestion_rules VALUES (1, '{"radiusMetres":10000,"gridVersion":1,"srid":25831,"cellMetres":500,"origin":[0,0],"species":"lower(btrim(text)), unknown=desconocida","time":"candidate end >= loss start, respecting exclusive end"}');

CREATE TABLE suggestion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loss_id uuid NOT NULL REFERENCES animal_case(notice_id),
  candidate_id uuid NOT NULL REFERENCES notice(id),
  rules_version integer NOT NULL REFERENCES suggestion_rules(version),
  loss_revision integer NOT NULL CHECK (loss_revision > 0),
  candidate_revision integer NOT NULL CHECK (candidate_revision > 0),
  valid boolean NOT NULL,
  reasons jsonb NOT NULL CHECK (jsonb_typeof(reasons)='object'),
  distance_metres double precision NOT NULL CHECK (distance_metres >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  evaluated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(loss_id,candidate_id),
  CHECK (loss_id <> candidate_id)
);
CREATE INDEX suggestion_candidate_idx ON suggestion(candidate_id);
-- Historial inmutable de las revisiones públicas evaluadas. Los futuros juicios
-- podrán referenciar estas revisiones sin perder su relación estable.
CREATE TABLE suggestion_evaluation (
  suggestion_id uuid NOT NULL REFERENCES suggestion(id),
  rules_version integer NOT NULL REFERENCES suggestion_rules(version),
  loss_revision integer NOT NULL,
  candidate_revision integer NOT NULL,
  valid boolean NOT NULL,
  reasons jsonb NOT NULL,
  distance_metres double precision NOT NULL,
  evaluated_at timestamptz NOT NULL,
  PRIMARY KEY(suggestion_id,rules_version,loss_revision,candidate_revision)
);
CREATE TABLE suggestion_notification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  suggestion_id uuid NOT NULL REFERENCES suggestion(id),
  recipient_id uuid NOT NULL REFERENCES local_account(id),
  case_id uuid NOT NULL REFERENCES animal_case(notice_id),
  rules_version integer NOT NULL,
  loss_revision integer NOT NULL,
  candidate_revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(suggestion_id,recipient_id),
  FOREIGN KEY(suggestion_id,rules_version,loss_revision,candidate_revision)
    REFERENCES suggestion_evaluation(suggestion_id,rules_version,loss_revision,candidate_revision)
);
