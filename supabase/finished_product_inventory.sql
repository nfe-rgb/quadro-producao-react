begin;

create table if not exists public.finished_product_stock_entries (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  op_code text not null,
  scanned_box integer not null check (scanned_box > 0),
  item_code text not null,
  description text,
  color text,
  client text not null,
  machine_id text,
  qty_pieces numeric not null check (qty_pieces > 0),
  responsible text not null,
  created_at timestamptz not null default now(),
  constraint finished_product_stock_entries_order_box_key unique (order_id, scanned_box)
);

create index if not exists finished_product_stock_entries_item_created_idx
  on public.finished_product_stock_entries (item_code, created_at desc);

create table if not exists public.finished_product_inventory_counts (
  id uuid primary key default gen_random_uuid(),
  inventory_id uuid not null,
  inventory_date date not null,
  client text not null,
  responsible text not null,
  item_code text not null,
  description text not null,
  color text,
  quantity numeric not null check (quantity >= 0),
  created_at timestamptz not null default now(),
  constraint finished_product_inventory_counts_batch_item_key unique (inventory_id, item_code)
);

create index if not exists finished_product_inventory_counts_item_created_idx
  on public.finished_product_inventory_counts (item_code, created_at desc);

grant select, insert on public.finished_product_stock_entries to anon, authenticated;
grant select, insert on public.finished_product_inventory_counts to anon, authenticated;
alter table public.finished_product_stock_entries disable row level security;
alter table public.finished_product_inventory_counts disable row level security;

do $$
declare
  v_table text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach v_table in array array[
      'finished_product_stock_entries',
      'finished_product_inventory_counts'
    ] loop
      if not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = v_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
    end loop;
  end if;
end
$$;

drop function if exists public.register_sales_invoice(uuid, text, numeric);

create or replace function public.register_sales_invoice(
  p_sales_order_item_id uuid,
  p_invoice_number text,
  p_quantity numeric,
  p_invoice_date date default (timezone('America/Sao_Paulo', now())::date)
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item public.sales_order_items%rowtype;
  v_sales_order_identifier text;
  v_customer text;
  v_inventory_quantity numeric;
  v_inventory_created_at timestamptz;
  v_stock_entries_quantity numeric;
  v_previously_invoiced numeric;
  v_available_quantity numeric;
  v_invoice_id uuid;
begin
  if nullif(btrim(coalesce(p_invoice_number, '')), '') is null then
    raise exception 'Informe o número da Nota Fiscal.' using errcode = '22023';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'A quantidade faturada deve ser maior que zero.' using errcode = '22023';
  end if;

  select * into v_item
  from public.sales_order_items
  where id = p_sales_order_item_id
  for update;

  if not found then
    raise exception 'Item do pedido não encontrado.' using errcode = 'P0002';
  end if;

  if p_quantity > v_item.quantity - v_item.invoiced_quantity then
    raise exception 'Quantidade faturada excede o saldo do pedido (%).',
      v_item.quantity - v_item.invoiced_quantity using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_item.code));

  select so.identifier, so.customer
    into v_sales_order_identifier, v_customer
  from public.sales_orders so
  where so.id = v_item.sales_order_id;

  select inventory.quantity, inventory.created_at
    into v_inventory_quantity, v_inventory_created_at
  from public.finished_product_inventory_counts inventory
  where inventory.item_code = v_item.code
    and lower(btrim(inventory.client)) = lower(btrim(v_customer))
  order by inventory.created_at desc, inventory.id desc
  limit 1;

  select coalesce(sum(entry.qty_pieces), 0)
    into v_stock_entries_quantity
  from public.finished_product_stock_entries entry
  where entry.item_code = v_item.code
    and lower(btrim(entry.client)) = lower(btrim(v_customer))
    and (v_inventory_created_at is null or entry.created_at > v_inventory_created_at);

  select coalesce(sum(invoice.quantity), 0)
    into v_previously_invoiced
  from public.sales_invoices invoice
  where invoice.item_code = v_item.code
    and lower(btrim(coalesce(invoice.customer, ''))) = lower(btrim(coalesce(v_customer, '')))
    and (v_inventory_created_at is null or invoice.created_at > v_inventory_created_at);

  v_available_quantity := greatest(
    0,
    coalesce(v_inventory_quantity, 0) + v_stock_entries_quantity - v_previously_invoiced
  );
  if p_quantity > v_available_quantity then
    raise exception 'Estoque insuficiente para faturar. Disponível: %.',
      v_available_quantity using errcode = '23514';
  end if;

  insert into public.sales_invoices (
    sales_order_item_id,
    sales_order_identifier,
    invoice_number,
    item_code,
    item_description,
    color,
    customer,
    quantity,
    unit_value,
    ipi_percent,
    invoice_date
  ) values (
    v_item.id,
    v_sales_order_identifier,
    btrim(p_invoice_number),
    v_item.code,
    v_item.description,
    v_item.color,
    v_customer,
    p_quantity,
    v_item.unit_value,
    v_item.ipi_percent,
    p_invoice_date
  ) returning id into v_invoice_id;

  update public.sales_order_items
  set invoiced_quantity = invoiced_quantity + p_quantity
  where id = v_item.id;

  return v_invoice_id;
end;
$$;

grant execute on function public.register_sales_invoice(uuid, text, numeric, date) to anon, authenticated;

commit;
