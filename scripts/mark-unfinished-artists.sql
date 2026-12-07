-- Mark existing artists who haven't finished setting up as "resume"
-- (lib/onboarding.ts). On their next login they're sent to /welcome, which
-- opens on their first unfinished step. Their public page stays visible.
--
-- Run once, by hand, in the Supabase SQL editor. Review the SELECT first.
-- Skips anyone already flagged (pending/resume/done), unconfirmed test
-- accounts named "Test", and the admin's own accounts.
--
-- Stripe status isn't in the database: an artist with a stripe_account_id
-- whose Stripe setup is still restricted must be added by user id (check in
-- the Stripe dashboard). On 2026-12-07 that was Mibrand Rose.

-- 1) Review
select a.user_id, p.display_name, a.bio_photo_url is not null as photo,
       (select count(*) from tracks t where t.artist_id = a.id) as tracks,
       a.stripe_account_id is not null as stripe_started
from artists a
join auth.users u on u.id = a.user_id
left join profiles p on p.id = a.user_id
where u.raw_app_meta_data->>'onboarding' is null
  and (a.bio_photo_url is null
       or not exists (select 1 from tracks t where t.artist_id = a.id)
       or a.stripe_account_id is null);

-- 2) Apply (edit the exclusions to match the review)
-- update auth.users u
-- set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || '{"onboarding":"resume"}'::jsonb
-- where u.id in (...user ids from the review...);
