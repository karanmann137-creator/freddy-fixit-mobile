-- E3 part 2 (2026-12-19), from the fresh review of part 1:
--  · The rule is re-checked INSIDE the same transaction that deletes, so nothing booked between
--    the check and the delete can be destroyed, and a failure half-way deletes nothing.
--  · Requests are scrubbed of personal details, not deleted: deleting them cascaded into
--    recurring_prepayments (payment records). With the profile gone, client_requests.user_id
--    and jobs.client_id become NULL by their existing SET NULL keys.
--  · recurring_prepayments.client_id was ON DELETE CASCADE from profiles: payment records
--    vanished with the account. Now SET NULL, like jobs.
--  · account_deletion_blockers also blocks any job with money in that isn't released or
--    refunded, whatever its status (a cancelled job whose deposit is still in limbo).
-- Applied live via the Supabase MCP from this exact file (re-runnable).

alter table public.recurring_prepayments alter column client_id drop not null;
alter table public.recurring_prepayments drop constraint recurring_prepayments_client_id_fkey,
  add constraint recurring_prepayments_client_id_fkey foreign key (client_id) references public.profiles(id) on delete set null;

-- Called only by the delete-account edge function (service role), after identity is proven
-- from the JWT. Returns the blockers it found ([] = deleted). The auth login is removed by the
-- edge function afterwards (auth.admin.deleteUser); profiles.id → auth.users is CASCADE anyway.
create or replace function public.delete_my_account_data(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  b jsonb;
begin
  if p_user is null then
    raise exception 'delete_my_account_data: no user';
  end if;
  -- Serialise against anything else touching this profile for the rest of the transaction.
  perform 1 from profiles where id = p_user for update;

  b := public.account_deletion_blockers(p_user);
  if jsonb_array_length(b) > 0 then
    return b; -- nothing changed
  end if;

  -- Contact details off the requests. The job record itself (what was done, where, for how
  -- much: job_description, jobs.service_address) is kept for legal and tax records.
  update client_requests
     set first_name = 'Deleted', last_name = null, email = null, phone = null, location = null,
         locations = null, preferred_schedule = null, business_name = null, photo_path = null,
         vehicle_details = null
   where user_id = p_user;

  -- Messages they sent (denormalised text the cascade would leave behind).
  delete from messages where sender_id = p_user;

  -- The profile: CASCADE removes their own rows (contractor profile, portfolio, bids, reviews,
  -- notifications, reads); SET NULL unlinks the records that outlive them (jobs, contracts,
  -- claims, prepayments, requests).
  delete from profiles where id = p_user;

  return '[]'::jsonb;
end;
$$;

revoke all on function public.delete_my_account_data(uuid) from public, anon, authenticated;
grant execute on function public.delete_my_account_data(uuid) to service_role;
comment on function public.delete_my_account_data(uuid) is
  'E3: service role only (delete-account edge fn). Re-checks account_deletion_blockers and deletes in one transaction.';
