import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";

// Launch-readiness flow run as each role through the REAL migrations (0000 onwards) and their policies:
// signup → company → hotel → rooms → rate → invitation → reservation → changes → check-in/out → isolation.
// Disposable LOCAL PostgreSQL only. Never a Cloud URL, never a real hotel.
const connection = process.env["LAUNCH_TEST_DATABASE_URL"];
if (connection) {
  const url = new URL(connection);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.pathname !== "/suite_launch_test") throw new Error("Launch tests require the disposable LOCAL suite_launch_test database");
}
const suite = connection ? describe : describe.skip;
// Minimal stand-in for the platform's own objects; everything in `public` comes from the migrations.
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
const OWNER = "00000000-0000-4000-a000-0000000000a1";
const RECEPTION = "00000000-0000-4000-a000-0000000000a2";
const HOUSEKEEPING = "00000000-0000-4000-a000-0000000000a3";
const OUTSIDER = "00000000-0000-4000-a000-0000000000a4";
const MAIL = "recepcion.launch@example.invalid";

async function as(sql: Sql, uid: string, email = "") {
  await sql`reset role`;
  await sql`select set_config('request.jwt.claim.sub', ${uid}, true), set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, email, role: "authenticated" })}, true)`;
  await sql`set local role authenticated`;
}
async function admin(sql: Sql) {
  await sql`reset role`;
  await sql`select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true)`;
}
/** Runs a step expected to fail inside a savepoint and returns its error code. */
async function denied(sql: Sql, step: (s: Sql) => Promise<unknown>): Promise<string> {
  try { await sql.savepoint(async (s) => { await step(s as unknown as Sql); }); }
  catch (error) { return String((error as { code?: string }).code ?? "error"); }
  return "allowed";
}
const guest = (id: string, name: string) => ({ id, name, doc: "DNI 1", phone: "+34 600", email: "g@example.invalid", lang: "Español", country: "ES", messaging: false, companions: [], notes: "" });
const booking = (id: string, guestId: string, room: string, inDay: number, outDay: number, extra: object = {}) => ({ id, guestId, room, inDay, outDay, pax: 2, amount: 200, status: "confirmed", stay: "none", channel: "Directa", eta: "—", notes: "", history: [], ...extra });
const apply = (sql: Sql, hotel: string, changes: object[]) => sql`select public.suite_apply_operations(${hotel}::uuid, ${sql.json(changes as never)})`;
const stored = async (sql: Sql, hotel: string, id: string) => (await sql`select data from public.hotel_reservations where hotel_id=${hotel} and id=${id}`)[0]?.["data"] as Record<string, unknown> | undefined;

