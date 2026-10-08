import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { MtaServiceError } from "./mtaClient.js";
const cookieName = "at_mta_staff";
type Credentials = { password: () => string | undefined; signingKey: () => string | undefined; integrationPassword?: () => string | undefined };
export const mtaCredentials: Credentials = {
  password: () => process.env.MTA_CRM_STAFF_PASSWORD, signingKey: () => process.env.SESSION_SECRET,
  integrationPassword: () => process.env.MTA_ADMIN_PASSWORD
};
const digest = (value: string) => createHash("sha256").update(value).digest();
export function mtaStaffAuth(credentials: Credentials = mtaCredentials) {
  const attempts = new Map<string, { count: number; until: number }>();
  function settings() {
    const password = credentials.password(), key = credentials.signingKey();
    const upstream = credentials.integrationPassword?.();
    if (!password || password.length < 16 || !key || (upstream && timingSafeEqual(digest(password), digest(upstream))))
      throw new MtaServiceError(503, "MTA_STAFF_NOT_CONFIGURED", "A separate CRM staff password is required.");
    return { password, key };
  }
  function signature(value: string) {
    const { key, password } = settings();
    return createHmac("sha256", key).update(`mta:${value}:${digest(password).toString("hex")}`).digest("hex");
  }
  function sameOrigin(req: Request) {
    try {
      return new URL(req.get("origin") || "").host === (req.get("x-forwarded-host") || req.get("host"));
    } catch { return false; }
  }
  function authenticatePassword(req: Request) {
    if (!sameOrigin(req)) throw new MtaServiceError(403, "MTA_ORIGIN_DENIED", "Cross-origin writes are not permitted.");
    const { password } = settings();
    const supplied = req.body?.password;
    const address = req.ip || "unknown";
    const previous = attempts.get(address);
    if (previous && previous.until > Date.now() && previous.count >= 5)
      throw new MtaServiceError(429, "MTA_LOGIN_LIMIT", "Too many login attempts. Please wait one minute.");
    if (typeof supplied !== "string" || supplied.length > 1024 || !timingSafeEqual(digest(supplied), digest(password))) {
      if (attempts.size >= 1000) attempts.clear();
      attempts.set(address, { count: previous && previous.until > Date.now() ? previous.count + 1 : 1, until: previous && previous.until > Date.now() ? previous.until : Date.now() + 60000 });
      throw new MtaServiceError(401, "MTA_STAFF_AUTH_REQUIRED", "CRM dispatcher authentication is required.");
    }
    attempts.delete(address);
  }
  function issue(req: Request, res: Response) {
    const value = `${Date.now() + 8 * 60 * 60000}.${randomUUID()}`;
    res.cookie(cookieName, `${value}.${signature(value)}`, {
      httpOnly: true, secure: process.env.NODE_ENV === "production" || req.get("x-forwarded-proto") === "https",
      sameSite: "strict", path: "/api/mta", maxAge: 8 * 60 * 60000
    });
  }
  function clear(res: Response) { res.clearCookie(cookieName, { path: "/api/mta" }); }
  function require(req: Request, _res: Response, next: NextFunction) {
    try {
      settings();
      const cookie = (req.headers.cookie || "").split(";").map(value => value.trim())
        .find(value => value.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) || "";
      const [expires, nonce, sig] = cookie.split(".");
      const expiry = Number(expires);
      if (!/^[0-9a-f]{64}$/.test(sig || "") || !nonce || !Number.isFinite(expiry) || expiry <= Date.now() ||
        expiry > Date.now() + 8 * 60 * 60000 + 1000 ||
        !timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(signature(`${expires}.${nonce}`), "hex")))
        throw new MtaServiceError(401, "MTA_STAFF_AUTH_REQUIRED", "CRM dispatcher authentication is required.");
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !sameOrigin(req))
        throw new MtaServiceError(403, "MTA_ORIGIN_DENIED", "Cross-origin writes are not permitted.");
      next();
    } catch (error) { next(error); }
  }
  return { authenticatePassword, issue, clear, require };
}
