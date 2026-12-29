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
      // Until applied as a migration, the prepared change is loaded from its draft.
      if (!(await db`select 1 from pg_tables where schemaname='public' and tablename='hotel_messages'`).length) for (const draft of ["0024_operations_permissions", "internal-messages"]) await db.unsafe(readFileSync(`docs/${draft}.draft.sql`, "utf8"));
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
        await sql`insert into public.hotel_members(hotel_id,user_id,role,full_name) values (${hotel},${HOUSEKEEPING},'housekeeping','Ana')`;
        await as(sql, HOUSEKEEPING);
        const [loaded] = await sql`select public.suite_load_operations(${hotel}::uuid) d`;
        const guests = (loaded?.["d"] as { guests: { doc: string; email: string }[] }).guests;
        expect(guests.every((g) => g.doc === "—" && g.email === "—")).toBe(true);
        expect((await sql`select count(*)::int n from public.hotel_guests where hotel_id=${hotel}`)[0]?.["n"]).toBe(0);
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "reservations", id: "R-launch-5", before: null, after: booking("R-launch-5", "g-launch-1", "102", 20, 22) }]))).toBe("42501");
        expect(await denied(sql, (s) => s`select public.suite_edit_room(${hotel}::uuid,'101',${s.json({ type: "Doble", rate: 1 })})`)).toBe("42501");

        // Housekeeping runs the whole cleaning cycle (timer and review fields included) but cannot rewrite the task or block a room.
        const t0 = { id: "T-launch-1", title: "Limpieza", room: "101", assignee: "", dept: "housekeeping", priority: "media", day: 3, deadline: "12:00", status: "pendiente", comments: "", kind: "limpieza" };
        const dirty = { number: "101", hk: "dirty", oos: false };
        // Housekeeping creates cleaning tasks (start without an assigned task, returned review) but no other department's.
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "tasks", id: "T-launch-x", before: null, after: { ...t0, id: "T-launch-x", dept: "recepcion" } }]))).toBe("42501");
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "tasks", id: "T-launch-x", before: null, after: { ...t0, id: "T-launch-x", dept: "mantenimiento" } }]))).toBe("42501");
        await apply(sql, hotel, [{ entity: "tasks", id: t0.id, before: null, after: t0 }]);
        // Reporting an incident saves it together with its maintenance task.
        const inc = { id: "I-launch-1", room: "101", category: "Fontanería", description: "Grifo", photo: false, blocking: false, status: "abierta", createdAt: "10:00", reporter: "Ana", assignee: "", taskId: "T-launch-m" };
        await apply(sql, hotel, [{ entity: "tasks", id: "T-launch-m", before: null, after: { ...t0, id: "T-launch-m", dept: "mantenimiento", kind: "mantenimiento", incidentId: inc.id } }, { entity: "incidents", id: inc.id, before: null, after: inc }]);
        await as(sql, HOUSEKEEPING);
        const t1 = { ...t0, status: "en_proceso", startedAt: "10:00", assignee: "Ana", startedIso: "2026-12-22T09:00:00.000Z", cleanedBy: "Ana" };
        await apply(sql, hotel, [{ entity: "tasks", id: t0.id, before: t0, after: t1 }, { entity: "room_operations", id: "101", before: dirty, after: { ...dirty, hk: "cleaning" } }]);
        const t2 = { ...t1, status: "completada", endedAt: "10:20", endedIso: "2026-12-22T09:20:00.000Z", durationSec: 1200 };
        await apply(sql, hotel, [{ entity: "tasks", id: t0.id, before: t1, after: t2 }, { entity: "room_operations", id: "101", before: { ...dirty, hk: "cleaning" }, after: { ...dirty, hk: "inspect" } }]);
        const t3 = { ...t2, approvedBy: "Revisora", approvedIso: "2026-12-22T09:25:00.000Z" };
        expect(await denied(sql, sp => apply(sp, hotel, [{ entity: "tasks", id: t0.id, before: t2, after: t3 }]))).toBe("42501");
        await as(sql, OWNER);
        await apply(sql, hotel, [{ entity: "tasks", id: t0.id, before: t2, after: t3 }, { entity: "room_operations", id: "101", before: { ...dirty, hk: "inspect" }, after: { ...dirty, hk: "clean" } }]);
        const saved = (await sql`select data from public.hotel_tasks where hotel_id=${hotel} and id=${t0.id}`)[0]?.["data"] as Record<string, unknown>;
        expect([saved["status"], saved["durationSec"], saved["approvedBy"]]).toEqual(["completada", 1200, "Revisora"]);
        expect((await sql`select data->>'hk' hk from public.hotel_room_operations where hotel_id=${hotel} and id='101'`)[0]?.["hk"]).toBe("clean");
        await as(sql, HOUSEKEEPING);
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "tasks", id: t0.id, before: t3, after: { ...t3, title: "Otra cosa", priority: "alta" } }]))).toBe("42501");
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "room_operations", id: "101", before: { ...dirty, hk: "clean" }, after: { ...dirty, hk: "clean", oos: true } }]))).toBe("42501");

        // An approved cycle is closed; a later cycle returned in review creates the follow-up cleaning task in the same save.
        expect(await denied(sql, (s) => apply(s, hotel, [{ entity: "tasks", id: t0.id, before: t3, after: { ...t3, returnedBy: "Ana", returnedIso: "2026-12-22T09:30:00.000Z" } }]))).toBe("23514");
        const u1 = { ...t1, id: "T-launch-3" }, u2 = { ...t2, id: "T-launch-3" }, back = { ...t0, id: "T-launch-2", title: "Limpieza devuelta", kind: "repaso" };
        const op2 = (hk: string) => ({ ...dirty, hk });
        await apply(sql, hotel, [{ entity: "tasks", id: u1.id, before: null, after: u1 }, { entity: "room_operations", id: "101", before: op2("clean"), after: op2("cleaning") }]);
        await apply(sql, hotel, [{ entity: "tasks", id: u1.id, before: u1, after: u2 }, { entity: "room_operations", id: "101", before: op2("cleaning"), after: op2("inspect") }]);
        await as(sql, OWNER);
        await apply(sql, hotel, [{ entity: "tasks", id: back.id, before: null, after: back }, { entity: "tasks", id: u1.id, before: u2, after: { ...u2, returnedBy: "Ana", returnedIso: "2026-12-22T09:30:00.000Z", returnReason: "Polvo" } }, { entity: "room_operations", id: "101", before: op2("inspect"), after: op2("dirty") }]);

        await as(sql, HOUSEKEEPING);
        // Messages between departments: stamped with the real author, seen only by the hotel and the addressed department.
        await sql`insert into public.hotel_messages(hotel_id,author_id,author_name,to_role,room,body) values (${hotel},${OWNER},'Falsa',null,'101','  Falta ropa de cama  ')`;
        const [mine] = await sql`select author_id, author_name, author_role, body from public.hotel_messages where hotel_id=${hotel}`;
        expect([mine?.["author_id"], mine?.["author_role"], mine?.["body"]]).toEqual([HOUSEKEEPING, "housekeeping", "Falta ropa de cama"]);
        expect(mine?.["author_name"]).not.toBe("Falsa");
        expect(await denied(sql, (s) => s`insert into public.hotel_messages(hotel_id,author_id,body) values (${hotel},${HOUSEKEEPING},'   ')`)).toBe("23514");
        expect(await denied(sql, (s) => s`insert into public.hotel_messages(hotel_id,author_id,room,body) values (${hotel},${HOUSEKEEPING},'999','x')`)).not.toBe("allowed");
        expect(await denied(sql, (s) => s`update public.hotel_messages set body='otro' where hotel_id=${hotel}`)).toBe("42501");
        await sql`insert into public.hotel_message_reads(hotel_id,user_id) values (${hotel},${HOUSEKEEPING})`;
        expect(await denied(sql, (s) => s`insert into public.hotel_message_reads(hotel_id,user_id) values (${hotel},${OWNER})`)).toBe("42501");
        await as(sql, OWNER);
        await sql`insert into public.hotel_messages(hotel_id,author_id,to_role,body) values (${hotel},${OWNER},'reception','Solo recepción')`;
        await sql`insert into public.hotel_messages(hotel_id,author_id,to_role,body) values (${hotel},${OWNER},'housekeeping','Para limpieza')`;
        expect((await sql`select count(*)::int n from public.hotel_messages where hotel_id=${hotel}`)[0]?.["n"]).toBe(3);
        await as(sql, HOUSEKEEPING);
        expect((await sql`select body from public.hotel_messages where hotel_id=${hotel} order by created_at, body`).map((r) => r["body"]).sort()).toEqual(["Falta ropa de cama", "Para limpieza"]);
        await as(sql, OUTSIDER);
        expect((await sql`select count(*)::int n from public.hotel_messages`)[0]?.["n"]).toBe(0);
        expect(await denied(sql, (s) => s`insert into public.hotel_messages(hotel_id,author_id,body) values (${hotel},${OUTSIDER},'hola')`)).toBe("42501");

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

  it("keeps two organizations with several hotels apart under tampered ids, escalation attempts and deactivated staff", async () => {
    if (!connection) throw new Error("Missing isolated launch test connection");
    const db = postgres(connection, { max: 1, onnotice: () => {} });
    const A = "00000000-0000-4000-a000-0000000000b1", B = "00000000-0000-4000-a000-0000000000b2";
    const STAFF = "00000000-0000-4000-a000-0000000000b3", DIRECTOR = "00000000-0000-4000-a000-0000000000b4";
    const STAFF_MAIL = "staff.a@example.invalid";
    const n = async (sql: Sql, q: Promise<readonly Record<string, unknown>[]>) => Number((await q)[0]?.["n"]);
    const world = (name: string, keys: string[]) => ({
      hotels: keys.map((k) => ({ id: k, name: `${name} ${k}`, city: "Jaca", floors: [{ number: 1, name: "Planta 1" }] })), buildings: [{ plot: "p1" }],
      data: Object.fromEntries(keys.map((k) => [k, { rooms: [{ number: "101", floor: 1, type: "Doble", rate: 100 }] }])),
    });
    try {
      await db.begin(async (sql) => {
        await admin(sql);
        await sql`insert into auth.users(id,email,raw_user_meta_data) values
          (${A},'a@example.invalid',${sql.json({ display_name: "Ana", company_name: "Org A" })}),
          (${B},'b@example.invalid',${sql.json({ display_name: "Beto", company_name: "Org B" })})`;
        // Both organizations use the SAME hotel key on purpose: keys never identify a hotel across companies.
        await as(sql, A);
        await sql`insert into public.company_worlds(owner_id,name,state) values (${A},'Org A',${sql.json(world("A", ["h1", "h2"]))})`;
        await as(sql, B);
        await sql`insert into public.company_worlds(owner_id,name,state) values (${B},'Org B',${sql.json(world("B", ["h1"]))})`;
        await admin(sql);
        const idOf = async (owner: string, key: string) => (await sql`select id from public.hotels where org_owner=${owner} and key=${key}`)[0]?.["id"] as string;
        const a1 = await idOf(A, "h1"), a2 = await idOf(A, "h2"), b1 = await idOf(B, "h1");
        expect(new Set([a1, a2, b1]).size).toBe(3);

        // Each owner sees only their own hotels, rooms and world.
        await as(sql, A);
        expect(await n(sql, sql`select count(*)::int n from public.hotels`)).toBe(2);
        expect(await n(sql, sql`select count(*)::int n from public.company_worlds`)).toBe(1);
        await as(sql, B);
        expect(await n(sql, sql`select count(*)::int n from public.hotels`)).toBe(1);
        expect(await n(sql, sql`select count(*)::int n from public.hotel_rooms`)).toBe(1);

        // Staff invited to ONE hotel of organization A; a director in the same hotel.
        await as(sql, A);
        const [inv] = await sql`insert into public.hotel_invites(hotel_id,email,role,full_name,position) values (${a1},${STAFF_MAIL},'reception','Staff A','Recepción') returning token`;
        const token = inv?.["token"] as string;
        await admin(sql);
        await sql`insert into public.hotel_members(hotel_id,user_id,role) values (${a1},${DIRECTOR},'director')`;

        // The other organization cannot read, use or forge anything of A.
        await as(sql, B, "b@example.invalid");
        for (const t of ["hotels", "hotel_rooms", "hotel_floors", "hotel_members", "hotel_invites", "audit_log", "hotel_reservations", "hotel_guests", "hotel_tasks", "suite_api_integrations"]) {
          const col = t === "hotels" ? "id" : "hotel_id";
          expect(await n(sql, sql`select count(*)::int n from public.${sql(t)} where ${sql(col)} in (${a1}, ${a2})`), t).toBe(0);
        }
        expect(await denied(sql, (s) => s`select public.suite_accept_invite(${token}::uuid)`)).not.toBe("allowed");
        expect(await denied(sql, (s) => s`insert into public.hotel_invites(hotel_id,email,role,full_name,position) values (${a1},'b@example.invalid','director','Intruso','x')`)).toBe("42501");
        expect(await denied(sql, (s) => s`insert into public.hotel_members(hotel_id,user_id,role) values (${a1},${B},'director')`)).toBe("42501");
        expect(await denied(sql, (s) => s`insert into public.hotels(org_owner,key,name) values (${A},'forged','Falso')`)).toBe("42501");
        expect(await denied(sql, (s) => s`select public.suite_edit_room(${a1}::uuid,'101',${s.json({ type: "Doble", rate: 1 })})`)).toBe("42501");
        expect(await denied(sql, (s) => s`select public.suite_load_operations(${a2}::uuid)`)).toBe("42501");
        expect(await denied(sql, (s) => apply(s, a1, [{ entity: "reservations", id: "R-x", before: null, after: booking("R-x", "g-x", "101", 1, 2) }]))).toBe("42501");
        await sql`update public.hotels set name='Tomado' where id=${a1}`; // filtered by policy: touches no row
        await sql`update public.hotel_rooms set rate=1 where hotel_id=${a1}`;
        await sql`update public.company_worlds set name='Tomado' where owner_id=${A}`;
        // Saving B's own world with A's key changes only B's hotel.
        await sql`update public.company_worlds set state=${sql.json(world("B2", ["h1"]))} where owner_id=${B}`;
        await admin(sql);
        expect((await sql`select name from public.hotels where id=${a1}`)[0]?.["name"]).toBe("A h1");
        expect((await sql`select name from public.hotels where id=${b1}`)[0]?.["name"]).toBe("B2 h1");
        expect(Number((await sql`select rate from public.hotel_rooms where hotel_id=${a1}`)[0]?.["rate"])).toBe(100);
        expect((await sql`select name from public.company_worlds where owner_id=${A}`)[0]?.["name"]).toBe("Org A");

        // Ownership can never move, not even by the owner or a director.
        await as(sql, A);
        expect(await denied(sql, (s) => s`update public.hotels set org_owner=${B} where id=${a1}`)).toBe("42501");
        await as(sql, DIRECTOR);
        expect(await denied(sql, (s) => s`update public.hotels set org_owner=${DIRECTOR} where id=${a1}`)).toBe("42501");
        // A director edits the hotel but does not manage people or invitations.
        expect(await denied(sql, (s) => s`insert into public.hotel_invites(hotel_id,email,role,full_name,position) values (${a1},'x@example.invalid','reception','X','x')`)).toBe("42501");
        expect(await denied(sql, (s) => s`insert into public.hotel_members(hotel_id,user_id,role) values (${a2},${DIRECTOR},'director')`)).toBe("42501");
        expect(await n(sql, sql`select count(*)::int n from public.hotels`)).toBe(1); // only the assigned hotel

        // Staff: only the assigned hotel, no self-promotion, no access to the sibling hotel.
        await as(sql, STAFF, STAFF_MAIL);
        await sql`select public.suite_accept_invite(${token}::uuid)`;
        expect((await sql`select id from public.hotels`).map((r) => r["id"])).toEqual([a1]);
        expect(await denied(sql, (s) => s`select public.suite_load_operations(${a2}::uuid)`)).toBe("42501");
        await sql`update public.hotel_members set role='director', modules=null where user_id=${STAFF}`; // filtered: no row
        expect(await denied(sql, (s) => s`insert into public.hotel_members(hotel_id,user_id,role) values (${a2},${STAFF},'reception')`)).toBe("42501");
        expect(await denied(sql, (s) => s`insert into public.hotel_members(hotel_id,user_id,role) values (${a1},${STAFF},'owner') on conflict (hotel_id,user_id) do update set role='owner'`)).toBe("42501");
        expect(await denied(sql, (s) => s`insert into public.user_roles(user_id,role) values (${STAFF},'owner')`)).toBe("42501");
        expect(await denied(sql, (s) => s`select public.suite_edit_room(${a1}::uuid,'101',${s.json({ type: "Doble", rate: 1 })})`)).toBe("42501");
        expect(await n(sql, sql`select count(*)::int n from public.hotel_invites`)).toBe(0);
        expect(await n(sql, sql`select count(*)::int n from public.audit_log`)).toBe(0);
        expect(await n(sql, sql`select count(*)::int n from public.hotel_members where user_id <> ${STAFF}`)).toBe(0);
        await admin(sql);
        expect((await sql`select role from public.hotel_members where user_id=${STAFF}`)[0]?.["role"]).toBe("reception");

        // Plans and subscriptions are not writable by any organization.
        await as(sql, A);
        expect(await denied(sql, (s) => s`insert into public.suite_subscriptions(organization_id,plan_key,status) values (${A},'enterprise','active')`)).toBe("42501");
        await denied(sql, (s) => s`update public.suite_plans set max_hotels=999`); // refused or filtered: either way nothing changes
        await admin(sql);
        expect(await n(sql, sql`select count(*)::int n from public.suite_plans where max_hotels=999`)).toBe(0);
        expect(await n(sql, sql`select count(*)::int n from public.suite_subscriptions`)).toBe(0);
        await as(sql, A);

        // Deactivation cuts every read and write at once; history stays.
        await sql`update public.hotel_members set active=false where hotel_id=${a1} and user_id=${STAFF}`;
        await as(sql, STAFF, STAFF_MAIL);
        expect(await n(sql, sql`select count(*)::int n from public.hotels`)).toBe(0);
        expect(await n(sql, sql`select count(*)::int n from public.hotel_rooms`)).toBe(0);
        expect(await denied(sql, (s) => s`select public.suite_load_operations(${a1}::uuid)`)).toBe("42501");
        expect(await denied(sql, (s) => s`select public.suite_accept_invite(${token}::uuid)`)).not.toBe("allowed");

        await admin(sql);
        throw new Error("ROLLBACK_FIXTURE");
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "ROLLBACK_FIXTURE") throw error;
    } finally { await db.end(); }
  }, 60000);
});
