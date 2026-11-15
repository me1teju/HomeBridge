-- =====================================================================
-- HomeBridge – Phase 2, step 1: tables and read rules
--
-- Big idea: apps may only READ (and only what they're allowed to see).
-- Every CHANGE (new student, recharge, call charge...) goes through a
-- server function added in later migrations. Those functions check who
-- is asking before doing anything. Apps can never touch a balance.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. Staff: admins and operators (they log in with email + password)
-- ---------------------------------------------------------------------
create table public.staff (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null,
  role        text not null check (role in ('admin', 'operator')),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);


-- ---------------------------------------------------------------------
-- 2. Students (no login account; they type their ID at a kiosk)
--    Balance is in tokens (1 token = ₹1). numeric(10,1) is exact, so
--    1.5-token audio minutes never cause rounding errors.
--    "Deleting" a student sets deleted_at, so old recharge and call
--    history stays readable. Their unused tokens are lost, as the spec says.
-- ---------------------------------------------------------------------
create table public.students (
  id                      uuid primary key default gen_random_uuid(),
  student_code            text not null,             -- the ID printed on the card
  full_name               text not null,
  balance                 numeric(10,1) not null default 0 check (balance >= 0),
  is_blocked              boolean not null default false,
  blocked_reason          text,
  low_balance_alert_sent  boolean not null default false, -- so parents get ONE alert below 20
  created_at              timestamptz not null default now(),
  deleted_at              timestamptz
);

-- A student ID must be unique among students who aren't deleted
-- (case doesn't matter: "abc123" and "ABC123" are the same ID).
create unique index students_code_unique
  on public.students (upper(student_code))
  where deleted_at is null;


-- ---------------------------------------------------------------------
-- 3. Parents (log in to the parent app with phone number + OTP)
-- ---------------------------------------------------------------------
create table public.parents (
  id                  uuid primary key references auth.users (id) on delete cascade,
  phone               text not null unique check (phone ~ '^\+91[0-9]{10}$'),
  email               text,                           -- Gmail backup for OTP
  full_name           text,
  push_token          text,                           -- where to send push notifications
  active_device_id    text,                           -- "one device at a time"
  preferred_language  text not null default 'en' check (preferred_language in ('en', 'hi', 'te')),
  created_at          timestamptz not null default now()
);


-- ---------------------------------------------------------------------
-- 4. Student contacts: up to 3 parents per student, set by an admin.
--    Stored by phone number, so a parent who hasn't installed the app
--    yet can still be called (by SMS link). When they sign up with the
--    same number, the link happens automatically.
-- ---------------------------------------------------------------------
create table public.student_contacts (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid not null references public.students (id) on delete cascade,
  slot          smallint not null check (slot between 1 and 3),  -- Contact 1, 2 or 3
  contact_name  text not null,                                    -- e.g. "Mother"
  phone         text not null check (phone ~ '^\+91[0-9]{10}$'),
  created_at    timestamptz not null default now(),
  unique (student_id, slot),
  unique (student_id, phone)
);
create index student_contacts_phone on public.student_contacts (phone);


-- ---------------------------------------------------------------------
-- 5. Kiosk devices
--    Each kiosk phone logs in with its own account (auth_user_id).
--    Each kiosk has its own unlock PIN, stored only as a hash.
--    "Active" = last_seen_at is recent (from the "still online" signal).
-- ---------------------------------------------------------------------
create table public.kiosks (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,                    -- e.g. "Kiosk 1 – Main Gate"
  location         text,
  auth_user_id     uuid unique references auth.users (id) on delete set null,
  unlock_pin_hash  text,
  is_enabled       boolean not null default true,
  last_seen_at     timestamptz,
  app_version      text,
  created_at       timestamptz not null default now()
);


-- ---------------------------------------------------------------------
-- 6. Recharges: one row per recharge, never edited or deleted.
--    Names and IDs are copied in, so the log stays correct even if a
--    student or staff member is later changed or removed.
-- ---------------------------------------------------------------------
create table public.recharges (
  id            bigint generated always as identity primary key,
  student_id    uuid not null references public.students (id),
  student_code  text not null,
  staff_id      uuid references public.staff (id) on delete set null,
  staff_name    text not null,
  amount        integer not null check (amount in (50, 100, 200)),
  new_balance   numeric(10,1) not null,
  created_at    timestamptz not null default now()
);
create index recharges_student on public.recharges (student_id, created_at desc);


-- ---------------------------------------------------------------------
-- 7. Calls
--    call_type is fixed when the call starts. If video drops to audio
--    mid-call, it is still billed as video (spec rule).
-- ---------------------------------------------------------------------
create table public.calls (
  id              uuid primary key default gen_random_uuid(),
  student_id      uuid not null references public.students (id),
  kiosk_id        uuid references public.kiosks (id) on delete set null,  -- which kiosk (safeguard)
  call_type       text not null check (call_type in ('audio', 'video')),
  is_conference   boolean not null default false,
  status          text not null default 'ringing'
                    check (status in ('ringing', 'connected', 'ended', 'missed', 'failed')),
  livekit_room    text unique,
  created_at      timestamptz not null default now(),   -- when the student pressed "call"
  connected_at    timestamptz,                          -- when the first parent joined (billing starts)
  ended_at        timestamptz,
  end_reason      text,                                 -- e.g. 'hung_up', 'no_balance', 'no_answer'
  minutes_charged integer not null default 0,
  tokens_charged  numeric(10,1) not null default 0
);
create index calls_student on public.calls (student_id, created_at desc);

-- Who was invited to each call (1 row per parent; 2–3 rows for a conference)
create table public.call_participants (
  id            uuid primary key default gen_random_uuid(),
  call_id       uuid not null references public.calls (id) on delete cascade,
  contact_slot  smallint check (contact_slot between 1 and 3),
  phone         text not null,
  parent_id     uuid references public.parents (id) on delete set null,
  invited_at    timestamptz not null default now(),
  sms_sent_at   timestamptz,                          -- SMS join link after 30 s
  joined_at     timestamptz,
  left_at       timestamptz,
  outcome       text not null default 'ringing'
                  check (outcome in ('ringing', 'joined', 'missed', 'declined'))
);
create index call_participants_call on public.call_participants (call_id);

-- One row per charged minute. The unique rule makes it impossible to
-- charge the same minute of the same call twice.
create table public.call_charges (
  id             bigint generated always as identity primary key,
  call_id        uuid not null references public.calls (id) on delete cascade,
  minute_number  integer not null check (minute_number >= 1),
  tokens         numeric(10,1) not null check (tokens > 0),
  balance_after  numeric(10,1) not null,
  created_at     timestamptz not null default now(),
  unique (call_id, minute_number)
);


-- ---------------------------------------------------------------------
-- 8. Notifications
--    'call_me'     – parent asks student to call (shown on kiosk after login)
--    'missed_call' – sent to parent
--    'low_balance' – sent to parent when balance drops below 20
--    Each one disappears after 7 days.
-- ---------------------------------------------------------------------
create table public.notifications (
  id            bigint generated always as identity primary key,
  recipient     text not null check (recipient in ('student', 'parent')),
  kind          text not null check (kind in ('call_me', 'missed_call', 'low_balance')),
  student_id    uuid not null references public.students (id) on delete cascade,
  parent_id     uuid references public.parents (id) on delete cascade,
  contact_slot  smallint check (contact_slot between 1 and 3),  -- "Contact 2 wants to speak with you"
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default (now() + interval '7 days'),
  read_at       timestamptz
);
create index notifications_student on public.notifications (student_id, created_at desc);
create index notifications_parent  on public.notifications (parent_id, created_at desc);


-- =====================================================================
-- Helper functions: "who is asking?"
-- (security definer = they can look things up even where the caller
--  can't, but they only ever return true/false or the caller's phone)
-- =====================================================================
create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.staff
    where id = auth.uid() and role = 'admin' and is_active
  );
$$;

create function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.staff
    where id = auth.uid() and is_active
  );
