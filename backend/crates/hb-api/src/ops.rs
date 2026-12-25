//! Most endpoints are one database call made as the signed-in caller, so they
//! are listed here rather than written out. The statement gets one JSON value,
//! `$1`, holding the body, query and path fields (path wins), and returns one
//! JSON value. Permissions, row level security and every rule are the
//! database's; values are only ever bound, never pasted into the statement.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Query, RawPathParams, State};
use axum::http::{Method, StatusCode};
use axum::routing::{MethodFilter, on};
use axum::{Json, Router};
use hb_core::input::sanitize_search;
use hb_db::{Caller, Context, begin};
use serde_json::{Map, Value};

use crate::auth::{mark_ok, take};
use crate::error::{ApiError, ApiResult};
use crate::extract::{ClientIp, Signed, Who, context};
use crate::state::AppState;

#[derive(Clone, Copy)]
struct Op {
    method: Method2,
    path: &'static str,
    who: Who,
    /// Fields the request must carry. A trailing `?` means the value may be
    /// null. A missing field would reach the database as null, and some
    /// functions read null as "no".
    needs: &'static [&'static str],
    sql: &'static str,
    /// The statement reads or writes campus PINs.
    pin_key: bool,
    limit: Option<&'static Limit>,
}

/// How often one caller may try. Counted in the database, before the work, so
/// that tries sent at the same moment count too.
struct Limit {
    name: &'static str,
    max: i32,
    seconds: f64,
    /// Counted by network address instead of by account.
    per_ip: bool,
    /// A reply with `"ok": true` gives the try back.
    failures_only: bool,
    refused: &'static str,
}

/// Roll numbers count up: without this one kiosk could walk through them all.
const STUDENT_LOGINS: Limit = Limit {
    name: "kiosk-login",
    max: 30,
    seconds: 600.0,
    per_ip: false,
    failures_only: false,
    refused: "Too many logins on this kiosk. Please wait 10 minutes, or see the operator.",
};

const PAIRING: Limit = Limit {
    name: "pair-try",
    max: 10,
    seconds: 600.0,
    per_ip: true,
    failures_only: true,
    refused: "Too many wrong codes. Wait 10 minutes and try again.",
};

#[derive(Clone, Copy)]
enum Method2 {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

impl Method2 {
    fn filter(self) -> MethodFilter {
        let method = match self {
            Self::Get => Method::GET,
            Self::Post => Method::POST,
            Self::Put => Method::PUT,
            Self::Patch => Method::PATCH,
            Self::Delete => Method::DELETE,
        };
        MethodFilter::try_from(method).expect("a standard method")
    }
}

const fn op(method: Method2, who: Who, path: &'static str, sql: &'static str) -> Op {
    Op {
        method,
        path,
        who,
        needs: &[],
        sql,
        pin_key: false,
        limit: None,
    }
}

impl Op {
    const fn needs(self, needs: &'static [&'static str]) -> Op {
        Op { needs, ..self }
    }

    const fn limited(self, limit: &'static Limit) -> Op {
        Op {
            limit: Some(limit),
            ..self
        }
    }
}

const fn pin_op(method: Method2, who: Who, path: &'static str, sql: &'static str) -> Op {
    Op {
        pin_key: true,
        ..op(method, who, path, sql)
    }
}

use Method2::{Delete, Get, Patch, Post, Put};
use Who::{Anyone, Kiosk, Parent, Staff, Super};

