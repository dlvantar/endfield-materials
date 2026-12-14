-- ============================================================
-- Endfield Materials — building-materials store
--
-- Run in Supabase SQL Editor (or supabase db push --remote).
-- Prices are seeded from 新建文本文档.md:
--   BBH 4500, BDE 4000, BSE 2800, LBH 5500, LDE 12200
--   LSE 11500, LTA 4600, AEF 6000, TRU 600, MHL 4800
-- ============================================================

create table if not exists public.materials (
  code text primary key check (char_length(code) between 2 and 16),
  unit_price_dc numeric(14,2) not null check (unit_price_dc > 0),
  unit_label text not null default '件' check (char_length(unit_label) between 1 and 8),
  sort_order integer not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.materials (code, unit_price_dc, unit_label, sort_order)
values
  ('BBH', 4500,  '件', 1),
  ('BDE', 4000,  '件', 2),
  ('BSE', 2800,  '件', 3),
  ('LBH', 5500,  '件', 4),
  ('LDE', 12200, '件', 5),
  ('LSE', 11500, '件', 6),
  ('LTA', 4600,  '件', 7),
  ('AEF', 6000,  '件', 8),
  ('TRU', 600,   '件', 9),
  ('MHL', 4800,  '件', 10)
on conflict (code) do update
set unit_price_dc = excluded.unit_price_dc,
    unit_label = excluded.unit_label,
    sort_order = excluded.sort_order,
    active = true,
    updated_at = now();

create table if not exists public.material_orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  auth_provider text not null check (auth_provider in ('discord', 'fluxer')),
  discord_id text,
  discord_username text,
  fluxer_id text,
  fluxer_username text,
  buyer_name text not null check (char_length(buyer_name) between 2 and 80),
  delivery_node text not null check (char_length(delivery_node) between 2 and 80),
  notes text check (notes is null or char_length(notes) <= 500),
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) > 0),
  total_dc numeric(14,2) not null check (total_dc > 0),
  status text not null default 'submitted'
    check (status in ('submitted', 'confirmed', 'preparing', 'delivered', 'cancelled')),
  source_page text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists material_orders_created_at_idx on public.material_orders (created_at desc);
create index if not exists material_orders_user_id_idx on public.material_orders (user_id);
create index if not exists material_orders_status_idx on public.material_orders (status);

alter table public.materials enable row level security;
alter table public.material_orders enable row level security;

-- Materials are a public catalogue.
revoke all on public.materials from anon, authenticated;
grant select on public.materials to anon, authenticated;
drop policy if exists "materials_public_read" on public.materials;
create policy "materials_public_read"
on public.materials for select
to anon, authenticated
using (active = true);

-- Orders: users can create/read their own; the admin page uses the
-- existing anon key + x-admin-session header and admin_session_valid().
revoke all on public.material_orders from anon, authenticated;
grant select, insert on public.material_orders to authenticated;
grant select, update on public.material_orders to anon;

drop policy if exists "material_orders_self_read" on public.material_orders;
create policy "material_orders_self_read"
on public.material_orders for select
to authenticated
using (user_id = auth.uid());

drop policy if exists "material_orders_self_insert" on public.material_orders;
create policy "material_orders_self_insert"
on public.material_orders for insert
to authenticated
with check (auth.uid() = user_id and status = 'submitted');

drop policy if exists "material_orders_admin_read" on public.material_orders;
create policy "material_orders_admin_read"
on public.material_orders for select
to anon, authenticated
using (public.admin_session_valid());

drop policy if exists "material_orders_admin_update" on public.material_orders;
create policy "material_orders_admin_update"
on public.material_orders for update
to anon, authenticated
using (public.admin_session_valid())
with check (public.admin_session_valid());

