create table public.release_qa_reviews (
  owner_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  version uuid not null default gen_random_uuid(),
  review jsonb not null check (jsonb_typeof(review) = 'object' and (review->>'id') is not distinct from id),
  primary key (owner_id, id)
);

alter table public.release_qa_reviews enable row level security;
revoke all on public.release_qa_reviews from public, anon, authenticated;
grant select, insert, update on public.release_qa_reviews to service_role;
