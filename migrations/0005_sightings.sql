-- RF06/CU05: un aviso tiene exactamente un subtipo, sin casos artificiales.
ALTER TABLE notice DROP CONSTRAINT notice_kind_check;
ALTER TABLE notice ADD CONSTRAINT notice_kind_check CHECK (kind IN ('case','sighting'));
ALTER TABLE notice DROP CONSTRAINT notice_has_case;

CREATE TABLE sighting (
  notice_id uuid PRIMARY KEY REFERENCES notice(id) DEFERRABLE INITIALLY DEFERRED,
  case_id uuid REFERENCES animal_case(notice_id)
);
CREATE INDEX sighting_case_idx ON sighting(case_id);

CREATE FUNCTION rastro_validate_subtype() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; targets uuid[]; actual_kind text; has_case boolean; has_sighting boolean;
BEGIN
  IF TG_TABLE_NAME = 'notice' THEN targets := ARRAY[NEW.id, OLD.id];
  ELSE targets := ARRAY[NEW.notice_id, OLD.notice_id]; END IF;
  FOREACH target IN ARRAY targets LOOP
  SELECT kind INTO actual_kind FROM notice WHERE id=target;
  IF NOT FOUND THEN CONTINUE; END IF;
  SELECT EXISTS(SELECT 1 FROM animal_case WHERE notice_id=target),
         EXISTS(SELECT 1 FROM sighting WHERE notice_id=target)
    INTO has_case, has_sighting;
  IF NOT ((actual_kind='case' AND has_case AND NOT has_sighting)
       OR (actual_kind='sighting' AND has_sighting AND NOT has_case)) THEN
    RAISE EXCEPTION 'Notice requires exactly its declared subtype' USING ERRCODE='23514';
  END IF;
  END LOOP;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER notice_subtype AFTER INSERT OR UPDATE OR DELETE ON notice
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rastro_validate_subtype();
CREATE CONSTRAINT TRIGGER case_subtype AFTER INSERT OR UPDATE OR DELETE ON animal_case
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rastro_validate_subtype();
CREATE CONSTRAINT TRIGGER sighting_subtype AFTER INSERT OR UPDATE OR DELETE ON sighting
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rastro_validate_subtype();
