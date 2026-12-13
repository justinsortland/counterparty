# Database Access

## Design

The app reaches its tables only through Prisma, connected as the role that owns them (`postgres` on Supabase). It uses Supabase for two other things: Auth (sign-up, sign-in, sessions, sign-out) and Storage (the private `artifacts` bucket, reached with the server-only service role key). It never uses the Supabase data API (PostgREST at `/rest/v1`, GraphQL at `/graphql/v1`), RPC, Realtime, or Edge Functions.

Ownership is enforced in the app: every query filters by the signed-in user's `workspaceId`. The database adds no per-user rules.

## Data API roles get no access

Supabase grants its data API roles, `anon` and `authenticated`, full access to new tables in `public` by default. The publishable key in the browser acts as `anon`, so those defaults would let anyone holding it read and change every table.

Migration `20261212210000_restrict_public_table_access` turns that off:

- RLS is on for every table in `public`, with no policies. Roles that don't own the tables see no rows. Prisma's role owns them and has `BYPASSRLS`, so it is unaffected.
- `anon`, `authenticated`, and `PUBLIC` lose every privilege on existing tables, sequences, and functions in `public`.
- The migration role's default privileges stop granting them access to tables, sequences, and functions that later migrations create.

It doesn't change Supabase's own schemas (`auth`, `storage`, and others), `service_role`, or the default privileges of `supabase_admin`.

`e2e-local/permissions.spec.ts` (`npm run local:test`) checks this. It fails if a table in `public` has RLS off, if `anon`, `authenticated`, or `PUBLIC` has any privilege there, or if the data API returns rows to a visitor or a signed-in user.

### Rules for later migrations

- Enable RLS on every new table in the same migration. The permission tests fail until you do.
- PUBLIC can still execute new functions, because that default is database-wide. Revoke it in the migration that creates a function in `public`.
- Don't add RLS policies or grants for `anon` or `authenticated` unless the app starts using the data API on purpose.

## Production rollout

Do these steps in order. Steps 1 to 3 change nothing.

1. In the Supabase SQL editor, record the current state. Keep the output; it's your rollback reference.

   ```sql
   select c.relname, c.relowner::regrole as owner, c.relrowsecurity as rls, c.relacl
   from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S')
   order by 1;
   select * from pg_policies where schemaname = 'public';
   select defaclrole::regrole, defaclobjtype, defaclacl from pg_default_acl
   where defaclnamespace = 'public'::regnamespace;
   select proname from pg_proc where pronamespace = 'public'::regnamespace;
   ```

2. Check that the results match what the migration expects. It needs:
   - only the 13 tables from `prisma/migrations`, all owned by `postgres`
   - no policies and no functions
   - Vercel and Railway connecting as `postgres` (the user part of `DATABASE_URL` and `DIRECT_URL` is `postgres` or `postgres.<project ref>`)

   Anything else, such as a table created in the dashboard, needs a decision first.
3. In the dashboard's API settings, turn off the Data API. This is reversible and safe for the app, which never uses it.
4. Apply the migration from a new terminal, without loading any env file. Use the direct connection or session pooler string for both variables, because the safety check accepts one host:

   ```bash
   export DATABASE_URL='<direct or session pooler connection string>'
   export DIRECT_URL="$DATABASE_URL"
   export COUNTERPARTY_ALLOW_REMOTE_HOST='<host from that string>'
   npx prisma migrate status    # expect exactly one pending migration
   npx prisma migrate deploy
   unset DATABASE_URL DIRECT_URL COUNTERPARTY_ALLOW_REMOTE_HOST
   ```

   The migration runs in one transaction and waits at most 5 seconds for each table lock. If it fails, nothing is changed. Run `npx prisma migrate resolve --rolled-back 20261212210000_restrict_public_table_access`, then deploy again when the database is quieter.
5. Rerun the queries from step 1. Every table should show `rls = true`, and `relacl` should not name `anon` or `authenticated`.
6. In the live app, sign in, open a submission and a file, upload and remove a file, and request a review. Then confirm the review completes. That checks the worker on Railway.
7. Deploy the app code that contains this migration only after these steps, so the code and the database stay in step.

## Rollback

Prisma has no down migrations, and undoing this one reopens the tables to the publishable key, so fix forward when you can. If the app or worker can't reach its tables, the likeliest cause is that it connects as a role that neither owns the tables nor has `BYPASSRLS`. Point it at `postgres` rather than loosening the database.

If you must undo it, turn off the Data API first, then run this in the SQL editor:

```sql
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I disable row level security', t.tablename);
  end loop;
end $$;
grant all on all tables in schema public to anon, authenticated;
grant all on all sequences in schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
```

Prisma still records the migration as applied. To restore its protection later, run its `migration.sql` in the SQL editor. Every statement in it can safely be run again.

## Remaining risks

- The service role key bypasses RLS and has full table access through the data API while that API is on. Keep it server-only, and keep the Data API off.
- Storage files are protected because the `artifacts` bucket is private and has no policies. Check that both are true in production.
- Anyone with database credentials bypasses all of this. Rotate the database password if it may have been shared.