$$;

create function public.my_parent_phone() returns text
language sql stable security definer set search_path = '' as $$
  select phone from public.parents where id = auth.uid();
$$;


-- =====================================================================
-- Lock everything down, then open up READ access only where needed.
-- =====================================================================

-- Nobody can write to any table directly. Logged-out visitors see nothing.
revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate on all tables in schema public from authenticated;

-- Row Level Security: each table only shows the rows a person may see.
alter table public.staff             enable row level security;
alter table public.students          enable row level security;
alter table public.parents           enable row level security;
alter table public.student_contacts  enable row level security;
alter table public.kiosks            enable row level security;
alter table public.recharges         enable row level security;
alter table public.calls             enable row level security;
alter table public.call_participants enable row level security;
alter table public.call_charges      enable row level security;
alter table public.notifications     enable row level security;

-- Staff: you see your own record; admins see everyone.
create policy "staff read" on public.staff for select to authenticated
  using (id = auth.uid() or public.is_admin());

-- Students: all staff can look up a student (operators need the balance
-- to recharge). Parents see only the students they are a contact for.
create policy "students read" on public.students for select to authenticated
  using (
    public.is_staff()
    or exists (
      select 1 from public.student_contacts c
      where c.student_id = students.id and c.phone = public.my_parent_phone()
    )
  );

-- Parents: you see your own record; admins see everyone.
create policy "parents read" on public.parents for select to authenticated
  using (id = auth.uid() or public.is_admin());

-- Contacts: admins see all; a parent sees only rows with their own number.
create policy "contacts read" on public.student_contacts for select to authenticated
  using (public.is_admin() or phone = public.my_parent_phone());

-- Kiosks: admins only. The PIN hash is hidden from everyone (see below).
create policy "kiosks read" on public.kiosks for select to authenticated
  using (public.is_admin());
revoke select on public.kiosks from authenticated;
grant select (id, name, location, auth_user_id, is_enabled, last_seen_at, app_version, created_at)
  on public.kiosks to authenticated;

-- Recharges: admins see all; an operator sees the recharges they made.
create policy "recharges read" on public.recharges for select to authenticated
  using (public.is_admin() or staff_id = auth.uid());

-- Call history: admins only (spec).
create policy "calls read" on public.calls for select to authenticated
  using (public.is_admin());
create policy "call participants read" on public.call_participants for select to authenticated
  using (public.is_admin());
create policy "call charges read" on public.call_charges for select to authenticated
  using (public.is_admin());

-- Notifications: admins see all; parents see their own, until they expire.
create policy "notifications read" on public.notifications for select to authenticated
  using (
    public.is_admin()
    or (recipient = 'parent' and parent_id = auth.uid() and expires_at > now())
  );

-- Kiosk access (student login, contacts, balance, call-me list) will be
-- added in Phase 4 through server functions, not through these tables.
