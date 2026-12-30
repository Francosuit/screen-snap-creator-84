import { quoteTariff, tariffPlanSchema } from '../tariffs';
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Json } from "@/integrations/supabase/types";
import type { AuthorizedHotel } from "./connection.server";
import {
  newSuiteCredentials,
  openSigningSecret,
  sha256Hex,
  signSuiteBody,
  verifySuiteSignature,
  equalHex,
  canonicalSuiteRequest,
} from "./suite-api-crypto.server";
import { suiteApiRequestBody, suiteApiDateQuery, suiteApiReadPage, suiteCatalogQuery, suiteCatalogResource } from "./suite-api-contracts";
import type {
  CreateSuiteApiInput,
  ConfigureSuiteApiInput,
  SuiteApiCredentials,
  SuiteApiEventDto,
  SuiteApiIntegrationDto,
  SuiteApiOverview,
  SuiteApiTestResult,
} from "./suite-api-contracts";
import type { InboundBinding } from "./inbound";
import { receiveRevision, supabaseInboundStore } from "./inbound.server";
import { distributionSnapshot, reservationSnapshot, partitionInvalidCalendars } from "./pms";
import type { ExternalReservation } from "./inbound";

// The additive schema is applied separately; these DTOs keep this module compilable before regeneration.
export type SuiteAdmin = SupabaseClient;
interface IntegrationRow {
  id: string; hotel_id: string; organization_id: string; name: string; status: string;
  property_id: string; key_prefix: string; key_hash: string; api_key_ciphertext: string; permissions: string[];
  signing_secret_ciphertext: string; request_limit_per_minute: number; credential_version: number;
  created_at: string; rotated_at: string | null; revoked_at: string | null; last_used_at: string | null;
}
interface MappingRow { integration_id: string; hotel_id: string; external_code: string; room_number: string }
const json = (v: unknown): Json => JSON.parse(JSON.stringify(v));
const keyPattern = /^sk_suite_[a-f0-9]{64}$/;
const integrationIdPattern = z.string().uuid();

function dto(row: IntegrationRow, mappings: MappingRow[]): SuiteApiIntegrationDto {
  return {
    id: row.id,
    hotelId: row.hotel_id,
    organizationId: row.organization_id,
    name: row.name,
    status: row.status as SuiteApiIntegrationDto["status"],
    propertyId: row.property_id,
    keyPrefix: row.key_prefix,
    permissions: row.permissions as SuiteApiIntegrationDto["permissions"],
    roomMappings: mappings.map((m) => ({
      externalCode: m.external_code,
      roomNumber: m.room_number,
    })),
    endpoint: `/api/public/suite/${row.id}/reservations`,
    createdAt: row.created_at,
    rotatedAt: row.rotated_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
    requestLimitPerMinute: row.request_limit_per_minute,
    credentialVersion: row.credential_version,
  };
}
async function mappings(admin: SuiteAdmin, integrationIds: string[]): Promise<MappingRow[]> {
  if (!integrationIds.length) return [];
  const { data, error } = await admin
    .from("suite_api_mappings")
    .select("*")
    .in("integration_id", integrationIds)
    .order("external_code");
  if (error) throw new Error("No se pudieron leer las correspondencias API.");
  return data;
}
async function integration(
  admin: SuiteAdmin,
  hotelId: string,
  integrationId: string,
): Promise<IntegrationRow | null> {
  const { data, error } = await admin
    .from("suite_api_integrations")
    .select("*")
    .eq("id", integrationId)
    .eq("hotel_id", hotelId)
    .maybeSingle();
  if (error) throw new Error("No se pudo leer la integración API.");
  return data;
}
async function view(admin: SuiteAdmin, row: IntegrationRow): Promise<SuiteApiIntegrationDto> {
  return dto(row, await mappings(admin, [row.id]));
}

