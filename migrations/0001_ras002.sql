CREATE EXTENSION IF NOT EXISTS postgis;

-- Versión inmutable: cambiar cuadrícula requiere una nueva migración y recálculo coherente.
CREATE TABLE grid_configuration (
  version integer PRIMARY KEY CHECK (version = 1),
  srid integer NOT NULL CHECK (srid = 25831),
  cell_size_m integer NOT NULL CHECK (cell_size_m = 500),
  origin_x integer NOT NULL CHECK (origin_x = 0), origin_y integer NOT NULL CHECK (origin_y = 0)
);
INSERT INTO grid_configuration VALUES (1, 25831, 500, 0, 0);
CREATE FUNCTION rastro_cell(projected geometry) RETURNS integer[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT ARRAY[floor(ST_X(projected) / 500)::integer, floor(ST_Y(projected) / 500)::integer]
$$;

CREATE TABLE local_account (
  id uuid PRIMARY KEY,
  alias text NOT NULL CHECK (length(btrim(alias)) BETWEEN 1 AND 80),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'suspended')),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  created_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);
-- Identidad estable, nunca correo/alias. Better Auth se integrará mediante mapeo explícito.
CREATE TABLE google_identity (
  subject text PRIMARY KEY CHECK (length(btrim(subject)) BETWEEN 1 AND 255),
  account_id uuid NOT NULL REFERENCES local_account(id), UNIQUE(account_id)
);

CREATE TABLE notice (
  id uuid PRIMARY KEY, author_id uuid NOT NULL REFERENCES local_account(id),
  kind text NOT NULL DEFAULT 'case' CHECK (kind = 'case'),
  species text NOT NULL CHECK (length(btrim(species)) BETWEEN 1 AND 80),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 4000),
  visibility text NOT NULL DEFAULT 'visible' CHECK (visibility IN ('visible', 'hidden')),
  event_kind text NOT NULL CHECK (event_kind IN ('exact', 'approximate', 'unknown')),
  event_start timestamptz, event_end timestamptz,
  event_end_inclusive boolean NOT NULL, event_zone text NOT NULL,
  event_source jsonb NOT NULL CHECK (jsonb_typeof(event_source) = 'object'),
  cell_x integer NOT NULL, cell_y integer NOT NULL,
  public_center geometry(Point,25831) GENERATED ALWAYS AS
    (ST_SetSRID(ST_MakePoint((cell_x + 0.5) * 500, (cell_y + 0.5) * 500), 25831)) STORED,
  public_revision integer NOT NULL DEFAULT 1 CHECK (public_revision > 0),
  published_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  public_updated_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  CHECK (isfinite(published_at) AND isfinite(public_updated_at) AND public_updated_at >= published_at),
  CHECK ((event_kind = 'unknown' AND event_start IS NULL AND event_end IS NULL AND NOT event_end_inclusive)
    OR (event_kind = 'exact' AND event_start IS NOT NULL AND event_end IS NOT NULL AND event_start = event_end AND event_end_inclusive AND isfinite(event_start))
    OR (event_kind = 'approximate' AND event_start IS NOT NULL AND event_end IS NOT NULL AND event_start < event_end AND isfinite(event_start) AND isfinite(event_end))),
  CHECK (event_source->>'kind' IS NOT DISTINCT FROM event_kind AND event_source->>'zone' IS NOT DISTINCT FROM event_zone)
);
CREATE INDEX notice_public_center_gist ON notice USING gist(public_center);
CREATE INDEX notice_author_idx ON notice(author_id);
CREATE TABLE animal_case (
  notice_id uuid PRIMARY KEY REFERENCES notice(id) DEFERRABLE INITIALLY DEFERRED,
  kind text NOT NULL DEFAULT 'loss' CHECK (kind = 'loss'),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'closed')),
  closed_at timestamptz,
  CHECK ((state = 'active' AND closed_at IS NULL) OR (state = 'closed' AND closed_at IS NOT NULL AND isfinite(closed_at)))
);
CREATE TABLE private_location (
  notice_id uuid PRIMARY KEY REFERENCES notice(id) DEFERRABLE INITIALLY DEFERRED,
  position geometry(Point,4326) NOT NULL,
  private_revision integer NOT NULL DEFAULT 1 CHECK (private_revision > 0),
  private_updated_at timestamptz NOT NULL DEFAULT transaction_timestamp() CHECK (isfinite(private_updated_at)),
  CHECK (NOT ST_IsEmpty(position) AND ST_IsValid(position)
    AND ST_X(position) BETWEEN -180 AND 180 AND ST_Y(position) BETWEEN -90 AND 90)
);
-- Totalidad y exclusividad del subtipo/posición: comprobar al confirmar, nunca dejar un aviso parcial.
ALTER TABLE notice ADD CONSTRAINT notice_has_case FOREIGN KEY(id) REFERENCES animal_case(notice_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE notice ADD CONSTRAINT notice_has_position FOREIGN KEY(id) REFERENCES private_location(notice_id) DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION rastro_validate_zone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.event_zone AND name LIKE '%/%') THEN
    RAISE EXCEPTION 'Invalid event zone' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notice_zone BEFORE INSERT OR UPDATE ON notice FOR EACH ROW EXECUTE FUNCTION rastro_validate_zone();

CREATE FUNCTION rastro_validate_cell() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; actual integer[]; expected integer[];
BEGIN
  IF TG_TABLE_NAME = 'notice' THEN target := NEW.id; ELSE target := NEW.notice_id; END IF;
  SELECT ARRAY[n.cell_x, n.cell_y], rastro_cell(ST_Transform(p.position,25831)) INTO actual, expected
    FROM notice n JOIN private_location p ON p.notice_id = n.id WHERE n.id = target;
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Public cell must derive from private position' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER notice_cell AFTER INSERT OR UPDATE ON notice DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rastro_validate_cell();
CREATE CONSTRAINT TRIGGER position_cell AFTER INSERT OR UPDATE ON private_location DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rastro_validate_cell();
