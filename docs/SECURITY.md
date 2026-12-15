# Database Access

## Design

The app reaches its tables only through Prisma, connected as the role that owns them (`postgres` on Supabase). It uses Supabase for two other things: Auth (sign-up, sign-in, sessions, sign-out) and Storage (the private `artifacts` bucket, reached with the server-only service role key). It never uses the Supabase data API (PostgREST at `/rest/v1`, GraphQL at `/graphql/v1`), RPC, Realtime, or Edge Functions.

Ownership is enforced in the app: every query filters by the signed-in user's `workspaceId`. The database adds no per-user rules.

## Data API roles get no access

The browser's publishable key acts as the `anon` role, and signed-in users as `authenticated`. Neither needs any access to the app's tables.

What each environment grants:

- **Local Supabase (`npm run local:start`):** `anon` and `authenticated` get every privilege on new tables in `public`, so before the migration below anyone with the publishable key could read and change every table.
- **Production, checked read-only on 2026-12-12:** the dashboard showed 0 of 13 tables exposed and automatic exposure off, and the Security Advisor reported no errors. `anon` and `authenticated` had no `SELECT`, `INSERT`, `UPDATE`, or `DELETE` on any table, so the data API could not read or change them. Both still held `TRUNCATE`, `REFERENCES`, `TRIGGER`, and `MAINTAIN` on all 13 tables, which the data API doesn't offer. RLS was off on every table. There were no policies or functions in `public`, all tables were owned by `postgres` (which bypasses RLS), and the `artifacts` bucket was private with no `storage.objects` policies. The database runs Postgres 17, as does the local stack.

So production was not open through the data API. It depended on a single dashboard setting: exposing a table there, or one later grant, would have opened it with RLS off.

Migration `20261212210000_restrict_public_table_access` adds a second layer:

- RLS is on for every table in `public`, with no policies. Roles that don't own the tables see no rows. Prisma's role owns them and has `BYPASSRLS`, so it is unaffected.
- `anon`, `authenticated`, and `PUBLIC` lose every privilege on existing tables, sequences, and functions in `public`, including the leftover ones above.
- The migration role's default privileges stop granting them access to tables, sequences, and functions that later migrations create.

It doesn't change Supabase's own schemas (`auth`, `storage`, and others), `service_role`, or the default privileges of `supabase_admin`. It was tested locally on a database set up to match production's privileges, on a database with data, and on a fresh database built from all migrations.

`e2e-local/permissions.spec.ts` (`npm run local:test`) checks this. It fails if a table in `public` has RLS off, if `anon`, `authenticated`, or `PUBLIC` has any privilege there, or if the data API returns rows to a visitor or a signed-in user.

### Rules for later migrations

- Enable RLS on every new table in the same migration. The permission tests fail until you do.
- PUBLIC can still execute new functions, because that default is database-wide. Revoke it in the migration that creates a function in `public`.
- Don't add RLS policies or grants for `anon` or `authenticated` unless the app starts using the data API on purpose.

## Production rollout

This is hardening, not an urgent fix. Steps 1 to 3 change nothing. Keep secrets out of chat, tickets, and shell history, and don't save them in the repo.

### 1. Check what Vercel and Railway connect to

Look at each variable's host and user part in the dashboards. Don't copy values anywhere, and don't use `vercel env pull` or `railway variables`, which print or save them.

- **Vercel:** Project → Settings → Environment Variables, for Production and for Preview.
- **Railway:** the worker service → Variables.

For `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`, check that:

- All four belong to the production project. The project ID appears in the Supabase URL, in the database user (`postgres.<project id>` on the pooler), or in the host of a direct connection. To match the service role key, compare it with the keys listed under Settings → API keys.
- The database user is `postgres` or `postgres.<project id>`. Any other role needs `BYPASSRLS` or table ownership before the migration.
- The app's `DATABASE_URL` uses the transaction pooler (port 6543, with `pgbouncer=true`) or the session pooler (port 5432). The worker can use either.

Then run two read-only queries in the SQL editor. Neither returns SQL text or application data.