export async function suiteApiOverview(
  admin: SuiteAdmin,
  hotelId: string,
): Promise<SuiteApiOverview> {
  const [integrations, events] = await Promise.all([
    admin
      .from("suite_api_integrations")
      .select("*")
      .eq("hotel_id", hotelId)
      .order("created_at", { ascending: false })
      .limit(100),
    admin
      .from("suite_api_events")
      .select("*")
      .eq("hotel_id", hotelId)
      .order("received_at", { ascending: false })
      .limit(100),
  ]);
  if (integrations.error || events.error) throw new Error("No se pudo leer el centro API.");
  const maps = await mappings(
    admin,
    integrations.data.map((i) => i.id),
  );
  const eventDtos: SuiteApiEventDto[] = events.data.map((e) => ({
    id: e.id,
    integrationId: e.integration_id,
    eventId: e.event_id,
    eventType: e.event_type,
    direction: e.direction as SuiteApiEventDto["direction"],
    status: e.status,
    httpStatus: e.http_status,
    errorCode: e.error_code,
    reservationId: e.reservation_id,
    attempts: e.attempts,
    receivedAt: e.received_at,
    processedAt: e.processed_at,
  }));
  const active = integrations.data.filter((i) => i.status === "active").length;
  return {
    integrations: integrations.data.map((i) =>
      dto(
        i,
        maps.filter((m) => m.integration_id === i.id),
      ),
    ),
    events: eventDtos,
    summary: {
      active,
      revoked: integrations.data.length - active,
      errors: eventDtos.filter((e) => e.status === "rejected" || e.status === "pending").length,
      received: eventDtos.filter((e) => e.direction === "inbound").length,
      sent: eventDtos.filter((e) => e.direction === "outbound").length,
      lastActivity: eventDtos[0]?.receivedAt ?? null,
    },
  };
}

export async function createSuiteApi(
  admin: SuiteAdmin,
  hotel: AuthorizedHotel,
  input: CreateSuiteApiInput,
  userId: string,
  root: string,
): Promise<SuiteApiCredentials> {
  const credentials = await newSuiteCredentials(root);
  const id = crypto.randomUUID();
  const { error } = await admin.rpc("suite_create_api_integration", {
    _id: id,
    _hotel: hotel.id,
    _name: input.name,
    _permissions: input.permissions,
    _key_prefix: credentials.keyPrefix,
    _key_hash: credentials.keyHash,
    _api_key_ciphertext: credentials.encryptedApiKey,
    _secret: credentials.encryptedSecret,
    _created_by: userId,
    _mappings: json(input.roomMappings),
  });
  if (error) throw new Error("No se pudo crear la integración. Revisa las habitaciones mapeadas.");
  const row = await integration(admin, hotel.id, id);
  if (!row) throw new Error("La integración no quedó disponible después de crearla.");
  return {
    integration: await view(admin, row),
    apiKey: credentials.apiKey,
    signingSecret: credentials.signingSecret,
  };
}
export async function configureSuiteApi(
  admin: SuiteAdmin,
  hotel: AuthorizedHotel,
  input: ConfigureSuiteApiInput,
): Promise<SuiteApiIntegrationDto> {
  const { error } = await admin.rpc("suite_configure_api_integration", {
    _integration: input.integrationId,
    _hotel: hotel.id,
    _name: input.name,
    _permissions: input.permissions,
    _mappings: json(input.roomMappings),
  });
  if (error)
    throw new Error("No se pudo configurar la integración. Revisa las habitaciones mapeadas.");
  const row = await integration(admin, hotel.id, input.integrationId);
  if (!row) throw new Error("Integración no encontrada.");
  return view(admin, row);
}
export async function rotateSuiteApi(
  admin: SuiteAdmin,
  hotel: AuthorizedHotel,
  integrationId: string,
  root: string,
): Promise<SuiteApiCredentials> {
  const credentials = await newSuiteCredentials(root);
  const { error } = await admin.rpc("suite_rotate_api_integration", {
    _integration: integrationId,
    _hotel: hotel.id,
    _prefix: credentials.keyPrefix,
    _hash: credentials.keyHash,
    _api_key_ciphertext: credentials.encryptedApiKey,
    _secret: credentials.encryptedSecret,
  });
  if (error) throw new Error("No se pudo rotar la credencial.");
  const row = await integration(admin, hotel.id, integrationId);
  if (!row) throw new Error("Integración no encontrada.");
  return {
    integration: await view(admin, row),
    apiKey: credentials.apiKey,
    signingSecret: credentials.signingSecret,
  };
}
export async function revokeSuiteApi(
  admin: SuiteAdmin,
  hotel: AuthorizedHotel,
  integrationId: string,
): Promise<void> {
  const { error } = await admin.rpc("suite_revoke_api_integration", {
    _integration: integrationId,
    _hotel: hotel.id,
  });
  if (error) throw new Error("No se pudo revocar la credencial.");
}