#[rustfmt::skip]
const OPERATIONS: &[Op] = &[
    op(Post, Anyone, "/v1/auth/parent/signup/check",
       "select public.parent_signup_status($1->>'phone')::jsonb")
    .needs(&["phone"]),
    // For the super login screen's "wrong password" or "no such account".
    op(Post, Anyone, "/v1/auth/super/email-exists",
       "select jsonb_build_object('exists', public.staff_email_exists($1->>'email'))")
    .needs(&["email"]),
    op(Post, Parent, "/v1/auth/parent/profile",
       "select public.register_parent($1->>'phone', coalesce($1->>'name', ''))::jsonb")
    .needs(&["phone"]),

    // ---- kiosk ----
    op(Post, Kiosk, "/v1/kiosk/pair",
       "select public.pair_kiosk($1->>'code')::jsonb")
    .needs(&["code"])
    .limited(&PAIRING),
    op(Get, Kiosk, "/v1/kiosk/status",
       "select public.kiosk_status($1->>'app_version')::jsonb"),
    op(Post, Kiosk, "/v1/kiosk/unlock-log",
       "select null::jsonb from public.kiosk_report_unlock(($1->>'unlocked_at')::timestamptz)")
    .needs(&["unlocked_at"]),
    op(Post, Kiosk, "/v1/kiosk/sessions/login",
       "select public.kiosk_student_login($1->>'student_code')::jsonb")
    .needs(&["student_code"])
    .limited(&STUDENT_LOGINS),
    op(Post, Kiosk, "/v1/kiosk/sessions/login-card",
       "select public.kiosk_card_login($1->>'uid')::jsonb")
    .needs(&["uid"])
    .limited(&STUDENT_LOGINS),
    op(Get, Kiosk, "/v1/kiosk/sessions/{id}",
       "select public.kiosk_session_view(($1->>'id')::uuid)::jsonb"),
    op(Post, Kiosk, "/v1/kiosk/sessions/{id}/logout",
       "select null::jsonb from public.kiosk_student_logout(($1->>'id')::uuid, coalesce($1->>'reason', 'logout'))"),
    op(Post, Kiosk, "/v1/kiosk/sessions/{id}/notices/read",
       "select null::jsonb from public.kiosk_mark_notices_read(($1->>'id')::uuid)"),
    op(Get, Kiosk, "/v1/kiosk/calls/{id}",
       "select public.kiosk_call_status(($1->>'id')::uuid)::jsonb"),
    op(Post, Kiosk, "/v1/kiosk/calls/{id}/end",
       "select null::jsonb from public.kiosk_end_call(($1->>'id')::uuid, coalesce($1->>'reason', 'hung_up'))"),

    // ---- parent ----
    op(Get, Parent, "/v1/parent/home", "select public.parent_home()::jsonb"),
    op(Get, Parent, "/v1/parent/ringing", "select public.parent_ringing_calls()::jsonb"),
    op(Get, Parent, "/v1/parent/calls/recent", "select public.parent_recent_calls()::jsonb"),
    op(Get, Parent, "/v1/parent/notifications",
       "select coalesce(jsonb_agg(n), '[]') from (
          select id, kind, created_at, read_at, student_id from public.notifications
           where recipient = 'parent' and kind = 'missed_call'
           order by created_at desc limit 100) n"),
    // The app claims the phone again after saving a profile (one device at a time).
    op(Post, Parent, "/v1/parent/device",
       "select null::jsonb from public.parent_claim_device($1->>'device_id')")
    .needs(&["device_id"]),
    op(Post, Parent, "/v1/parent/notifications/read",
       "select null::jsonb from public.parent_mark_read()"),
    op(Post, Parent, "/v1/parent/call-me",
       "select public.parent_call_me(($1->>'student_id')::uuid)::jsonb")
    .needs(&["student_id"]),
    op(Put, Parent, "/v1/parent/push-tokens",
       "select case when $1->>'voip_token' is null
                    then (select null::jsonb from public.parent_set_push_token($1->>'fcm_token'))
                    else (select null::jsonb from public.parent_set_voip_token($1->>'voip_token', $1->>'fcm_token'))
               end")
    .needs(&["fcm_token"]),
    op(Delete, Parent, "/v1/parent/push-tokens",
       "select null::jsonb from public.parent_clear_push_token($1->>'token')")
    .needs(&["token"]),
    op(Post, Parent, "/v1/parent/calls/{id}/decline",
       "select null::jsonb from public.parent_decline_call(($1->>'id')::uuid)"),
    op(Post, Parent, "/v1/parent/calls/{id}/leave",
       "select null::jsonb from public.parent_leave_call(($1->>'id')::uuid)"),
    op(Post, Parent, "/v1/parent/calls/{id}/busy",
       "select null::jsonb from public.parent_on_other_call(($1->>'id')::uuid)"),
    op(Post, Parent, "/v1/parent/test-call",
       "select to_jsonb(public.parent_start_test_call($1->>'token'))")
    .needs(&["token"]),
    op(Post, Parent, "/v1/parent/test-call/{id}/answer",
       "select null::jsonb from public.parent_answer_test_call(($1->>'id')::uuid)"),

    // ---- campus teams and super users ----
    op(Get, Staff, "/v1/me",
       "select to_jsonb(s) from (
          select id, full_name, login_id, role, is_active, deleted_at
            from public.staff where id = auth.uid()) s"),
    op(Get, Staff, "/v1/staff/operators",
       "select coalesce(jsonb_agg(s), '[]') from (
          select id, full_name, role, is_active, login_id, deleted_at from public.staff
           order by is_active desc, login_id nulls first, full_name) s"),
    op(Get, Staff, "/v1/staff/home/today",
       "select coalesce(jsonb_agg(t), '[]') from (
          select r.amount, coalesce((select jsonb_agg(jsonb_build_object('id', x.id))
                   from public.recharge_reversals x where x.recharge_id = r.id), '[]') as recharge_reversals
            from public.recharges r
           where r.created_at >= coalesce(($1->>'since')::timestamptz,
                   date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')
             and (r.staff_id = auth.uid()
                  or exists (select 1 from public.staff where id = auth.uid() and role = 'super_user'))) t"),
    op(Get, Staff, "/v1/staff/students",
       "select coalesce(jsonb_agg(s), '[]') from (
          select id, student_code, full_name, balance, is_blocked, blocked_reason, created_at, zone_id, deleted_at
            from public.students
           where ($1->>'all' = 'true' or deleted_at is null)
             and (coalesce($1->>'q', '') = ''
                  or student_code ilike '%' || ($1->>'q') || '%'
                  or full_name ilike '%' || ($1->>'q') || '%')
           order by student_code
           limit least(greatest(coalesce(($1->>'limit')::int, 50), 0), 200)
          offset greatest(coalesce(($1->>'offset')::int, 0), 0)) s"),
    op(Post, Staff, "/v1/staff/students",
       "select public.add_student_with_card($1->>'name', $1->>'card_uid', $1->'parents',
                                            ($1->>'zone_id')::uuid, ($1->>'recharge')::int)")
    .needs(&["name", "card_uid", "parents"]),
    op(Get, Staff, "/v1/staff/students/{id}",
       "select jsonb_build_object(
          'student', (select to_jsonb(s) from (
              select id, student_code, full_name, balance, is_blocked, blocked_reason, created_at, zone_id
                from public.students where id = ($1->>'id')::uuid and deleted_at is null) s),
          'contacts', coalesce((select jsonb_agg(c order by c.slot) from public.student_contacts c
              where c.student_id = ($1->>'id')::uuid), '[]'),
          'card', (select to_jsonb(k) from (
              select card_uid, status, assigned_at, blocked_at, blocked_reason from public.student_cards
               where student_id = ($1->>'id')::uuid
               order by status, blocked_at desc nulls first limit 1) k))"),
    op(Patch, Staff, "/v1/staff/students/{id}",
       "select to_jsonb(public.update_student(($1->>'id')::uuid,
          (select student_code from public.students where id = ($1->>'id')::uuid), $1->>'name'))")
    .needs(&["name"]),
    op(Delete, Staff, "/v1/staff/students/{id}",
       "select null::jsonb from public.delete_student(($1->>'id')::uuid)"),
    op(Post, Staff, "/v1/staff/students/{id}/block",
       "select to_jsonb(public.set_student_blocked(($1->>'id')::uuid, ($1->>'blocked')::boolean, $1->>'reason'))")
    .needs(&["blocked"]),
    op(Get, Staff, "/v1/staff/students/{id}/recharges",
       "select coalesce(jsonb_agg(t), '[]') from (
          select r.id, r.amount, r.new_balance, r.created_at, r.staff_name,
                 coalesce((select jsonb_agg(jsonb_build_object('id', x.id))
                   from public.recharge_reversals x where x.recharge_id = r.id), '[]') as recharge_reversals
            from public.recharges r
           where r.student_id = ($1->>'id')::uuid
             and r.created_at >= coalesce(($1->>'since')::timestamptz, now() - interval '15 minutes')
           order by r.created_at desc limit 100) t"),
    op(Get, Staff, "/v1/staff/students/{id}/contact-fees",
       "select coalesce(jsonb_agg(t.item order by t.at desc), '[]') from (
          select f.created_at as at, to_jsonb(f) || jsonb_build_object('contact_fee_reversals',
                 coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'staff_name', x.staff_name, 'created_at', x.created_at))
                   from public.contact_fee_reversals x where x.fee_id = f.id), '[]')) as item
            from public.contact_fees f
           where f.student_id = ($1->>'id')::uuid and f.amount > 0
             and f.created_at >= coalesce(($1->>'since')::timestamptz, now() - interval '5 minutes')) t"),
    op(Put, Staff, "/v1/staff/students/{id}/contacts/{slot}",
       "select to_jsonb(public.set_student_contact(($1->>'id')::uuid, ($1->>'slot')::smallint,
          $1->>'name', $1->>'phone', ($1->>'expected_fee')::int))")
    .needs(&["name", "phone"]),
    op(Delete, Staff, "/v1/staff/students/{id}/contacts/{slot}",
       "select null::jsonb from public.remove_student_contact(($1->>'id')::uuid, ($1->>'slot')::smallint)"),
    op(Get, Staff, "/v1/staff/contact-fee", "select to_jsonb(public.contact_fee_now())"),
    op(Post, Staff, "/v1/staff/contact-fees/{id}/revert",
       "select to_jsonb(public.revert_contact_fee(($1->>'id')::bigint))"),
    op(Post, Staff, "/v1/staff/cards/lookup", "select public.lookup_card($1->>'uid')")
    .needs(&["uid"]),
    op(Post, Staff, "/v1/staff/cards/block",
       "select public.block_card($1->>'roll_number', $1->>'reason')")
    .needs(&["roll_number", "reason"]),
    op(Post, Staff, "/v1/staff/recharges/by-card",
       "select public.campus_recharge_once(($1->>'request_id')::uuid, ($1->>'student_id')::uuid,
                                           $1->>'card_uid', ($1->>'amount')::int)")
    .needs(&["request_id", "student_id", "card_uid", "amount"]),
    op(Post, Staff, "/v1/staff/recharges/{id}/revert",
       "select to_jsonb(public.revert_recharge(($1->>'id')::bigint, $1->>'reason'))"),

    op(Get, Staff, "/v1/staff/history/recharges",
       "select coalesce(jsonb_agg(t), '[]') from (
          select r.id, r.student_id, r.student_code, r.staff_name, r.amount, r.new_balance, r.created_at,
                 coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'staff_name', x.staff_name, 'created_at', x.created_at))
                   from public.recharge_reversals x where x.recharge_id = r.id), '[]') as recharge_reversals
            from public.recharges r
           where (($1->>'from') is null or r.created_at >= ($1->>'from')::timestamptz)
             and (($1->>'to') is null or r.created_at < ($1->>'to')::timestamptz)
             and (($1->>'student_id') is null or r.student_id = ($1->>'student_id')::uuid)
             and (($1->>'staff_id') is null or r.staff_id = ($1->>'staff_id')::uuid)
           order by r.created_at desc
           limit least(greatest(coalesce(($1->>'limit')::int, 50), 0), 5000)
          offset greatest(coalesce(($1->>'offset')::int, 0), 0)) t"),
    op(Get, Staff, "/v1/staff/history/contacts",
       "select coalesce(jsonb_agg(t), '[]') from (
          select id, student_code, slot, action, contact_name, phone, previous_contact_name,
                 previous_phone, staff_name, created_at
            from public.contact_changes
           where (($1->>'from') is null or created_at >= ($1->>'from')::timestamptz)
             and (($1->>'to') is null or created_at < ($1->>'to')::timestamptz)
             and (($1->>'student_id') is null or student_id = ($1->>'student_id')::uuid)
             and (($1->>'staff_id') is null or staff_id = ($1->>'staff_id')::uuid)
           order by created_at desc
           limit least(greatest(coalesce(($1->>'limit')::int, 50), 0), 5000)
          offset greatest(coalesce(($1->>'offset')::int, 0), 0)) t"),
    op(Get, Staff, "/v1/staff/history/cards",
       "select coalesce(jsonb_agg(t), '[]') from (
          select id, card_uid, event, student_code, student_name, other_student_code, reason, staff_name, created_at
            from public.card_events
           where (($1->>'from') is null or created_at >= ($1->>'from')::timestamptz)
             and (($1->>'to') is null or created_at < ($1->>'to')::timestamptz)
             and (($1->>'student_id') is null or student_id = ($1->>'student_id')::uuid
                  or other_student_id = ($1->>'student_id')::uuid)
             and (($1->>'staff_id') is null or staff_id = ($1->>'staff_id')::uuid)
           order by created_at desc
           limit least(greatest(coalesce(($1->>'limit')::int, 50), 0), 5000)
          offset greatest(coalesce(($1->>'offset')::int, 0), 0)) t"),
    op(Get, Staff, "/v1/staff/history/calls",
       "select coalesce(jsonb_agg(t), '[]') from (
          select c.id, c.call_type, c.is_conference, c.status, c.created_at, c.connected_at, c.ended_at,
                 c.end_reason, c.minutes_charged, c.tokens_charged,
                 (select jsonb_build_object('student_code', s.student_code, 'full_name', s.full_name,
                           'student_contacts', coalesce((select jsonb_agg(jsonb_build_object('contact_name', sc.contact_name, 'phone', sc.phone))
                              from public.student_contacts sc where sc.student_id = s.id), '[]'))
                    from public.students s where s.id = c.student_id) as students,
                 (select jsonb_build_object('name', k.name) from public.kiosks k where k.id = c.kiosk_id) as kiosks,
                 coalesce((select jsonb_agg(jsonb_build_object('contact_slot', p.contact_slot, 'phone', p.phone, 'outcome', p.outcome))
                    from public.call_participants p where p.call_id = c.id), '[]') as call_participants
            from public.calls c
           where (($1->>'from') is null or c.created_at >= ($1->>'from')::timestamptz)
             and (($1->>'to') is null or c.created_at < ($1->>'to')::timestamptz)
             and (($1->>'student_id') is null or c.student_id = ($1->>'student_id')::uuid)
           order by c.created_at desc
           limit least(greatest(coalesce(($1->>'limit')::int, 50), 0), 5000)
          offset greatest(coalesce(($1->>'offset')::int, 0), 0)) t"),

    op(Get, Staff, "/v1/staff/kiosks",
       "select coalesce(jsonb_agg(t), '[]') from (
          select k.id, k.name, k.location, k.is_enabled, k.last_seen_at, k.app_version, k.pin_set_at,
                 k.operator_id, k.login_mode,
                 (select jsonb_build_object('full_name', s.full_name, 'login_id', s.login_id)
                    from public.staff s where s.id = k.operator_id) as operator
            from public.kiosks k order by k.name) t"),
    op(Get, Staff, "/v1/staff/kiosks/{id}",
       "select to_jsonb(t) from (
          select id, name, location, is_enabled, last_seen_at, app_version, pin_set_at, operator_id,
                 auth_user_id, paired_at, login_mode
            from public.kiosks where id = ($1->>'id')::uuid) t"),

    // ---- super users only ----
    op(Get, Super, "/v1/super/zones", "select public.super_list_zones()::jsonb"),
    op(Patch, Super, "/v1/super/zones/{id}",
       "select null::jsonb from public.super_update_zone(($1->>'id')::uuid, $1->>'login_id', $1->>'name')")
    .needs(&["login_id", "name"]),
    pin_op(Get, Super, "/v1/super/zones/{id}/pin",
       "select to_jsonb(public.super_view_zone_pin(($1->>'id')::uuid))"),
    pin_op(Post, Super, "/v1/super/zones/{id}/pin",
       "select null::jsonb from public.super_set_zone_pin(($1->>'id')::uuid, $1->>'pin')")
    .needs(&["pin"]),
    op(Post, Super, "/v1/super/zones/{id}/block",
       "select null::jsonb from public.super_set_zone_blocked(($1->>'id')::uuid, ($1->>'blocked')::boolean)")
    .needs(&["blocked"]),
    op(Delete, Super, "/v1/super/zones/{id}",
       "select to_jsonb(public.super_remove_zone(($1->>'id')::uuid, ($1->>'move_kiosks_to')::uuid))"),
    op(Post, Super, "/v1/super/zones/{id}/kiosks-enabled",
       "select to_jsonb(public.set_operator_kiosks_enabled(($1->>'id')::uuid, ($1->>'enabled')::boolean))")
    .needs(&["enabled"]),
    op(Get, Super, "/v1/super/zones/{id}/recharges-today",
       "select public.super_campus_recharge_today(($1->>'id')::uuid)"),
    op(Get, Super, "/v1/super/staff",
       "select coalesce(jsonb_agg(s), '[]') from (
          select id, full_name, is_active from public.staff where role = 'super_user' order by full_name) s"),
    op(Patch, Super, "/v1/super/staff/{id}/active",
       "select to_jsonb(public.set_staff_active(($1->>'id')::uuid, ($1->>'active')::boolean, ($1->>'move_kiosks_to')::uuid))")
    .needs(&["active"]),
    op(Post, Super, "/v1/super/kiosks",
       "select to_jsonb(public.create_kiosk($1->>'name', $1->>'location', ($1->>'operator_id')::uuid))")
    .needs(&["name"]),
    op(Patch, Super, "/v1/super/kiosks/{id}",
       "select to_jsonb(public.update_kiosk(($1->>'id')::uuid, $1->>'name', $1->>'location'))")
    .needs(&["name", "location?"]),
    op(Post, Super, "/v1/super/kiosks/{id}/enabled",
       "select to_jsonb(public.set_kiosk_enabled(($1->>'id')::uuid, ($1->>'enabled')::boolean))")
    .needs(&["enabled"]),
    op(Post, Super, "/v1/super/kiosks/{id}/operator",
       "select to_jsonb(public.set_kiosk_operator(($1->>'id')::uuid, ($1->>'operator_id')::uuid))")
    .needs(&["operator_id?"]),
    op(Post, Super, "/v1/super/kiosks/{id}/pin",
       "select to_jsonb(public.set_kiosk_pin(($1->>'id')::uuid, $1->>'pin'))")
    .needs(&["pin"]),
    op(Post, Super, "/v1/super/kiosks/{id}/login-mode",
       "select to_jsonb(public.set_kiosk_login_mode(($1->>'id')::uuid, $1->>'mode'))")
    .needs(&["mode"]),
    op(Post, Super, "/v1/super/kiosks/{id}/pairing-code",
       "select to_jsonb(public.create_kiosk_pair_code(($1->>'id')::uuid))"),
    op(Put, Super, "/v1/super/students/{id}/zone",
       "select to_jsonb(public.super_set_student_zone(($1->>'id')::uuid, ($1->>'zone_id')::uuid))")
    .needs(&["zone_id?"]),
    op(Post, Super, "/v1/super/cards/unblock", "select public.unblock_card($1->>'roll_number')")
    .needs(&["roll_number"]),
    op(Get, Super, "/v1/super/insights",
       "select public.super_insights(($1->>'from')::date, ($1->>'to')::date,
                 string_to_array(nullif($1->>'zones', ''), ',')::uuid[])::jsonb")
    .needs(&["from", "to"]),
    op(Get, Super, "/v1/super/insights/spend-per-student",
       "select public.super_spend_per_student(($1->>'from')::date, ($1->>'to')::date,
                 string_to_array(nullif($1->>'zones', ''), ',')::uuid[])::jsonb")
    .needs(&["from", "to"]),
    op(Get, Super, "/v1/super/card-token-resets",
       "select coalesce(jsonb_agg(t), '[]') from (
          select id, student_code, student_name, reason, tokens_removed, staff_name, created_at
            from public.card_token_resets
           where created_at >= (($1->>'from')::date)::timestamp at time zone 'Asia/Kolkata'
             and created_at < (($1->>'to')::date + 1)::timestamp at time zone 'Asia/Kolkata'
             and (coalesce($1->>'zones', '') = ''
                  or zone_id = any(string_to_array($1->>'zones', ',')::uuid[]))
           order by created_at desc limit 5000) t")
    .needs(&["from", "to"]),
    op(Get, Super, "/v1/super/balance-check", "select public.super_balance_status()::jsonb"),
    op(Post, Super, "/v1/super/balance-check/run", "select public.super_run_balance_check()::jsonb"),
    op(Post, Super, "/v1/super/balance-check/accept",
       "select public.super_accept_balance_difference(($1->>'student_id')::uuid, $1->>'note')::jsonb")
    .needs(&["student_id", "note"]),
    op(Get, Super, "/v1/super/balance-changes",
       "select coalesce(jsonb_agg(t), '[]') from (
          select id, reason, delta, new_balance, via, note, staff_name, created_at
            from public.balance_changes where student_id = ($1->>'student_id')::uuid
           order by id desc limit 15) t")
    .needs(&["student_id"]),
    op(Get, Super, "/v1/super/recharge-limits",
       "select to_jsonb(t) from (
          select notify_at, stop_at, updated_at, updated_by_name from public.recharge_limits) t"),
    op(Put, Super, "/v1/super/recharge-limits",
       "select to_jsonb(public.super_set_recharge_limits(($1->>'notify_at')::int, ($1->>'stop_at')::int))")
    .needs(&["notify_at", "stop_at"]),
    op(Get, Super, "/v1/super/recharge-limits/changes",
       "select coalesce(jsonb_agg(t), '[]') from (
          select id, old_notify, old_stop, new_notify, new_stop, staff_name, created_at
            from public.recharge_limit_changes order by created_at desc limit 10) t"),
    op(Get, Super, "/v1/super/recharge-limits/alerts",
       "select coalesce(jsonb_agg(a), '[]') from public.super_open_recharge_alerts() a"),
    op(Post, Super, "/v1/super/recharge-limits/alerts/{id}/unlock",
       "select to_jsonb(public.super_unlock_campus_recharges(($1->>'id')::bigint))"),
    op(Post, Super, "/v1/super/recharge-limits/alerts/{id}/dismiss",
       "select null::jsonb from public.super_dismiss_recharge_alert(($1->>'id')::bigint)"),
    op(Get, Super, "/v1/super/token-settings",
       "select to_jsonb(t) from (
          select video_rate, audio_rate, calls_free, contact_fee_on, contact_fee, updated_at, updated_by_name
            from public.token_settings) t"),
    op(Get, Super, "/v1/super/token-settings/changes",
       "select coalesce(jsonb_agg(t), '[]') from (
          select id, setting, old_value, new_value, staff_name, created_at
            from public.token_setting_changes order by created_at desc limit 10) t"),
    op(Put, Super, "/v1/super/token-settings/call-prices",
       "select to_jsonb(public.super_set_call_prices(($1->>'video')::numeric, ($1->>'audio')::numeric, ($1->>'free')::boolean))")
    .needs(&["video", "audio", "free"]),
    op(Put, Super, "/v1/super/token-settings/contact-fee",
       "select to_jsonb(public.super_set_contact_fee(($1->>'on')::boolean, ($1->>'fee')::int))")
    .needs(&["on", "fee"]),
    op(Put, Super, "/v1/super/push-tokens",
       "select null::jsonb from public.super_set_push_token($1->>'token')")
    .needs(&["token"]),
    op(Delete, Super, "/v1/super/push-tokens",
       "select null::jsonb from public.super_clear_push_token($1->>'token')")
    .needs(&["token"]),

];

