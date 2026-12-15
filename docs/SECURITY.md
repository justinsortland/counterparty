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

## Account deletion

Settings → Danger zone deletes the signed-in account, immediately and permanently. The code is in `lib/account-deletion/`. The request runs every step at once, and the review worker retries whatever is left.

### The request

1. The action refuses unless `ACCOUNT_DELETION_ENABLED` is `true` **and** the app is Vercel production (`VERCEL=1`, `VERCEL_ENV=production`, on Vercel's Linux) or a machine whose database and Supabase are all local. A Vercel preview refuses even if it inherited every production variable. Anywhere else, including Railway, refuses. The check is `accountDeletionAllowed()` and runs inside the action, not only in the page.
2. The current password, entered in the browser within 5 minutes (as for email and password changes), and the email typed exactly (case and surrounding spaces ignored).
3. The same-project check below, for Auth and Storage. A mismatch or an unreachable service refuses the request and **changes nothing**.
4. One transaction, the point of no return:
   - takes the user's lock and locks each of the user's workspace rows
   - refuses an owner of a workspace that has other members
   - records the deletion in `account_deletions`, with the workspaces only this user belongs to
   - replaces `users.email` with `<id>@deleted.invalid` and clears `users.name`
   - removes the user's memberships in workspaces others own
   - deletes queued review jobs
5. The steps below, given 20 seconds. Then the user is signed out everywhere (`endSessions`, at most 10 seconds), the session cookies are deleted whether or not that worked, and the user goes to `/account-deleted?id=<deletion id>`.

### The steps

Each step can be repeated safely and records its time on the deletion row:

1. **Auth.** Deletes the Supabase Auth user. "Not found" counts as done. Afterwards `auth.users` is checked through the database, and a row still there means the API reached another project.
2. **Database.** One transaction locks the workspace rows, checks again that no one else belongs to them, and deletes, in order: review jobs, issues, reviews (with rule-pack rows), artifacts (with extractions), submissions (with applicability facts), templates, memberships, workspaces, and the `users` row.
3. **Files.** Only for workspaces whose rows are gone. Every file under `<workspace id>/` is listed from `storage.objects`, which also finds files in subfolders, and removed through the Storage API (`storage.from('artifacts').remove()`) in batches of 100. Afterwards the database is checked to confirm each batch is gone. The database is only ever read: deleting `storage.objects` rows with SQL would remove the record of a file but not the stored file, which nothing could then find. The same holds for every other place the app removes files (deleting an artifact or a submission).
4. **Final sweep.** The worker repeats step 3 at least 15 minutes after the request and the database step. Uploads that passed their checks before the request end within the dashboard's 60-second `maxDuration`, so any file they wrote is there by then. Only this run marks the deletion completed.
5. **Purge.** 30 days after completion, the worker checks the files once more, in case a Storage call still under way somewhere wrote one late, logs any it removes, and then deletes the row.

Auth deletion never blocks the other steps. Counterparty's files have no owner, because uploads use the service role key and users can't upload with their own session (verified on the local stack). `storage.objects` also has no foreign key to `auth.users`, so files can't stop the Auth user from being deleted.

### Claims

A run first claims the row: a random token, valid for 10 minutes. Every database write checks the token while locking the row, so a run that lost its claim can't write. Before each call to Auth or Storage, the run extends its claim or stops. Each call gives up after 30 seconds. A run that has lost its claim can finish at most one idempotent call already under way, and only on IDs the row names.

### While a deletion is pending

Supabase accepts a session until its Auth user is deleted, and an access token's signature stays valid for up to an hour after that. Every server path calls `getUser()` first, which refuses a deleted or signed-out session at once. Never trust `getClaims()` without it: it checks the signature locally, and a deleted user's token still passes. Until Auth is deleted, these checks also refuse the account:

| Where | Covers |
|---|---|
| `lib/workspace.ts` (`getWorkspaceId`, `getMembership`) | every dashboard page and every server action |
| `bootstrapWorkspace` (before and inside the user's lock) | dashboard layout; recreating a user or workspace |
| `signedInUser` and `recentUser` in `settings/actions.ts` | name, workspace name, password, email |
| `recoveryUser` | password reset |
| `syncUserEmail`, `releaseEmail` | the stored email (below) |

They send the user to the status page. A write that passed these checks just before the request committed either commits first and is deleted by the database step, or waits on the workspace lock and then fails because the workspace is gone.

**Personal details.** The name, the stored-email sync and workspace creation all take the user's lock and check for a deletion before writing. The request takes the same lock. When `releaseEmail` refreshes another account's row, it locks that row first, and gives an account pending deletion `<id>@deleted.invalid`, never the address from Auth. So nothing can write a scrubbed name or address back.

**Reviews.** Right before calling Anthropic, the worker runs a check under a share lock on the workspace row, which waits for a request that holds it. A pending deletion fails the job for good, with nothing sent. A review that passed the check first finishes its call, then fails to save, or its result is deleted. The Anthropic SDK no longer retries by itself (`maxRetries: 0`), so every send goes through this check. Transient failures (429, 408, 409, 5xx, 529, connection errors) are retried by the job instead: up to 3 attempts, 30 then 60 seconds apart, then `DEAD_LETTER`. Before, the SDK also retried twice within each attempt, after a delay of a second or so. Now a review that hits a transient error waits at least 30 seconds for its next attempt.

### Same-project check

The deletion runs only if the database it uses and the Supabase project its keys reach are the same project:

- Project IDs that can be read from `NEXT_PUBLIC_SUPABASE_URL`, `DATABASE_URL`, `DIRECT_URL` and a JWT-format service key must agree. `sb_secret_` keys carry none.
- **Auth:** the user's `auth.users` row, read through the database, must match `auth.admin.getUserById` on `created_at` and email. "Missing from both" counts as a match.
- **Storage:** the `artifacts` row in `storage.buckets` must match `storage.getBucket` on `created_at`.

A 401 or 403, a missing bucket, or a difference is a **mismatch**. A mismatch stops every step of that run, including the database step. The network, 408, 429 and 5xx count as **unavailable**: only the step that needs that service is skipped, and it is retried soon.

### Failures and investigating them

Failed runs are retried forever: after 1, 2, 4… minutes, at most hourly. Problems a retry won't fix are retried hourly. Every failure is logged by the worker (Railway) or the app (Vercel):

```
[account-deletion] <id> attempt <n> failed: <CODE>, will retry
[account-deletion] <id> attempt <n> failed: <CODE> — NEEDS ATTENTION, see docs/SECURITY.md
```

A deletion needs attention when its code is in the table below, after 5 attempts, or a day after the request. The worker also lists those deletions each time it starts (`deletion(s) NEED ATTENTION: <id> (<code>)`).

| Code | Meaning | What to do |
|---|---|---|
| `AUTH_UNAVAILABLE`, `STORAGE_UNAVAILABLE` | Supabase couldn't be reached | Nothing, unless it persists |
| `UNEXPECTED` | Anything else, often the database | Read the worker log around it |
| `CONFIG_MISMATCH` | The keys reach another project, or the database role can't read `auth.users` or `storage.*` | Fix the worker's or the app's variables. Nothing was deleted by that run |
| `WORKSPACE_NOW_SHARED` | Someone joined a workspace after the request | Decide by hand. Nothing in it was deleted |
| `WORKSPACE_STILL_EXISTS` | A workspace row survived the database step | Investigate before anything else. Files are never deleted while it exists |
| `FILES_REMAIN` | Storage said files were removed, but they are still listed | Check the Storage API and the bucket |

Read-only queries, for the Supabase SQL editor:

```sql
-- Pending deletions, oldest first
select id, "requestedAt", "authDeletedAt", "dataDeletedAt", "filesClearedAt", attempts, "lastError", "lastErrorAt", "nextAttemptAt", "claimExpiresAt"
from account_deletions where "completedAt" is null order by "requestedAt";

-- What is left of one deletion
select (select count(*) from auth.users where id::text = d."userId") as auth_users,
       (select count(*) from users where id = d."userId") as users,
       (select count(*) from workspaces where id = any(d."workspaceIds")) as workspaces,
       (select count(*) from storage.objects o, unnest(d."workspaceIds") w
         where o.bucket_id = 'artifacts' and starts_with(o.name, w || '/')) as files
from account_deletions d where d.id = '<id>';
```

Never delete `storage.objects` rows with SQL to clear `FILES_REMAIN`: the stored files would stay, with no record left to find them. Remove a leftover file through the Storage API or the dashboard's Storage page, which delete both.

Once the cause is fixed, the next retry picks the deletion up. To retry sooner, set `"nextAttemptAt" = now()` on that row. Don't edit or delete other columns or rows by hand: the steps rely on them to know what is left. Never clear `"claimToken"` while `"claimExpiresAt"` is in the future, because that run may still be working.

### What remains after deletion

- **Database backups** keep the rows until they expire. A row can't be removed from a backup on its own. Check the project's backup and point-in-time recovery retention.
- **Supabase Auth's audit log** (`auth.audit_log_entries`) keeps sign-in events, which can include the email. The app doesn't delete them.
- **Anthropic** keeps what was sent for review (submission text and extracted document text) under its API data retention terms, which the account's agreement sets. Deletion can't recall it.
- **Email** already sent stays with the email provider and in the recipient's mailbox. Hosting logs (Vercel, Railway) have IDs, and status-page addresses, but no content.
- `account_deletions` keeps IDs and timestamps, no email or content, for 30 days after completion.
- Delete any local `pg_dump` taken for an earlier rollout, such as `~/counterparty-backup`.

### Deployment

The app needs the `account_deletions` table on every signed-in page, with the flag on or off. Merging to `main` deploys Vercel and Railway independently, and only Railway runs migrations (confirmed 2026-12-15):

| Railway worker setting | Value |
|---|---|
| Pre-deploy command | `npx prisma migrate deploy` |
| Pre-deploy timeout | none |
| If the migration fails | Railway's deployment stops and the old worker stays. Vercel isn't affected and deploys anyway |

So the migration and the code must not be merged together. Vercel could go live first, or go live although the migration failed, and every signed-in page would fail. The migration is released by itself instead.

**Before anything, all read-only:**

1. Run the [readiness query](#readiness-query). Every row should match.
2. Vercel's production variables and Railway's name one project, the one that owns the live database: `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. If they don't, the same-project check refuses every deletion, or the worker can't finish one. The worker uses the service role key to delete Auth users and files.
3. Vercel previews are assumed to share production's data: `DATABASE_URL` is set for both Production and Preview (2026-12-15). So never test deletion, or anything else that writes, on a preview, and see [Previews](#previews-that-share-production-data).
4. On Vercel, "Automatically expose System Environment Variables" is on (Settings → Environment Variables). The flag check needs `VERCEL_ENV`.
5. `ACCOUNT_DELETION_ENABLED` is not set in any Vercel environment or on Railway.
6. Railway doesn't create environments for pull requests (project Settings → Environments), or they have their own database. Otherwise opening the first pull request could run the migration against production before it is merged.
7. Railway's watch paths, if any, include `prisma/**`. Otherwise the first release below wouldn't start a deployment.

**Release 1, the table.** A pull request with only the migration and its Prisma model. No code uses them, so it doesn't matter whether Vercel or Railway finishes first.

1. Merge it when no review is running. Use a merge commit, not a squash, so the next pull request contains only the rest.
2. Railway's pre-deploy log should show 19 migrations and `20261214120000_add_account_deletions` applied, and the worker should start.
3. Run the readiness query again, with the "after" values, and the [table query](#table-query). **Don't go on until both match.**

If the migration fails, nothing it did is kept, and the live app and worker continue as they were. Prisma records the failure and refuses later deployments until it is resolved. Find the cause, then run `npx prisma migrate resolve --rolled-back 20261214120000_add_account_deletions` as described under [Apply the migration](#4-apply-the-migration), and redeploy the worker.

**Release 2, the code, dormant.** The rest of the branch, with the flag still unset:

1. Merge it when no review is running. Railway reports no pending migrations. The worker's log should show `0 deletion(s) pending`.
2. All checks for pending accounts are live in the app, but the Danger Zone is hidden and the action refuses. Check sign-in, the dashboard, a review, and Settings.
3. Leave it like this for a day or so, and look for errors in both logs.

**Release 3, switched on.** First finish the steps under [Previews](#previews-that-share-production-data). Set `ACCOUNT_DELETION_ENABLED=true` for **Production only** on Vercel, then redeploy production. Vercel applies a variable change only to deployments created after it, so nothing changes until the new deployment is live.

1. Create a disposable account with a submission and an uploaded file, and delete it.
2. Confirm with the queries under [Failures and investigating them](#failures-and-investigating-them) that nothing is left. The record shows `completedAt` after the final sweep, 15 to 20 minutes later.
3. If the request says deletion isn't available, nothing was changed. `CONFIG_MISMATCH` in the Vercel log means check 2 above failed.

### Previews that share production data

A preview refuses to delete accounts, even with every production variable (`accountDeletionAllowed`). But everything else on it works on production's data, and it runs whatever code its branch had:

- **Release 1:** its preview runs the same code as production. Vercel's build doesn't run migrations.
- **Release 2:** don't push the branch until the table query matches. Its previews fail on signed-in pages while the table is missing. After that, they read and write production data like the live app.
- **Release 3:** previews and older production deployments built before release 2 don't check for pending deletions. While Supabase Auth hasn't deleted the user yet, someone signed in there could recreate a workspace for the account. So before turning the flag on:
  1. Give Preview its own Supabase project, or remove the production values from the Preview environment: `DATABASE_URL`, `DIRECT_URL`, `SUPABASE_SERVICE_ROLE_KEY` and the `NEXT_PUBLIC_SUPABASE_*` pair. Keep them for Production.
  2. That changes only new deployments. Delete the previews created before it, or make sure Deployment Protection covers them.
  3. Do the same for production deployments created before release 2.

### Readiness query

A single read-only `SELECT`, for the Supabase SQL editor. It shows names and counts, never content. "Before" means before release 1.

```sql
-- Read only: a single SELECT, changes nothing
with t as (select c.oid, c.relrowsecurity, c.relowner::regrole::text as owner, c.relacl from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = 'account_deletions')
select '01 migrations applied' as check, (select count(*) || '; latest ' || max(migration_name) from _prisma_migrations where finished_at is not null and rolled_back_at is null) as result, 'before: 18; after: 19, latest 20261214120000_add_account_deletions' as expected
union all select '02 migrations failed or unfinished', coalesce((select string_agg(migration_name, ', ') from _prisma_migrations where finished_at is null and rolled_back_at is null), 'none'), 'none'
union all select '03 account_deletions table', coalesce((select 'exists; owner ' || owner || '; RLS ' || relrowsecurity::text from t), 'missing'), 'before: missing; after: exists; owner postgres; RLS true'
union all select '04 data API grants on it', coalesce((select string_agg(distinct coalesce(r.rolname::text, 'PUBLIC') || ':' || a.privilege_type, ', ') from t, aclexplode(t.relacl) a left join pg_roles r on r.oid = a.grantee where a.grantee = 0 or r.rolname in ('anon', 'authenticated')), 'none'), 'none'
union all select '05 policies and triggers on it', ((select count(*) from pg_policies where schemaname = 'public' and tablename = 'account_deletions') + (select count(*) from pg_trigger g join t on t.oid = g.tgrelid where not g.tgisinternal))::text, '0'
union all select '06 app role can read auth and storage', (select string_agg(x || '=' || has_table_privilege('postgres', x, 'SELECT')::text, ', ' order by x) from unnest(array['auth.users', 'storage.buckets', 'storage.objects']) x), 'all true'
union all select '07 tables that would block deleting an Auth user', coalesce((select string_agg(conrelid::regclass::text || '.' || conname, ', ') from pg_constraint where contype = 'f' and confrelid = 'auth.users'::regclass and confdeltype not in ('c', 'n', 'd')), 'none'), 'none'
union all select '08 foreign keys between app tables', (select count(*)::text from pg_constraint where contype = 'f' and connamespace = 'public'::regnamespace), '13'
union all select '09 artifacts bucket', coalesce((select case when public then 'PUBLIC' else 'private' end from storage.buckets where id = 'artifacts'), 'missing'), 'private'
union all select '10 workspaces with more than one member', (select count(*)::text from (select 1 from workspace_members group by "workspaceId" having count(*) > 1) s), '0 (their owners cannot delete their account)'
union all select '11 reviews queued or running', (select count(*)::text from review_jobs where status in ('QUEUED', 'RUNNING')), '0 when deploying'
union all select '12 app users without an Auth account', (select count(*)::text from users u where not exists (select 1 from auth.users a where a.id::text = u.id)), 'information only'
union all select '13 uploaded files whose workspace is gone', (select count(*)::text from storage.objects o where o.bucket_id = 'artifacts' and not exists (select 1 from workspaces w where w.id = split_part(o.name, '/', 1))), 'information only'
union all select '14 last file the worker read from Storage', coalesce((select max("extractedAt")::text from artifact_extractions where status = 'SUCCEEDED'), 'never'), 'recent: shows that the worker''s service role key reaches this project'
order by 1;
```

### Table query

Only after release 1, because it fails while the table is missing:

```sql
-- Read only
select (select count(*) from account_deletions) as rows,
       (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'account_deletions') as columns,
       (select string_agg(indexname, ', ' order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'account_deletions') as indexes;
```

Expect `0`, `14`, and `account_deletions_completedAt_nextAttemptAt_idx, account_deletions_pkey, account_deletions_userId_key`.

### Stopping new requests in an emergency

Changing `ACCOUNT_DELETION_ENABLED` on Vercel doesn't change any running deployment. Every deployment keeps the variables it was created with, so the change takes effect only after a new production deployment is live. Even then, deployments created while the flag was `true` still accept requests:

- Each one stays reachable at its own generated `*.vercel.app` address, and its `VERCEL_ENV` is still `production`, so the flag check passes. Whether those addresses need a Vercel login depends on the project's Deployment Protection setting.
- With Skew Protection on, a tab opened before the change can keep sending its server actions to the deployment it loaded from, for the configured maximum age.
- Instant Rollback to one of them brings its `true` back to the production domain.

The stop that covers all of them is in the database, since they all write to `account_deletions`. Run this in the Supabase SQL editor for the live project:

```sql
create function public.account_deletion_requests_paused() returns trigger language plpgsql as $$
begin raise exception 'account deletion requests are paused'; end $$;
create trigger account_deletion_requests_paused before insert on public.account_deletions
  for each row execute function public.account_deletion_requests_paused();
```

From the next request on, every deployment refuses with "Account deletion isn't available right now. Try again later." and changes nothing, because the record and the scrub are one transaction. The log shows `[account-deletion] request refused: requests are paused`. The worker never inserts rows, so pending deletions still finish. Tested on the local stack (`e2e-local/account-deletion.spec.ts`, "pausing requests…").

`revoke insert … from postgres` does **not** work instead: on Supabase, `postgres` also gets `INSERT` through its membership in `service_role`.

Then:

1. Unset the flag for Production on Vercel and redeploy, so the Danger Zone disappears from the production domain.
2. Don't use Instant Rollback to a deployment created while the flag was `true` while the trigger is gone. Delete those deployments, or make sure Deployment Protection covers their generated addresses.
3. Leave the trigger in place until those deployments are deleted, or deletion is meant to come back.

To resume, run `drop trigger account_deletion_requests_paused on public.account_deletions; drop function public.account_deletion_requests_paused();`. The trigger is not part of the Prisma migrations: `prisma migrate deploy` ignores it, but `prisma migrate diff` and `migrate dev` report it as drift.

### Rollback

- To stop new requests, use the pause above. Unsetting the flag alone doesn't stop them.
- Pending deletions keep running either way, because the worker doesn't check the flag.
- Rolling the app or worker back to a version before release 2 is safe only while `select count(*) from account_deletions where "completedAt" is null` returns 0. Older app versions don't check for pending deletions and would let a signed-in user back in and recreate a workspace. An older worker doesn't finish deletions. Otherwise, roll forward.
- Prisma has no down migrations. The table can stay after a code rollback. Railway's pre-deploy command also succeeds on a version that doesn't have the migration file (tested locally). Removing it would be a manual `drop table account_deletions` once no deletion is pending.
- A completed deletion can't be undone: Supabase deletes the Auth user permanently, and restoring a backup would also undo every other account's changes since then.

### Remaining risks

- A file written by a Storage call that outlives both its request's time limit and the 15-minute wait is found only by the purge-time reconciliation, 30 days later.
- With the Anthropic SDK's retries off, a review hitting a brief overload waits at least 30 seconds for its next attempt, and gives up after 3 attempts instead of up to 9 sends.
- `WORKSPACE_NOW_SHARED` can't happen today, since nothing adds members. Any future code that adds or changes memberships must lock the workspace row and refuse while a deletion names it.
- The status link (`/account-deleted?id=<deletion id>`, offered with a copy button until the deletion completes) works for anyone who has it. The id is a random v4 UUID (`crypto.randomUUID()`, 122 random bits), unrelated to the user or workspace ids. The page shows only whether a deletion was requested, is in progress, or has completed, and the id is accepted nowhere else, so it grants nothing. The page sets `no-referrer`. The link stops working when the record is purged, 30 days after completion.
- Old access tokens stay cryptographically valid for up to an hour after deletion. Every current path calls `getUser()`, and a unit test or review should keep it that way.
