alter table public.release_qa_metered_accounts
  add column subscription_status text;

update public.release_qa_metered_accounts
set subscription_status = case when active then 'active' else 'canceled' end
where subscription_status is null;

alter table public.release_qa_metered_accounts
  alter column subscription_status set not null;

alter table public.release_qa_metered_accounts
  add constraint release_qa_metered_accounts_status_check
  check (subscription_status in ('active', 'trialing', 'past_due', 'unpaid', 'canceled', 'incomplete', 'incomplete_expired', 'paused'));

alter table public.release_qa_metered_accounts
  add constraint release_qa_metered_accounts_active_check
  check ((active and subscription_status = 'active') or (not active and subscription_status <> 'active'));

create table public.release_qa_credit_balances (
  workspace_id uuid primary key references public.release_qa_workspaces(id),
  available integer not null default 0 check (available >= 0),
  held integer not null default 0 check (held >= 0)
);

create table public.release_qa_credit_ledger (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.release_qa_workspaces(id),
  kind text not null check (kind in ('grant', 'hold', 'release', 'spend', 'clawback')),
  credits integer not null check (credits between 1 and 10000),
  operation_id uuid,
  stripe_session_id text unique check (stripe_session_id is null or stripe_session_id ~ '^cs_test_[A-Za-z0-9]+$'),
  stripe_payment_intent_id text unique check (stripe_payment_intent_id is null or stripe_payment_intent_id ~ '^pi_[A-Za-z0-9]+$'),
  stripe_refund_id text unique,
  created_at timestamptz not null default now()
);

create index release_qa_credit_ledger_workspace on public.release_qa_credit_ledger (workspace_id, created_at);
create index release_qa_credit_ledger_operation on public.release_qa_credit_ledger (operation_id);

create table public.release_qa_credit_refunds (
  refund_key text primary key,
  payment_intent text not null,
  credits integer not null check (credits >= 0),
  shortfall integer not null check (shortfall >= 0),
  created_at timestamptz not null default now()
);

create table public.release_qa_ai_operations (
  operation_id uuid primary key,
  workspace_id uuid not null references public.release_qa_workspaces(id),
  actor_id uuid not null,
  kind text not null check (kind = 'grammar_review'),
  status text not null check (status in ('running', 'succeeded', 'failed')),
  credit_cost integer not null check (credit_cost between 0 and 10000),
  reserved_credits integer not null check (reserved_credits between 1 and 10000),
  billing_path text not null check (billing_path in ('prepaid', 'meter')),
  billing_status text not null check (billing_status in ('not_billable', 'reserved', 'settled', 'pending_delivery', 'needs_reconciliation')),
  input jsonb not null,
  input_hash text not null check (input_hash ~ '^[0-9a-f]{64}$'),
  result jsonb,
  error text,
  claimed_at timestamptz not null default now(),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'failed') = (error is not null)),
  check ((status = 'succeeded') = (result is not null)),
  check (
    (status = 'failed' and credit_cost = 0 and billing_status = 'not_billable')
    or (status = 'running' and credit_cost = reserved_credits and billing_status = 'reserved' and result is null and error is null)
    or (status = 'succeeded' and credit_cost = reserved_credits and error is null and (
      (billing_path = 'prepaid' and billing_status = 'settled')
      or (billing_path = 'meter' and billing_status in ('pending_delivery', 'settled', 'needs_reconciliation'))
    ))
  )
);

create index release_qa_ai_operations_billing on public.release_qa_ai_operations (workspace_id, billing_status);

