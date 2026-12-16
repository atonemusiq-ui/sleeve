-- Fyby Step 1: song rights, split approvals, mechanicals ledger.
-- Adds new tables and functions only. Does not change existing tables or take songs off sale.

create table public.mechanical_rates (
  year int primary key,
  per_work_cents numeric(6,2) not null,
  per_minute_cents numeric(6,2) not null
);
insert into public.mechanical_rates values (2026, 13.1, 2.52), (2027, 13.6, 2.62);

create table public.track_rights (
  track_id uuid primary key references public.tracks(id) on delete cascade,
  song_type text not null default 'original'
    check (song_type in ('original','cover','public_domain')),
  has_samples boolean not null default false,
  isrc text check (isrc ~ '^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$'),
  iswc text check (iswc ~ '^T[0-9]{10}$'),
  license_path text,
  license_status text not null default 'not_needed'
    check (license_status in ('not_needed','needed','approved','rejected')),
  split_version int not null default 0,
  status text not null default 'draft'
    check (status in ('legacy','draft','awaiting_approval','disputed','needs_review','cleared')),
  attested_by uuid,
  attested_at timestamptz,
  updated_at timestamptz not null default now()
);

create table public.track_writers (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references public.tracks(id) on delete cascade,
  split_version int not null,
  legal_name text not null,
  email text,
  is_artist boolean not null default false,
  share_percent numeric(6,3) not null check (share_percent > 0 and share_percent <= 100),
  pro text,
  ipi text,
  publisher text,
  created_at timestamptz not null default now(),
  check (is_artist or email is not null)
);
create index on public.track_writers (track_id, split_version);

create table public.split_approvals (
  writer_id uuid primary key references public.track_writers(id) on delete cascade,
  token_hash text not null unique,
  decision text not null default 'pending' check (decision in ('pending','approved','disputed')),
  signed_name text,
  decided_at timestamptz
);

create table public.mechanical_ledger (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references public.purchases(id) on delete restrict,
  track_id uuid not null references public.tracks(id) on delete restrict,
  writer_id uuid references public.track_writers(id) on delete restrict,
  writer_name text not null,
  entry_type text not null default 'sale' check (entry_type in ('sale','reversal')),
  rate_year int not null,
  song_rate_cents numeric(10,4) not null,
  share_percent numeric(6,3) not null,
  amount_cents numeric(10,4) not null,
  status text not null check (status in ('owed','self_held','unallocated','paid','reversed')),
  length_missing boolean not null default false,
  created_at timestamptz not null default now(),
  unique nulls not distinct (purchase_id, writer_id, entry_type)
);

-- Rate for one copy: the larger of per-song or per-minute, partial minutes rounded up.
create function public.mechanical_rate_for(p_seconds int, p_year int)
returns numeric language plpgsql stable set search_path = public as $$
declare r mechanical_rates;
begin
  select * into r from mechanical_rates where year = p_year;
  if not found then raise exception 'No mechanical rate entered for %', p_year; end if;
  return greatest(r.per_work_cents, ceil(coalesce(p_seconds,0) / 60.0) * r.per_minute_cents);
end $$;

create function public.refresh_track_rights(p_track uuid)
returns text language plpgsql set search_path = public as $$
declare r track_rights; s text;
begin
  select * into r from track_rights where track_id = p_track for update;
  if not found then raise exception 'No rights record for this song'; end if;
  if r.split_version = 0 then return r.status; end if;
  if exists (select 1 from split_approvals a join track_writers w on w.id = a.writer_id
             where w.track_id = p_track and w.split_version = r.split_version and a.decision = 'disputed')
    then s := 'disputed';
  elsif exists (select 1 from split_approvals a join track_writers w on w.id = a.writer_id
             where w.track_id = p_track and w.split_version = r.split_version and a.decision = 'pending')
    then s := 'awaiting_approval';
  elsif (r.song_type = 'cover' or r.has_samples) and r.license_status <> 'approved'
    then s := 'needs_review';
  else s := 'cleared';
  end if;
  update track_rights set status = s, updated_at = now() where track_id = p_track;
  return s;
end $$;

-- Saves a full set of writers as a new version. Old versions are kept as history.
create function public.save_track_writers(p_track uuid, p_user uuid, p_writers jsonb)
returns text language plpgsql set search_path = public as $$
declare v int; w jsonb; wid uuid; total numeric;
begin
  select coalesce(sum((x->>'share_percent')::numeric), 0) into total
  from jsonb_array_elements(p_writers) x;
  if total <> 100 then raise exception 'Writer shares must total 100 (now %)', total; end if;
  update track_rights set split_version = split_version + 1, attested_by = p_user,
    attested_at = now() where track_id = p_track returning split_version into v;
  if not found then raise exception 'No rights record for this song'; end if;
  for w in select * from jsonb_array_elements(p_writers) loop
    insert into track_writers (track_id, split_version, legal_name, email, is_artist,
                               share_percent, pro, ipi, publisher)
    values (p_track, v, w->>'legal_name', lower(w->>'email'), coalesce((w->>'is_artist')::boolean, false),
            (w->>'share_percent')::numeric, w->>'pro', w->>'ipi', w->>'publisher')
    returning id into wid;
    if not coalesce((w->>'is_artist')::boolean, false) then
      insert into split_approvals (writer_id, token_hash) values (wid, w->>'token_hash');
    end if;
  end loop;
  return refresh_track_rights(p_track);
