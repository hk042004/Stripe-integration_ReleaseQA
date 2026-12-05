create table public.release_qa_metered_checkout (
  workspace_id uuid primary key references public.release_qa_workspaces(id),
  attempt_id uuid not null default gen_random_uuid(),
  checkout_id text check (checkout_id ~ '^cs_test_[A-Za-z0-9]+$'),
  created_at timestamptz not null default now()
);

alter table public.release_qa_metered_checkout enable row level security;
revoke all on public.release_qa_metered_checkout from public, anon, authenticated;
grant select, insert, update on public.release_qa_metered_checkout to service_role;
