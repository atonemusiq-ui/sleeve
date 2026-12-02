-- Hide internal track columns from the public API (anon + signed-in users).
-- Applied Dec 2 2026. Re-runnable.
--
-- tracks rows stay publicly readable (the storefront needs them), but these
-- columns are internal and are only read server-side with the service-role
-- client:
--   verification_note, frozen_reason   -- moderation notes
--   audio_fingerprint, fingerprint_duration -- duplicate detection
--   audio_path, audio_url               -- private file locations
--
-- IMPORTANT for future migrations: because SELECT is now granted per column,
-- a NEW column added to tracks is NOT readable by anon/authenticated until
-- you grant it:  grant select (new_col) on public.tracks to anon, authenticated;
-- UPDATE/INSERT privileges (and RLS) are unchanged.

do $$
declare
  hidden text[] := array['verification_note','frozen_reason','audio_fingerprint',
                         'fingerprint_duration','audio_path','audio_url'];
  cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'tracks'
     and column_name <> all (hidden);

  execute 'revoke select on public.tracks from anon, authenticated';
  execute format('grant select (%s) on public.tracks to anon, authenticated', cols);
end $$;