end $$;

create function public.decide_split(p_token_hash text, p_decision text, p_signed_name text)
returns text language plpgsql set search_path = public as $$
declare t uuid;
begin
  if p_decision not in ('approved','disputed') then raise exception 'Invalid decision'; end if;
  update split_approvals a set decision = p_decision, signed_name = p_signed_name, decided_at = now()
  from track_writers w join track_rights r on r.track_id = w.track_id
  where a.writer_id = w.id and a.token_hash = p_token_hash and a.decision = 'pending'
    and w.split_version = r.split_version
  returning w.track_id into t;
  if t is null then raise exception 'This approval link is no longer valid'; end if;
  return refresh_track_rights(t);
end $$;

create function public.is_track_sellable(p_track uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from track_rights where track_id = p_track and status in ('legacy','cleared'));
$$;

-- Safe to call twice for the same sale.
create function public.record_mechanicals(p_purchase uuid)
returns int language plpgsql set search_path = public as $$
declare p purchases; secs int; yr int; rate numeric; v int; n int;
begin
  select * into p from purchases where id = p_purchase and status = 'complete';
  if not found then return 0; end if;
  if exists (select 1 from mechanical_ledger where purchase_id = p.id) then return 0; end if;
  select fingerprint_duration into secs from tracks where id = p.track_id;
  yr := extract(year from p.created_at at time zone 'America/Los_Angeles');
  rate := mechanical_rate_for(secs, yr);
  select split_version into v from track_rights where track_id = p.track_id;
  insert into mechanical_ledger (purchase_id, track_id, writer_id, writer_name, rate_year,
    song_rate_cents, share_percent, amount_cents, status, length_missing)
  select p.id, p.track_id, w.id, w.legal_name, yr, rate, w.share_percent,
         rate * w.share_percent / 100, case when w.is_artist then 'self_held' else 'owed' end, secs is null
  from track_writers w where w.track_id = p.track_id and w.split_version = v
  on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then
    insert into mechanical_ledger (purchase_id, track_id, writer_name, rate_year,
      song_rate_cents, share_percent, amount_cents, status, length_missing)
    values (p.id, p.track_id, 'Writers not entered', yr, rate, 100, rate, 'unallocated', secs is null)
    on conflict do nothing;
    get diagnostics n = row_count;
  end if;
  return n;
end $$;

-- For refunds and disputes: adds matching negative lines, never erases history.
create function public.reverse_mechanicals(p_purchase uuid)
returns int language plpgsql set search_path = public as $$
declare n int;
begin
  insert into mechanical_ledger (purchase_id, track_id, writer_id, writer_name, entry_type, rate_year,
    song_rate_cents, share_percent, amount_cents, status, length_missing)
  select purchase_id, track_id, writer_id, writer_name, 'reversal', rate_year,
         song_rate_cents, share_percent, -amount_cents, 'reversed', length_missing
  from mechanical_ledger where purchase_id = p_purchase and entry_type = 'sale'
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- Songs already on Fyby keep selling while artists fill in their rights.
insert into public.track_rights (track_id, status) select id, 'legacy' from public.tracks;

-- Lock down: artists can read their own records; only Fyby's server can write.
alter table public.mechanical_rates enable row level security;
alter table public.track_rights enable row level security;
alter table public.track_writers enable row level security;
alter table public.split_approvals enable row level security;
alter table public.mechanical_ledger enable row level security;
revoke all on public.mechanical_rates, public.track_rights, public.track_writers,
  public.split_approvals, public.mechanical_ledger from anon, authenticated;
grant select on public.mechanical_rates, public.track_rights, public.track_writers,
  public.mechanical_ledger to authenticated;
grant all on public.mechanical_rates, public.track_rights, public.track_writers,
  public.split_approvals, public.mechanical_ledger to service_role;

create policy "signed-in users read rates" on public.mechanical_rates
  for select to authenticated using (true);
create policy "artists read own rights" on public.track_rights for select to authenticated
  using (track_id in (select t.id from tracks t join artists a on a.id = t.artist_id where a.user_id = auth.uid()));
create policy "artists read own writers" on public.track_writers for select to authenticated
  using (track_id in (select t.id from tracks t join artists a on a.id = t.artist_id where a.user_id = auth.uid()));
create policy "artists read own ledger" on public.mechanical_ledger for select to authenticated
  using (track_id in (select t.id from tracks t join artists a on a.id = t.artist_id where a.user_id = auth.uid()));

revoke execute on function public.mechanical_rate_for(int,int), public.refresh_track_rights(uuid),
  public.save_track_writers(uuid,uuid,jsonb), public.decide_split(text,text,text),
  public.is_track_sellable(uuid), public.record_mechanicals(uuid), public.reverse_mechanicals(uuid)
  from public, anon, authenticated;
grant execute on function public.mechanical_rate_for(int,int), public.refresh_track_rights(uuid),
  public.save_track_writers(uuid,uuid,jsonb), public.decide_split(text,text,text),
  public.is_track_sellable(uuid), public.record_mechanicals(uuid), public.reverse_mechanicals(uuid)
  to service_role;
