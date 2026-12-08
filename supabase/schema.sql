-- Aufgaben-App: Datenbank-Schema für Supabase
-- Einmal im SQL-Editor ausführen (oder per Supabase-Connector).

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Aufgaben
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 500),
  notes text not null default '',
  due_at timestamptz,
  remind_minutes integer check (remind_minutes is null or remind_minutes >= 0),
  remind_at timestamptz,
  reminded_at timestamptz,
  done boolean not null default false,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tasks_user_idx on public.tasks(user_id);
create index if not exists tasks_remind_idx on public.tasks(remind_at) where reminded_at is null and done = false;

-- Erinnerung neu scharf schalten, wenn Termin oder Vorlauf geändert werden
create or replace function public.tasks_touch() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.remind_at := case when new.due_at is not null and new.remind_minutes is not null
                        then new.due_at - make_interval(mins => new.remind_minutes) end;
  if tg_op = 'UPDATE' and (new.due_at is distinct from old.due_at or new.remind_minutes is distinct from old.remind_minutes) then
    new.reminded_at := null;
  end if;
  if new.done and (tg_op = 'INSERT' or not old.done) then new.done_at := now(); end if;
  if not new.done then new.done_at := null; end if;
  return new;
end $$;
drop trigger if exists tasks_touch on public.tasks;
create trigger tasks_touch before insert or update on public.tasks for each row execute function public.tasks_touch();

-- Push-Abos (ein Eintrag je Gerät)
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  device text not null default '',
  created_at timestamptz not null default now()
);

-- Einstellungen je Nutzer
create table if not exists public.user_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  email_enabled boolean not null default true,
  push_enabled boolean not null default true,
  timezone text not null default 'Europe/Berlin',
  updated_at timestamptz not null default now()
);

-- Server-Geheimnisse: nur für den Server lesbar (RLS ohne Policies)
create table if not exists public.app_secrets (
  key text primary key,
  value text not null
);

alter table public.tasks enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.user_settings enable row level security;
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

drop policy if exists "eigene Aufgaben" on public.tasks;
create policy "eigene Aufgaben" on public.tasks for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "eigene Push-Abos" on public.push_subscriptions;
create policy "eigene Push-Abos" on public.push_subscriptions for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "eigene Einstellungen" on public.user_settings;
create policy "eigene Einstellungen" on public.user_settings for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Live-Abgleich zwischen Geräten
do $$ begin
  alter publication supabase_realtime add table public.tasks;
exception when duplicate_object then null; end $$;

-- Erinnerungen fällig? Wird jede Minute vom Zeitplaner aufgerufen.
-- Holt fällige Aufgaben und markiert sie sofort, damit nichts doppelt verschickt wird.
create or replace function public.claim_due_reminders()
returns setof public.tasks language sql security definer set search_path = public as $$
  update public.tasks set reminded_at = now()
  where id in (
    select id from public.tasks
    where reminded_at is null and done = false and remind_at is not null
      and remind_at <= now() and remind_at > now() - interval '1 day'
    for update skip locked
  )
  returning *;
$$;
revoke all on function public.claim_due_reminders() from public, anon, authenticated;

-- Zeitplaner: jede Minute die Funktion send-reminders anstoßen.
-- Voraussetzung: app_secrets enthält 'function_url' und 'cron_secret'.
select cron.unschedule('send-reminders') where exists (select 1 from cron.job where jobname = 'send-reminders');
select cron.schedule('send-reminders', '* * * * *', $$
  select net.http_post(
    url := (select value from public.app_secrets where key = 'function_url'),
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select value from public.app_secrets where key = 'cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000
  );
$$);