create table public.release_qa_credit_checkout (
  attempt_id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.release_qa_workspaces(id),
  pack_id text not null,
  credits integer not null,
  checkout_id text unique check (checkout_id is null or checkout_id ~ '^cs_test_[A-Za-z0-9]+$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  check ((pack_id = 'pack_100' and credits = 100) or (pack_id = 'pack_500' and credits = 500))
);

create index release_qa_credit_checkout_workspace on public.release_qa_credit_checkout (workspace_id, created_at desc);

alter table public.release_qa_credit_balances enable row level security;
alter table public.release_qa_credit_ledger enable row level security;
alter table public.release_qa_credit_refunds enable row level security;
alter table public.release_qa_ai_operations enable row level security;
alter table public.release_qa_credit_checkout enable row level security;

revoke all on public.release_qa_credit_balances, public.release_qa_credit_ledger, public.release_qa_credit_refunds,
  public.release_qa_ai_operations, public.release_qa_credit_checkout from public, anon, authenticated;
grant select, insert, update, delete on public.release_qa_credit_balances, public.release_qa_credit_ledger,
  public.release_qa_credit_refunds, public.release_qa_ai_operations, public.release_qa_credit_checkout to service_role;

create function public.release_qa_ai_operation_state(p_operation uuid, p_claimed boolean)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'operation_id', operation_id,
    'status', status,
    'credit_cost', credit_cost,
    'billing_path', billing_path,
    'billing_status', billing_status,
    'result', result,
    'error', error,
    'claimed', p_claimed
  )
  from public.release_qa_ai_operations
  where operation_id = p_operation;
$$;

create function public.release_qa_begin_ai_operation(
  p_workspace uuid, p_actor uuid, p_operation uuid, p_kind text, p_cost integer, p_input jsonb, p_input_hash text
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_available integer;
  v_meter boolean;
  v_operation public.release_qa_ai_operations;
  v_claimed boolean := false;
  v_path text;
begin
  if p_kind <> 'grammar_review' or p_cost < 1 or p_cost > 10000 or p_input_hash !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_input) <> 'object' then
    raise exception 'invalid_operation';
  end if;
  if not exists (
    select 1 from public.release_qa_workspace_members
    where workspace_id = p_workspace and user_id = p_actor
  ) then
    raise exception 'not_a_member';
  end if;

  insert into public.release_qa_credit_balances (workspace_id) values (p_workspace)
  on conflict (workspace_id) do nothing;

  select available into v_available
  from public.release_qa_credit_balances
  where workspace_id = p_workspace
  for update;

  select * into v_operation
  from public.release_qa_ai_operations
  where operation_id = p_operation
  for update;

  if found then
    if v_operation.workspace_id <> p_workspace or v_operation.input_hash <> p_input_hash or v_operation.kind <> p_kind then
      raise exception 'operation_conflict';
    end if;
    if v_operation.status = 'running' and v_operation.claimed_at <= now() - interval '2 minutes' then
      update public.release_qa_ai_operations
      set claimed_at = now()
      where operation_id = p_operation;
      v_claimed := true;
    end if;
    return public.release_qa_ai_operation_state(p_operation, v_claimed);
  end if;

  select exists (
    select 1 from public.release_qa_metered_accounts
    where workspace_id = p_workspace and active
  ) into v_meter;

  if v_available >= p_cost then
    v_path := 'prepaid';
    update public.release_qa_credit_balances
    set available = available - p_cost, held = held + p_cost
    where workspace_id = p_workspace;
    insert into public.release_qa_credit_ledger (workspace_id, kind, credits, operation_id)
    values (p_workspace, 'hold', p_cost, p_operation);
  elsif v_meter then
    v_path := 'meter';
  else
    raise exception 'insufficient_credits';
  end if;

  begin
    insert into public.release_qa_ai_operations (
      operation_id, workspace_id, actor_id, kind, status, credit_cost, reserved_credits,
      billing_path, billing_status, input, input_hash
    ) values (
      p_operation, p_workspace, p_actor, p_kind, 'running', p_cost, p_cost,
      v_path, 'reserved', p_input, p_input_hash
    );
  exception when unique_violation then
    raise exception 'operation_conflict';
  end;
  return public.release_qa_ai_operation_state(p_operation, true);
end;
$$;

