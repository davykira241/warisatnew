-- WariSat: shared three-device limit for Android and Desktop.
-- Apply after supabase/schema.sql in the Supabase SQL Editor.
-- Re-runnable: tables, indexes, policies and functions are created idempotently.

begin;

create table if not exists public.device_sessions (
    user_id uuid not null references auth.users (id) on delete cascade,
    device_id uuid not null,
    auth_session_id uuid not null,
    device_name text not null default 'WariSat' check (char_length(device_name) <= 80),
    platform text not null check (platform in ('android', 'windows', 'macos', 'linux', 'web', 'other')),
    created_at timestamptz not null default pg_catalog.now(),
    last_seen_at timestamptz not null default pg_catalog.now(),
    revoked_at timestamptz,
    is_primary boolean not null default false,
    primary key (user_id, device_id),
    constraint device_sessions_user_auth_session_unique unique (user_id, auth_session_id)
);

alter table public.device_sessions add column if not exists is_primary boolean not null default false;

create unique index if not exists device_sessions_one_active_primary_per_user_idx
    on public.device_sessions (user_id) where is_primary = true and revoked_at is null;

create index if not exists device_sessions_active_by_user_idx
    on public.device_sessions (user_id, last_seen_at desc)
    where revoked_at is null;

alter table public.device_sessions enable row level security;
revoke all on table public.device_sessions from anon, authenticated;
grant select on table public.device_sessions to authenticated;

drop policy if exists "device_sessions_read_own" on public.device_sessions;
create policy "device_sessions_read_own"
    on public.device_sessions
    for select
    to authenticated
    using (user_id = (select auth.uid()));

