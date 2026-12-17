ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS check_in_deadline_at TIMESTAMPTZ;
ALTER TABLE tournaments ADD COLUMN IF NOT EXISTS check_ins_finalized_at TIMESTAMPTZ;
ALTER TABLE tournament_participants ADD COLUMN IF NOT EXISTS checked_in_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_tournaments_checkin_due ON tournaments(status, check_in_deadline_at) WHERE check_ins_finalized_at IS NULL;
