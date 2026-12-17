-- WariSat: allow an Android installation to recover the primary slot after a reinstall/update
-- that changed its locally generated device UUID.
-- Apply once in the Supabase SQL Editor after device-sessions.sql.

begin;

create or replace function public.recover_warisat_primary_device(p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
    v_auth_session_id uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
    v_auth_time bigint := coalesce(
        nullif(auth.jwt() ->> 'auth_time', '')::bigint,
        (
            select max(nullif(method_row.value ->> 'timestamp', '')::bigint)
              from pg_catalog.jsonb_array_elements(
                  case
                      when pg_catalog.jsonb_typeof(auth.jwt() -> 'amr') = 'array'
                          then auth.jwt() -> 'amr'
                      else '[]'::jsonb
                  end
              ) as method_row(value)
        )
    );
    v_primary public.device_sessions%rowtype;
    v_current public.device_sessions%rowtype;
    v_current_exists boolean := false;
begin
    if v_user_id is null or v_auth_session_id is null or p_device_id is null
       or not exists (
            select 1
              from auth.sessions as auth_session
             where auth_session.id = v_auth_session_id
               and auth_session.user_id = v_user_id
       ) then
        raise exception 'An active Supabase Auth session and device identifier are required.'
            using errcode = '28000';
    end if;

    -- Require a fresh sign-in before transferring the account's primary-device role.
    if v_auth_time is null
       or pg_catalog.to_timestamp(v_auth_time::double precision) < pg_catalog.now() - interval '15 minutes' then
        return pg_catalog.jsonb_build_object(
            'recovered', false,
            'reason', 'reauth_required',
            'message', 'Pour sécuriser le transfert, déconnectez-vous puis reconnectez-vous à votre compte avant de réessayer.'
        );
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_user_id::text, 0)
    );

    -- A Supabase Auth session cannot be reassigned from another device identity.
    if exists (
        select 1
          from public.device_sessions as session_row
         where session_row.user_id = v_user_id
           and session_row.auth_session_id = v_auth_session_id
           and session_row.device_id <> p_device_id
    ) then
        return pg_catalog.jsonb_build_object(
            'recovered', false,
            'reason', 'session_conflict',
            'message', 'Cette session est déjà associée à un autre appareil. Déconnectez-vous puis reconnectez-vous.'
        );
    end if;

    select *
      into v_primary
      from public.device_sessions as session_row
     where session_row.user_id = v_user_id
       and session_row.is_primary = true
       and session_row.revoked_at is null
       and session_row.last_seen_at >= pg_catalog.now() - interval '30 days'
     order by session_row.last_seen_at desc
     limit 1
     for update;

    if not found then
        return pg_catalog.jsonb_build_object(
            'recovered', false,
            'reason', 'primary_not_found',
            'message', 'Aucun appareil principal actif à récupérer. Réessayez simplement la connexion.'
        );
    end if;

    if v_primary.platform <> 'android' then
        return pg_catalog.jsonb_build_object(
            'recovered', false,
            'reason', 'unsupported_primary_platform',
            'message', 'La récupération automatique concerne uniquement un ancien appareil principal Android.'
        );
    end if;

    if v_primary.device_id = p_device_id then
        update public.device_sessions
           set auth_session_id = v_auth_session_id,
               last_seen_at = pg_catalog.now(),
               device_name = 'WariSat Android',
               platform = 'android'
         where user_id = v_user_id
           and device_id = p_device_id
           and revoked_at is null;

        return pg_catalog.jsonb_build_object(
            'recovered', true,
            'reason', 'already_primary',
            'active_count', (
                select count(*)::integer
                  from public.device_sessions
                 where user_id = v_user_id
                   and revoked_at is null
                   and last_seen_at >= pg_catalog.now() - interval '30 days'
            )
        );
    end if;

    -- Do not let a second Android device take over while the old primary is still active.
    if v_primary.last_seen_at >= pg_catalog.now() - interval '10 minutes' then
        return pg_catalog.jsonb_build_object(
            'recovered', false,
            'reason', 'primary_recently_active',
            'message', 'L’ancien appareil principal est encore considéré comme actif. Attendez 10 minutes après sa dernière activité, puis réessayez.'
        );
    end if;

    select *
      into v_current
      from public.device_sessions as session_row
     where session_row.user_id = v_user_id
       and session_row.device_id = p_device_id
     for update;
    v_current_exists := found;

    if v_current_exists and v_current.platform <> 'android' then
        return pg_catalog.jsonb_build_object(
            'recovered', false,
            'reason', 'unsupported_current_platform',
            'message', 'Cette récupération est réservée à l’application Android.'
        );
    end if;

    if v_current_exists then
        -- Demote/revoke the obsolete primary first to satisfy the one-primary unique index.
        update public.device_sessions
           set is_primary = false,
               revoked_at = pg_catalog.now(),
               last_seen_at = pg_catalog.now()
         where user_id = v_user_id
           and device_id = v_primary.device_id
           and is_primary = true
           and revoked_at is null;

        update public.device_sessions
           set auth_session_id = v_auth_session_id,
               device_name = 'WariSat Android',
               platform = 'android',
               last_seen_at = pg_catalog.now(),
               revoked_at = null,
               is_primary = true
         where user_id = v_user_id
           and device_id = p_device_id;
    else
        -- Re-key the old primary row instead of consuming a fourth device slot.
        update public.device_sessions
           set device_id = p_device_id,
               auth_session_id = v_auth_session_id,
               device_name = 'WariSat Android',
               platform = 'android',
               last_seen_at = pg_catalog.now(),
               revoked_at = null,
               is_primary = true
         where user_id = v_user_id
           and device_id = v_primary.device_id
           and is_primary = true
           and revoked_at is null;
    end if;

    return pg_catalog.jsonb_build_object(
        'recovered', true,
        'reason', 'primary_recovered',
        'active_count', (
            select count(*)::integer
              from public.device_sessions
             where user_id = v_user_id
               and revoked_at is null
               and last_seen_at >= pg_catalog.now() - interval '30 days'
        ),
        'max_devices', 3
    );
end;
$$;

revoke all on function public.recover_warisat_primary_device(uuid) from public, anon;
grant execute on function public.recover_warisat_primary_device(uuid) to authenticated;

commit;
