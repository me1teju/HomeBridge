-- The domain tables, constraints and indexes, exactly as the 89 Supabase migrations
-- leave them (dumped from the reference database). Two differences: row level
-- security is gone (the Rust server checks access), and the three references to
-- auth.users now point at public.users.

CREATE TABLE public.balance_checks (
    id bigint NOT NULL,
    ran_at timestamp with time zone DEFAULT now() NOT NULL,
    students_checked integer NOT NULL,
    mismatches integer NOT NULL,
    details jsonb DEFAULT '[]'::jsonb NOT NULL,
    run_by text DEFAULT 'nightly'::text NOT NULL
);

CREATE TABLE public.calls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    student_id uuid NOT NULL,
    kiosk_id uuid,
    call_type text NOT NULL,
    is_conference boolean DEFAULT false NOT NULL,
    status text DEFAULT 'ringing'::text NOT NULL,
    livekit_room text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    connected_at timestamp with time zone,
    ended_at timestamp with time zone,
    end_reason text,
    minutes_charged integer DEFAULT 0 NOT NULL,
    tokens_charged numeric(10,1) DEFAULT 0 NOT NULL,
    session_id uuid,
    room_closed_at timestamp with time zone,
    room_close_requested_at timestamp with time zone,
    end_push_sent_at timestamp with time zone,
    kiosk_left_at timestamp with time zone,
    kiosk_sid text,
    rate numeric(10,1),
    left_sids text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT calls_call_type_check CHECK ((call_type = ANY (ARRAY['audio'::text, 'video'::text]))),
    CONSTRAINT calls_rate_check CHECK ((rate >= (0)::numeric)),
    CONSTRAINT calls_status_check CHECK ((status = ANY (ARRAY['ringing'::text, 'connected'::text, 'ended'::text, 'missed'::text, 'failed'::text])))
);

COMMENT ON COLUMN public.calls.left_sids IS 'LiveKit connection ids (participant sid) of parents and the kiosk that have left this call; a later "joined" from one of them is ignored.';

CREATE TABLE public.staff (
    id uuid NOT NULL,
    full_name text NOT NULL,
    role text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    login_id text,
    deleted_at timestamp with time zone,
    CONSTRAINT staff_login_id_format CHECK (((login_id IS NULL) OR (login_id ~ '^[A-Z0-9-]{3,20}$'::text))),
    CONSTRAINT staff_role_check CHECK ((role = ANY (ARRAY['operator'::text, 'super_user'::text])))
);

CREATE TABLE public.student_cards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    card_uid text NOT NULL,
    student_id uuid,
    zone_id uuid,
    status text DEFAULT 'active'::text NOT NULL,
    assigned_by uuid,
    assigned_at timestamp with time zone,
    blocked_at timestamp with time zone,
    blocked_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT student_cards_blocked_reason_check CHECK ((blocked_reason = ANY (ARRAY['lost'::text, 'damaged'::text]))),
    CONSTRAINT student_cards_card_uid_check CHECK ((card_uid ~ '^[0-9A-F]{8}([0-9A-F]{6})?$'::text)),
    CONSTRAINT student_cards_check CHECK (((status = 'blocked'::text) = (blocked_at IS NOT NULL))),
    CONSTRAINT student_cards_status_check CHECK ((status = ANY (ARRAY['active'::text, 'blocked'::text])))
);

CREATE TABLE public.students (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    student_code text NOT NULL,
    full_name text NOT NULL,
    balance numeric(10,1) DEFAULT 0 NOT NULL,
    is_blocked boolean DEFAULT false NOT NULL,
    blocked_reason text,
    low_balance_alert_sent boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    zone_id uuid,
    CONSTRAINT students_balance_check CHECK ((balance >= (0)::numeric))
);

CREATE TABLE public.parents (
    id uuid NOT NULL,
    phone text NOT NULL,
    email text,
    full_name text,
    push_token text,
    active_device_id text,
    preferred_language text DEFAULT 'en'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    voip_token text,
    voip_push_token text,
    CONSTRAINT parents_phone_check CHECK ((phone ~ '^\+91[0-9]{10}$'::text)),
    CONSTRAINT parents_preferred_language_check CHECK ((preferred_language = ANY (ARRAY['en'::text, 'hi'::text, 'te'::text])))
);

