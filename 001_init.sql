-- BloxStar production schema (PostgreSQL / Neon compatible)
-- Idempotent: safe to run against an existing production database.

create extension if not exists pgcrypto;

create table if not exists products (
  id          bigint primary key,
  game        text        not null,
  name        text        not null,
  price       numeric(10,2) not null check (price >= 0),
  tier        text,
  category    text,
  image       text,
  available   boolean     not null default true,
  on_sale     boolean     not null default true,
  stock       integer     not null default 0 check (stock >= 0),
  updated_at  timestamptz not null default now()
);
create index if not exists products_game_idx on products (game);

create table if not exists admin_emails (
  email      text primary key,
  created_at timestamptz not null default now()
);

create table if not exists otp_codes (
  id         uuid primary key default gen_random_uuid(),
  email      text        not null,
  code_hash  text        not null,
  attempts   integer     not null default 0,
  consumed   boolean     not null default false,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists otp_codes_email_idx on otp_codes (email, created_at desc);

create table if not exists rate_events (
  id         bigserial primary key,
  kind       text        not null,
  key        text        not null,
  created_at timestamptz not null default now()
);
create index if not exists rate_events_lookup_idx on rate_events (kind, key, created_at desc);

create table if not exists sessions (
  id         uuid primary key default gen_random_uuid(),
  token_hash text        not null unique,
  email      text        not null,
  is_admin   boolean     not null default false,
  ip         text,
  revoked    boolean     not null default false,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists sessions_email_idx on sessions (email);

create table if not exists orders (
  id             uuid primary key default gen_random_uuid(),
  code           text        not null unique,
  intent_id      text        not null unique,          -- replay / idempotency key
  email          text        not null,
  roblox_user    text,
  game           text,
  payment_method text        not null default 'moonpay',
  subtotal       numeric(10,2) not null,
  fee            numeric(10,2) not null,
  total          numeric(10,2) not null,
  status         text        not null default 'pending_payment'
                 check (status in ('pending_payment','paid','processing','delivered','cancelled','refunded')),
  stock_released boolean     not null default false,   -- guarantees exactly-once restock
  paid_at        timestamptz,
  data           jsonb       not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists orders_email_idx on orders (email, created_at desc);
create index if not exists orders_status_idx on orders (status);

create table if not exists order_items (
  id         bigserial primary key,
  order_id   uuid        not null references orders(id) on delete cascade,
  product_id bigint      not null references products(id),
  name       text        not null,
  unit_price numeric(10,2) not null,
  quantity   integer     not null check (quantity > 0),
  line_total numeric(10,2) not null
);
create index if not exists order_items_order_idx on order_items (order_id);

create table if not exists email_log (
  id          bigserial primary key,
  recipient   text        not null,
  subject     text,
  kind        text,
  provider    text        not null default 'resend',
  provider_id text,
  status      text        not null,
  error       text,
  created_at  timestamptz not null default now()
);

create table if not exists abandoned_carts (
  id         bigserial primary key,
  email      text        not null,
  items      jsonb       not null default '[]'::jsonb,
  source_ip  text,
  created_at timestamptz not null default now()
);

create table if not exists order_events (
  id         bigserial primary key,
  order_id   uuid references orders(id) on delete cascade,
  code       text,
  event_type text        not null,
  actor      text,
  detail     jsonb       not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists order_events_order_idx on order_events (order_id, created_at desc);
