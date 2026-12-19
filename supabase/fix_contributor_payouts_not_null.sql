-- Dec 19 2026: the live contributor_payouts table predates schema.sql and kept
-- two NOT NULLs the app can't satisfy, so every collaborator split failed to
-- record. The app writes amount_owed_cents (never the legacy amount_cents),
-- and a license-sale row carries license_purchase_id instead of purchase_id.
-- Already applied to production. Re-runnable; a no-op on a fresh database.
alter table contributor_payouts alter column purchase_id drop not null;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'contributor_payouts'
      and column_name = 'amount_cents'
  ) then
    alter table public.contributor_payouts alter column amount_cents drop not null;
  end if;
end $$;