CREATE TABLE public.recharges (
    id bigint NOT NULL,
    student_id uuid NOT NULL,
    student_code text NOT NULL,
    staff_id uuid,
    staff_name text NOT NULL,
    amount integer NOT NULL,
    new_balance numeric(10,1) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT recharges_amount_check CHECK ((amount = ANY (ARRAY[50, 100, 200])))
);

CREATE TABLE public.contact_fee_reversals (
    id bigint NOT NULL,
    fee_id bigint NOT NULL,
    staff_id uuid,
    staff_name text NOT NULL,
    amount integer NOT NULL,
    new_balance numeric(10,1) NOT NULL,
    contact_removed boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.recharge_reversals (
    id bigint NOT NULL,
    recharge_id bigint NOT NULL,
    staff_id uuid,
    staff_name text NOT NULL,
    amount integer NOT NULL,
    new_balance numeric(10,1) NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.student_contacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    student_id uuid NOT NULL,
    slot smallint NOT NULL,
    contact_name text NOT NULL,
    phone text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT student_contacts_phone_check CHECK ((phone ~ '^\+91[0-9]{10}$'::text)),
    CONSTRAINT student_contacts_slot_check CHECK (((slot >= 1) AND (slot <= 5)))
);

CREATE TABLE public.recharge_limit_alerts (
    id bigint NOT NULL,
    zone_id uuid NOT NULL,
    zone_login_id text,
    zone_name text NOT NULL,
    day date NOT NULL,
    kind text NOT NULL,
    limit_value integer NOT NULL,
    total_today integer NOT NULL,
    refused_count integer DEFAULT 0 NOT NULL,
    last_refused_amount integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    unlocked_at timestamp with time zone,
    unlocked_by uuid,
    unlocked_by_name text,
    dismissed_at timestamp with time zone,
    dismissed_by uuid,
    dismissed_by_name text,
    pushed_at timestamp with time zone,
    CONSTRAINT recharge_limit_alerts_kind_check CHECK ((kind = ANY (ARRAY['notify'::text, 'stopped'::text])))
);

CREATE TABLE public.token_settings (
    id boolean DEFAULT true NOT NULL,
    video_rate numeric(10,1) DEFAULT 2.5 NOT NULL,
    audio_rate numeric(10,1) DEFAULT 2.0 NOT NULL,
    calls_free boolean DEFAULT false NOT NULL,
    contact_fee_on boolean DEFAULT false NOT NULL,
    contact_fee integer DEFAULT 50 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    updated_by_name text,
    CONSTRAINT token_settings_audio_rate_check CHECK (((audio_rate >= (0)::numeric) AND (audio_rate <= (100)::numeric))),
    CONSTRAINT token_settings_contact_fee_check CHECK (((contact_fee >= 1) AND (contact_fee <= 1000))),
    CONSTRAINT token_settings_id_check CHECK (id),
    CONSTRAINT token_settings_video_rate_check CHECK (((video_rate >= (0)::numeric) AND (video_rate <= (100)::numeric)))
);

CREATE TABLE public.recharge_limits (
    id boolean DEFAULT true NOT NULL,
    notify_at integer NOT NULL,
    stop_at integer NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    updated_by_name text,
    CONSTRAINT recharge_limits_check CHECK ((notify_at < stop_at)),
    CONSTRAINT recharge_limits_id_check CHECK (id),
    CONSTRAINT recharge_limits_notify_at_check CHECK ((notify_at > 0)),
    CONSTRAINT recharge_limits_stop_at_check CHECK ((stop_at > 0))
);

CREATE TABLE public.balance_changes (
    id bigint NOT NULL,
    student_id uuid NOT NULL,
    student_code text NOT NULL,
    old_balance numeric NOT NULL,
    new_balance numeric NOT NULL,
    delta numeric NOT NULL,
    reason text NOT NULL,
    via text,
    auth_uid uuid,
    staff_name text,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT balance_changes_reason_check CHECK ((reason = ANY (ARRAY['recharge'::text, 'recharge_undo'::text, 'contact_fee'::text, 'contact_fee_undo'::text, 'call_minute'::text, 'student_deleted'::text, 'unexplained'::text, 'audit_start'::text, 'accepted'::text, 'card_moved'::text, 'card_replaced'::text])))
);

ALTER TABLE public.balance_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.balance_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE public.balance_checks ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.balance_checks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.call_charges (
    id bigint NOT NULL,
    call_id uuid NOT NULL,
    minute_number integer NOT NULL,
    tokens numeric(10,1) NOT NULL,
    balance_after numeric(10,1) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    participant_id uuid,
    stint_started_at timestamp with time zone,
    CONSTRAINT call_charges_minute_number_check CHECK ((minute_number >= 1)),
    CONSTRAINT call_charges_tokens_check CHECK ((tokens > (0)::numeric))
);

ALTER TABLE public.call_charges ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.call_charges_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.call_participants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    call_id uuid NOT NULL,
    contact_slot smallint,
    phone text NOT NULL,
    parent_id uuid,
    invited_at timestamp with time zone DEFAULT now() NOT NULL,
    sms_sent_at timestamp with time zone,
    joined_at timestamp with time zone,
    left_at timestamp with time zone,
    outcome text DEFAULT 'ringing'::text NOT NULL,
    push_sent_at timestamp with time zone,
    is_added boolean DEFAULT false NOT NULL,
    end_push_sent_at timestamp with time zone,
    meter_started_at timestamp with time zone,
    meter_minutes integer DEFAULT 0 NOT NULL,
    left_pending_at timestamp with time zone,
    livekit_sid text,
    busy_elsewhere_at timestamp with time zone,
    rings integer DEFAULT 1 NOT NULL,
    CONSTRAINT call_participants_contact_slot_check CHECK (((contact_slot >= 1) AND (contact_slot <= 5))),
    CONSTRAINT call_participants_outcome_check CHECK ((outcome = ANY (ARRAY['ringing'::text, 'joined'::text, 'missed'::text, 'declined'::text])))
);

