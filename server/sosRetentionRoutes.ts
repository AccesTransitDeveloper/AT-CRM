import { timingSafeEqual } from "node:crypto";
import type express from "express";
import { runSosGpsRetention, runScheduledSosGpsRetention } from "./sosRetention.js";

export function registerSosRetentionRoutes(
  app: express.Express,
  run: typeof runSosGpsRetention = runScheduledSosGpsRetention
) {
  app.get("/api/cron/sos-gps-retention", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const secret = process.env.CRON_SECRET;
    if (!secret) {
      res.status(503).json({ error: "GPS cleanup scheduler authentication is not configured" });
      return;
    }
    const supplied = Buffer.from(req.get("authorization") || "");
    const expected = Buffer.from(`Bearer ${secret}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      res.status(401).json({ error: "Scheduler authentication required" });
      return;
    }
    if (Object.keys(req.query).some(key => key !== "dryRun") ||
        (req.query.dryRun !== undefined && req.query.dryRun !== "true")) {
      res.status(400).json({ error: "Only dryRun=true is supported; no query can enable deletion" });
      return;
    }
    const mode = process.env.SOS_GPS_RETENTION_MODE || "dry-run";
    if (mode !== "dry-run" && mode !== "execute") {
      res.status(503).json({ error: "Invalid SOS_GPS_RETENTION_MODE; cleanup has not run" });
      return;
    }
    try {
      const result = await run({ dryRun: mode !== "execute" || req.query.dryRun === "true" });
      res.json(result);
    } catch {
      // Do not return credentials, coordinates, participant IDs, or database errors.
      res.status(503).json({ error: "GPS cleanup stopped; failed batch rolled back. Earlier batches may have completed. Retry later." });
    }
  });
}