-- Validate the request on the server. The client cannot choose prices,
-- totals, status, order number, or identity snapshots.
create or replace function public.prepare_material_order()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_code text;
  v_qty integer;
  v_price numeric(14,2);
  v_total numeric(14,2) := 0;
  v_items jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  v_discord public.identity_links%rowtype;
  v_fluxer public.identity_links%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Login required' using errcode = '42501';
  end if;

  if new.items is null or jsonb_typeof(new.items) <> 'array' or jsonb_array_length(new.items) = 0 then
    raise exception 'At least one material is required' using errcode = '22023';
  end if;
  if jsonb_array_length(new.items) > 50 then
    raise exception 'Too many order lines' using errcode = '22023';
  end if;

  select * into v_discord from public.identity_links
  where user_id = auth.uid() and provider = 'discord';
  select * into v_fluxer from public.identity_links
  where user_id = auth.uid() and provider = 'fluxer';

  new.user_id := auth.uid();
  new.auth_provider := lower(coalesce(new.auth_provider, ''));
  if new.auth_provider = '' then
    new.auth_provider := case when v_fluxer.provider_user_id is not null then 'fluxer' else 'discord' end;
  end if;
  if new.auth_provider = 'discord' and v_discord.provider_user_id is null then
    raise exception 'Discord identity is not linked' using errcode = '42501';
  end if;
  if new.auth_provider = 'fluxer' and v_fluxer.provider_user_id is null then
    raise exception 'Fluxer identity is not linked' using errcode = '42501';
  end if;
  if new.auth_provider not in ('discord', 'fluxer') then
    raise exception 'Unsupported identity provider' using errcode = '22023';
  end if;

  new.discord_id := v_discord.provider_user_id;
  new.discord_username := v_discord.username;
  new.fluxer_id := v_fluxer.provider_user_id;
  new.fluxer_username := v_fluxer.username;

  for v_item in select value from jsonb_array_elements(new.items) loop
    v_code := upper(btrim(coalesce(v_item->>'code', '')));
    if v_code = '' then
      raise exception 'Material code is required' using errcode = '22023';
    end if;
    if v_code = any(v_seen) then
      raise exception 'Duplicate material code: %', v_code using errcode = '22023';
    end if;
    begin
      v_qty := (v_item->>'qty')::integer;
    exception when others then
      raise exception 'Invalid quantity for %', v_code using errcode = '22023';
    end;
    if v_qty < 1 or v_qty > 9999 then
      raise exception 'Quantity for % must be 1–9999', v_code using errcode = '22023';
    end if;

    select unit_price_dc into v_price from public.materials where code = v_code and active = true;
    if not found then
      raise exception 'Unknown or inactive material: %', v_code using errcode = '22023';
    end if;

    v_total := v_total + (v_price * v_qty);
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'code', v_code,
      'qty', v_qty,
      'unit_price_dc', v_price,
      'line_total_dc', round(v_price * v_qty, 2)
    ));
    v_seen := array_append(v_seen, v_code);
  end loop;

  if v_total <= 0 then
    raise exception 'Order total must be greater than zero' using errcode = '22023';
  end if;

  new.order_no := 'EFM-' || to_char(now() at time zone 'Asia/Shanghai', 'YYMMDD-HH24MISS') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4));
  new.status := 'submitted';
  new.items := v_items;
  new.total_dc := round(v_total, 2);
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.prepare_material_order() from public;
drop trigger if exists material_orders_prepare on public.material_orders;
create trigger material_orders_prepare
before insert on public.material_orders
for each row execute function public.prepare_material_order();

create or replace function public.touch_material_order_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.touch_material_order_updated_at() from public;
drop trigger if exists material_orders_touch on public.material_orders;
create trigger material_orders_touch
before update on public.material_orders
for each row execute function public.touch_material_order_updated_at();

-- Email notification via the existing email_settings table (Resend).
-- notify_deposit_email already owns the mail configuration; this
-- trigger only adds a materials-specific message.
create or replace function public.notify_material_order_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  cfg public.email_settings%rowtype;
  v_subject text;
  v_text text;
  v_items text;
begin
  select * into cfg from public.email_settings where id = 1;
  if not found
     or cfg.resend_api_key is null
     or cfg.resend_api_key like 'REPLACE%'
     or cfg.recipient_email like 'REPLACE%' then
    return new;
  end if;

  select string_agg(
    format('%s × %s 件 = %s DC', item->>'code', item->>'qty', item->>'line_total_dc'),
    E'\n'
  )
  into v_items
  from jsonb_array_elements(new.items) item;

  v_subject := format(
    '[EFM] 建材采购单 %s · %s · %s DC',
    new.order_no,
    new.buyer_name,
    new.total_dc
  );

  v_text := format(
    E'新的建材采购单\n\n采购单号：%s\n采购方：%s\n收货节点：%s\n身份：%s\n\n%s\n\n合计：%s DC\n备注：%s\n提交时间：%s\n来源页面：%s\n\n请登录建材管理端处理：\nhttps://dlvantar.github.io/endfield-materials/materials-admin.html',
    new.order_no,
    new.buyer_name,
    new.delivery_node,
    coalesce(new.fluxer_username, new.discord_username, '—'),
    coalesce(v_items, '—'),
    new.total_dc,
    coalesce(new.notes, '无'),
    to_char(new.created_at at time zone 'Asia/Shanghai', 'YYYY.MM.DD HH24:MI'),
    coalesce(new.source_page, '')
  );

  begin
    perform net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || cfg.resend_api_key,
        'Content-Type', 'application/json'
      ),
      body := jsonb_build_object(
        'from', cfg.sender_email,
        'to', jsonb_build_array(cfg.recipient_email),
        'subject', v_subject,
        'text', v_text
      )
    );
  exception when others then
    raise warning 'material order email notification failed: %', sqlerrm;
  end;

  return new;
end;
$$;

revoke all on function public.notify_material_order_email() from public;
drop trigger if exists material_orders_send_email on public.material_orders;
create trigger material_orders_send_email
after insert on public.material_orders
for each row execute function public.notify_material_order_email();

notify pgrst, 'reload schema';

-- Verification:
-- select code, unit_price_dc from public.materials order by sort_order;
-- select order_no, buyer_name, total_dc, status from public.material_orders order by created_at desc;
