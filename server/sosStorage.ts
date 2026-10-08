import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import type { SosAlert, SosLocation, SosTrip, SosUpdate, SosUserType } from "../src/lib/sosTypes.js";
import { sosError, sosHash } from "./sosValidation.js";
export interface SosIdentity { userType: SosUserType; userId: string }
function client() {
  if (!process.env.EXTERNAL_DATABASE_URL) sosError(503, "SOS storage is not configured");
  return neon(process.env.EXTERNAL_DATABASE_URL!);
}
let ready: Promise<void> | undefined;
async function schema() {
  if (!ready) ready = (async () => {
    const sql = client();
    await sql.transaction([
      sql`CREATE TABLE IF NOT EXISTS crm_sos_trips (
        id text PRIMARY KEY, payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp())`,
      sql`CREATE TABLE IF NOT EXISTS crm_sos_alerts (
        id text PRIMARY KEY, request_id uuid NOT NULL, caller_type text NOT NULL, caller_id text NOT NULL,
        trip_id text NOT NULL REFERENCES crm_sos_trips(id), snapshot jsonb NOT NULL, reason text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'new' CHECK(status IN ('new','acknowledged','resolved')),
        revision bigint NOT NULL DEFAULT 1, assigned_to text NOT NULL DEFAULT '', dispatcher_note text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        acknowledged_at timestamptz, resolved_at timestamptz, resolved_locations jsonb)`,
      sql`ALTER TABLE crm_sos_alerts ADD COLUMN IF NOT EXISTS resolved_locations jsonb`,
      sql`CREATE UNIQUE INDEX IF NOT EXISTS crm_sos_new_caller_unique
        ON crm_sos_alerts(trip_id,caller_type,caller_id) WHERE status = 'new'`,
      sql`CREATE TABLE IF NOT EXISTS crm_sos_requests (
        caller_type text NOT NULL, caller_id text NOT NULL, request_id uuid NOT NULL, payload_hash text NOT NULL,
        alert_id text NOT NULL REFERENCES crm_sos_alerts(id) ON DELETE CASCADE,
        PRIMARY KEY(caller_type,caller_id,request_id))`,
      sql`CREATE TABLE IF NOT EXISTS crm_sos_locations (
        trip_id text NOT NULL REFERENCES crm_sos_trips(id), user_type text NOT NULL, user_id text NOT NULL,
        sample_id uuid NOT NULL, payload_hash text NOT NULL, payload jsonb NOT NULL,
        captured_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY(trip_id,user_type,user_id,sample_id))`,
      sql`CREATE INDEX IF NOT EXISTS crm_sos_location_latest_idx
        ON crm_sos_locations(trip_id,user_type,user_id,captured_at DESC,received_at DESC)`,
      sql`CREATE INDEX IF NOT EXISTS crm_sos_alerts_created_idx ON crm_sos_alerts(created_at DESC)`
    ]);
  })().catch(e => { ready = undefined; throw e; });
  await ready;
}
export { schema as ensureSosSchema };
const iso = (value: any) => value ? new Date(value).toISOString() : null;
async function decorate(rows: any[]): Promise<SosAlert[]> {
  if (!rows.length) return [];
  const sql = client();
  const locations = await sql`SELECT DISTINCT ON(trip_id,user_type,user_id) *
    FROM crm_sos_locations WHERE trip_id=ANY(${[...new Set(rows.map(r => r.trip_id))]}::text[])
    ORDER BY trip_id,user_type,user_id,captured_at DESC,received_at DESC`;
  return rows.map(row => {
    const trip = row.snapshot as SosTrip;
    const positions: SosAlert["locations"] = {};
    for (const type of ["driver", "passenger"] as const) {
      const fix = locations.find(p => p.trip_id === row.trip_id && p.user_type === type && p.user_id === trip[type].id);
      if (fix) positions[type] = { ...fix.payload, capturedAt: iso(fix.captured_at)!, receivedAt: iso(fix.received_at)! };
    }
    return { id: row.id, requestId: row.request_id, callerType: row.caller_type, callerId: row.caller_id,
      tripId: row.trip_id, trip, reason: row.reason, status: row.status, revision: Number(row.revision),
      assignedTo: row.assigned_to, dispatcherNote: row.dispatcher_note,
      createdAt: iso(row.created_at)!, updatedAt: iso(row.updated_at)!,
      acknowledgedAt: iso(row.acknowledged_at), resolvedAt: iso(row.resolved_at),
      locations: row.status === "resolved" ? row.resolved_locations || {} : positions };
  });
}
function belongs(trip: SosTrip, who: SosIdentity) {
  if (trip[who.userType].id !== who.userId) sosError(404, "Trip not found for this identity");
}
export const sosStorage = {
  async putTrip(trip: SosTrip) {
    await schema(); const sql = client();
    await sql`INSERT INTO crm_sos_trips(id,payload) VALUES(${trip.id},${JSON.stringify(trip)}::jsonb)
      ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=clock_timestamp()`;
    return trip;
  },
  async trip(id: string, who?: SosIdentity): Promise<SosTrip> {
    await schema(); const sql = client();
    const rows = await sql`SELECT payload FROM crm_sos_trips WHERE id=${id}`;
    if (!rows[0]) sosError(404, "Trip context not found; register its contacts first");
    if (who) belongs(rows[0].payload, who);
    return rows[0].payload;
  },
  async list(all = false, who?: SosIdentity) {
    await schema(); const sql = client();
    const rows = who
      ? await sql`SELECT * FROM crm_sos_alerts WHERE caller_type=${who.userType} AND caller_id=${who.userId}
          ORDER BY created_at DESC LIMIT 200`
      : all
        ? await sql`(SELECT * FROM crm_sos_alerts WHERE status <> 'resolved')
            UNION ALL (SELECT * FROM crm_sos_alerts WHERE status='resolved' ORDER BY created_at DESC LIMIT 200)
            ORDER BY created_at DESC`
        : await sql`SELECT * FROM crm_sos_alerts WHERE status <> 'resolved' ORDER BY created_at DESC`;
    return { alerts: await decorate(rows), serverTime: new Date().toISOString() };
  },
  async get(id: string, who?: SosIdentity): Promise<SosAlert> {
    await schema(); const sql = client();
    const rows = await sql`SELECT * FROM crm_sos_alerts WHERE id=${id}
      AND (${who?.userType || null}::text IS NULL OR
        (caller_type=${who?.userType || null} AND caller_id=${who?.userId || null}))`;
    if (!rows[0]) sosError(404, "SOS not found");
    return (await decorate(rows))[0];
  },
  async create(who: SosIdentity, input: { requestId: string; tripId: string; trip?: SosTrip; reason: string; location?: SosLocation }) {
    await schema(); const sql = client(); const hash = sosHash(input);
    const prior = await sql`SELECT * FROM crm_sos_requests WHERE caller_type=${who.userType}
      AND caller_id=${who.userId} AND request_id=${input.requestId}::uuid`;
    if (prior[0]) {
      if (prior[0].payload_hash !== hash) sosError(409, "requestId already used with a different SOS payload");
      const alert = await this.get(prior[0].alert_id, who);
      let locationWarning: string | undefined;
      if (input.location && alert.status !== "resolved") {
        try { await this.position(input.tripId, who, input.requestId, input.location, alert.id); }
        catch { locationWarning = "SOS received; GPS not saved. Retry location updates separately."; }
      }
      return { alert: await this.get(alert.id, who), created: false, locationWarning };
    }
    if (input.trip) {
      belongs(input.trip, who);
      await sql`INSERT INTO crm_sos_trips(id,payload) VALUES(${input.tripId},${JSON.stringify(input.trip)}::jsonb)
        ON CONFLICT(id) DO NOTHING`;
    }
    const trip = await this.trip(input.tripId, who);
    if (input.trip && (input.trip.driver.id !== trip.driver.id || input.trip.passenger.id !== trip.passenger.id))
      sosError(409, "Trip participants changed; refresh the authoritative trip context");
    const id = `sos-${randomUUID()}`;
    await sql.transaction([
      sql`INSERT INTO crm_sos_alerts(id,request_id,caller_type,caller_id,trip_id,snapshot,reason)
        SELECT ${id},${input.requestId}::uuid,${who.userType},${who.userId},${input.tripId},${JSON.stringify(trip)}::jsonb,${input.reason}
        WHERE NOT EXISTS(SELECT 1 FROM crm_sos_requests WHERE caller_type=${who.userType}
          AND caller_id=${who.userId} AND request_id=${input.requestId}::uuid)
        ON CONFLICT DO NOTHING`,
      sql`INSERT INTO crm_sos_requests(caller_type,caller_id,request_id,payload_hash,alert_id)
        SELECT ${who.userType},${who.userId},${input.requestId}::uuid,${hash},a.id FROM crm_sos_alerts a
        WHERE a.trip_id=${input.tripId} AND a.caller_type=${who.userType} AND a.caller_id=${who.userId}
          AND a.status = 'new' LIMIT 1 ON CONFLICT DO NOTHING`,
      sql`DELETE FROM crm_sos_alerts WHERE id=${id}
        AND NOT EXISTS(SELECT 1 FROM crm_sos_requests WHERE alert_id=${id})`
    ]);
    const receipt = await sql`SELECT * FROM crm_sos_requests WHERE caller_type=${who.userType}
      AND caller_id=${who.userId} AND request_id=${input.requestId}::uuid`;
    if (!receipt[0]) sosError(503, "SOS could not be confirmed; retry the exact same requestId");
    if (receipt[0].payload_hash !== hash) sosError(409, "requestId already used with a different SOS payload");
    // An unavailable GPS write must not prevent confirmation of a durable emergency.
    let locationWarning: string | undefined;
    if (input.location) {
      try { await this.position(input.tripId, who, input.requestId, input.location, receipt[0].alert_id); }
      catch { locationWarning = "SOS received; GPS not saved. Retry location updates separately."; }
    }
    return { alert: await this.get(receipt[0].alert_id, who), created: receipt[0].alert_id === id, locationWarning };
  },
  async position(tripId: string, who: SosIdentity, sampleId: string, location: SosLocation, alertId?: string) {
    if (alertId) {
      const alert = await this.get(alertId, who);
      if (alert.status === "resolved") sosError(409, "SOS is resolved; stop SOS location tracking");
      if (alert.tripId !== tripId) sosError(400, "SOS trip does not match");
    } else {
      const trip = await this.trip(tripId, who);
      if (["completed", "cancelled", "canceled", "closed", "ended"].includes(trip.status.toLowerCase()))
        sosError(409, "Trip is no longer active; stop trip location tracking");
    }
    const sql = client(); const hash = sosHash(location);
    await sql`INSERT INTO crm_sos_locations(trip_id,user_type,user_id,sample_id,payload_hash,payload,captured_at)
      VALUES(${tripId},${who.userType},${who.userId},${sampleId}::uuid,${hash},
        ${JSON.stringify(location)}::jsonb,${location.capturedAt}::timestamptz)
      ON CONFLICT DO NOTHING`;
    const rows = await sql`SELECT payload_hash FROM crm_sos_locations WHERE trip_id=${tripId}
      AND user_type=${who.userType} AND user_id=${who.userId} AND sample_id=${sampleId}::uuid`;
    if (rows[0].payload_hash !== hash) sosError(409, "sampleId already used with a different GPS sample");
    return { accepted: true, serverTime: new Date().toISOString() };
  },
  async update(id: string, data: SosUpdate) {
    await schema(); const sql = client();
    const resolvedLocations = data.status === "resolved" ? (await this.get(id)).locations : null;
    const rows = await sql`UPDATE crm_sos_alerts SET status=${data.status},assigned_to=${data.assignedTo},
      dispatcher_note=${data.dispatcherNote || ""},revision=revision+1,updated_at=clock_timestamp(),
      acknowledged_at=CASE WHEN ${data.status}='acknowledged' THEN clock_timestamp() ELSE acknowledged_at END,
      resolved_locations=${resolvedLocations ? JSON.stringify(resolvedLocations) : null}::jsonb,
      resolved_at=CASE WHEN ${data.status}='resolved' THEN clock_timestamp() ELSE NULL END
      WHERE id=${id} AND revision=${data.expectedRevision}
        AND ((${data.status}='acknowledged' AND status='new') OR (${data.status}='resolved' AND status='acknowledged'))
      RETURNING id`;
    if (!rows[0]) {
      const current = await this.get(id);
      if (current.revision === data.expectedRevision + 1 && current.status === data.status &&
          current.assignedTo === data.assignedTo && current.dispatcherNote === (data.dispatcherNote || "")) return current;
      sosError(409, "SOS changed in another session; refresh before acting");
    }
    return this.get(id);
  }
};