suite("Launch flow through the real migrations and policies (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    if (!connection) return;
    const db = postgres(connection, { max: 1, onnotice: () => {} });
    try {
      await db.unsafe(platform);
      for (const file of readdirSync("drizzle/migrations").filter((f) => f.endsWith(".sql")).sort()) {
        await db.unsafe(readFileSync(`drizzle/migrations/${file}`, "utf8").replaceAll("--> statement-breakpoint", ""));
      }
    } finally { await db.end(); }
  }, 60000);

  it("covers signup, hotel setup, rates, invitation, reservation lifecycle, roles and company isolation", async () => {
    if (!connection) throw new Error("Missing isolated launch test connection");
    const db = postgres(connection, { max: 1, onnotice: () => {} });
    try {
      await db.begin(async (sql) => {
        // Company signup creates the profile and the owner role.
        await admin(sql);
        await sql`insert into auth.users(id,email,raw_user_meta_data) values (${OWNER},'owner.launch@example.invalid',${sql.json({ display_name: "Olga Dueña", company_name: "Hoteles Prueba SL" })}), (${OUTSIDER},'otro@example.invalid','{}')`;
        await as(sql, OWNER);
        expect((await sql`select company_name from public.profiles where id=${OWNER}`)[0]?.["company_name"]).toBe("Hoteles Prueba SL");
        expect((await sql`select count(*)::int n from public.profiles`)[0]?.["n"]).toBe(1);

        // Hotel creation: saving the company world builds hotel, floors, rooms and owner membership.
        const world = { hotels: [{ id: "h1", name: "Hotel Prueba", city: "Jaca", floors: [{ number: 1, name: "Planta 1" }] }], buildings: [{ plot: "p1" }], data: { h1: { rooms: [{ number: "101", floor: 1, type: "Doble", rate: 100 }, { number: "102", floor: 1, type: "Doble", rate: 100 }] } } };
        await sql`insert into public.company_worlds(owner_id,name,state) values (${OWNER},'Hoteles Prueba SL',${sql.json(world)})`;
        const hotel = (await sql`select id from public.hotels where key='h1'`)[0]?.["id"] as string;
        expect(hotel).toBeTruthy();
        expect((await sql`select count(*)::int n from public.hotel_rooms where hotel_id=${hotel}`)[0]?.["n"]).toBe(2);
        expect(await denied(sql, (s) => s`insert into public.company_worlds(owner_id,name,state) values (${OUTSIDER},'Ajena','{}')`)).toBe("42501");

        // Rooms and rates as owner.
        await as(sql, OWNER);
        const [edited] = await sql`select public.suite_edit_room(${hotel}::uuid,'101',${sql.json({ type: "Doble", rate: 120 })}) r`;
        expect(Number((edited?.["r"] as { rate: number }).rate)).toBe(120);
        expect((await sql`select count(*)::int n from public.hotel_room_operations where hotel_id=${hotel}`)[0]?.["n"]).toBe(2);

        // Invitation: single use, matching email only.
        const [inv] = await sql`insert into public.hotel_invites(hotel_id,email,role,full_name,position) values (${hotel},${MAIL},'reception','Recepción Prueba','Recepcionista') returning token`;
        const token = inv?.["token"] as string;
        await as(sql, OUTSIDER, "otro@example.invalid");
        expect(await denied(sql, (s) => s`select public.suite_accept_invite(${token}::uuid)`)).not.toBe("allowed");
        await as(sql, RECEPTION, MAIL);
        await sql`select public.suite_accept_invite(${token}::uuid)`;
        expect(await denied(sql, (s) => s`select public.suite_accept_invite(${token}::uuid)`)).not.toBe("allowed");

        // Reception creates guest + reservation atomically.
        const r1 = booking("R-launch-1", "g-launch-1", "101", 5, 7);
        await apply(sql, hotel, [{ entity: "guests", id: "g-launch-1", before: null, after: guest("g-launch-1", "Ana Prueba") }, { entity: "reservations", id: r1.id, before: null, after: r1 }]);
        expect((await stored(sql, hotel, r1.id))?.["outDay"]).toBe(7);

        // Overbooking is rejected and leaves nothing half-saved.
        const clash = booking("R-launch-2", "g-launch-2", "101", 6, 8);
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "guests", id: "g-launch-2", before: null, after: guest("g-launch-2", "Luis Choque") }, { entity: "reservations", id: clash.id, before: null, after: clash }]))).toBe("23P01");
        expect((await sql`select count(*)::int n from public.hotel_guests where hotel_id=${hotel}`)[0]?.["n"]).toBe(1);

        // Modification; a stale copy is refused.
        const r1b = { ...r1, outDay: 8, amount: 300 };
        await apply(sql, hotel, [{ entity: "reservations", id: r1.id, before: r1, after: r1b }]);
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "reservations", id: r1.id, before: r1, after: { ...r1, pax: 3 } }]))).toBe("40001");

        // Check-in, then check-out leaves the room dirty.
        const r1in = { ...r1b, stay: "inhouse" };
        await apply(sql, hotel, [{ entity: "reservations", id: r1.id, before: r1b, after: r1in }]);
        const op = { number: "101", hk: "clean", oos: false };
        await apply(sql, hotel, [{ entity: "reservations", id: r1.id, before: r1in, after: { ...r1in, stay: "finished" } }, { entity: "room_operations", id: "101", before: op, after: { ...op, hk: "dirty" } }]);
        expect((await stored(sql, hotel, r1.id))?.["stay"]).toBe("finished");

        // Cancellation frees the dates.
        const r3 = booking("R-launch-3", "g-launch-1", "102", 5, 7);
        await apply(sql, hotel, [{ entity: "reservations", id: r3.id, before: null, after: r3 }]);
        await apply(sql, hotel, [{ entity: "reservations", id: r3.id, before: r3, after: { ...r3, status: "cancelled" } }]);
        await apply(sql, hotel, [{ entity: "reservations", id: "R-launch-4", before: null, after: booking("R-launch-4", "g-launch-1", "102", 5, 7) }]);

        // Housekeeping: no guest personal data, no reservations, no room configuration.
        await admin(sql);
        await sql`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${HOUSEKEEPING},'housekeeping')`;
        await as(sql, HOUSEKEEPING);
        const [loaded] = await sql`select public.suite_load_operations(${hotel}::uuid) d`;
        const guests = (loaded?.["d"] as { guests: { doc: string; email: string }[] }).guests;
        expect(guests.every((g) => g.doc === "—" && g.email === "—")).toBe(true);
        expect((await sql`select count(*)::int n from public.hotel_guests where hotel_id=${hotel}`)[0]?.["n"]).toBe(0);
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "reservations", id: "R-launch-5", before: null, after: booking("R-launch-5", "g-launch-1", "102", 20, 22) }]))).toBe("42501");
        expect(await denied(sql, (s) => s`select public.suite_edit_room(${hotel}::uuid,'101',${s.json({ type: "Doble", rate: 1 })})`)).toBe("42501");

        // Another company sees and changes nothing.
        await as(sql, OUTSIDER);
        expect((await sql`select count(*)::int n from public.hotels where id=${hotel}`)[0]?.["n"]).toBe(0);
        expect((await sql`select count(*)::int n from public.hotel_reservations where hotel_id=${hotel}`)[0]?.["n"]).toBe(0);
        expect((await sql`select count(*)::int n from public.hotel_rooms where hotel_id=${hotel}`)[0]?.["n"]).toBe(0);
        expect(await denied(sql, (s) => s`select public.suite_load_operations(${hotel}::uuid)`)).toBe("42501");
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "reservations", id: "R-launch-6", before: null, after: booking("R-launch-6", "g-launch-1", "102", 30, 32) }]))).toBe("42501");
        expect((await sql`select count(*)::int n from public.hotels`)[0]?.["n"]).toBe(0);

        // A deactivated employee loses access at once.
        await as(sql, OWNER);
        await sql`update public.hotel_members set active=false where hotel_id=${hotel} and user_id=${RECEPTION}`;
        await as(sql, RECEPTION, MAIL);
        expect(await denied(sql, (s) => s`select public.suite_load_operations(${hotel}::uuid)`)).toBe("42501");

        await admin(sql);
        throw new Error("ROLLBACK_FIXTURE");
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "ROLLBACK_FIXTURE") throw error;
    } finally { await db.end(); }
  }, 60000);
});