interface AuthenticatedSuiteRequest {
  row: IntegrationRow;
  apiKey: string;
}
async function authenticateSuiteRequest(
  admin: SuiteAdmin,
  integrationId: string,
  raw: string,
  headers: Headers,
  root: string,
  now: Date,
): Promise<AuthenticatedSuiteRequest | { response: Response }> {
  if (new TextEncoder().encode(raw).byteLength > 262144)
    return { response: Response.json({ error: "payload_too_large" }, { status: 413 }) };
  if (!integrationIdPattern.safeParse(integrationId).success)
    return { response: Response.json({ error: "invalid_integration" }, { status: 404 }) };
  const apiKey = headers.get("Authorization")?.replace(/^Bearer\s+/, "") ?? "";
  if (!keyPattern.test(apiKey))
    return { response: Response.json({ error: "invalid_credentials" }, { status: 401 }) };
  const { data: row, error } = await admin
    .from("suite_api_integrations")
    .select("*")
    .eq("id", integrationId)
    .eq("key_prefix", apiKey.slice(0, 25))
    .maybeSingle();
  if (error) return { response: Response.json({ error: "temporary_failure" }, { status: 503 }) };
  if (!row || row.status !== "active" || !equalHex(row.key_hash, await sha256Hex(apiKey)))
    return { response: Response.json({ error: "invalid_credentials" }, { status: 401 }) };
  let secret: string;
  try {
    secret = await openSigningSecret(row.signing_secret_ciphertext, root);
  } catch {
    return { response: Response.json({ error: "credential_configuration" }, { status: 503 }) };
  }
  if (!(await verifySuiteSignature(raw, headers, secret, now)))
    return { response: Response.json({ error: "invalid_signature" }, { status: 401 }) };
  const { data: allowed, error: limitError } = await admin.rpc("suite_api_consume_rate_limit", {
    _integration: row.id,
    _limit: row.request_limit_per_minute,
  });
  if (limitError)
    return { response: Response.json({ error: "temporary_failure" }, { status: 503 }) };
  if (!allowed)
    return {
      response: Response.json(
        { error: "rate_limited" },
        { status: 429, headers: { "Retry-After": "60" } },
      ),
    };
  await admin
    .from("suite_api_integrations")
    .update({ last_used_at: now.toISOString() })
    .eq("id", row.id);
  return { row, apiKey };
}
function responseFor(outcome: Record<string, unknown>, status: number): Response {
  return Response.json(outcome, { status, headers: { "Cache-Control": "no-store" } });
}
async function finishEvent(
  admin: SuiteAdmin,
  integrationId: string,
  eventId: string,
  status: string,
  httpStatus: number,
  outcome: Record<string, unknown>,
  errorCode: string | null = null,
): Promise<void> {
  const reservationId =
    typeof outcome["reservationId"] === "string" ? outcome["reservationId"] : null;
  const { error } = await admin.rpc("suite_api_finish_event", {
    _integration: integrationId,
    _event_id: eventId,
    _status: status,
    _http_status: httpStatus,
    _error_code: errorCode,
    _reservation_id: reservationId,
    _response: json(outcome),
  });
  if (error) throw new Error("No se pudo cerrar el registro API.");
}