create or replace function public.register_warisat_device(
    p_device_id uuid,
    p_device_name text,
    p_platform text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
    v_auth_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
    v_device_name text := coalesce(nullif(left(btrim(coalesce(p_device_name, '')), 80), ''), 'WariSat');
    v_platform text := lower(coalesce(p_platform, 'other'));
    v_device_is_active boolean := false;
    v_active_count integer := 0;
begin
    if v_user_id is null or v_auth_session_id is null
       or not exists (
            select 1 from auth.sessions as auth_session
             where auth_session.id = v_auth_session_id
               and auth_session.user_id = v_user_id
       ) then
        raise exception 'An active Supabase Auth session is required.' using errcode = '28000';
    end if;
    if p_device_id is null then
        raise exception 'A device identifier is required.' using errcode = '22023';
    end if;
    if v_platform not in ('android', 'windows', 'macos', 'linux', 'web', 'other') then
        v_platform := 'other';
    end if;

    -- Serialize registrations per account so two simultaneous logins cannot take the same last slot.
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_user_id::text, 0)
    );

    -- A device silent for 30 days no longer occupies a slot.
    update public.device_sessions
       set revoked_at = pg_catalog.now(), is_primary = false
     where user_id = v_user_id
       and revoked_at is null
       and last_seen_at < pg_catalog.now() - interval '30 days';

    -- A remotely revoked Auth session cannot reclaim a device slot with the same still-unexpired JWT.
    if exists (
        select 1
          from public.device_sessions as session_row
         where session_row.user_id = v_user_id
           and session_row.auth_session_id = v_auth_session_id
           and session_row.revoked_at is not null
    ) then
        select count(*)::integer into v_active_count
          from public.device_sessions as session_row
         where session_row.user_id = v_user_id
           and session_row.revoked_at is null
           and session_row.last_seen_at >= pg_catalog.now() - interval '30 days';
        return pg_catalog.jsonb_build_object(
            'allowed', false,
            'reason', 'session_revoked',
            'active_count', v_active_count,
            'max_devices', 3,
            'message', 'Cette session a été révoquée. Déconnectez-vous, puis reconnectez-vous pour enregistrer un nouvel appareil.'
        );
    end if;

    -- A Supabase Auth session must never be presented as two separate devices.
    if exists (
        select 1
          from public.device_sessions as session_row
         where session_row.user_id = v_user_id
           and session_row.auth_session_id = v_auth_session_id
           and session_row.device_id <> p_device_id
    ) then
        select count(*)::integer into v_active_count
          from public.device_sessions as session_row
         where session_row.user_id = v_user_id
           and session_row.revoked_at is null
           and session_row.last_seen_at >= pg_catalog.now() - interval '30 days';
        return pg_catalog.jsonb_build_object(
            'allowed', false,
            'reason', 'session_conflict',
            'active_count', v_active_count,
            'max_devices', 3,
            'message', 'Cette session est déjà associée à un autre appareil.'
        );
    end if;

    select exists (
        select 1
          from public.device_sessions as session_row
         where session_row.user_id = v_user_id
           and session_row.device_id = p_device_id
           and session_row.revoked_at is null
           and session_row.last_seen_at >= pg_catalog.now() - interval '30 days'
    ) into v_device_is_active;

    if not v_device_is_active then
        select count(*)::integer into v_active_count
          from public.device_sessions as session_row
         where session_row.user_id = v_user_id
           and session_row.revoked_at is null
           and session_row.last_seen_at >= pg_catalog.now() - interval '30 days';

        if v_active_count >= 3 then
            return pg_catalog.jsonb_build_object(
                'allowed', false,
                'reason', 'device_limit',
                'active_count', v_active_count,
                'max_devices', 3,
                'message', 'La limite de 3 appareils est atteinte. Déconnectez un appareil pour continuer.'
            );
        end if;
    end if;

    insert into public.device_sessions (
        user_id, device_id, auth_session_id, device_name, platform, created_at, last_seen_at, revoked_at
    )
    values (
        v_user_id, p_device_id, v_auth_session_id, v_device_name, v_platform,
        pg_catalog.now(), pg_catalog.now(), null
    )
    on conflict (user_id, device_id) do update
       set auth_session_id = excluded.auth_session_id,
           device_name = excluded.device_name,
           platform = excluded.platform,
           last_seen_at = pg_catalog.now(),
           revoked_at = null;

    -- Web browsers may occupy a device slot, but may never become the account's primary device.
    if v_platform in ('android', 'windows', 'macos', 'linux')
       and not exists (
        select 1 from public.device_sessions primary_row
         where primary_row.user_id = v_user_id and primary_row.is_primary = true
           and primary_row.revoked_at is null
           and primary_row.last_seen_at >= pg_catalog.now() - interval '30 days'
    ) then
        update public.device_sessions set is_primary = true
         where user_id = v_user_id and device_id = p_device_id
           and auth_session_id = v_auth_session_id and revoked_at is null;
    end if;

    select count(*)::integer into v_active_count
      from public.device_sessions as session_row
     where session_row.user_id = v_user_id
       and session_row.revoked_at is null
       and session_row.last_seen_at >= pg_catalog.now() - interval '30 days';

    return pg_catalog.jsonb_build_object(
        'allowed', true,
        'reason', 'registered',
        'active_count', v_active_count,
        'max_devices', 3
    );
end;
$$;

create or replace function public.heartbeat_warisat_device(p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
    v_auth_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
    v_updated integer := 0;
begin
    if v_user_id is null or v_auth_session_id is null or p_device_id is null
       or not exists (
            select 1 from auth.sessions as auth_session
             where auth_session.id = v_auth_session_id
               and auth_session.user_id = v_user_id
       ) then
        return pg_catalog.jsonb_build_object('active', false);
    end if;

    update public.device_sessions
       set last_seen_at = pg_catalog.now()
     where user_id = v_user_id
       and device_id = p_device_id
       and auth_session_id = v_auth_session_id
       and revoked_at is null
       and last_seen_at >= pg_catalog.now() - interval '30 days';

    get diagnostics v_updated = row_count;
    return pg_catalog.jsonb_build_object('active', v_updated > 0);
end;
$$;

create or replace function public.release_warisat_device(p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
    v_auth_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
    v_updated integer := 0;
    v_was_primary boolean := false;
begin
    if v_user_id is null or v_auth_session_id is null or p_device_id is null
       or not exists (
            select 1 from auth.sessions as auth_session
             where auth_session.id = v_auth_session_id
               and auth_session.user_id = v_user_id
       ) then
        return pg_catalog.jsonb_build_object('released', false);
    end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user_id::text, 0));

    select coalesce(is_primary, false) into v_was_primary
      from public.device_sessions
     where user_id = v_user_id and device_id = p_device_id
       and auth_session_id = v_auth_session_id and revoked_at is null
     for update;

    update public.device_sessions
       set revoked_at = pg_catalog.now(), last_seen_at = pg_catalog.now(), is_primary = false
     where user_id = v_user_id and device_id = p_device_id
       and auth_session_id = v_auth_session_id and revoked_at is null;
    get diagnostics v_updated = row_count;

    if v_updated > 0 and v_was_primary then
        update public.device_sessions set is_primary = true
         where user_id = v_user_id
           and device_id = (
               select candidate.device_id from public.device_sessions candidate
                where candidate.user_id = v_user_id and candidate.revoked_at is null
                  and candidate.platform in ('android', 'windows', 'macos', 'linux')
                  and candidate.last_seen_at >= pg_catalog.now() - interval '30 days'
                order by candidate.last_seen_at desc, candidate.created_at asc limit 1
           );
    end if;
    return pg_catalog.jsonb_build_object('released', v_updated > 0);
