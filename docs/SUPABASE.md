# Supabase setup (the current system)

Supabase runs the system that is **live today** (branch `main`) and the old Android kiosk app (`apps/kiosk`). The new Rust server does **not** use Supabase: it uses plain PostgreSQL ([SERVER.md](SERVER.md)). **Never point the new server at a Supabase project**: its database setup creates parts that Supabase already has, and this has not been tried.

```mermaid
flowchart LR
    apps["Apps (main branch) and Android kiosk"] -->|publishable key + user sign-in| sb["Supabase: Auth, tables with row level security"]
    apps --> fn["Edge Functions<br/>(hold the secrets)"]
    fn --> sb
    sb -->|pg_net with a secret header| fn
    fn --> lk["LiveKit Cloud"]
    lk -->|signed webhook| fn
    fn --> fcm["Firebase / Apple push"]
```

**These steps were written from the code and project notes. They have not been run on a new, empty project.** For the existing project you only need steps 4 to 6 after a change.

## 1. Create the project

supabase.com → New project, region **Mumbai**. Save the database password somewhere safe. Install the [Supabase CLI](https://supabase.com/docs/guides/cli), then:

```bash
supabase login
```

```bash
supabase link --project-ref <your project reference>
```

## 2. Point the database at your project

Three older database changes call the Edge Functions at the existing project's address. For a **new** project replace it first (do not commit this to the main project's branch):

```bash
grep -rl vcxzqnjvvjvdoxdjjrtk supabase/migrations | xargs sed -i 's/vcxzqnjvvjvdoxdjjrtk/<your project reference>/g'
```

## 3. Sign-in settings (dashboard → Authentication)

| Setting | Value | Why |
|---|---|---|
| Anonymous sign-ins | **on** | kiosks sign in this way |
| Email → Confirm email | **on** | parent sign-up code |
| Email templates "Confirm signup" and "Reset password" | show `{{ .Token }}`, no link | the app asks for a 6-digit code |
| Emails → SMTP | your own sender, e.g. `smtp.gmail.com` port 465 with a Google **app password** | the built-in sender allows only a few emails an hour |

## 4. Database

```bash
supabase db push --remote
```

(Or run `database/homebridge-supabase.sql` once in the SQL editor on an empty project.) The secrets the database itself needs are created for you in Supabase Vault.

## 5. Server secrets and functions

```bash
supabase secrets set LIVEKIT_URL=... LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=...
```

| Secret | For |
|---|---|
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | calls (required) |
| `FIREBASE_SERVICE_ACCOUNT_B64` (`base64 -w0 service-account.json`) | ringing and messages |
| `APNS_KEY_P8_B64`, `APNS_KEY_ID`, `APNS_TEAM_ID` | iPhone ringing |

Supabase gives the functions their own `SUPABASE_*` keys. Typing a secret on the command line leaves it in your shell history; the dashboard (Edge Functions → Secrets) avoids that.

Deploy every function (they check their callers themselves):

```bash
for f in supabase/functions/*/; do n=$(basename "$f"); [ "$n" = _shared ] || supabase functions deploy "$n" --use-api --no-verify-jwt --yes; done
```

## 6. LiveKit webhook

LiveKit Cloud → project → Settings → Webhooks: `https://<project reference>.supabase.co/functions/v1/livekit-webhook`, signed with the same API key.

## 7. First super user

Dashboard → Authentication → Users → **Add user** (your email and a long password, "Auto confirm"). Then in the SQL editor:

```sql
insert into public.staff (id, full_name, role)
select id, 'Your Name', 'super_user' from auth.users where email = 'you@example.com';
```

Sign in to the Super app and set up the authenticator it asks for.

## 8. App settings

| File | Values (public ones only) |
|---|---|
| `apps/<app>/.env` | `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` |
| root `.env` (scripts only) | also `SUPABASE_SECRET_KEY`: **never** in an app, never committed |

## Keep it safe

- The publishable key is public by design: the database rules are the protection. The **secret key** and database password are not.
- Every new table: row level security on, no write rights for the apps. Rules in `CLAUDE.md`.
- Turn on two-factor sign-in for your Supabase account.

## Call fixes: what is live

| Fix | State |
|---|---|
| No charge when nobody is at the kiosk (`answer-call`) | **Deployed 2026-12-26.** One thing to watch: a parent who answers while the kiosk is not connected is told so after about 10 seconds |
| The kiosk app retries a failed End and logs out an idle student | **Not published.** Send the kiosk update when you are ready |