/** Public inbound command. Authentication, hotel scope, mapping, idempotency and PMS write happen here. */
export async function handleSuiteApiRequest(
  admin: SuiteAdmin,
  integrationId: string,
  raw: string,
  headers: Headers,
  root: string,
  now = new Date(),
): Promise<Response> {
  const auth = await authenticateSuiteRequest(admin, integrationId, raw, headers, root, now);
  if ("response" in auth) return auth.response;
  const { row } = auth;
  let parsed: ReturnType<typeof suiteApiRequestBody.safeParse>;
  try {
    parsed = suiteApiRequestBody.safeParse(JSON.parse(raw));
  } catch {
    return responseFor({ error: "invalid_json" }, 400);
  }
  if (!parsed.success) return responseFor({ error: "invalid_body" }, 400);
  const body = parsed.data;
  const idempotency = headers.get("Idempotency-Key");
  if (idempotency && idempotency !== body.event_id)
    return responseFor({ error: "idempotency_mismatch" }, 400);
  if (body.event_type !== "webhook.test" && !body.event_type.startsWith("booking."))
    return responseFor({ error: "unsupported_event" }, 400);
  if (body.event_type !== "webhook.test" && !row.permissions.includes("reservations:write"))
    return responseFor({ error: "permission_denied" }, 403);
  const digest = await sha256Hex(raw);
  const { data: claim, error: claimError } = await admin.rpc("suite_api_claim_event", {
    _integration: row.id,
    _event_id: body.event_id,
    _event_type: body.event_type,
    _payload_hash: digest,
  });
  if (claimError) return responseFor({ error: "temporary_failure" }, 503);
  const claimKind = (claim as { kind?: unknown } | null)?.kind;
  if (claimKind === "conflict") return responseFor({ error: "idempotency_conflict" }, 409);
  if (claimKind === "busy") return responseFor({ error: "event_in_progress" }, 409);
  if (claimKind === "replay") {
    const prior = claim as { response?: unknown; httpStatus?: unknown };
    return responseFor(
      typeof prior.response === "object" && prior.response !== null
        ? (prior.response as Record<string, unknown>)
        : { ok: true },
      typeof prior.httpStatus === "number" ? prior.httpStatus : 200,
    );
  }
  if (body.event_type === "webhook.test") {
    const result = {
      ok: true,
      integrationId: row.id,
      hotelId: row.hotel_id,
      mode: "credential_check",
    };
    await finishEvent(admin, row.id, body.event_id, "applied", 200, result);
    return responseFor(result, 200);
  }
  if (body.booking_revision === undefined) {
    const result = { error: "missing_revision" };
    await finishEvent(admin, row.id, body.event_id, "rejected", 400, result, "missing_revision");
    return responseFor(result, 400);
  }
  const maps = await mappings(admin, [row.id]);
  const binding: InboundBinding = {
    hotelId: row.hotel_id,
    organizationId: row.organization_id,
    propertyId: row.property_id,
    provider: "suite",
    integrationId: row.id,
    environment: "production",
    roomTypes: {},
    roomMappings: Object.fromEntries(maps.map((m) => [m.external_code, m.room_number])),
  };
  try {
    const outcome = await receiveRevision(
      supabaseInboundStore(admin, row.id),
      binding,
      body.booking_revision,
      now,
    );
    const status = outcome.status === "rejected" ? 422 : 200;
    const result = { ...outcome, integrationId: row.id, hotelId: row.hotel_id };
    const eventStatus =
      outcome.status === "rejected" && outcome.reason === "room_type_unmapped"
        ? "pending"
        : outcome.status;
    await finishEvent(
      admin,
      row.id,
      body.event_id,
      eventStatus,
      status,
      result,
      outcome.status === "rejected" ? outcome.reason : null,
    );
    return responseFor(result, status);
  } catch {
    // Leave a processing event recoverable by the durable claim after the timeout.
    return responseFor({ error: "temporary_failure" }, 503);
  }
}