create function public.release_qa_commit_ai_operation(p_operation uuid, p_result jsonb)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_operation public.release_qa_ai_operations;
begin
  if jsonb_typeof(p_result) <> 'object' then
    raise exception 'invalid_operation';
  end if;
  select * into v_operation from public.release_qa_ai_operations where operation_id = p_operation for update;
  if not found then
    raise exception 'operation_missing';
  end if;
  if v_operation.status = 'succeeded' then
    return public.release_qa_ai_operation_state(p_operation, false);
  end if;
  if v_operation.status <> 'running' then
    raise exception 'operation_conflict';
  end if;
  if v_operation.billing_path = 'prepaid' then
    update public.release_qa_credit_balances
    set held = held - v_operation.reserved_credits
    where workspace_id = v_operation.workspace_id and held >= v_operation.reserved_credits;
    if not found then
      raise exception 'hold_missing';
    end if;
    insert into public.release_qa_credit_ledger (workspace_id, kind, credits, operation_id)
    values (v_operation.workspace_id, 'spend', v_operation.reserved_credits, p_operation);
  end if;
  update public.release_qa_ai_operations
  set status = 'succeeded',
      result = p_result,
      credit_cost = reserved_credits,
      billing_status = case when billing_path = 'meter' then 'pending_delivery' else 'settled' end,
      completed_at = now(),
      error = null
  where operation_id = p_operation;
  return public.release_qa_ai_operation_state(p_operation, false);
end;
$$;

create function public.release_qa_fail_ai_operation(p_operation uuid, p_error text)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_operation public.release_qa_ai_operations;
begin
  select * into v_operation from public.release_qa_ai_operations where operation_id = p_operation for update;
  if not found then
    raise exception 'operation_missing';
  end if;
  if v_operation.status <> 'running' then
    return public.release_qa_ai_operation_state(p_operation, false);
  end if;
  if v_operation.billing_path = 'prepaid' then
    update public.release_qa_credit_balances
    set held = held - v_operation.reserved_credits,
        available = available + v_operation.reserved_credits
    where workspace_id = v_operation.workspace_id and held >= v_operation.reserved_credits;
    if not found then
      raise exception 'hold_missing';
    end if;
    insert into public.release_qa_credit_ledger (workspace_id, kind, credits, operation_id)
    values (v_operation.workspace_id, 'release', v_operation.reserved_credits, p_operation);
  end if;
  update public.release_qa_ai_operations
  set status = 'failed',
      credit_cost = 0,
      billing_status = 'not_billable',
      result = null,
      error = left(coalesce(nullif(btrim(p_error), ''), 'The AI review failed.'), 500),
      completed_at = now()
  where operation_id = p_operation;
  return public.release_qa_ai_operation_state(p_operation, false);
end;
$$;

create function public.release_qa_abort_ai_operation(p_operation uuid)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_operation public.release_qa_ai_operations;
begin
  select * into v_operation from public.release_qa_ai_operations where operation_id = p_operation for update;
  if not found or v_operation.status <> 'running' then
    return;
  end if;
  if v_operation.billing_path = 'prepaid' then
    update public.release_qa_credit_balances
    set held = held - v_operation.reserved_credits,
        available = available + v_operation.reserved_credits
    where workspace_id = v_operation.workspace_id and held >= v_operation.reserved_credits;
    if not found then
      raise exception 'hold_missing';
    end if;
    insert into public.release_qa_credit_ledger (workspace_id, kind, credits, operation_id)
    values (v_operation.workspace_id, 'release', v_operation.reserved_credits, p_operation);
  end if;
  delete from public.release_qa_ai_operations where operation_id = p_operation;
end;
$$;

create function public.release_qa_set_ai_billing_status(p_operation uuid, p_status text)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  if p_status not in ('settled', 'needs_reconciliation') then
    raise exception 'invalid_billing_status';
  end if;
  update public.release_qa_ai_operations
  set billing_status = p_status
  where operation_id = p_operation
    and billing_path = 'meter'
    and status = 'succeeded'
    and (
      (billing_status = 'pending_delivery' and p_status in ('settled', 'needs_reconciliation'))
      or (billing_status = 'needs_reconciliation' and p_status = 'settled')
    );
  return found;
end;
$$;