/// Body, then query, then path: the path always wins.
fn arguments(
    path: &RawPathParams,
    query: HashMap<String, String>,
    body: &[u8],
) -> ApiResult<Value> {
    let mut fields: Map<String, Value> = if body.is_empty() {
        Map::new()
    } else {
        serde_json::from_slice(body).map_err(|_| ApiError::bad_request("Invalid request"))?
    };
    fields.extend(query.into_iter().map(|(k, v)| (k, Value::String(v))));
    fields.extend(
        path.iter()
            .map(|(k, v)| (k.to_owned(), Value::String(v.to_owned()))),
    );
    // Search text reaches a pattern match, so it is cleaned as the apps clean it.
    if let Some(Value::String(q)) = fields.get_mut("q") {
        *q = sanitize_search(q);
    }
    Ok(Value::Object(fields))
}

fn check(op: Op, args: &Value) -> ApiResult<()> {
    for field in op.needs {
        let (name, may_be_null) = match field.strip_suffix('?') {
            Some(name) => (name, true),
            None => (*field, false),
        };
        match args.get(name) {
            Some(Value::Null) if may_be_null => {}
            Some(Value::Null) | None => return Err(ApiError::bad_request("Invalid request")),
            Some(_) => {}
        }
    }
    Ok(())
}

