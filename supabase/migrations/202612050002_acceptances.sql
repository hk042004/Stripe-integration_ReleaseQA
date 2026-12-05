create table public.release_qa_acceptances (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  review_id text not null,
  source_version uuid not null,
  revision_id text not null,
  retest_id text not null,
  scope jsonb not null,
  snapshot jsonb not null,
  accepted_at timestamptz not null default now(),
  foreign key (owner_id, review_id)
    references public.release_qa_reviews(owner_id, id) on delete cascade,
  unique (owner_id, review_id, revision_id, retest_id)
);

alter table public.release_qa_acceptances enable row level security;
revoke all on public.release_qa_acceptances from public, anon, authenticated, service_role;
grant select, insert on public.release_qa_acceptances to service_role;

create function public.release_qa_accept(
  p_owner uuid, p_review text, p_version uuid, p_revision text, p_retest text
) returns table (id uuid, scope jsonb)
language plpgsql security invoker set search_path = ''
as $$
declare
  saved jsonb;
begin
  select r.review into saved from public.release_qa_reviews r
    where r.owner_id = p_owner and r.id = p_review and r.version = p_version
    for share;
  if not found then
    return;
  end if;

  insert into public.release_qa_acceptances
    (owner_id, review_id, source_version, revision_id, retest_id, scope, snapshot)
    values (p_owner, p_review, p_version, p_revision, p_retest, saved->'scope', saved)
    on conflict (owner_id, review_id, revision_id, retest_id) do nothing;

  return query select a.id, a.scope from public.release_qa_acceptances a
    where a.owner_id = p_owner and a.review_id = p_review and a.revision_id = p_revision and a.retest_id = p_retest;
end;
$$;

revoke all on function public.release_qa_accept(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.release_qa_accept(uuid, text, uuid, text, text) to service_role;