create function public.release_qa_grant_credits(
  p_workspace uuid, p_session text, p_payment_intent text, p_credits integer
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_session !~ '^cs_test_[A-Za-z0-9]+$' or p_credits < 1 or p_credits > 10000
    or (p_payment_intent is not null and p_payment_intent !~ '^pi_[A-Za-z0-9]+$') then
    raise exception 'invalid_grant';
  end if;
  if not exists (select 1 from public.release_qa_workspaces where id = p_workspace) then
    raise exception 'not_a_member';
  end if;
  begin
    insert into public.release_qa_credit_ledger (workspace_id, kind, credits, stripe_session_id, stripe_payment_intent_id)
    values (p_workspace, 'grant', p_credits, p_session, p_payment_intent)
    returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('granted', false);
  end;
  insert into public.release_qa_credit_balances (workspace_id, available, held)
  values (p_workspace, p_credits, 0)
  on conflict (workspace_id) do update
  set available = public.release_qa_credit_balances.available + excluded.available;
  return jsonb_build_object('granted', true);
end;
$$;

create function public.release_qa_refund_credits(p_payment_intent text, p_refund_key text, p_target integer)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_workspace uuid;
  v_granted integer;
  v_already integer;
  v_available integer;
  v_delta integer;
  v_claw integer;
begin
  if p_payment_intent !~ '^pi_[A-Za-z0-9]+$' or char_length(p_refund_key) < 3 or char_length(p_refund_key) > 255
    or p_target < 0 or p_target > 10000 then
    raise exception 'invalid_grant';
  end if;
  if exists (select 1 from public.release_qa_credit_refunds where refund_key = p_refund_key) then
    return jsonb_build_object('applied', true, 'replay', true, 'shortfall', 0);
  end if;
  select workspace_id, credits into v_workspace, v_granted
  from public.release_qa_credit_ledger
  where stripe_payment_intent_id = p_payment_intent and kind = 'grant';
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'unknown_payment');
  end if;
  select available into v_available
  from public.release_qa_credit_balances
  where workspace_id = v_workspace
  for update;
  if not found then
    v_available := 0;
  end if;
  select coalesce(sum(credits), 0)::integer into v_already
  from public.release_qa_credit_refunds
  where payment_intent = p_payment_intent;
  v_delta := greatest(p_target - v_already, 0);
  v_claw := least(v_delta, coalesce(v_available, 0));
  if v_claw > 0 then
    update public.release_qa_credit_balances
    set available = available - v_claw
    where workspace_id = v_workspace;
    insert into public.release_qa_credit_ledger (workspace_id, kind, credits, stripe_payment_intent_id, stripe_refund_id)
    values (v_workspace, 'clawback', v_claw, null, p_refund_key);
  end if;
  insert into public.release_qa_credit_refunds (refund_key, payment_intent, credits, shortfall)
  values (p_refund_key, p_payment_intent, v_delta, v_delta - v_claw);
  return jsonb_build_object('applied', true, 'replay', false, 'shortfall', v_delta - v_claw, 'clawed', v_claw);
end;
$$;

revoke all on function public.release_qa_ai_operation_state(uuid, boolean) from public, anon, authenticated;
revoke all on function public.release_qa_begin_ai_operation(uuid, uuid, uuid, text, integer, jsonb, text) from public, anon, authenticated;
revoke all on function public.release_qa_commit_ai_operation(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.release_qa_fail_ai_operation(uuid, text) from public, anon, authenticated;
revoke all on function public.release_qa_abort_ai_operation(uuid) from public, anon, authenticated;
revoke all on function public.release_qa_set_ai_billing_status(uuid, text) from public, anon, authenticated;
revoke all on function public.release_qa_grant_credits(uuid, text, text, integer) from public, anon, authenticated;
revoke all on function public.release_qa_refund_credits(text, text, integer) from public, anon, authenticated;

grant execute on function public.release_qa_ai_operation_state(uuid, boolean) to service_role;
grant execute on function public.release_qa_begin_ai_operation(uuid, uuid, uuid, text, integer, jsonb, text) to service_role;
grant execute on function public.release_qa_commit_ai_operation(uuid, jsonb) to service_role;
grant execute on function public.release_qa_fail_ai_operation(uuid, text) to service_role;
grant execute on function public.release_qa_abort_ai_operation(uuid) to service_role;
grant execute on function public.release_qa_set_ai_billing_status(uuid, text) to service_role;
grant execute on function public.release_qa_grant_credits(uuid, text, text, integer) to service_role;
grant execute on function public.release_qa_refund_credits(text, text, integer) to service_role;