CREATE TABLE public.call_rings (
    id bigint NOT NULL,
    participant_id uuid NOT NULL,
    student_id uuid NOT NULL,
    phone text NOT NULL,
    rung_at timestamp with time zone DEFAULT now() NOT NULL,
    answered_at timestamp with time zone
);

ALTER TABLE public.call_rings ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.call_rings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.campus_codes (
    code text NOT NULL,
    staff_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT campus_codes_code_check CHECK ((code ~ '^[A-Z]{3}(0[1-9]|[1-9][0-9])$'::text))
);

CREATE TABLE public.card_events (
    id bigint NOT NULL,
    card_uid text NOT NULL,
    event text NOT NULL,
    student_id uuid,
    student_code text,
    student_name text,
    zone_id uuid,
    other_student_id uuid,
    other_student_code text,
    other_zone_id uuid,
    reason text,
    staff_id uuid,
    staff_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT card_events_event_check CHECK ((event = ANY (ARRAY['given'::text, 'moved'::text, 'blocked'::text, 'freed'::text, 'unblocked'::text])))
);

ALTER TABLE public.card_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.card_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.card_token_resets (
    id bigint NOT NULL,
    student_id uuid NOT NULL,
    student_code text NOT NULL,
    student_name text NOT NULL,
    zone_id uuid,
    reason text NOT NULL,
    tokens_removed numeric(10,1) NOT NULL,
    card_uid text NOT NULL,
    old_card_uid text,
    other_student_code text,
    staff_id uuid,
    staff_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT card_token_resets_reason_check CHECK ((reason = ANY (ARRAY['card_moved'::text, 'card_replaced'::text]))),
    CONSTRAINT card_token_resets_tokens_removed_check CHECK ((tokens_removed >= (0)::numeric))
);

