-- Up Migration
ALTER TABLE jobs ADD COLUMN deploy_interruptions integer NOT NULL DEFAULT 0;
