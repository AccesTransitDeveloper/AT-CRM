import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";

const cookieName = "at_driver_storage";
function equal(a: string, b: string) {
  const aa = Buffer.from(a), bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
function signature(value: string) {
  return createHmac("sha256", process.env.SESSION_SECRET || process.env.DRIVER_APPLICATION_API_KEY || "")
    .update(value).digest("hex");
}
export function hasDriverKey(req: Request) {
  const configured = process.env.DRIVER_APPLICATION_API_KEY;
  const supplied = req.get("x-api-key");
  return Boolean(configured && supplied && equal(supplied, configured));
}
function hasSession(req: Request) {
  if (!process.env.DRIVER_APPLICATION_API_KEY) return false;
  const value = (req.headers.cookie || "").split(";").map(v => v.trim()).find(v => v.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  if (!value) return false;
  const [expires, sig] = value.split(".");
  return Boolean(sig && Number(expires) > Date.now() && equal(sig, signature(expires)));
}
export function requireDriverAccess(req: Request, res: Response, next: NextFunction) {
  if (!process.env.DRIVER_APPLICATION_API_KEY) {
    res.status(503).json({ error: "Driver storage access is not configured" }); return;
  }
  const external = req.originalUrl.startsWith("/api/external/");
  if (hasDriverKey(req) || (!external && hasSession(req))) {
    if (!hasDriverKey(req) && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const origin = req.get("origin");
      const host = req.get("x-forwarded-host") || req.get("host");
      let sameOrigin = false;
      try { sameOrigin = Boolean(origin && new URL(origin).host === host); } catch { /* invalid origin */ }
      if (!sameOrigin) {
        res.status(403).json({ error: "Cross-origin writes are not allowed" }); return;
      }
    }
    next(); return;
  }
  res.status(401).json({ error: "Driver storage authentication required", code: "DRIVER_STORAGE_AUTH_REQUIRED" });
}
export function issueDriverSession(req: Request, res: Response) {
  // Deliberately separate from the CRM's simulated employee and Face ID login.
  const key = req.body?.key;
  const configured = process.env.DRIVER_APPLICATION_API_KEY;
  if (!configured || typeof key !== "string" || !equal(key, configured)) {
    res.status(401).json({ error: "Invalid storage access key" }); return;
  }
  const expires = String(Date.now() + 8 * 60 * 60 * 1000);
  res.cookie(cookieName, `${expires}.${signature(expires)}`, {
    httpOnly: true, secure: process.env.NODE_ENV === "production" || req.get("x-forwarded-proto") === "https",
    sameSite: "strict", path: "/api", maxAge: 8 * 60 * 60 * 1000
  });
  res.json({ success: true });
}