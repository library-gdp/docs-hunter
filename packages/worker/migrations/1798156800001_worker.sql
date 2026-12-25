-- Up Migration
ALTER TABLE jobs ADD COLUMN available_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX jobs_pending ON jobs (available_at,id) WHERE status='queued';
CREATE INDEX jobs_recovery ON jobs (lease_until) WHERE status='rendering';

CREATE TABLE render_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES jobs,
  number integer NOT NULL,
  provider text NOT NULL,
  cleanup_code text,
  cleanup_at timestamptz,
  UNIQUE(job_id,number)
);
CREATE INDEX render_cleanup ON render_attempts(cleanup_at) WHERE cleanup_at IS NOT NULL;
