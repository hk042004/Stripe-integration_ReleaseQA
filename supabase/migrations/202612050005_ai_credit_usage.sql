create table public.release_qa_metered_accounts (
  workspace_id uuid primary key references public.release_qa_workspaces(id),
  stripe_customer_id text not null unique check (stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
  stripe_subscription_id text not null unique check (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  active boolean not null default false,
  unique (workspace_id, stripe_customer_id)
);

create table public.release_qa_ai_usage (
  operation_id uuid primary key,
  workspace_id uuid not null,
  stripe_customer_id text not null,
  credits integer not null check (credits between 1 and 10000),
  recorded_at timestamptz not null default now(),
  submitted_at timestamptz,
  foreign key (workspace_id, stripe_customer_id)
    references public.release_qa_metered_accounts(workspace_id, stripe_customer_id)
);

alter table public.release_qa_metered_accounts enable row level security;
alter table public.release_qa_ai_usage enable row level security;
revoke all on public.release_qa_metered_accounts, public.release_qa_ai_usage from public, anon, authenticated;
grant select, insert, update on public.release_qa_metered_accounts, public.release_qa_ai_usage to service_role;

create function public.release_qa_record_ai_usage(p_workspace uuid, p_operation uuid, p_credits integer)
returns setof public.release_qa_ai_usage
language sql security invoker set search_path = ''
as $$
  insert into public.release_qa_ai_usage (operation_id, workspace_id, stripe_customer_id, credits)
  select p_operation, workspace_id, stripe_customer_id, p_credits
  from public.release_qa_metered_accounts
  where workspace_id = p_workspace and active
  on conflict (operation_id) do nothing;

  select * from public.release_qa_ai_usage
  where operation_id = p_operation and workspace_id = p_workspace;
$$;

revoke all on function public.release_qa_record_ai_usage(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.release_qa_record_ai_usage(uuid, uuid, integer) to service_role;
