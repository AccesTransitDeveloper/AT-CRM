import express from "express";
import { MtaClient, mtaClient, MtaServiceError, MTA_POLL_MS } from "./mtaClient.js";
import { mtaCredentials, mtaStaffAuth } from "./mtaStaffAuth.js";
import { assignedDriver, publicDriver, publicTrip, uniqueRecords } from "./mtaPublicData.js";
import { canAssignMtaDriver, mtaTransitions } from "../src/lib/mtaTypes.js";
const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown>) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => { fn(req, res).catch(next); };
function number(value: unknown, fallback?: number, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const result = value === undefined ? fallback : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(result) || Number(result) < min || Number(result) > max)
    throw new MtaServiceError(400, "MTA_INVALID_INPUT", "Invalid numeric parameter.");
  return result as number;
}
function exactBody(body: any, keys: string[]) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !keys.includes(key)))
    throw new MtaServiceError(400, "MTA_INVALID_INPUT", "Unsupported action parameters.");
}
export function registerMtaRoutes(app: express.Express, options: {
  client?: MtaClient; credentials?: typeof mtaCredentials
} = {}) {
  const client = options.client ?? mtaClient;
  const auth = mtaStaffAuth(options.credentials);
  const router = express.Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
  router.post("/access", wrap(async (req, res) => {
    auth.authenticatePassword(req);
    await client.authenticate();
    auth.issue(req, res);
    res.json({ authenticated: true });
  }));
  router.delete("/access", auth.require, (req, res) => {
    auth.clear(res); res.json({ authenticated: false });
  });
  router.use(auth.require);
  const drivers = async () => uniqueRecords(await client.request("/mta/drivers"), publicDriver);
  const trip = async (id: number) => {
    const item = publicTrip(await client.request(`/mta/trips/${id}`), true);
    if (item.id !== id) throw new MtaServiceError(502, "MTA_INVALID_RESPONSE", "AT MTA returned a different trip.");
    return item;
  };
  async function detail(id: number) {
    const [item, participants] = await Promise.all([trip(id), drivers()]);
    return { trip: item, driver: assignedDriver(item, participants), receivedAt: new Date().toISOString() };
  }
  router.get("/trips", wrap(async (req, res) => {
    const limit = number(req.query.limit, 50, 1, 100), offset = number(req.query.offset, 0, 0, 1000000);
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset), upcoming: "false" });
    for (const field of ["status", "broker"]) {
      const value = req.query[field];
      if (value !== undefined && (typeof value !== "string" || value.length > 100))
        throw new MtaServiceError(400, "MTA_INVALID_INPUT", "Invalid trip filter.");
      if (typeof value === "string" && value) params.set(field, value);
    }
    const [raw, participants] = await Promise.all([client.request(`/mta/trips?${params}`), drivers()]);
    const trips = uniqueRecords(raw, value => publicTrip(value));
    res.json({ source: "at_mta", trips, drivers: participants, limit, offset,
      nextOffset: raw.length === limit && offset + limit <= 1000000 ? offset + limit : null,
      receivedAt: new Date().toISOString(), pollIntervalMs: MTA_POLL_MS });
  }));
  router.get("/trips/:id", wrap(async (req, res) => {
    res.json(await detail(number(req.params.id)));
  }));
  // Serialize changes per trip in this instance. The upstream remains the
  // authoritative concurrency guard across Vercel instances.
  const writing = new Set<number>();
  function mutation(operation: "assign" | "rematch" | "status") {
    return wrap(async (req, res) => {
      const id = number(req.params.id);
      if (writing.has(id)) throw new MtaServiceError(409, "MTA_ACTION_BUSY", "Another action on this trip is in progress.");
      exactBody(req.body ?? {}, operation === "assign" ? ["driver_id"] : operation === "status" ? ["status"] : []);
      const driverId = operation === "assign" ? number(req.body.driver_id) : undefined;
      const status = operation === "status" ? req.body.status : undefined;
      if (operation === "status" && !["driver_arrived", "trip_started", "trip_completed", "cancelled"].includes(status))
        throw new MtaServiceError(400, "MTA_INVALID_INPUT", "Unsupported dispatcher status.");
      writing.add(id);
      try {
        client.invalidate();
        const before = await trip(id);
        if (operation !== "status" && !canAssignMtaDriver(before.status) ||
          operation === "status" && !mtaTransitions[before.status]?.includes(status))
          throw new MtaServiceError(409, "MTA_STATE_CONFLICT", "This action is not permitted for the current trip status.");
        const body = operation === "assign" ? { driver_id: driverId } : operation === "status" ? { status } : undefined;
        await client.request(`/mta/trips/${id}/${operation}`, operation === "status" ? "PATCH" : "POST", body);
        // Rematch returns a different envelope. Always verify the authoritative
        // trip and participant association rather than treating any 2xx as success.
        client.invalidate();
        let result;
        try { result = await detail(id); } catch {
          throw new MtaServiceError(504, "MTA_WRITE_OUTCOME_UNKNOWN",
            "AT MTA accepted the request but its result cannot be verified. Refresh the trip.");
        }
        if (operation === "status" && result.trip.status !== status ||
          operation === "assign" && (result.trip.status !== "booked" || result.driver?.id !== driverId))
          throw new MtaServiceError(409, "MTA_WRITE_OUTCOME_UNKNOWN",
            "The resulting trip differs from the requested change. Refresh before trying again.");
        res.json(result);
      } finally {
        writing.delete(id); client.invalidate();
      }
    });
  }
  router.post("/trips/:id/assign", mutation("assign"));
  router.post("/trips/:id/rematch", mutation("rematch"));
  router.patch("/trips/:id/status", mutation("status"));
  router.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const safe = error instanceof MtaServiceError ? error :
      new MtaServiceError(502, "MTA_UNAVAILABLE", "AT MTA is unavailable. Please refresh.");
    // Never log upstream cookies, bodies, credentials or broker/push secrets.
    res.status(safe.status).json({ error: safe.message, code: safe.code });
  });
  app.use("/api/mta", router);
}