async fn run(
    state: &AppState,
    op: Op,
    context: Context<'_>,
    args: Value,
) -> ApiResult<Json<Value>> {
    check(op, &args)?;
    let context = if op.pin_key {
        context.with_zone_pin_key(&state.zone_pin_key)
    } else {
        context
    };
    let mut tx = begin(&state.pool, &context).await?;
    let result: Option<Option<Value>> = sqlx::query_scalar(op.sql)
        .bind(args)
        .fetch_optional(&mut *tx)
        .await?;
    // A function that answers "no" has still recorded the try.
    tx.commit().await?;
    Ok(Json(result.flatten().unwrap_or(Value::Null)))
}

async fn try_once(state: &AppState, limit: &Limit, by: &str) -> ApiResult<Vec<i64>> {
    let key = format!("{}:{by}", limit.name);
    take(
        state,
        &[(key, limit.max, limit.failures_only)],
        limit.seconds,
    )
    .await
    .map_err(|error| {
        if error.status() != StatusCode::TOO_MANY_REQUESTS {
            return error;
        }
        tracing::warn!(limit = limit.name, by, "limit reached");
        ApiError::new(StatusCode::TOO_MANY_REQUESTS, limit.refused)
    })
}

pub fn routes() -> Router<AppState> {
    OPERATIONS.iter().fold(Router::new(), |router, &op| {
        let method = op.method.filter();
        if op.who == Anyone {
            let handler = move |State(state): State<AppState>,
                                ClientIp(ip): ClientIp,
                                path: RawPathParams,
                                Query(query): Query<HashMap<String, String>>,
                                body: Bytes| async move {
                let args = arguments(&path, query, &body)?;
                let context = Context::new(Caller::Anonymous).from_ip(Some(&ip));
                run(&state, op, context, args).await
            };
            router.route(op.path, on(method, handler))
        } else {
            let handler = move |State(state): State<AppState>,
                                ClientIp(ip): ClientIp,
                                Signed(claims): Signed,
                                path: RawPathParams,
                                Query(query): Query<HashMap<String, String>>,
                                body: Bytes| async move {
                op.who.check(claims.role)?;
                let args = arguments(&path, query, &body)?;
                let tries = match op.limit {
                    None => None,
                    Some(limit) => {
                        let by = if limit.per_ip {
                            ip.clone()
                        } else {
                            claims.sub.to_string()
                        };
                        Some(try_once(&state, limit, &by).await?)
                    }
                };
                let reply = run(&state, op, context(&claims, &ip), args).await?;
                if let (Some(limit), Some(tries)) = (op.limit, tries)
                    && limit.failures_only
                    && reply.0["ok"] == true
                {
                    mark_ok(&state, &tries).await?;
                }
                Ok::<_, ApiError>(reply)
            };
            router.route(op.path, on(method, handler))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fields a request may leave out, because the statement or the function
    /// has a sensible meaning for null. Every other field must be in `needs`.
    const OPTIONAL: &[&str] = &[
        "id",
        "slot",
        "q",
        "all",
        "limit",
        "offset",
        "since",
        "from",
        "to",
        "student_id",
        "staff_id",
        "zones",
        "reason",
        "app_version",
        "voip_token",
        "zone_id",
        "recharge",
        "expected_fee",
        "move_kiosks_to",
        "location",
        "operator_id",
        "name",
    ];

    fn fields(sql: &str) -> Vec<&str> {
        sql.split("$1->")
            .skip(1)
            .filter_map(|rest| rest.split('\'').nth(1))
            .collect()
    }

    #[test]
    fn every_field_a_write_uses_is_required_or_knowingly_optional() {
        for op in OPERATIONS {
            if matches!(op.method, Method2::Get) {
                continue;
            }
            for field in fields(op.sql) {
                let needed = op.needs.iter().any(|n| n.trim_end_matches('?') == field);
                assert!(
                    needed || OPTIONAL.contains(&field),
                    "{} reads \"{field}\" without saying whether it is needed",
                    op.path
                );
            }
        }
    }
}
