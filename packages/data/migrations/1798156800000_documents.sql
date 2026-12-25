-- Up Migration
CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  realm text NOT NULL,
  name text NOT NULL,
  UNIQUE (realm, name)
);

CREATE TABLE project_access (
  project_id uuid REFERENCES projects NOT NULL,
  user_id text NOT NULL,
  can_read boolean NOT NULL,
  can_write boolean NOT NULL,
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE workflow_runs (
  project_id uuid REFERENCES projects NOT NULL,
  run_id text NOT NULL,
  task_name text NOT NULL,
  PRIMARY KEY (project_id, run_id)
);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid REFERENCES projects NOT NULL,
  kind text NOT NULL CHECK (kind IN ('source','workflow')),
  path text,
  run_id text,
  CHECK ((kind = 'source') = (path IS NOT NULL)),
  CHECK ((kind = 'workflow') = (run_id IS NOT NULL)),
  FOREIGN KEY (project_id, run_id) REFERENCES workflow_runs,
  UNIQUE (project_id, path)
);

CREATE TABLE versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents,
  seq integer NOT NULL CHECK (seq > 0),
  title text NOT NULL,
  content text NOT NULL,
  format text NOT NULL CHECK (format IN ('markdown','text')),
  render_prompt text,
  html text,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revision text,
  directory_path text[] NOT NULL,
  UNIQUE (document_id, seq)
);

CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid UNIQUE NOT NULL REFERENCES versions,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','rendering','ready','failed')),
  attempt integer NOT NULL DEFAULT 0,
  lease_until timestamptz,
  error_code text,
  user_id text NOT NULL,
  realm text NOT NULL,
  request_id text NOT NULL,
  fingerprint text NOT NULL,
  CONSTRAINT one_request UNIQUE (realm, user_id, request_id)
);
