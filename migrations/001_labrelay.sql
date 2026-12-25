-- The same tables as engine/schema.ts, closed to Supabase's public data API. Only the server may read them.
create table if not exists sandboxes (
  id uuid primary key, created_at timestamptz not null default now(), last_tick timestamptz not null default now(),
  clock int not null, rng int not null, next_no int not null default 1041, next_arrival int not null, speed real not null default 1,
  lab_link boolean not null default true, clinic_link boolean not null default true, lose_replies boolean not null default false,
  audit_seq int not null default 0, audit_head text not null default 'start'
);
create table if not exists specimens (
  id uuid primary key, sandbox_id uuid not null references sandboxes on delete cascade,
  lab_no text not null, patient text not null, test text not null, clinic text not null, urgent boolean not null,
  stage text not null check (stage in ('received','testing','sending','checking','delivering','delivered','read')),
  stage_since int not null, next_at int, due_at int, logged_at int not null, tested_at int, read_at int, read_by text,
  result text, flag text check (flag in ('normal','abnormal','critical')), via text,
  unique (sandbox_id, lab_no)
);
create index if not exists specimens_open on specimens (sandbox_id, stage);
create table if not exists outbox (
  id uuid primary key, sandbox_id uuid not null references sandboxes on delete cascade, specimen_id uuid not null references specimens on delete cascade,
  hop text not null check (hop in ('lab','clinic')), control_id text not null, payload text not null, status text not null default 'waiting' check (status in ('waiting','done')),
  attempts int not null default 0, next_try int not null, last_error text, created_at int not null, done_at int,
  unique (sandbox_id, control_id)
);
create index if not exists outbox_waiting on outbox (sandbox_id, status);
create table if not exists inbox (
  sandbox_id uuid not null references sandboxes on delete cascade, control_id text not null, received_at int not null, repeats int not null default 0,
  primary key (sandbox_id, control_id)
);
create table if not exists alerts (
  id uuid primary key, sandbox_id uuid not null references sandboxes on delete cascade, specimen_id uuid not null references specimens on delete cascade,
  stage text not null, level int not null default 1, told text not null, opened_at int not null, last_step int not null, closed_at int, closed_how text
);
create unique index if not exists alerts_one_open on alerts (specimen_id) where closed_at is null;
create table if not exists links (
  id uuid primary key, sandbox_id uuid not null references sandboxes on delete cascade, specimen_id uuid not null references specimens on delete cascade,
  token_hash text not null unique, code_hash text not null, sealed text not null, created_at int not null, expires_at int not null,
  wrong_codes int not null default 0, opened_at int, ended text
);
create table if not exists events (
  id serial primary key, sandbox_id uuid not null references sandboxes on delete cascade, specimen_id uuid references specimens on delete cascade,
  at int not null, text text not null, tone text not null default 'info'
);
create index if not exists events_specimen on events (specimen_id);
create table if not exists audit (
  sandbox_id uuid not null references sandboxes on delete cascade, seq int not null, at int not null,
  actor text not null, action text not null, lab_no text not null default '', hash text not null,
  primary key (sandbox_id, seq)
);

alter table sandboxes enable row level security;
alter table specimens enable row level security;
alter table outbox enable row level security;
alter table inbox enable row level security;
alter table alerts enable row level security;
alter table links enable row level security;
alter table events enable row level security;
alter table audit enable row level security;
revoke all on sandboxes, specimens, outbox, inbox, alerts, links, events, audit from anon, authenticated;
revoke all on sequence events_id_seq from anon, authenticated;