/** Authenticated read-only API: no guest identity or private notes leave the PMS projection. */
export async function handleSuiteApiRead(
  admin: SuiteAdmin,
  integrationId: string,
  kind: "reservations" | "availability",
  headers: Headers,
  root: string,
  date?: string,
  now = new Date(),
  pageInput: unknown = {},
): Promise<Response> {
  const auth = await authenticateSuiteRequest(admin, integrationId, "", headers, root, now);
  if ("response" in auth) return auth.response;
  const permission = kind === "reservations" ? "reservations:read" : "availability:read";
  if (!auth.row.permissions.includes(permission))
    return responseFor({ error: "permission_denied" }, 403);
  if (kind === "availability" && (!date || !suiteApiDateQuery.safeParse(date).success))
    return responseFor({ error: "invalid_date" }, 400);
  const store = supabaseInboundStore(admin);
  // Service-backed reads must also refuse archived hotels, not only revoked credentials.
  const hotel = await store.hotel(auth.row.hotel_id);
  if (!hotel || hotel.organizationId !== auth.row.organization_id)
    return responseFor({ error: "hotel_unavailable" }, 403);
  const payloadHash = await sha256Hex(`${kind}:${date ?? ""}`);
  const recordRead = async () => {
    const { error } = await admin.from("suite_api_events").insert({
      integration_id: auth.row.id,
      hotel_id: auth.row.hotel_id,
      event_id: `read-${crypto.randomUUID()}`,
      event_type: `${kind}.read`,
      direction: "outbound",
      status: "applied",
      payload_hash: payloadHash,
      http_status: 200,
      processed_at: now.toISOString(),
    });
    if (error) throw new Error("No se pudo registrar la consulta API.");
  };
  if (kind === "reservations") {
    const parsedPage = suiteApiReadPage.safeParse(pageInput);
    if (!parsedPage.success) return responseFor({ error: "invalid_pagination" }, 400);
    const { cursor, limit } = parsedPage.data;
    // Keep at most one page plus a lookahead row; a lower Data API cap must not skip rows.
    const records: { id: string; data: ExternalReservation }[] = [];
    let after = cursor;
    while (records.length < limit + 1) {
      let query = admin.from("hotel_reservations").select("id,data")
        .eq("hotel_id", auth.row.hotel_id).order("id", { ascending: true })
        .limit(limit + 1 - records.length);
      if (after) query = query.gt("id", after);
      const { data, error } = await query;
      if (error) throw new Error("No se pudo leer la página de reservas API.");
      if (!data.length) break;
      for (const row of data) records.push({ id: row.id, data: row.data as ExternalReservation });
      after = data[data.length - 1]?.id;
    }
    const hasMore = records.length > limit;
    const consumed = records.slice(0, limit);
    const calendars = partitionInvalidCalendars(consumed.map(r => r.data));
    if (calendars.blocking.length)
      return responseFor({ error: "invalid_pms_calendar", reservationIds: calendars.blocking }, 422);
    const rows = calendars.valid.map((r) => {
      const external = (r as ExternalReservation).external;
      return {
        ...reservationSnapshot(r),
        externalId: external?.bookingCode ?? null,
        provider: external?.provider ?? null,
      };
    });
    await recordRead();
    return responseFor({
      hotelId: auth.row.hotel_id, reservations: rows, excludedZeroNight: calendars.zeroNight,
      pagination: { limit, hasMore, nextCursor: hasMore ? consumed[consumed.length - 1]?.id ?? null : null },
    }, 200);
  }
  if (!date) return responseFor({ error: "invalid_date" }, 400);
  const snapshot = await store.load(auth.row.hotel_id, "__read__", "__guest__");
  const calendars = partitionInvalidCalendars(snapshot.reservations);
  if (calendars.blocking.length)
    return responseFor({ error: "invalid_pms_calendar", reservationIds: calendars.blocking }, 422);
  const availability = distributionSnapshot(calendars.valid, snapshot.rooms as never, date);
  await recordRead();
  return responseFor({ hotelId: auth.row.hotel_id, date, availability, excludedZeroNight: calendars.zeroNight }, 200);
}