ALTER TABLE public.card_token_resets ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.card_token_resets_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.contact_changes (
    id bigint NOT NULL,
    student_id uuid NOT NULL,
    student_code text NOT NULL,
    zone_id uuid,
    slot smallint NOT NULL,
    action text NOT NULL,
    contact_name text NOT NULL,
    phone text NOT NULL,
    previous_contact_name text,
    previous_phone text,
    staff_id uuid,
    staff_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT contact_changes_action_check CHECK ((action = ANY (ARRAY['added'::text, 'changed'::text]))),
    CONSTRAINT contact_changes_slot_check CHECK (((slot >= 1) AND (slot <= 5)))
);

ALTER TABLE public.contact_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.contact_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE public.contact_fee_reversals ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.contact_fee_reversals_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.contact_fees (
    id bigint NOT NULL,
    student_id uuid NOT NULL,
    student_code text NOT NULL,
    slot smallint NOT NULL,
    contact_name text NOT NULL,
    phone text NOT NULL,
    staff_id uuid,
    staff_name text NOT NULL,
    amount integer NOT NULL,
    new_balance numeric(10,1) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    corrects_fee_id bigint,
    previous_contact_name text,
    previous_phone text,
    CONSTRAINT contact_fees_paid_or_correction CHECK ((((corrects_fee_id IS NULL) AND (amount > 0)) OR ((corrects_fee_id IS NOT NULL) AND (amount = 0)))),
    CONSTRAINT contact_fees_slot_check CHECK (((slot >= 1) AND (slot <= 5)))
);

ALTER TABLE public.contact_fees ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.contact_fees_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.kiosk_pair_failures (
    id bigint NOT NULL,
    auth_uid uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.kiosk_pair_failures ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.kiosk_pair_failures_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.kiosk_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kiosk_id uuid NOT NULL,
    student_id uuid NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    end_reason text,
    login_via text DEFAULT 'id'::text NOT NULL,
    CONSTRAINT kiosk_sessions_end_reason_check CHECK ((end_reason = ANY (ARRAY['logout'::text, 'timeout'::text, 'new_login'::text, 'blocked'::text, 'other_kiosk'::text, 'card_removed'::text]))),
    CONSTRAINT kiosk_sessions_login_via_check CHECK ((login_via = ANY (ARRAY['id'::text, 'card'::text])))
);

CREATE TABLE public.kiosk_unlocks (
    id bigint NOT NULL,
    kiosk_id uuid NOT NULL,
    kiosk_name text NOT NULL,
    unlocked_at timestamp with time zone NOT NULL,
    reported_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.kiosk_unlocks ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.kiosk_unlocks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.kiosks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    location text,
    auth_user_id uuid,
    unlock_pin_hash text,
    is_enabled boolean DEFAULT true NOT NULL,
    last_seen_at timestamp with time zone,
    app_version text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    pin_set_at timestamp with time zone,
    operator_id uuid,
    pair_code_hash text,
    pair_code_expires_at timestamp with time zone,
    paired_at timestamp with time zone,
    login_mode text DEFAULT 'id'::text NOT NULL,
    CONSTRAINT kiosks_login_mode_check CHECK ((login_mode = ANY (ARRAY['id'::text, 'card'::text, 'id_or_card'::text])))
);

