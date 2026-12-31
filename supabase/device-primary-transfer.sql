-- WariSat: allow the currently authenticated native device to take the primary role.
-- Apply once in the Supabase SQL Editor after device-sessions.sql and device-primary-policy.sql.
-- A recent interactive sign-in is required; a background token refresh is not sufficient.

create or replace function public.transfer_warisat_primary_device(p_device_id uuid)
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
    v_platform text;
    v_updated integer := 0;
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

    if v_auth_time is null
       or pg_catalog.to_timestamp(v_auth_time::double precision) < pg_catalog.now() - interval '15 minutes' then
        return pg_catalog.jsonb_build_object(
            'transferred', false,
            'reason', 'reauth_required',
            'message', 'Pour sécuriser le transfert, déconnectez-vous puis reconnectez-vous à votre compte avant de réessayer.'
        );
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_user_id::text, 0)
    );

    select session_row.platform
      into v_platform
      from public.device_sessions as session_row
     where session_row.user_id = v_user_id
       and session_row.device_id = p_device_id
       and session_row.auth_session_id = v_auth_session_id
       and session_row.revoked_at is null
       and session_row.last_seen_at >= pg_catalog.now() - interval '30 days'
     for update;

    if not found then
        return pg_catalog.jsonb_build_object(
            'transferred', false,
            'reason', 'device_not_registered',
            'message', 'Cet appareil n’est pas enregistré avec la session actuelle. Déconnectez-vous puis reconnectez-vous.'
        );
    end if;

    if v_platform not in ('android', 'windows', 'macos', 'linux') then
        return pg_catalog.jsonb_build_object(
            'transferred', false,
            'reason', 'unsupported_platform',
            'message', 'Le rôle principal est réservé aux applications WariSat installées sur Android, Windows, macOS ou Linux.'
        );
    end if;

    if exists (
        select 1
          from public.device_sessions as session_row
         where session_row.user_id = v_user_id
           and session_row.device_id = p_device_id
           and session_row.auth_session_id = v_auth_session_id
           and session_row.is_primary = true
           and session_row.revoked_at is null
    ) then
        return pg_catalog.jsonb_build_object(
            'transferred', true,
            'reason', 'already_primary'
        );
    end if;

    -- Demote the old primary first to satisfy the one-active-primary unique index.
    update public.device_sessions
       set is_primary = false
     where user_id = v_user_id
       and is_primary = true
       and revoked_at is null;

    update public.device_sessions
       set is_primary = true,
           last_seen_at = pg_catalog.now()
     where user_id = v_user_id
       and device_id = p_device_id
       and auth_session_id = v_auth_session_id
       and revoked_at is null;

    get diagnostics v_updated = row_count;
    return pg_catalog.jsonb_build_object(
        'transferred', v_updated > 0,
        'reason', 'primary_transferred'
    );
end;
$$;

revoke all on function public.transfer_warisat_primary_device(uuid) from public, anon;
grant execute on function public.transfer_warisat_primary_device(uuid) to authenticated;
