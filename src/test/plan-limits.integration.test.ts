import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";

// Plan limits enforced by the database, run through the REAL migrations plus the prepared
// docs/suite-plan-limits.draft.sql. Disposable LOCAL PostgreSQL only. Never a Cloud URL.
const connection = process.env["PLAN_LIMITS_TEST_DATABASE_URL"];
if (connection) {
  const url = new URL(connection);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.pathname !== "/suite_limits_test") throw new Error("Plan limit tests require the disposable LOCAL suite_limits_test database");
}
const suite = connection ? describe : describe.skip;
const platform = `
DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS auth CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public; CREATE SCHEMA auth;
DROP PUBLICATION IF EXISTS supabase_realtime; CREATE PUBLICATION supabase_realtime;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
END $$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb NOT NULL DEFAULT '{}');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
`;
type Sql = postgres.TransactionSql;
const OWNER = "00000000-0000-4000-b000-0000000000b1";
const LEGACY = "00000000-0000-4000-b000-0000000000b2";
const staff = (n: number) => `00000000-0000-4000-b000-0000000001${String(n).padStart(2, "0")}`;

async function as(sql: Sql, uid: string, email = "") {
  await sql`reset role`;
  await sql`select set_config('request.jwt.claim.sub', ${uid}, true), set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, email, role: "authenticated" })}, true)`;
  await sql`set local role authenticated`;
}
async function admin(sql: Sql) {
  await sql`reset role`;
  await sql`select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true)`;
}
/** Runs a step expected to fail inside a savepoint and returns its error message. */
async function refused(sql: Sql, step: (s: Sql) => Promise<unknown>): Promise<string> {
  try { await sql.savepoint(async (s) => { await step(s as unknown as Sql); }); }
  catch (error) { return String((error as { message?: string }).message ?? "error"); }
  return "allowed";
}
const rooms = (count: number) => Array.from({ length: count }, (_, i) => ({ number: String(101 + i), floor: 1, type: "Doble", rate: 100 }));
const world = (hotels: number, perHotel: number) => {
  const ids = Array.from({ length: hotels }, (_, i) => `h${i + 1}`);
  return {
    hotels: ids.map((id) => ({ id, name: `Hotel ${id}`, city: "Jaca", floors: [{ number: 1, name: "Planta 1" }] })),
    buildings: [{ plot: "p1" }],
    data: Object.fromEntries(ids.map((id) => [id, { rooms: rooms(perHotel) }])),
  };
};
const save = (sql: Sql, owner: string, state: object) => sql`insert into public.company_worlds(owner_id,name,state) values (${owner},'Empresa',${sql.json(state as never)}) on conflict (owner_id) do update set state=excluded.state`;
const count = async (sql: Sql, query: postgres.PendingQuery<postgres.Row[]>) => (await query)[0]?.["n"] as number;