CREATE TABLE public.login_attempts (
    id bigint NOT NULL,
    key text NOT NULL,
    ok boolean NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.login_attempts ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.login_attempts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.notifications (
    id bigint NOT NULL,
    recipient text NOT NULL,
    kind text NOT NULL,
    student_id uuid NOT NULL,
    parent_id uuid,
    contact_slot smallint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    read_at timestamp with time zone,
    pushed_at timestamp with time zone,
    CONSTRAINT notifications_contact_slot_check CHECK (((contact_slot >= 1) AND (contact_slot <= 5))),
    CONSTRAINT notifications_kind_check CHECK ((kind = ANY (ARRAY['call_me'::text, 'missed_call'::text, 'low_balance'::text]))),
    CONSTRAINT notifications_recipient_check CHECK ((recipient = ANY (ARRAY['student'::text, 'parent'::text])))
);

ALTER TABLE public.notifications ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.notifications_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE public.recharge_limit_alerts ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.recharge_limit_alerts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.recharge_limit_changes (
    id bigint NOT NULL,
    old_notify integer NOT NULL,
    old_stop integer NOT NULL,
    new_notify integer NOT NULL,
    new_stop integer NOT NULL,
    staff_id uuid,
    staff_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.recharge_limit_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.recharge_limit_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE public.recharge_reversals ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.recharge_reversals_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE public.recharges ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.recharges_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.roll_counters (
    campus_code text NOT NULL,
    ac_year text NOT NULL,
    last_number integer NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT roll_counters_ac_year_check CHECK ((ac_year ~ '^[0-9]{2}$'::text)),
    CONSTRAINT roll_counters_campus_code_check CHECK ((campus_code ~ '^[A-Z]{3}(0[1-9]|[1-9][0-9])$'::text)),
    CONSTRAINT roll_counters_last_number_check CHECK (((last_number >= 0) AND (last_number <= 9999)))
);

CREATE TABLE public.staff_push_tokens (
    token text NOT NULL,
    staff_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.student_import (
    id bigint NOT NULL,
    zone text,
    student_id text,
    name text,
    import_status text,
    import_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT student_import_import_status_check CHECK ((import_status = ANY (ARRAY['added'::text, 'error'::text])))
);

ALTER TABLE public.student_import ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.student_import_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.test_calls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    parent_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    push_sent_at timestamp with time zone,
    answered_at timestamp with time zone
);

CREATE TABLE public.token_setting_changes (
    id bigint NOT NULL,
    setting text NOT NULL,
    old_value text NOT NULL,
    new_value text NOT NULL,
    staff_id uuid,
    staff_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.token_setting_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.token_setting_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.zone_secrets (
    staff_id uuid NOT NULL,
    pin_encrypted bytea,
    pin_set_at timestamp with time zone,
    failed_count integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone
);

ALTER TABLE ONLY public.balance_changes
    ADD CONSTRAINT balance_changes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.balance_checks
    ADD CONSTRAINT balance_checks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.call_charges
    ADD CONSTRAINT call_charges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.call_participants
    ADD CONSTRAINT call_participants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.call_rings
    ADD CONSTRAINT call_rings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_livekit_room_key UNIQUE (livekit_room);

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.campus_codes
    ADD CONSTRAINT campus_codes_pkey PRIMARY KEY (code);

ALTER TABLE ONLY public.card_events
    ADD CONSTRAINT card_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.card_token_resets
    ADD CONSTRAINT card_token_resets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.contact_changes
    ADD CONSTRAINT contact_changes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.contact_fee_reversals
    ADD CONSTRAINT contact_fee_reversals_fee_id_key UNIQUE (fee_id);

ALTER TABLE ONLY public.contact_fee_reversals
    ADD CONSTRAINT contact_fee_reversals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.contact_fees
    ADD CONSTRAINT contact_fees_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.kiosk_pair_failures
    ADD CONSTRAINT kiosk_pair_failures_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.kiosk_sessions
    ADD CONSTRAINT kiosk_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.kiosk_unlocks
    ADD CONSTRAINT kiosk_unlocks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.kiosks
    ADD CONSTRAINT kiosks_auth_user_id_key UNIQUE (auth_user_id);

ALTER TABLE ONLY public.kiosks
    ADD CONSTRAINT kiosks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.login_attempts
    ADD CONSTRAINT login_attempts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.parents
    ADD CONSTRAINT parents_phone_key UNIQUE (phone);

ALTER TABLE ONLY public.parents
    ADD CONSTRAINT parents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.recharge_limit_alerts
    ADD CONSTRAINT recharge_limit_alerts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.recharge_limit_changes
    ADD CONSTRAINT recharge_limit_changes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.recharge_limits
    ADD CONSTRAINT recharge_limits_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.recharge_reversals
    ADD CONSTRAINT recharge_reversals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.recharge_reversals
    ADD CONSTRAINT recharge_reversals_recharge_id_key UNIQUE (recharge_id);

ALTER TABLE ONLY public.recharges
    ADD CONSTRAINT recharges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.roll_counters
    ADD CONSTRAINT roll_counters_pkey PRIMARY KEY (campus_code, ac_year);

ALTER TABLE ONLY public.staff
    ADD CONSTRAINT staff_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.staff_push_tokens
    ADD CONSTRAINT staff_push_tokens_pkey PRIMARY KEY (token);

ALTER TABLE ONLY public.student_cards
    ADD CONSTRAINT student_cards_card_uid_key UNIQUE (card_uid);

ALTER TABLE ONLY public.student_cards
    ADD CONSTRAINT student_cards_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.student_contacts
    ADD CONSTRAINT student_contacts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.student_contacts
    ADD CONSTRAINT student_contacts_student_id_phone_key UNIQUE (student_id, phone);

ALTER TABLE ONLY public.student_contacts
    ADD CONSTRAINT student_contacts_student_id_slot_key UNIQUE (student_id, slot);

ALTER TABLE ONLY public.student_import
    ADD CONSTRAINT student_import_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.students
    ADD CONSTRAINT students_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.test_calls
    ADD CONSTRAINT test_calls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.token_setting_changes
    ADD CONSTRAINT token_setting_changes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.token_settings
    ADD CONSTRAINT token_settings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.zone_secrets
    ADD CONSTRAINT zone_secrets_pkey PRIMARY KEY (staff_id);

CREATE INDEX balance_changes_reason ON public.balance_changes USING btree (reason, created_at DESC);

CREATE INDEX balance_changes_student ON public.balance_changes USING btree (student_id, created_at DESC);

CREATE INDEX call_charges_call ON public.call_charges USING btree (call_id);

CREATE UNIQUE INDEX call_charges_one_per_call_minute_old ON public.call_charges USING btree (call_id, minute_number) WHERE (participant_id IS NULL);

CREATE UNIQUE INDEX call_charges_one_per_meter_minute ON public.call_charges USING btree (participant_id, stint_started_at, minute_number) WHERE (participant_id IS NOT NULL);

CREATE INDEX call_participants_call ON public.call_participants USING btree (call_id);

CREATE UNIQUE INDEX call_participants_one_per_slot ON public.call_participants USING btree (call_id, contact_slot);

CREATE INDEX call_rings_participant ON public.call_rings USING btree (participant_id);

CREATE INDEX call_rings_student_phone ON public.call_rings USING btree (student_id, phone, rung_at DESC);

CREATE INDEX calls_created ON public.calls USING btree (created_at);

CREATE UNIQUE INDEX calls_one_open_per_kiosk ON public.calls USING btree (kiosk_id) WHERE (status = ANY (ARRAY['ringing'::text, 'connected'::text]));

CREATE UNIQUE INDEX calls_one_open_per_student ON public.calls USING btree (student_id) WHERE (status = ANY (ARRAY['ringing'::text, 'connected'::text]));

CREATE INDEX calls_student ON public.calls USING btree (student_id, created_at DESC);

CREATE INDEX card_events_card ON public.card_events USING btree (card_uid, created_at DESC);

CREATE INDEX card_events_created ON public.card_events USING btree (created_at DESC);

CREATE INDEX card_events_other ON public.card_events USING btree (other_student_id, created_at DESC);

CREATE INDEX card_events_student ON public.card_events USING btree (student_id, created_at DESC);

CREATE INDEX card_events_zone ON public.card_events USING btree (zone_id, created_at DESC);

CREATE INDEX card_token_resets_created ON public.card_token_resets USING btree (created_at DESC);

CREATE INDEX card_token_resets_student ON public.card_token_resets USING btree (student_id, created_at DESC);

CREATE INDEX card_token_resets_zone ON public.card_token_resets USING btree (zone_id, created_at DESC);

CREATE INDEX contact_changes_created ON public.contact_changes USING btree (created_at DESC);

CREATE INDEX contact_changes_student ON public.contact_changes USING btree (student_id, created_at DESC);

CREATE INDEX contact_changes_zone ON public.contact_changes USING btree (zone_id, created_at DESC);

CREATE INDEX contact_fees_corrects ON public.contact_fees USING btree (corrects_fee_id);

CREATE INDEX contact_fees_created ON public.contact_fees USING btree (created_at);

CREATE INDEX contact_fees_staff ON public.contact_fees USING btree (staff_id, created_at DESC);

CREATE INDEX contact_fees_student ON public.contact_fees USING btree (student_id, created_at DESC);

CREATE INDEX kiosk_sessions_kiosk ON public.kiosk_sessions USING btree (kiosk_id, started_at DESC);

CREATE UNIQUE INDEX kiosk_sessions_one_open_per_student ON public.kiosk_sessions USING btree (student_id) WHERE (ended_at IS NULL);

CREATE INDEX kiosk_sessions_student ON public.kiosk_sessions USING btree (student_id, started_at DESC);

CREATE INDEX kiosk_unlocks_kiosk ON public.kiosk_unlocks USING btree (kiosk_id, unlocked_at DESC);

CREATE UNIQUE INDEX kiosks_name_unique ON public.kiosks USING btree (lower(TRIM(BOTH FROM name)));

CREATE INDEX kiosks_operator ON public.kiosks USING btree (operator_id);

CREATE INDEX login_attempts_key_at ON public.login_attempts USING btree (key, at DESC);

CREATE INDEX notifications_parent ON public.notifications USING btree (parent_id, created_at DESC);

CREATE INDEX notifications_student ON public.notifications USING btree (student_id, created_at DESC);

CREATE UNIQUE INDEX recharge_limit_alerts_one_stop ON public.recharge_limit_alerts USING btree (zone_id, day) WHERE (kind = 'stopped'::text);

CREATE INDEX recharge_limit_alerts_zone_day ON public.recharge_limit_alerts USING btree (zone_id, day);

CREATE INDEX recharges_created ON public.recharges USING btree (created_at);

CREATE INDEX recharges_staff_created ON public.recharges USING btree (staff_id, created_at);

CREATE INDEX recharges_student ON public.recharges USING btree (student_id, created_at DESC);

CREATE UNIQUE INDEX staff_login_id_unique ON public.staff USING btree (login_id) WHERE (login_id IS NOT NULL);

CREATE INDEX staff_push_tokens_staff ON public.staff_push_tokens USING btree (staff_id);

CREATE UNIQUE INDEX student_cards_one_active_per_student ON public.student_cards USING btree (student_id) WHERE ((status = 'active'::text) AND (student_id IS NOT NULL));

CREATE INDEX student_cards_student ON public.student_cards USING btree (student_id);

CREATE INDEX student_cards_zone ON public.student_cards USING btree (zone_id);

CREATE INDEX student_contacts_phone ON public.student_contacts USING btree (phone);

CREATE INDEX student_import_created ON public.student_import USING btree (created_at DESC);

CREATE UNIQUE INDEX students_code_unique ON public.students USING btree (upper(student_code)) WHERE (deleted_at IS NULL);

CREATE INDEX students_zone ON public.students USING btree (zone_id);

CREATE INDEX test_calls_parent ON public.test_calls USING btree (parent_id, created_at DESC);

CREATE INDEX token_setting_changes_created ON public.token_setting_changes USING btree (created_at DESC);

ALTER TABLE ONLY public.balance_changes
    ADD CONSTRAINT balance_changes_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.call_charges
    ADD CONSTRAINT call_charges_call_id_fkey FOREIGN KEY (call_id) REFERENCES public.calls(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.call_charges
    ADD CONSTRAINT call_charges_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES public.call_participants(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.call_participants
    ADD CONSTRAINT call_participants_call_id_fkey FOREIGN KEY (call_id) REFERENCES public.calls(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.call_participants
    ADD CONSTRAINT call_participants_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.parents(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.call_rings
    ADD CONSTRAINT call_rings_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES public.call_participants(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_kiosk_id_fkey FOREIGN KEY (kiosk_id) REFERENCES public.kiosks(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.kiosk_sessions(id);

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.campus_codes
    ADD CONSTRAINT campus_codes_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id);

ALTER TABLE ONLY public.card_events
    ADD CONSTRAINT card_events_other_student_id_fkey FOREIGN KEY (other_student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.card_events
    ADD CONSTRAINT card_events_other_zone_id_fkey FOREIGN KEY (other_zone_id) REFERENCES public.staff(id);

ALTER TABLE ONLY public.card_events
    ADD CONSTRAINT card_events_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.card_events
    ADD CONSTRAINT card_events_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.card_events
    ADD CONSTRAINT card_events_zone_id_fkey FOREIGN KEY (zone_id) REFERENCES public.staff(id);

ALTER TABLE ONLY public.card_token_resets
    ADD CONSTRAINT card_token_resets_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.card_token_resets
    ADD CONSTRAINT card_token_resets_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.card_token_resets
    ADD CONSTRAINT card_token_resets_zone_id_fkey FOREIGN KEY (zone_id) REFERENCES public.staff(id);

ALTER TABLE ONLY public.contact_changes
    ADD CONSTRAINT contact_changes_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.contact_changes
    ADD CONSTRAINT contact_changes_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.contact_changes
    ADD CONSTRAINT contact_changes_zone_id_fkey FOREIGN KEY (zone_id) REFERENCES public.staff(id);

ALTER TABLE ONLY public.contact_fee_reversals
    ADD CONSTRAINT contact_fee_reversals_fee_id_fkey FOREIGN KEY (fee_id) REFERENCES public.contact_fees(id);

ALTER TABLE ONLY public.contact_fee_reversals
    ADD CONSTRAINT contact_fee_reversals_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.contact_fees
    ADD CONSTRAINT contact_fees_corrects_fee_id_fkey FOREIGN KEY (corrects_fee_id) REFERENCES public.contact_fees(id);

ALTER TABLE ONLY public.contact_fees
    ADD CONSTRAINT contact_fees_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.contact_fees
    ADD CONSTRAINT contact_fees_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.kiosk_sessions
    ADD CONSTRAINT kiosk_sessions_kiosk_id_fkey FOREIGN KEY (kiosk_id) REFERENCES public.kiosks(id);

ALTER TABLE ONLY public.kiosk_sessions
    ADD CONSTRAINT kiosk_sessions_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.kiosk_unlocks
    ADD CONSTRAINT kiosk_unlocks_kiosk_id_fkey FOREIGN KEY (kiosk_id) REFERENCES public.kiosks(id);

ALTER TABLE ONLY public.kiosks
    ADD CONSTRAINT kiosks_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.kiosks
    ADD CONSTRAINT kiosks_operator_id_fkey FOREIGN KEY (operator_id) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.parents(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.parents
    ADD CONSTRAINT parents_id_fkey FOREIGN KEY (id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.recharge_reversals
    ADD CONSTRAINT recharge_reversals_recharge_id_fkey FOREIGN KEY (recharge_id) REFERENCES public.recharges(id);

ALTER TABLE ONLY public.recharge_reversals
    ADD CONSTRAINT recharge_reversals_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.recharges
    ADD CONSTRAINT recharges_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.recharges
    ADD CONSTRAINT recharges_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.staff
    ADD CONSTRAINT staff_id_fkey FOREIGN KEY (id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.staff_push_tokens
    ADD CONSTRAINT staff_push_tokens_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.student_cards
    ADD CONSTRAINT student_cards_assigned_by_fkey FOREIGN KEY (assigned_by) REFERENCES public.staff(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.student_cards
    ADD CONSTRAINT student_cards_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id);

ALTER TABLE ONLY public.student_cards
    ADD CONSTRAINT student_cards_zone_id_fkey FOREIGN KEY (zone_id) REFERENCES public.staff(id);

ALTER TABLE ONLY public.student_contacts
    ADD CONSTRAINT student_contacts_student_id_fkey FOREIGN KEY (student_id) REFERENCES public.students(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.students
    ADD CONSTRAINT students_zone_id_fkey FOREIGN KEY (zone_id) REFERENCES public.staff(id);

ALTER TABLE ONLY public.test_calls
    ADD CONSTRAINT test_calls_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.parents(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.zone_secrets
    ADD CONSTRAINT zone_secrets_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES public.staff(id) ON DELETE CASCADE;
