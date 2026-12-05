create table public.release_qa_workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.release_qa_workspace_members (
  workspace_id uuid not null references public.release_qa_workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'reviewer', 'approver')),
  primary key (workspace_id, user_id)
);

create index release_qa_workspace_members_user on public.release_qa_workspace_members (user_id, workspace_id);

create table public.release_qa_projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.release_qa_workspaces(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);

create table public.release_qa_pages (
  workspace_id uuid not null,
  project_id uuid not null,
  id uuid not null default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  primary key (workspace_id, project_id, id),
  foreign key (workspace_id, project_id) references public.release_qa_projects(workspace_id, id) on delete cascade
);

create table public.release_qa_page_variants (
  workspace_id uuid not null,
  project_id uuid not null,
  page_id uuid not null,
  locale text not null check (char_length(locale) <= 40 and locale ~ '^[a-z]{2,8}(-[a-z0-9]{1,8})*$'),
  page_state text not null default 'default' check (char_length(btrim(page_state)) between 1 and 100),
  source_url text not null check (char_length(source_url) <= 2048 and source_url ~ '^https://[^[:space:]]+$'),
  primary key (workspace_id, project_id, page_id, locale, page_state),
  foreign key (workspace_id, project_id, page_id)
    references public.release_qa_pages(workspace_id, project_id, id) on delete cascade
);

alter table public.release_qa_workspaces enable row level security;
alter table public.release_qa_workspace_members enable row level security;
alter table public.release_qa_projects enable row level security;
alter table public.release_qa_pages enable row level security;
alter table public.release_qa_page_variants enable row level security;

revoke all on public.release_qa_workspaces, public.release_qa_workspace_members, public.release_qa_projects,
  public.release_qa_pages, public.release_qa_page_variants from public, anon, authenticated;
grant select, insert on public.release_qa_workspaces, public.release_qa_workspace_members, public.release_qa_projects,
  public.release_qa_pages, public.release_qa_page_variants to service_role;

create function public.release_qa_create_workspace(p_user uuid, p_name text)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  workspace public.release_qa_workspaces;
begin
  insert into public.release_qa_workspaces (name, created_by) values (btrim(p_name), p_user) returning * into workspace;
  insert into public.release_qa_workspace_members (workspace_id, user_id, role) values (workspace.id, p_user, 'owner');
  return jsonb_build_object('id', workspace.id, 'name', workspace.name);
end;
$$;

revoke all on function public.release_qa_create_workspace(uuid, text) from public, anon, authenticated;
grant execute on function public.release_qa_create_workspace(uuid, text) to service_role;
