-- E3: account deletion rules (owner, 2026-12-19).
-- "Don't allow account deletion if money is owed or if there is an open job; only allow it
--  once every step of a problem/report has been followed."
--
-- 1. account_deletion_blockers(): the ONE rule. The delete-account edge function refuses
--    with 409 while it returns anything; the app and the website show the same list first.
-- 2. Signed contracts and claims outlive the account. Their profile FKs were NO ACTION, so
--    deleting any profile that ever signed a contract or was party to a claim failed with
--    an FK error (nobody who ever hired or was hired could delete). They become SET NULL:
--    the record stays (it keeps its own signature names / declarant name), the link goes.
--
-- Applied live via the Supabase MCP from this exact file (re-runnable: every statement is idempotent). Copy into the web repo's
-- supabase/migrations once Claude has push access there (the web repo is the migration home).

-- ---------------------------------------------------------------- 2. records outlive the account
alter table public.disputes alter column client_id drop not null;

alter table public.disputes drop constraint disputes_client_id_fkey,
  add constraint disputes_client_id_fkey foreign key (client_id) references public.profiles(id) on delete set null;
alter table public.disputes drop constraint disputes_contractor_id_fkey,
  add constraint disputes_contractor_id_fkey foreign key (contractor_id) references public.profiles(id) on delete set null;
alter table public.job_contracts drop constraint job_contracts_client_id_fkey,
  add constraint job_contracts_client_id_fkey foreign key (client_id) references public.profiles(id) on delete set null;
alter table public.job_contracts drop constraint job_contracts_contractor_id_fkey,
  add constraint job_contracts_contractor_id_fkey foreign key (contractor_id) references public.profiles(id) on delete set null;

-- ---------------------------------------------------------------- 1. the rule
-- Returns [] when the account may be deleted, else one entry per blocker:
--   { code, message, job_id?, request_id? }   (codes: open_job, open_request, active_plan,
--   money_owed, money_held_stage, money_held_prepay, open_claim, open_report)
-- A signed-in caller always gets THEIR OWN answer (p_user is ignored). Only a caller with no
-- auth.uid() (the edge function's service-role client) may name the user.
create or replace function public.account_deletion_blockers(p_user uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  uid uuid := coalesce(auth.uid(), p_user);
  out jsonb := '[]'::jsonb;
begin
  if uid is null then
    raise exception 'account_deletion_blockers: no user';
  end if;

  -- Open job, either side: work booked or under way.
  out := out || coalesce((
    select jsonb_agg(jsonb_build_object('code', 'open_job', 'job_id', j.id,
      'message', 'A job is still open. Finish it, or cancel it, before you delete your account.'))
    from jobs j
    where (j.client_id = uid or j.contractor_id = uid)
      and j.status in ('assigned', 'scheduled', 'in_progress', 'pending_confirmation')), '[]'::jsonb);

  -- Open request (client): posted and not yet finished or cancelled.
  out := out || coalesce((
    select jsonb_agg(jsonb_build_object('code', 'open_request', 'request_id', r.id,
      'message', 'You have an open request. Cancel it first, or let it finish.'))
    from client_requests r
    where r.user_id = uid and r.status in ('pending', 'matched', 'in_progress')), '[]'::jsonb);

  -- A recurring plan that will book more visits.
  out := out || coalesce((
    select jsonb_agg(jsonb_build_object('code', 'active_plan', 'request_id', r.id,
      'message', 'A recurring plan is still running. End the plan first.'))
    from client_requests r
    where r.user_id = uid and coalesce(r.recurring, false)
      and r.recurring_plan_status in ('active', 'paused') and r.status <> 'cancelled'), '[]'::jsonb);

  -- Money owed or in flight on a job, either side: a payment processing, held, disputed or
  -- refund pending; a finished job not settled or not fully paid; or money in limbo.
  out := out || coalesce((
    select jsonb_agg(jsonb_build_object('code', 'money_owed', 'job_id', j.id,
      'message', 'Money on a job isn''t settled yet (a payment, balance, payout or refund). Wait until it is, or contact us.'))
    from jobs j
    where (j.client_id = uid or j.contractor_id = uid)
      and (
        j.payment_status in ('processing', 'held', 'disputed')
        -- (a staged job's money lives on job_milestones, never on the job row: money_held_stage
        -- covers it, and a job with no charge has nothing to settle)
        or (j.status = 'completed' and not coalesce(j.is_milestone, false) and coalesce(j.total_charged, j.amount, 0) > 0
            and coalesce(j.payment_status, 'unpaid') not in ('released', 'refunded'))
        or (j.status = 'completed' and coalesce(j.payment_status, '') <> 'refunded'
            and j.total_charged is not null and coalesce(j.funded_amount, 0) < j.total_charged - 0.01)
        -- money in, whatever the job's status, and neither paid out nor refunded (e.g. a cancelled
        -- job whose deposit is still in limbo)
        or (coalesce(j.funded_amount, 0) > 0 and coalesce(j.payment_status, 'unpaid') not in ('released', 'refunded'))
      )), '[]'::jsonb);

  -- A stage payment funded and not yet released or refunded (both are terminal).
  out := out || coalesce((
    select jsonb_agg(distinct jsonb_build_object('code', 'money_held_stage', 'job_id', j.id,
      'message', 'A stage payment is still held. It needs to be released or refunded first.'))
    from job_milestones m join jobs j on j.id = m.job_id
    where (j.client_id = uid or j.contractor_id = uid)
      and m.status in ('funded', 'completed', 'disputed')), '[]'::jsonb);

  -- Prepaid visits still held.
  out := out || coalesce((
    select jsonb_agg(jsonb_build_object('code', 'money_held_prepay', 'request_id', p.plan_request_id,
      'message', 'Prepaid visits are still held. Use them, or have them refunded, first.'))
    from recurring_prepayments p
    where (p.client_id = uid or p.contractor_id = uid)
      and p.status in ('pending', 'held', 'partially_released')), '[]'::jsonb);

  -- A claim (problem report) not yet through every step: still open = not decided.
  out := out || coalesce((
    select jsonb_agg(jsonb_build_object('code', 'open_claim', 'job_id', d.job_id,
      'message', 'A problem report is still being reviewed. It has to be resolved first.'))
    from disputes d
    where (d.client_id = uid or d.contractor_id = uid) and d.status = 'open'), '[]'::jsonb);

  -- A reported message (Apple 1.2 report/block) not yet resolved, made by or about this person.
  -- Deleting mid-review would end the review without an outcome.
  out := out || coalesce((
    select jsonb_agg(jsonb_build_object('code', 'open_report', 'job_id', r.job_id,
      'message', 'A message report is still being reviewed. We''ll finish it first.'))
    from message_reports r
    where (r.reporter_id = uid or r.reported_id = uid) and r.resolved_at is null), '[]'::jsonb);

  return out;
end;
$$;

revoke all on function public.account_deletion_blockers(uuid) from public, anon;
grant execute on function public.account_deletion_blockers(uuid) to authenticated, service_role;

comment on function public.account_deletion_blockers(uuid) is
  'E3 (owner 2026-12-19): [] = the account may be deleted; else why not. The only deletion rule: delete-account, the app and the web all read it.';
