-- El juicio es propio de cada caso/autor, incluso cuando ambos casos tienen autor común.
CREATE TABLE suggestion_rating (
  suggestion_id uuid NOT NULL REFERENCES suggestion(id),
  case_id uuid NOT NULL REFERENCES animal_case(notice_id),
  author_id uuid NOT NULL REFERENCES local_account(id),
  value text NOT NULL CHECK (value IN ('relevant','dismissed')),
  rules_version integer NOT NULL CHECK (rules_version > 0),
  loss_revision integer NOT NULL CHECK (loss_revision > 0),
  candidate_revision integer NOT NULL CHECK (candidate_revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (suggestion_id,case_id,author_id),
  FOREIGN KEY (suggestion_id,rules_version,loss_revision,candidate_revision)
    REFERENCES suggestion_evaluation(suggestion_id,rules_version,loss_revision,candidate_revision)
);

-- Integridad estable de autoría y extremo; no depende del estado actual, que
-- puede cambiar sin borrar ni reescribir los juicios conservados.
CREATE FUNCTION rastro_rating_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM suggestion s JOIN notice n ON n.id=NEW.case_id
    JOIN animal_case c ON c.notice_id=n.id
    WHERE s.id=NEW.suggestion_id AND n.author_id=NEW.author_id
      AND (s.loss_id=n.id OR (s.candidate_id=n.id AND c.kind='finding'))
  ) THEN RAISE EXCEPTION 'Invalid rating owner or case' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER suggestion_rating_owner BEFORE INSERT OR UPDATE ON suggestion_rating
  FOR EACH ROW EXECUTE FUNCTION rastro_rating_owner();