/** Existing Suite credentials/authorization; v2 request-bound, read-only catalog extension. */
export async function handleSuiteCatalogRead(
  admin: SuiteAdmin, integrationId: string, resource: string, request: Request,
  root: string, now = new Date(),
): Promise<Response> {
  if (!suiteCatalogResource.safeParse(resource).success) return responseFor({ error: "unknown_resource" }, 404);
  if (request.headers.get("X-Suite-API-Version") !== "2") return responseFor({ error: "unsupported_api_version" }, 400);
  const auth = await authenticateSuiteRequest(admin, integrationId, canonicalSuiteRequest(request.method, request.url), request.headers, root, now);
  if ("response" in auth) return auth.response;
  if (!auth.row.permissions.includes("availability:read")) return responseFor({ error: "permission_denied" }, 403);
  const url = new URL(request.url);
  if ([...url.searchParams.keys()].some(k => url.searchParams.getAll(k).length !== 1)) return responseFor({ error: "invalid_query" }, 400);
  const parsed = suiteCatalogQuery.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return responseFor({ error: "invalid_query" }, 400);
  const { limit, cursor, date, type, room, plan, from, to, pax } = parsed.data;
  if ((plan || from || to) && (resource !== "rates" || !plan || !from || !to || !room)) return responseFor({ error: "invalid_quote_query" }, 400);
  if (resource === "inventory" && !date) return responseFor({ error: "invalid_date" }, 400);
  const store = supabaseInboundStore(admin);
  const hotel = await store.hotel(auth.row.hotel_id);
  if (!hotel || hotel.organizationId !== auth.row.organization_id) return responseFor({ error: "hotel_unavailable" }, 403);
  const envelope = { apiVersion: "2", hotelId: hotel.id };
  let output: Record<string, unknown>;
  if (resource === "hotel") {
    const { data, error } = await admin.from("hotels")
      .select("id,name,address,city,category,check_in,check_out,timezone,zones")
      .eq("id", hotel.id).eq("archived", false).maybeSingle();
    if (error || !data) return responseFor({ error: "temporary_failure" }, 503);
    output = { ...envelope, hotel: { name: data.name, address: data.address, city: data.city, category: data.category,
      checkIn: data.check_in, checkOut: data.check_out, timezone: data.timezone, zones: data.zones } };
  } else {
    const records: Record<string, any>[] = [];
    let after = cursor;
    while (records.length < limit + 1) {
      let query = admin.from("hotel_rooms").select("number,floor,type,rate,capacity,beds,bath,terrace,view,sqm,extras")
        .eq("hotel_id", hotel.id).eq("archived", false).order("number", { ascending: true }).limit(limit + 1 - records.length);
      if (after) query = query.gt("number", after);
      if (type) query = query.eq("type", type);
      if (room) query = query.eq("number", room);
      const { data, error } = await query;
      if (error) return responseFor({ error: "temporary_failure" }, 503);
      if (!data.length) break;
      records.push(...data); after = data[data.length - 1]?.number;
    }
    const hasMore = records.length > limit;
    const page = records.slice(0, limit);
    const pagination = { limit, hasMore, nextCursor: hasMore ? page.at(-1)?.['number'] ?? null : null };
    if (resource === "rooms") {
      output = { ...envelope, rooms: page.map(r => ({ number: r['number'], floor: r['floor'], category: r['type'], capacity: r['capacity'],
        beds: r['beds'], bath: r['bath'], terrace: r['terrace'], view: r['view'], sqm: r['sqm'], extras: r['extras'] })), pagination };
    } else if (resource === "rates" && plan && from && to) {
      const { data: stored, error } = await admin.from("hotel_tariff_plans").select("data,version").eq("hotel_id",hotel.id).eq("id",plan).maybeSingle();
      if (error) return responseFor({error:"temporary_failure"},503);
      if (!stored || !page.length) return responseFor({error:"tariff_or_room_not_found"},404);
      const parsedPlan = tariffPlanSchema.safeParse(stored.data);
      if (!parsedPlan.success) return responseFor({error:"invalid_tariff_plan"},422);
      const snapshot = await store.load(hotel.id,"__read__","__guest__");
      const target = snapshot.rooms.find(r => r.number === room);
      if (!target) return responseFor({error:"room_not_found"},404);
      output = {...envelope, planVersion:Number(stored.version), advisory:true,
        quote:quoteTariff({plan:parsedPlan.data,room:target as never,reservations:snapshot.reservations,from,to,pax})};
    } else if (resource === "rates") {
      output = { ...envelope, rates: page.map(r => ({ room: r['number'], category: r['type'], amount: Number(r['rate']), currency: "EUR", basis: "stored_room_base", date: date ?? null })),
        restrictions: null, restrictionsStatus: "not_configured", pagination };
    } else {
      const snapshot = await store.load(hotel.id, "__read__", "__guest__");
      const calendars = partitionInvalidCalendars(snapshot.reservations);
      if (calendars.blocking.length) return responseFor({ error: "invalid_pms_calendar", reservationIds: calendars.blocking }, 422);
      const wanted = new Set(page.map(r => String(r['number'])));
      const availability = distributionSnapshot(calendars.valid, snapshot.rooms as never, date!).filter(r => wanted.has(r.room));
      output = { ...envelope, date, inventory: availability, pagination, excludedZeroNight: calendars.zeroNight };
    }
  }
  const { error } = await admin.from("suite_api_events").insert({ integration_id: auth.row.id, hotel_id: hotel.id,
    event_id: `read-${crypto.randomUUID()}`, event_type: `catalog.${resource}.read`, direction: "outbound", status: "applied",
    payload_hash: await sha256Hex(canonicalSuiteRequest(request.method, request.url)), http_status: 200, processed_at: now.toISOString() });
  if (error) return responseFor({ error: "temporary_failure" }, 503);
  return responseFor(output, 200);
}

