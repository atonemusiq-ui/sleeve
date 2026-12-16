-- Only Fyby's server (an admin decision, or the paid-review webhook) can
-- change a song's Verified Human+AI status. Before this, the trigger only
-- protected the frozen columns, so an artist could mark their own song
-- approved through the API.
create or replace function public.protect_track_moderation_columns()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.frozen := false;
      new.frozen_reason := null;
      new.frozen_at := null;
      new.verification_status := 'none';
      new.verification_requested_at := null;
      new.verification_decided_at := null;
    else
      new.frozen := old.frozen;
      new.frozen_reason := old.frozen_reason;
      new.frozen_at := old.frozen_at;
      new.verification_status := old.verification_status;
      new.verification_requested_at := old.verification_requested_at;
      new.verification_decided_at := old.verification_decided_at;
    end if;
  end if;
  return new;
end;
$function$;
