import { expect, test } from "@playwright/test";
import { admin, db, newEmail, PASSWORD, visitor } from "./support";

// Supabase's data API roles. The app never uses them for tables.
const API_ROLES = ["anon", "authenticated"];
const PRIVILEGES = "SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN";

const tables = async () =>
  (
    await db.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      ORDER BY 1`
  ).map((t) => t.name);

test("every table in public has RLS on", async () => {
  const off = await db.$queryRaw<{ relname: string }[]>`
    SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relrowsecurity`;
  expect(off).toEqual([]);
  expect(await tables()).toContain("submissions");
});

test("the data API roles and PUBLIC have no privileges in public", async () => {
  const granted = await db.$queryRaw<{ object: string; grantee: string }[]>`
    SELECT c.relname AS object, COALESCE(r.rolname, 'PUBLIC') AS grantee
    FROM pg_class c, aclexplode(c.relacl) a
    LEFT JOIN pg_roles r ON r.oid = a.grantee
    WHERE c.relnamespace = 'public'::regnamespace AND (r.rolname = ANY(${API_ROLES}) OR a.grantee = 0)
    UNION
    SELECT p.proname, role FROM pg_proc p, unnest(${API_ROLES}::text[]) role
    WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege(role, p.oid, 'EXECUTE')`;
  expect(granted).toEqual([]);

  for (const role of API_ROLES) {
    for (const table of await tables()) {
      const [{ allowed }] = await db.$queryRaw<{ allowed: boolean }[]>`
        SELECT has_table_privilege(${role}, ${`public."${table}"`}, ${PRIVILEGES}) AS allowed`;
      expect(allowed, `${role} on ${table}`).toBe(false);
    }
  }
});

test("tables created later by the migration role are not granted to the data API roles", async () => {
  const defaults = await db.$queryRaw<{ type: string; acl: string }[]>`
    SELECT d.defaclobjtype AS type, d.defaclacl::text AS acl FROM pg_default_acl d
    WHERE d.defaclrole = (SELECT relowner FROM pg_class WHERE oid = 'public.submissions'::regclass)
      AND d.defaclnamespace = 'public'::regnamespace`;
  expect(defaults.map((d) => d.type).sort()).toEqual(["S", "f", "r"]);
  for (const { acl } of defaults) expect(acl).not.toMatch(/\b(anon|authenticated)=/);

  // A table made the way a migration would make one
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`CREATE TABLE public.permission_probe (id int)`;
    const [{ granted }] = await tx.$queryRaw<{ granted: boolean }[]>`
      SELECT has_table_privilege('anon', 'public.permission_probe', ${PRIVILEGES})
          OR has_table_privilege('authenticated', 'public.permission_probe', ${PRIVILEGES}) AS granted`;
    expect(granted).toBe(false);
    throw new Error("rollback");
  }).catch((error: Error) => expect(error.message).toBe("rollback"));
  expect(await tables()).not.toContain("permission_probe");
});

test("the app's database role still reads and writes every table", async () => {
  const roles = await db.$queryRaw<{ name: string; owns: boolean; bypass: boolean }[]>`
    SELECT current_user AS name,
      (SELECT bool_and(pg_has_role(current_user, relowner, 'USAGE')) FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r') AS owns,
      (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass`;
  expect(roles[0].owns || roles[0].bypass).toBe(true);
  const id = `permission-probe-${Date.now()}`;
  await db.workspace.create({ data: { id, name: "probe" } });
  expect(await db.workspace.count({ where: { id } })).toBe(1);
  await db.workspace.delete({ where: { id } });
});

test("the data API refuses every table without and with a signed-in user", async () => {
  const email = newEmail("dataapi");
  const { data: created } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  const signedIn = visitor();
  const { data } = await signedIn.auth.signInWithPassword({ email, password: PASSWORD });
  expect(data.session).not.toBeNull();
  await db.workspace.create({ data: { id: `dataapi-${created.user!.id}`, name: "probe" } });

  try {
    for (const [who, client] of [["anonymous", visitor()], ["signed in", signedIn]] as const) {
      for (const table of await tables()) {
        const read = await client.from(table).select("*").limit(1);
        expect(read.error, `${who} read ${table}`).not.toBeNull();
        expect(read.data, `${who} read ${table}`).toBeNull();
      }
      const write = await client.from("workspaces").insert({ id: `${who}-probe`, name: "probe", updatedAt: new Date().toISOString() });
      expect(write.error, `${who} insert`).not.toBeNull();
      const update = await client.from("workspaces").update({ name: "changed" }).neq("id", "");
      expect(update.error, `${who} update`).not.toBeNull();
    }
    expect(await db.workspace.count({ where: { name: "changed" } })).toBe(0);
  } finally {
    await db.workspace.delete({ where: { id: `dataapi-${created.user!.id}` } });
  }
});

test("the account deletion table is as closed as the others, and the data API can't read or add deletions", async () => {
  const [table] = await db.$queryRaw<{ rls: boolean; policies: number; acl: string | null }[]>`
    SELECT c.relrowsecurity AS rls, c.relacl::text AS acl,
      (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = 'account_deletions') AS policies
    FROM pg_class c WHERE c.oid = 'public.account_deletions'::regclass`;
  expect(table.rls).toBe(true);
  expect(table.policies).toBe(0);
  expect(table.acl ?? "").not.toMatch(/(^|[{,])(anon|authenticated)?=/);
  for (const role of [...API_ROLES, "public"]) {
    const [{ allowed }] = await db.$queryRaw<{ allowed: boolean }[]>`
      SELECT has_table_privilege(${role}, 'public.account_deletions', ${PRIVILEGES}) AS allowed`;
    expect(allowed, role).toBe(false);
  }

  const email = newEmail("dataapi-deletions");
  const { data: created } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  const signedIn = visitor();
  await signedIn.auth.signInWithPassword({ email, password: PASSWORD });
  const id = crypto.randomUUID();
  await db.accountDeletion.create({ data: { id, userId: `probe-${created.user!.id}`, workspaceIds: [] } });
  try {
    for (const client of [visitor(), signedIn]) {
      const read = await client.from("account_deletions").select("*");
      expect(read.data).toBeNull();
      const insert = await client.from("account_deletions").insert({ id: crypto.randomUUID(), userId: created.user!.id, workspaceIds: [] });
      expect(insert.error).not.toBeNull();
      const remove = await client.from("account_deletions").delete().eq("id", id);
      expect(remove.error).not.toBeNull();
    }
    expect(await db.accountDeletion.count({ where: { id } })).toBe(1);
    expect(await db.accountDeletion.count({ where: { userId: created.user!.id } })).toBe(0);
  } finally {
    await db.accountDeletion.delete({ where: { id } });
    await admin.auth.admin.deleteUser(created.user!.id);
  }
});