end;
$$;

create or replace function public.revoke_warisat_device(p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
    v_auth_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
    v_updated integer := 0;
begin
    if v_user_id is null or v_auth_session_id is null
       or not exists (
            select 1 from auth.sessions as auth_session
             where auth_session.id = v_auth_session_id
               and auth_session.user_id = v_user_id
       ) then
        raise exception 'An active Supabase Auth session is required.' using errcode = '28000';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user_id::text, 0));

    if p_device_id is null then
        raise exception 'A device identifier is required.' using errcode = '22023';
    end if;

    if not exists (
        select 1 from public.device_sessions primary_row
         where primary_row.user_id = v_user_id and primary_row.auth_session_id = v_auth_session_id
           and primary_row.is_primary = true and primary_row.revoked_at is null
           and primary_row.last_seen_at >= pg_catalog.now() - interval '30 days'
    ) then
        raise exception 'Only the primary WariSat device can remotely disconnect other devices.'
            using errcode = '42501';
    end if;

    -- The primary device cannot revoke itself through the remote-device action.
    update public.device_sessions
       set revoked_at = pg_catalog.now(), last_seen_at = pg_catalog.now()
     where user_id = v_user_id
       and device_id = p_device_id
       and auth_session_id <> v_auth_session_id
       and revoked_at is null;

    get diagnostics v_updated = row_count;
    return pg_catalog.jsonb_build_object('revoked', v_updated > 0);
end;
$$;

create or replace function public.is_warisat_device_session_active()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
          from public.device_sessions as session_row
         where session_row.user_id = (select auth.uid())
           and session_row.auth_session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
           and session_row.revoked_at is null
           and session_row.last_seen_at >= pg_catalog.now() - interval '30 days'
           and exists (
               select 1
                 from auth.sessions as auth_session
                where auth_session.id = session_row.auth_session_id
                  and auth_session.user_id = session_row.user_id
           )
    );
$$;

revoke all on function public.register_warisat_device(uuid, text, text) from public, anon;
revoke all on function public.heartbeat_warisat_device(uuid) from public, anon;
revoke all on function public.release_warisat_device(uuid) from public, anon;
revoke all on function public.revoke_warisat_device(uuid) from public, anon;
revoke all on function public.is_warisat_device_session_active() from public, anon;
grant execute on function public.register_warisat_device(uuid, text, text) to authenticated;
grant execute on function public.heartbeat_warisat_device(uuid) to authenticated;
grant execute on function public.release_warisat_device(uuid) to authenticated;
grant execute on function public.revoke_warisat_device(uuid) to authenticated;
grant execute on function public.is_warisat_device_session_active() to authenticated;

-- Every profile read now requires the calling Auth session to own an active device slot.
drop policy if exists "profiles_read_own_or_admin" on public.profiles;
create policy "profiles_read_own_or_admin"
    on public.profiles
    for select
    to authenticated
    using (
        (select public.is_warisat_device_session_active())
        and (id = (select auth.uid()) or (select public.is_warisat_admin()))
    );

commit;
