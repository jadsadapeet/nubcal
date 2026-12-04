-- รันใน Supabase > SQL Editor ครั้งเดียว

create table if not exists public.meal_logs (
  id              uuid primary key default gen_random_uuid(),
  line_user_id    text        not null,
  created_at      timestamptz not null default now(),
  items           jsonb       not null,          -- [{name_th, grams, kcal, confidence}]
  estimated_kcal  integer     not null,          -- ค่าที่ AI ประมาณ (ห้ามแก้ — ใช้วัดความแม่นยำ)
  corrected_kcal  integer,                       -- ค่าที่ผู้ใช้แก้ (null = ไม่ได้แก้)
  is_wrong_dish   boolean     not null default false,
  model           text        not null,
  input_tokens    integer,
  output_tokens   integer,
  raw_response    text
);

create index if not exists meal_logs_user_time_idx
  on public.meal_logs (line_user_id, created_at desc);

-- เปิด RLS ไว้ก่อน backend ใช้ service_role key ซึ่ง bypass RLS อยู่แล้ว
-- ไม่มี policy = client ที่ใช้ anon key อ่าน/เขียนไม่ได้
alter table public.meal_logs enable row level security;

-- project ใหม่ของ Supabase ไม่ grant สิทธิ์ตารางใน public ให้ role ของ Data API อัตโนมัติ
grant select, insert, update on public.meal_logs to service_role;