**Who can be affected.** This lists every role that can read or write an app table today, and whether RLS would hide rows from it:

```sql
-- Read only. Every role that can read or write an app table today, and whether RLS would hide rows from it.
select r.rolname as role,
  r.rolcanlogin as can_log_in,
  count(*) as app_tables_accessible,
  bool_and(r.rolsuper or r.rolbypassrls or pg_has_role(r.oid, c.relowner, 'USAGE')) as unaffected_by_rls
from pg_roles r
cross join pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
  and has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE')
group by 1, 2
order by 4, 1;
```

The migration is safe for the app if every role that can log in, plus `service_role`, shows `unaffected_by_rls = true`. `pg_read_all_data` and `pg_write_all_data` are group roles; any login role that belongs to them gets its own row. The reasoning:

- Enabling RLS only changes what roles with table privileges can see, and these rows are those roles.
- The revoked privileges belong to roles that can't currently read or write the tables.

So a role that works today keeps working, whichever role the web app uses.

**Whether the web app uses this database.** These counters come from `pg_stat_statements`. Run the query, load about ten signed-in pages of the live app, then run it again:

```sql
-- Read only. Returns roles and counts; query text is used only to filter.
select r.rolname as role,
  case when s.query like '%"public"."workspace_members"%' then '1 web app page loads (workspace lookup)'
       when s.query like '%"review_jobs"%' then '2 review queue (worker and web app)'
       else '3 other app tables' end as activity,
  sum(s.calls) as statements_run,
  (select stats_reset from extensions.pg_stat_statements_info) as counters_since
from extensions.pg_stat_statements s
join pg_roles r on r.oid = s.userid
where s.dbid = (select oid from pg_database where datname = current_database())
  and s.query ~ '"(public"\."(workspace_members|workspaces|submissions|reviews|review_issues|artifacts|submission_templates|users)|review_jobs)"'
  and s.query not like '%pg_stat_statements%'
group by 1, 2
order by 1, 2;
```

Every signed-in page looks up the workspace, which the worker never does. So the `1 web app page loads` row should rise by at least the number of pages you loaded, under the role the web app connects as. If it doesn't rise, the web app may use another database. Other visitors can add to the count, and the public demo pages don't touch the database. If `counters_since` changes between runs, the statistics were reset: start again.

### 2. Back up

1. Under Database → Backups, note whether the plan includes daily backups or point-in-time recovery, and when the latest backup ran.
2. Take your own logical backup of `public`, which is everything the migration changes. Use a `pg_dump` at least as new as the server. The local stack's image has 17.12. Use the session pooler connection string: direct connections are usually IPv6 only.

   ```bash
   mkdir -m 700 ~/counterparty-backup && cd ~/counterparty-backup
   read -s "PGURL?Session pooler connection string: "; export PGURL   # zsh; in bash: read -s -p "..." PGURL
   docker run --rm -e PGURL -v "$PWD:/backup" --entrypoint sh public.ecr.aws/supabase/postgres:17.12.0.006 -c '
     pg_dump "$PGURL" --schema=public --format=custom --file=/backup/public.dump &&
     pg_dump "$PGURL" --schema=public --schema-only --file=/backup/public-schema.sql &&
     pg_restore --list /backup/public.dump | grep -c "TABLE DATA"'
   unset PGURL
   ```

   Expect `13`. `public-schema.sql` records every grant as it is now.
3. Check that the backup can be restored. Use a scratch database on the local stack, never production:

   ```bash
   docker exec supabase_db_counterparty-local psql -U postgres -c "create database restore_check"
   docker run --rm -v "$PWD:/backup" --entrypoint pg_restore public.ecr.aws/supabase/postgres:17.12.0.006 \
     --dbname=postgresql://postgres:postgres@host.docker.internal:54322/restore_check /backup/public.dump
   docker exec supabase_db_counterparty-local psql -U postgres -d restore_check -c "select count(*) from submissions"
   docker exec supabase_db_counterparty-local psql -U postgres -c "drop database restore_check"
   ```

   Four errors are expected and harmless: the `public` schema already exists, and `postgres` can't change the defaults Supabase keeps for its own admin role.