export async function testSuiteApiCredential(
  admin: SuiteAdmin,
  hotel: AuthorizedHotel,
  integrationId: string,
  root: string,
): Promise<SuiteApiTestResult> {
  const row = await integration(admin, hotel.id, integrationId);
  if (!row || row.status !== "active")
    return { ok: false, status: 404, message: "La integración no está activa." };
  let secret: string;
  try {
    secret = await openSigningSecret(row.signing_secret_ciphertext, root);
  } catch {
    return { ok: false, status: 503, message: "La credencial cifrada no está disponible." };
  }
  const body = JSON.stringify({
    event_id: `credential-${crypto.randomUUID()}`,
    event_type: "webhook.test",
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  // A synthetic key is never used: decrypt only in backend and exercise the public handler.
  let apiKey: string;
  try {
    apiKey = await openSigningSecret(row.api_key_ciphertext, root);
  } catch {
    return { ok: false, status: 503, message: "La clave cifrada no está disponible." };
  }
  const signature = await signSuiteBody(body, secret, timestamp);
  const headers = new Headers({
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "X-Suite-Timestamp": timestamp,
    "X-Suite-Signature-256": signature,
    "Idempotency-Key": JSON.parse(body).event_id,
  });
  const response = await handleSuiteApiRequest(admin, integrationId, body, headers, root);
  return {
    ok: response.ok,
    status: response.status,
    message: response.ok
      ? "Credencial y endpoint verificados sin crear una reserva."
      : "La credencial no superó la verificación.",
  };
}
