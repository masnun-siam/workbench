-- jev run health: {level, label, confidence, checked_at} JSON plus the last event id it was computed from.
ALTER TABLE runs ADD COLUMN jev_health TEXT;
ALTER TABLE runs ADD COLUMN jev_health_event_id INTEGER;
