create table public.release_qa_orders (
  id uuid primary key default gen_random_uuid(),
  acceptance_id uuid not null unique references public.release_qa_acceptances(id) on delete cascade,
  billing_email text not null,
  amount integer not null default 300 check (amount = 300),
  currency text not null default 'usd' check (currency = 'usd'),
  status text not null default 'pending' check (status in ('pending','paid','failed','canceled')),
  customer_id text,
  invoice_id text unique,
  item_id text,
  hosted_url text,
  created_at timestamptz not null default now()
);

create table public.release_qa_stripe_events (
  id text primary key,
  order_id uuid not null references public.release_qa_orders(id) on delete cascade
);

alter table public.release_qa_orders enable row level security;
alter table public.release_qa_stripe_events enable row level security;
revoke all on public.release_qa_orders, public.release_qa_stripe_events from public, anon, authenticated;
grant select, insert, update on public.release_qa_orders to service_role;
grant select, insert on public.release_qa_stripe_events to service_role;

create function public.release_qa_invoice_event(
  p_event text, p_invoice text, p_amount integer, p_currency text, p_status text
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  target uuid;
begin
  select o.id into target from public.release_qa_orders o
    where o.invoice_id = p_invoice and o.amount = p_amount and o.currency = p_currency
    for update;
  if not found or p_status is null or p_status not in ('paid','failed','canceled') then
    return false;
  end if;

  insert into public.release_qa_stripe_events (id, order_id) values (p_event, target)
    on conflict (id) do nothing;
  if not found then
    return false;
  end if;

  update public.release_qa_orders o set status = p_status
    where o.id = target and o.status not in ('paid','canceled')
      and (p_status <> 'failed' or o.status = 'pending');
  return found;
end;
$$;

revoke all on function public.release_qa_invoice_event(text,text,integer,text,text) from public, anon, authenticated;
grant execute on function public.release_qa_invoice_event(text,text,integer,text,text) to service_role;
