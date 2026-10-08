import express from "express";
import { requireDriverAccess } from "./driverStorageAuth.js";
import { sosStorage, type SosIdentity } from "./sosStorage.js";
import { sosError, sosLocation, sosText, sosTrip, sosType, sosUuid } from "./sosValidation.js";
const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown>) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => fn(req, res).catch(next);
const identity = (req: express.Request): SosIdentity =>
  ({ userType: sosType(req.params.userType), userId: sosText(req.params.userId, "userId", 100) });
const tripId = (req: express.Request) => sosText(req.params.tripId, "tripId", 100);
const alertId = (req: express.Request) => sosText(req.params.alertId, "alertId", 100);
export function registerSosRoutes(app: express.Express) {
  app.use(["/api/sos", "/api/external/sos"], requireDriverAccess, (_req, res, next) => {
    res.set("Cache-Control", "private, no-store"); next();
  });
  const root = "/api/external/sos/:userType/:userId";
  app.put("/api/external/sos/trips/:tripId", wrap(async (req, res) => {
    const trip = await sosStorage.putTrip(sosTrip(req.body?.trip, tripId(req)));
    res.json({ trip, serverTime: new Date().toISOString() });
  }));
  app.post(`${root}/alerts`, wrap(async (req, res) => {
    const id = sosText(req.body?.tripId, "tripId", 100);
    const result = await sosStorage.create(identity(req), {
      tripId: id, requestId: sosUuid(req.body?.requestId, "requestId"),
      reason: sosText(req.body?.reason, "reason", 2000, false),
      ...(req.body?.trip !== undefined ? { trip: sosTrip(req.body.trip, id) } : {}),
      ...(req.body?.location !== undefined ? { location: sosLocation(req.body.location) } : {})
    });
    res.status(result.created ? 201 : 200).json({
      ...result.alert, ...(result.locationWarning ? { locationWarning: result.locationWarning } : {})
    });
  }));
  app.get(`${root}/alerts`, wrap(async (req, res) => res.json(await sosStorage.list(true, identity(req)))));
  app.get(`${root}/alerts/:alertId`, wrap(async (req, res) => res.json(await sosStorage.get(alertId(req), identity(req)))));
  app.post(`${root}/trips/:tripId/location`, wrap(async (req, res) => res.json(await sosStorage.position(
    tripId(req), identity(req), sosUuid(req.body?.sampleId, "sampleId"), sosLocation(req.body?.location)
  ))));
  app.post(`${root}/alerts/:alertId/location`, wrap(async (req, res) => {
    const who = identity(req); const alert = await sosStorage.get(alertId(req), who);
    res.json(await sosStorage.position(alert.tripId, who,
      sosUuid(req.body?.sampleId, "sampleId"), sosLocation(req.body?.location), alert.id));
  }));
  app.get("/api/sos/alerts", wrap(async (req, res) => {
    if (req.query.status !== undefined && !["active", "all"].includes(String(req.query.status))) sosError(400, "Invalid status filter");
    res.json(await sosStorage.list(req.query.status === "all"));
  }));
  app.get("/api/sos/alerts/:alertId", wrap(async (req, res) => res.json(await sosStorage.get(alertId(req)))));
  app.patch("/api/sos/alerts/:alertId", wrap(async (req, res) => {
    const b = req.body;
    if (!b || !["acknowledged", "resolved"].includes(b.status) || !Number.isSafeInteger(b.expectedRevision) || b.expectedRevision < 1)
      sosError(400, "Supply status and current expectedRevision");
    res.json(await sosStorage.update(alertId(req), { status: b.status, expectedRevision: b.expectedRevision,
      assignedTo: sosText(b.assignedTo, "assignedTo", 200),
      dispatcherNote: sosText(b.dispatcherNote, "dispatcherNote", 4000, b.status === "resolved") }));
  }));
  app.use(["/api/sos", "/api/external/sos"],
    (error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const status = [400, 404, 409, 413, 503].includes(error?.status) ? error.status : 503;
      res.status(status).json({ error: status === 503 ? "SOS delivery cannot be confirmed. Retry with the same ID." : error.message });
    });
}
