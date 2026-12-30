-- One row per uploaded file: this is where the status lives.
CREATE TABLE uploads (
  id          uuid PRIMARY KEY,
  filename    text NOT NULL,
  object_key  text NOT NULL,
  status      text NOT NULL DEFAULT 'waiting_upload'
              CHECK (status IN ('waiting_upload','queued','processing','done','failed')),
  total_rows  integer,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The data extracted from the CSV files.
CREATE TABLE orders (
  upload_id   uuid NOT NULL REFERENCES uploads(id),
  row_number  integer NOT NULL,
  order_id    text NOT NULL,
  customer    text NOT NULL,
  amount      numeric(12,2) NOT NULL,
  PRIMARY KEY (upload_id, row_number)   -- the same row can never be stored twice
);