suite("Plan limits enforced in the database (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    if (!connection) return;
    const db = postgres(connection, { max: 1, onnotice: () => {} });
    try {
      await db.unsafe(platform);
      for (const file of readdirSync("drizzle/migrations").filter((f) => f.endsWith(".sql")).sort()) {
        await db.unsafe(readFileSync(`drizzle/migrations/${file}`, "utf8").replaceAll("--> statement-breakpoint", ""));
      }
      // Until authorized and applied as a migration, the prepared change is loaded from its draft.
      if (!(await db`select 1 from pg_proc where proname='suite_enforce_plan_limit'`).length) await db.unsafe(readFileSync("docs/suite-plan-limits.draft.sql", "utf8"));
    } finally { await db.end(); }
  }, 60000);

  it("Starter: 1 hotel, 20 rooms, 5 users — refused over the limit even with direct writes; no plan stays unlimited", async () => {
    if (!connection) throw new Error("Missing isolated plan-limit test connection");
    const db = postgres(connection, { max: 1, onnotice: () => {} });
    try {
      await db.begin(async (sql) => {
        await admin(sql);
        await sql`insert into auth.users(id,email) values (${OWNER},'owner.limits@example.invalid'), (${LEGACY},'legacy.limits@example.invalid')`;
        for (let i = 1; i <= 6; i++) await sql`insert into auth.users(id,email) values (${staff(i)},${`staff${i}@example.invalid`})`;
        expect(await count(sql, sql`select count(*)::int n from public.suite_plans where key='starter' and max_hotels=1 and max_rooms=20 and max_users=5`)).toBe(1);
        expect(await count(sql, sql`select count(*)::int n from public.suite_plans where key='professional' and max_hotels=3 and max_rooms=120 and max_users=25`)).toBe(1);

        // An organization without a subscription keeps legacy access: nothing is limited.
        await as(sql, LEGACY);
        await save(sql, LEGACY, world(2, 25));
        expect(await count(sql, sql`select count(*)::int n from public.hotel_rooms`)).toBe(50);

        // Starter organization: one hotel with 20 rooms fits exactly.
        await as(sql, OWNER);
        await save(sql, OWNER, world(1, 19));
        await admin(sql);
        await sql`insert into public.suite_subscriptions(organization_id,plan_key,status) values (${OWNER},'starter','active')`;
        await as(sql, OWNER);
        await save(sql, OWNER, world(1, 20));
        const hotel = (await sql`select id from public.hotels where org_owner=${OWNER}`)[0]?.["id"] as string;
        expect(await count(sql, sql`select count(*)::int n from public.hotel_rooms where hotel_id=${hotel} and not archived`)).toBe(20);

        // Room 21 and a second hotel are refused whole: nothing is half-saved.
        expect(await refused(sql, (s) => save(s, OWNER, world(1, 21)))).toContain("plan_limit_rooms");
        expect(await refused(sql, (s) => save(s, OWNER, world(2, 5)))).toContain("plan_limit_hotels");
        expect(await count(sql, sql`select count(*)::int n from public.hotels where org_owner=${OWNER} and not archived`)).toBe(1);
        expect(await count(sql, sql`select count(*)::int n from public.hotel_rooms where hotel_id=${hotel} and not archived`)).toBe(20);
        // Saving the same world again (an update of existing rows) is still allowed at the limit.
        await save(sql, OWNER, world(1, 20));

        // Skipping the screens does not help: direct inserts are refused too, even for the service role.
        expect(await refused(sql, (s) => s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'999',1,'Doble',100)`)).not.toBe("allowed");
        await admin(sql);
        expect(await refused(sql, (s) => s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'999',1,'Doble',100)`)).toContain("plan_limit_rooms");
        expect(await refused(sql, (s) => s`insert into public.hotels(org_owner,key,name,address,city,category) values (${OWNER},'extra','Extra','','','')`)).toContain("plan_limit_hotels");

        // Users: the owner plus four employees fit; the fifth employee's invitation cannot be accepted.
        for (let i = 1; i <= 5; i++) {
          await as(sql, OWNER);
          const mail = `staff${i}@example.invalid`;
          const [inv] = await sql`insert into public.hotel_invites(hotel_id,email,role,full_name,position) values (${hotel},${mail},'reception',${`Empleado ${i}`},'Recepción') returning token`;
          await as(sql, staff(i), mail);
          const outcome = await refused(sql, (s) => s`select public.suite_accept_invite(${inv?.["token"] as string}::uuid)`);
          if (i <= 4) expect(outcome).toBe("allowed"); else expect(outcome).toContain("plan_limit_users");
        }
        await admin(sql);
        expect(await count(sql, sql`select count(*)::int n from public.hotel_members where hotel_id=${hotel} and active`)).toBe(5);
        // A refused acceptance leaves the invitation unused, so it works once there is room.
        expect(await count(sql, sql`select count(*)::int n from public.hotel_invites where hotel_id=${hotel} and email='staff5@example.invalid' and accepted_at is null`)).toBe(1);

        // Deactivating someone frees a place; reactivating over the limit is refused.
        await sql`update public.hotel_members set active=false where hotel_id=${hotel} and user_id=${staff(1)}`;
        await sql`insert into public.hotel_members(hotel_id,user_id,role,full_name,email,position) values (${hotel},${staff(6)},'housekeeping','Empleado 6','staff6@example.invalid','Pisos')`;
        expect(await refused(sql, (s) => s`update public.hotel_members set active=true where hotel_id=${hotel} and user_id=${staff(1)}`)).toContain("plan_limit_users");

        // A bigger plan lifts the limit; the legacy organization was never touched.
        await sql`update public.suite_subscriptions set plan_key='professional' where organization_id=${OWNER}`;
        await as(sql, OWNER);
        await save(sql, OWNER, world(2, 30));
        expect(await count(sql, sql`select count(*)::int n from public.hotels where org_owner=${OWNER} and not archived`)).toBe(2);
        await admin(sql);
        expect(await count(sql, sql`select count(*)::int n from public.hotels where org_owner=${LEGACY} and not archived`)).toBe(2);

        // Self-service subscription: only the caller's own organization, trial once, history kept.
        const NEWORG = staff(6);
        const plan = async (uid: string) => (await sql`select public.suite_my_plan() as p`)[0]?.["p"] as { subscription: { plan_key: string; status: string; trial_ends_at: string | null } | null; usage: { hotels: number; rooms: number; users: number } };
        expect(await count(sql, sql`select count(*)::int n from public.suite_plans where key='business' and active and self_service and price_monthly_cents is null`)).toBe(1);
        await sql`reset role`; await sql`set local role anon`;
        expect(await refused(sql, (s) => s`select public.suite_choose_plan('starter')`)).not.toBe("allowed");
        await as(sql, NEWORG);
        expect((await plan(NEWORG)).subscription).toBeNull();
        expect(await refused(sql, (s) => s`select public.suite_choose_plan('enterprise')`)).toContain("plan_unavailable");
        expect(await refused(sql, (s) => s`select public.suite_choose_plan('nope')`)).toContain("plan_unavailable");
        expect(await refused(sql, (s) => s`select public.suite_cancel_plan()`)).toContain("subscription_not_operational");
        expect(await refused(sql, (s) => s`insert into public.suite_subscriptions(organization_id,plan_key,status) values (${NEWORG},'business','active')`)).not.toBe("allowed");
        await sql`select public.suite_choose_plan('starter')`;
        const first = await plan(NEWORG);
        expect(first.subscription?.status).toBe("trialing");
        const days = (new Date(first.subscription?.trial_ends_at ?? 0).getTime() - Date.now()) / 86400000;
        expect(days).toBeGreaterThan(29.9); expect(days).toBeLessThan(30.1);
        await sql`select public.suite_choose_plan('business')`;
        const changed = await plan(NEWORG);
        expect(changed.subscription).toMatchObject({ plan_key: "business", status: "trialing", trial_ends_at: first.subscription?.trial_ends_at });
        await sql`select public.suite_cancel_plan()`;
        expect((await plan(NEWORG)).subscription?.status).toBe("canceled");
        // A canceled subscription cannot restart a free trial by choosing again.
        expect(await refused(sql, (s) => s`select public.suite_choose_plan('starter')`)).toContain("subscription_not_operational");
        expect(await count(sql, sql`select count(*)::int n from public.suite_subscription_events where organization_id=${NEWORG} and actor=${NEWORG}`)).toBe(3);
        // Another organization's history and subscription stay invisible; a downgrade that does not fit is refused.
        expect(await count(sql, sql`select count(*)::int n from public.suite_subscriptions`)).toBe(1);
        await as(sql, OWNER);
        expect((await plan(OWNER)).usage.hotels).toBe(2);
        expect(await refused(sql, (s) => s`select public.suite_choose_plan('starter')`)).toContain("plan_limit_hotels");
        expect((await plan(OWNER)).subscription?.plan_key).toBe("professional");
        throw new Error("rollback");
      }).catch((error: unknown) => { if ((error as Error).message !== "rollback") throw error; });
    } finally { await db.end(); }
  }, 60000);
});
