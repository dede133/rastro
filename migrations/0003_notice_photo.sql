-- Una copia tratada opcional por aviso; nunca el original ni sus metadatos.
CREATE TABLE notice_photo (
  notice_id uuid PRIMARY KEY REFERENCES notice(id),
  storage_key uuid NOT NULL UNIQUE,
  format text NOT NULL CHECK (format = 'webp'),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 2048),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 2048),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 10000000)
);
