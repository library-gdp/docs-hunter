create table if not exists auth_accounts (
  id uuid primary key default gen_random_uuid(),
  realm text not null, username text unique not null,
  salt bytea not null, password_hash bytea not null
);
create table if not exists auth_throttle (
  bucket text primary key, until_at timestamptz not null, attempts int not null
);
create table if not exists auth_clients (
  id text primary key, metadata jsonb not null
);
create table if not exists auth_flows (
  id text primary key, payload jsonb not null,
  expires timestamptz not null default now() + interval '10 minutes'
);
create table if not exists auth_logins (
  id text primary key, account uuid not null references auth_accounts,
  expires timestamptz not null default now() + interval '12 hours'
);
create table if not exists auth_codes (
  hash text primary key, login text not null references auth_logins on delete cascade,
  grant_data jsonb not null,
  expires timestamptz not null default now() + interval '90 seconds'
);
create table if not exists auth_tokens (
  id uuid primary key default gen_random_uuid(),
  hash text unique not null, account uuid not null references auth_accounts,
  login text not null, client_id text not null, client_name text not null,
  target text not null check (target in ('web','mcp')),
  resource text not null, scopes text[] not null,
  issued timestamptz not null default now(), expires timestamptz not null,
  last_used timestamptz, revoked timestamptz,
  session_hash text unique, session_key text, csrf text
);
create index if not exists auth_tokens_by_account on auth_tokens(account);
