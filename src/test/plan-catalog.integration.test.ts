import { readFileSync } from "node:fs";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { parsePlanCatalog } from "@/lib/suite/plan-catalog";
import { accessLevel, canCreate, canUseModule } from "@/lib/suite/plans";

// Never accept a Cloud or arbitrary database URL. Every fixture rolls back.
const connection = process.env["CATALOG_TEST_DATABASE_URL"];
if (connection) {
  const url = new URL(connection);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.pathname !== "/suite_catalog_test") {
    throw new Error("Catalog tests require the disposable LOCAL suite_catalog_test database");
  }
}
const migrations = ["0015_suite_subscriptions", "0016_suite_plan_catalog", "0017_index_subscription_catalog_reference"]
  .map(name => readFileSync(`drizzle/migrations/${name}.sql`, "utf8"));
const organization = "00000000-0000-4000-8000-000000000051";
const other = "00000000-0000-4000-8000-000000000052";
const suite = connection ? describe : describe.skip;

suite("persisted commercial catalog (isolated real PostgreSQL)", () => {
  async function fixture(check: (sql: postgres.TransactionSql) => Promise<void>) {
    if (!connection) throw new Error("Missing isolated catalog connection");
    const db = postgres(connection, { max: 1, onnotice: () => {} });
    try {
      await db.begin(async sql => {
        await sql.unsafe(`
          CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
          CREATE SCHEMA auth;
          CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
          GRANT USAGE ON SCHEMA auth TO authenticated;
          CREATE TABLE public.test_organizations(id uuid PRIMARY KEY, name text);
          INSERT INTO public.test_organizations VALUES ('${organization}','Isolated catalog company'),('${other}','Other isolated company');
        `);
        for (const migration of migrations) await sql.unsafe(migration);
        await check(sql);
        throw new Error("ROLLBACK_CATALOG_FIXTURE");
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "ROLLBACK_CATALOG_FIXTURE") throw error;
    } finally { await db.end(); }
  }

  it("applies incremental migrations with reason once and no assigned subscriptions", async () => fixture(async sql => {
    const [row] = await sql`select count(*)::int n from information_schema.columns where table_schema='public' and table_name='suite_subscription_events' and column_name='reason'`;
    expect(row?.["n"]).toBe(1);
    expect(await sql`select * from suite_subscriptions`).toHaveLength(0);
    const plans = await sql`select * from suite_plans order by display_order`;
    expect(plans.map(p => p["key"])).toEqual(["starter", "professional", "enterprise"]);
    const catalog = parsePlanCatalog(plans);
    expect(catalog["starter"]?.limits.hotels).toBe(1);
    for (const p of Object.values(catalog)) {
      expect(p.priceMonthlyCents).toBeNull(); expect(p.priceYearlyCents).toBeNull();
      expect(p.additionalHotelPriceMonthlyCents).toBeNull(); expect(p.additionalHotelPriceYearlyCents).toBeNull();
      expect(p.modules).toContain("hotel");
    }
  }));

  it("creates, edits, deactivates and reactivates an isolated test plan and reads back", async () => fixture(async sql => {
    await sql`insert into suite_plans(key,name,max_hotels,modules) values('test_phase1','Isolated test',2,array['hotel','reservas'])`;
    await sql`update suite_plans set name='Edited isolated test', max_rooms=7,price_monthly_cents=1234,additional_hotel_price_monthly_cents=456,active=false where key='test_phase1'`;
    const [row] = await sql`select * from suite_plans where key='test_phase1'`;
    expect(row?.["name"]).toBe("Edited isolated test"); expect(row?.["active"]).toBe(false);
    expect(row?.["max_rooms"]).toBe(7); expect(row?.["price_monthly_cents"]).toBe(1234);
    expect(row?.["additional_hotel_price_monthly_cents"]).toBe(456);
    await sql`update suite_plans set active=true where key='test_phase1'`;
    const [active] = await sql`select active from suite_plans where key='test_phase1'`;
    expect(active?.["active"]).toBe(true);
    // The test price never becomes a Starter/Professional/Enterprise price.
    expect(await sql`select key from suite_plans where key <> 'test_phase1' and price_monthly_cents is not null`).toHaveLength(0);
  }));

  it("reuses subscription history and preserves existing subscriptions when a plan is inactive", async () => fixture(async sql => {
    await sql`select set_config('request.jwt.claim.sub',${organization},true)`;
    await sql`insert into suite_subscriptions(organization_id,plan_key,status) values(${organization},'starter','active')`;
    await sql`update suite_subscriptions set plan_key='professional' where organization_id=${organization}`;
    await sql`update suite_plans set active=false where key='professional'`;
    const subscriptions = await sql`select plan_key,status from suite_subscriptions where organization_id=${organization}`;
    expect(subscriptions[0]?.["plan_key"]).toBe("professional");
    expect(subscriptions[0]?.["status"]).toBe("active");
    const events = await sql`select from_plan,to_plan from suite_subscription_events where organization_id=${organization} order by id`;
    expect(events.map(e => [e["from_plan"],e["to_plan"]])).toEqual([[null,"starter"],["starter","professional"]]);
    const catalog = parsePlanCatalog([...await sql`select * from suite_plans`]);
    expect(canUseModule({ planKey: "professional", status: "active" }, "hotel", catalog).ok).toBe(true);
  }));

  it("limits and modules are read from the edited persisted definition only", async () => fixture(async sql => {
    const subscription = { planKey: "starter" as const, status: "active" as const };
    const usage = { hotels: 1, rooms: 20, users: 3 };
    expect(canCreate(subscription,"rooms",usage,parsePlanCatalog([...await sql`select * from suite_plans`])).ok).toBe(false);
    await sql`update suite_plans set max_rooms=21,modules=array['hotel','control'] where key='starter'`;
    const catalog = parsePlanCatalog([...await sql`select * from suite_plans`]);
    expect(canCreate(subscription,"rooms",usage,catalog).ok).toBe(true);
    expect(canUseModule(subscription,"control",catalog).ok).toBe(true);
    expect(canUseModule(subscription,"reservas",catalog).ok).toBe(false);
    expect(accessLevel(null)).toBe("full");
    expect(canCreate(null,"hotels",{ hotels: 100,rooms: 1000,users: 100 },catalog).ok).toBe(true);
  }));

  it("authenticated company reads catalog but sees only its own subscription and history", async () => fixture(async sql => {
    await sql`insert into suite_subscriptions(organization_id,plan_key,status) values(${organization},'starter','active'),(${other},'enterprise','active')`;
    await sql`select set_config('request.jwt.claim.sub',${organization},true)`;
    await sql.unsafe("SET LOCAL ROLE authenticated");
    expect(await sql`select key from suite_plans`).toHaveLength(3);
    const rows = await sql`select organization_id from suite_subscriptions`;
    expect(rows.map(r => r["organization_id"])).toEqual([organization]);
    const history = await sql`select organization_id from suite_subscription_events`;
    expect(history.map(r => r["organization_id"])).toEqual([organization]);
  }));

  it("authenticated users cannot edit commercial definitions", async () => {
    await expect(fixture(async sql => {
      await sql.unsafe("SET LOCAL ROLE authenticated");
      await sql`update suite_plans set max_hotels=999 where key='starter'`;
    })).rejects.toMatchObject({ code: "42501" });
  });
  it("anonymous users cannot read the catalog", async () => {
    await expect(fixture(async sql => {
      await sql.unsafe("SET LOCAL ROLE anon"); await sql`select * from suite_plans`;
    })).rejects.toMatchObject({ code: "42501" });
  });
  it("referenced plans cannot be deleted, retaining subscription integrity", async () => {
    await expect(fixture(async sql => {
      await sql`insert into suite_subscriptions(organization_id,plan_key,status) values(${organization},'starter','active')`;
      await sql`delete from suite_plans where key='starter'`;
    // The catalog FK explicitly uses ON DELETE RESTRICT (0016): PostgreSQL returns
    // restrict_violation (23001), not foreign_key_violation (23503 / NO ACTION).
    })).rejects.toMatchObject({ code: "23001" });
  });
  it("cannot remove essential Hotel en Vivo", async () => {
    await expect(fixture(async sql => {
      await sql`insert into suite_plans(key,name,modules) values('test_invalid','Invalid',array['reservas'])`;
    })).rejects.toMatchObject({ code: "23514" });
  });
  it("rejects negative prices", async () => {
    await expect(fixture(async sql => {
      await sql`update suite_plans set price_monthly_cents=-1 where key='starter'`;
    })).rejects.toMatchObject({ code: "23514" });
  });
  it("rejects new subscription keys outside the reused existing plan constraint", async () => {
    await expect(fixture(async sql => {
      await sql`insert into suite_subscriptions(organization_id,plan_key,status) values(${organization},'missing','active')`;
    })).rejects.toMatchObject({ code: "23514" });
  });
  it("all test companies, plans and subscription changes are rolled back", async () => {
    await fixture(async sql => {
      await sql`insert into suite_subscriptions(organization_id,plan_key,status) values(${organization},'starter','active')`;
    });
    if (!connection) throw new Error("Missing isolated connection");
    const db = postgres(connection, { max: 1 });
    try {
      const [row] = await db`select to_regclass('public.suite_plans') plans,to_regclass('public.test_organizations') organizations`;
      expect(row?.["plans"]).toBeNull(); expect(row?.["organizations"]).toBeNull();
    } finally { await db.end(); }
  });
});