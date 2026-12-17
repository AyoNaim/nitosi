ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_latitude DOUBLE PRECISION;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_longitude DOUBLE PRECISION;

CREATE INDEX IF NOT EXISTS idx_rider_loc_history_delivery_recorded
  ON rider_location_history (active_delivery_id, recorded_at DESC);
