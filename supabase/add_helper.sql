-- Ask Fyby helper (app/api/helper). Added Dec 4 2026.
-- One row per question asked, with the answer given and whether the person
-- found it helpful. Lets the team see what confuses people and which answers
-- missed. Only the server (service role) reads or writes it. Re-runnable.

create table if not exists public.helper_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  role text not null default 'visitor',
  page text,
  question text not null,
  answer text not null,
  helpful boolean,
  created_at timestamptz not null default now()
);

create index if not exists helper_messages_created_at_idx on public.helper_messages (created_at desc);

alter table public.helper_messages enable row level security;
revoke all on table public.helper_messages from anon, authenticated;

-- Handy views for the team, to run in the SQL editor:
--   Most common recent questions:
--     select question, count(*) from helper_messages
--     where created_at > now() - interval '30 days'
--     group by question order by count(*) desc limit 50;
--   Answers people said weren't helpful:
--     select created_at, page, question, answer from helper_messages
--     where helpful = false order by created_at desc;