The backup holds user emails and submission content. Keep the folder outside the repo, and delete it once the rollout is confirmed.

### 3. Final read-only check

In the SQL editor, run the [verification query](#verification-query) again. The results should be the same as on 2026-12-12: 17 migrations applied, the same 13 tables owned by `postgres`, and no policies or functions.

### 4. Apply the migration

Choose a quiet moment; the migration waits at most 5 seconds for each table lock. Run it from a new terminal, so no env file is loaded. Use the session pooler string for both variables, because the safety check accepts one host:

```bash
read -s "DATABASE_URL?Session pooler connection string: "; export DATABASE_URL
export DIRECT_URL="$DATABASE_URL"
export COUNTERPARTY_ALLOW_REMOTE_HOST='<pooler host only, no user or password>'
npx prisma migrate status    # expect exactly one pending migration
npx prisma migrate deploy
unset DATABASE_URL DIRECT_URL COUNTERPARTY_ALLOW_REMOTE_HOST
```

The migration runs in one transaction. If it fails, nothing is changed, but Prisma records the failed attempt and blocks later deploys. Check that RLS is still off on every table, find the cause, run `npx prisma migrate resolve --rolled-back 20261212210000_restrict_public_table_access` with the same variables, then deploy again. After that, Prisma 6.19's `migrate status` reports "Database schema is up to date!" even though the migration is still pending; `migrate deploy` applies it correctly, and the verification query shows the true state.

### 5. Verify

1. Rerun the [verification query](#verification-query). You should see 18 migrations applied, `13 of 13` tables with RLS on, no data API role grants, and unchanged owners and storage settings.
2. In the dashboard, the Security Advisor should report no new errors, and the table exposure settings should be unchanged.
3. In the live app, sign in, open a submission and a file, upload and remove a file, and request a review. Then confirm the review completes, which checks the Railway worker.

The migration works with the app code that's live now, so deploying this branch can follow separately.

## Rollback

Prisma has no down migrations. If the app or worker loses access to its tables after the migration, the likeliest cause is that it connects as a role that neither owns the tables nor has `BYPASSRLS`. Point it at `postgres` rather than loosening the database.

If you must undo the migration in production, turn RLS off again in the SQL editor:

```sql
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I disable row level security', t.tablename);
  end loop;
end $$;
```

That restores production's earlier behavior. The privileges the migration removed (`TRUNCATE`, `REFERENCES`, `TRIGGER`, and `MAINTAIN` for the data API roles) were never needed, so don't grant them back. If you need the exact earlier grants anyway, they're in `public-schema.sql` from the backup. Prisma still records the migration as applied. To restore its protection later, run its `migration.sql` in the SQL editor. Every statement in it can safely be run again.

## Remaining risks

- `service_role` keeps its grants on all 13 tables, and the service role key bypasses RLS. Through the data API it can read and change every table. Keep it server-only, and consider turning off the Data API, which the app doesn't use.
- The Security Advisor warns that Leaked Password Protection is off. It is a separate Auth setting, and may need a paid plan.
- Storage files are protected because the `artifacts` bucket is private and has no policies. Check that both are true in production.
- Anyone with database credentials bypasses all of this. Rotate the database password if it may have been shared.

## Verification query

This is a single read-only `SELECT`. Run it in the SQL editor before and after the rollout. It shows names and counts, never credentials or data.

```sql
-- Read only: a single SELECT, changes nothing
with
expected(name) as (values ('_prisma_migrations'),('artifact_extractions'),('artifacts'),('review_issues'),('review_jobs'),('review_rule_packs'),('reviews'),('submission_applicability_facts'),('submission_templates'),('submissions'),('users'),('workspace_members'),('workspaces')),
objs as (select c.oid, c.relname, c.relkind, c.relowner::regrole::text as owner, c.relrowsecurity as rls, c.relacl from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S','f')),
api_grants as (select o.relname, coalesce(r.rolname, 'PUBLIC') as grantee, a.privilege_type from objs o, aclexplode(o.relacl) a left join pg_roles r on r.oid = a.grantee where r.rolname in ('anon','authenticated') or a.grantee = 0)
select '01 postgres version' as check, current_setting('server_version') as result
union all select '02 checked as', current_user::text
union all select '03 migrations applied', (select count(*) filter (where finished_at is not null and rolled_back_at is null)::text || ' applied; latest ' || max(migration_name) filter (where finished_at is not null) from _prisma_migrations)
union all select '04 migrations failed or unfinished', coalesce((select string_agg(migration_name, ', ') from _prisma_migrations where finished_at is null or rolled_back_at is not null), 'none')
union all select '05 unexpected objects in public', coalesce((select string_agg(relname || ' (' || relkind::text || ')', ', ') from objs where relname not in (select name from expected)), 'none')
union all select '06 missing expected tables', coalesce((select string_agg(name, ', ') from expected where name not in (select relname from objs)), 'none')
union all select '07 table owners', (select string_agg(distinct owner, ', ') from objs)
union all select '08 owner roles bypass RLS', (select string_agg(rolname::text || '=' || rolbypassrls::text, ', ') from pg_roles where rolname in (select owner from objs))
union all select '09 tables with RLS on', (select count(*) filter (where rls) || ' of ' || count(*) from objs where relkind in ('r','p'))
union all select '10 data API role grants', coalesce((select string_agg(distinct grantee || ':' || privilege_type, ', ') || ' on ' || count(distinct relname) || ' objects' from api_grants), 'none')
union all select '10b service_role grants', coalesce((select count(distinct o.relname)::text || ' objects' from objs o, aclexplode(o.relacl) a join pg_roles r on r.oid = a.grantee where r.rolname = 'service_role'), 'none')
union all select '11 policies in public', coalesce((select string_agg(tablename::text || '.' || policyname::text, ', ') from pg_policies where schemaname = 'public'), 'none')
union all select '12 functions in public', coalesce((select string_agg(proname, ', ') from pg_proc where pronamespace = 'public'::regnamespace), 'none')
union all select '13 default privileges in public', coalesce((select string_agg(defaclrole::regrole::text || ' ' || defaclobjtype::text || ' ' || defaclacl::text, ' | ') from pg_default_acl where defaclnamespace = 'public'::regnamespace), 'none')
union all select '14 artifacts bucket public', coalesce((select public::text from storage.buckets where id = 'artifacts'), 'bucket missing')
union all select '15 storage.objects policies', coalesce((select string_agg(policyname || ' (' || cmd::text || ' to ' || array_to_string(roles, '/') || ')', ', ') from pg_policies where schemaname = 'storage' and tablename = 'objects'), 'none')
union all select '16 roles connected now', coalesce((select string_agg(usename::text || ' x' || n::text, ', ') from (select usename, count(*) n from pg_stat_activity where datname = current_database() and usename is not null group by usename) s), 'none')
order by 1;
```

# Authentication

## Email links

- Confirmation and reset emails link to `/auth/confirm?token_hash=…&type=…` (templates in `local/supabase/templates/`). The token is verified on the server with `verifyOtp`, so a link works in any browser or device.
- Opening the link only shows a page with a button. The token is used when the button is pressed (a server action, so a POST), so mail scanners and link previews that fetch the address don't use it up. The page sends no Referer header.
- Supabase makes each link single-use and expires it after the email OTP lifetime (one hour by default). Sending a new confirmation email makes the older link stop working.
- `/auth/callback` still accepts links sent with Supabase's default templates. Those only work in the browser that asked for them. It redirects only to allowlisted paths (`lib/auth/redirects.ts`), which closed an open redirect through its `next` parameter.
- The app never logs tokens, links, or Supabase error text.

## Password reset

- A session from a reset link has the same `otp` sign-in method as one from a confirmation link. So `/auth/confirm` also sets an httpOnly `cp_recovery` cookie, limited to `/reset-password`, that holds the session's id. Changing the password requires a session confirmed by `getUser()`, that cookie matching the session, and an `otp` sign-in less than 15 minutes old (`lib/auth/recovery.ts`).
- After the change, every session of the account is signed out, including the one that made the change. If Supabase doesn't confirm that within 10 seconds, the browser's session cookies are deleted anyway and the page says the sign-out isn't confirmed (see [Ending sessions after a password change](#ending-sessions-after-a-password-change)). Access tokens already issued stay valid until they expire (one hour). Counterparty checks each request with `getUser()`, which asks Supabase and refuses a session that was signed out. The data API roles have no table access and the storage bucket has no policies, so an unexpired token reaches nothing else. Later work must keep using `getUser()`, not `getClaims()` alone, to decide access.
- Opening a reset link signs the user in, as Supabase does. The cookie limits only who can change the password without the old one.

## Account enumeration

Sign-up, resend confirmation, and forgot password show the same message whatever happened. That covers an existing account (`user_already_exists`), a repeated request that Supabase rate limits only because the account exists (`over_email_send_rate_limit`), and failures to send email. Sign-in says only "Incorrect email or password." It offers a new confirmation link only after the correct password for an unconfirmed account.

## Passwords

New passwords need at least 15 characters and at most 72 bytes (bcrypt's limit), on sign-up and reset. Existing shorter passwords still sign in. The page checks this, but only Supabase's minimum password length setting enforces it for requests that skip the page. It is 15 in the local stack.

## Settings

- `/settings` changes the display name (`users.name`), the workspace name (owner only), the email, and the password. Every action takes the user and workspace from the session, never from the form.
- Changing the email or password needs the current password. The browser signs in again with it, so it never reaches Counterparty's server and Supabase's per-address sign-in limits still apply. The server action then requires a password sign-in less than 5 minutes old in the session (`lib/auth/recent-auth.ts`).
- A password change signs out every other session. The current one stays signed in. If Supabase doesn't confirm the sign-out, the page says so.
- The email and password forms aren't on the page until "Change email" or "Change password" is pressed, so browsers don't fill them in on load. Cancel removes the form and everything typed in it. The new email field has `autocomplete="off"`, and each form carries the current address as a hidden `username` field so password managers attach the current password to the right account.
- An email change sends a link to both addresses (Supabase's secure email change), and the email changes only after both are opened. The first link opens a "one address confirmed" page without signing anyone in; the second signs that browser in and lands on the settings page. Supabase refuses an address another account uses (`email_exists`) and sends no email. The page shows the same message as for a successful request.
- A used or expired link opened by someone who is already signed in shows an explanation, instead of the sign-in page sending them to the dashboard.

## Ending sessions after a password change

Two things end the other sessions, and the page reports only the second:

1. Supabase's Auth server does it itself when `updateUser` changes a password. Only the session that made the change survives. This isn't something the SDK does or reports, so an integration test checks it ("updateUser alone ends every other session"). It was checked on the local stack (Auth v2.199.0), not on the hosted project.
2. The app then asks for a sign-out: `global` after a reset, `others` from the settings page (`lib/auth/sessions.ts`). It doesn't use `auth.signOut()`, which reports 401, 403 and 404 as success and, after any other error, keeps the browser's session.

The password change stands even if the second step fails. Asking the user to try again would fail with `same_password`.

## users.email

Supabase Auth owns the email address and keeps it unique. `users.email` is a copy with a unique index. Each signed-in page load compares the two and updates the copy when they differ, and a confirmed email change updates it at once.

A copy can still be stale: an account that changes its email and doesn't come back keeps its old address in `users`. If a new account then signs up with that address, the unique index would block it. So before any row takes an address, another row holding it is refreshed from Supabase Auth (`lib/users.ts`). An account deleted from Supabase Auth outside the app gets `<id>@deleted.invalid`, which can't belong to anyone.

## Production configuration

These are settings in the Supabase dashboard for the live project. The order matters, because the templates and the app depend on each other.

### Before the deployment (done 2026-12-15)

1. **Authentication → Emails → Reset Password.** Subject `Reset your password`, body from `local/supabase/templates/recovery.html`.
2. **Authentication → Emails → Change Email Address.** Subject `Confirm your email change`, body from `local/supabase/templates/email-change.html`.
3. **Authentication → URL Configuration → Site URL** is the live address, because the templates build links from `{{ .SiteURL }}`. Keep `https://<live domain>/auth/callback` in the redirect URLs, for every domain the site is used on. Signing up and older links need it.
4. **Email OTP Expiration** is 3600 seconds, which the emails promise ("expires in one hour").
5. **Authentication → Sign In / Providers → Email → Secure email change** is on, so both addresses must confirm. Without it, only the new address confirms.
6. A custom SMTP server is configured. Supabase's built-in email service sends very few messages an hour and may deliver only to the project's team members. Because the pages show the same message whatever happens, a failed send would not be visible to users. Also check the hourly limit under **Authentication → Rate Limits**.

Both templates must be live **before** the deployment, not at any time. The new app can send these emails as soon as it is live, and it gives Supabase no redirect address, so the links in Supabase's default templates wouldn't reach `/auth/confirm` and the reset or email change couldn't be finished. Changing the templates early is safe: the version of the app before this one sends neither email.

### After the deployment (still to do)

1. Immediately: **Authentication → Emails → Confirm signup.** Subject `Confirm your email`, body from `local/supabase/templates/confirmation.html`. Before the deployment, its links would open a page that doesn't exist. Until it is changed, Supabase's default email keeps working through `/auth/callback`, but only in the browser that signed up. Save a copy of the current subject and body first, for a rollback.
2. **Authentication → Sign In / Providers → Email → Minimum password length** to `15`. It affects only new passwords.

### Rollback

Rolling the app back to a version before this one removes `/auth/confirm`, so every link made by the new templates stops working. In this order:

1. Restore the **Confirm signup** template first, from the saved copy or Supabase's default, whose link is `{{ .ConfirmationURL }}`. It works with both versions of the app, through `/auth/callback`. If the app goes back first, new accounts can't be confirmed until the template is restored.
2. Roll the app back.
3. Leave the **Reset Password** and **Change Email Address** templates as they are. The older app sends neither email.
4. The minimum password length can stay at 15, but the older sign-up page doesn't mention it, and shorter passwords are refused. Set it back to its earlier value if the rollback lasts.

Links already sent to `/auth/confirm` fail while the older app is live. People who signed up in that time may have to sign up again with the same address to get a new confirmation email. When the app is deployed again, change the Confirm signup template again afterwards.

## Remaining risks

- Supabase's API itself still reveals whether an account exists, through the error and rate-limit responses above, to anyone who calls it directly. The pages hide it, but the API doesn't.
- Until the minimum password length is raised in production, a direct API request can still create an account with a 6-character password.
- `/auth/confirm` addresses, including the token, can appear in the hosting provider's request logs. They are usable by someone with log access until the user presses the button, the token is used, or it expires.
- A mail scanner that runs JavaScript and presses buttons would still use up a link. The user can request a new one.
- If the sign-out after a password reset fails, the session the reset link opened stays in Supabase until the user next signs out (which ends every session) or changes the password again, or until a session limit set in Supabase ends it. No browser holds its tokens any more, because the cookies were deleted. Only someone who had copied them earlier could use it.
- Re-entering the password on the settings page starts a new session in that browser. The session it replaces is no longer in any cookie, and it ends when its refresh token expires.
- Whoever opens the second email-change link is signed in, in that browser. The link itself proves access to the address, as with a reset link.
- A pending email change can't be cancelled, only replaced by starting another.
- A signed-in user who re-enters their password can still find out whether an address belongs to another account: Supabase's API returns `email_exists` to them directly, and no pending change appears after reloading the settings page. The page's message doesn't reveal it.
- The service role key is now also used on signed-in page loads, but only when a stale address has to be refreshed.
