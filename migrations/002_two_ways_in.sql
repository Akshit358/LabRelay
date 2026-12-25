-- Outside clinics (paper form, secure link) and inside doctors (hospital system), and codes sent only when asked for.
delete from sandboxes; -- every row belongs to a throwaway demo lab
alter table specimens add column doctor text not null default '', add column hold boolean not null default false;
alter table specimens drop constraint specimens_stage_check;
alter table specimens add constraint specimens_stage_check check (stage in ('form','ordered','received','testing','sending','checking','delivering','delivered','read'));
alter table links drop column expires_at, alter column code_hash drop not null;
alter table links add column code_until timestamptz, add column codes_sent int not null default 0, add column made_at timestamptz not null default now(),
  add column expires_at timestamptz not null default now() + interval '24 hours', add column emailed boolean not null default false;
