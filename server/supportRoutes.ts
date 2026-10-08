import express from "express";
import { requireDriverAccess } from "./driverStorageAuth.js";
import { supportStorage, supportError, type SupportIdentity } from "./supportStorage.js";
import type { NewSupportChat, SupportUserType } from "../src/lib/supportTypes.js";
import { registerSupportMediaRoutes, supportMessageMedia } from "./supportMedia.js";
import { supportFiles, uploadUuid } from "./supportFiles.js";
const statuses = ["open", "in_progress", "resolved", "closed"];
const priorities = ["low", "medium", "high", "urgent"];
const categories = ["fare_dispute", "trip_delay", "vehicle_condition", "app_issue", "mta_dispatch", "account_access", "documents", "safety", "other"];
const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown>) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => fn(req, res).catch(next);
function text(value: unknown, name: string, max: number, required = false): string {
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim()))
    supportError(400, `Invalid ${name}`);
  return (value as string).trim();
}
function userType(value: unknown): SupportUserType {
  if (value !== "driver" && value !== "passenger") supportError(400, "userType must be driver or passenger");
  return value as SupportUserType;
}
function userId(value: unknown): string {
  // Numeric identifiers are normalized to strings without mixing driver/passenger namespaces.
  const normalized = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return text(normalized, "userId", 100, true);
}
function identity(req: express.Request): SupportIdentity {
  return { userType: userType(req.params.userType), userId: userId(req.params.userId) };
}
function before(req: express.Request): number | undefined {
  if (req.query.before === undefined) return undefined;
  const value = Number(req.query.before);
  if (!Number.isSafeInteger(value) || value < 1) supportError(400, "Invalid before cursor");
  return value;
}
async function creation(body: any, owner?: SupportIdentity): Promise<NewSupportChat> {
  const who = owner || { userType: userType(body?.userType), userId: userId(body?.userId) };
  const media = body?.attachmentIds !== undefined || body?.location !== undefined
    ? supportMessageMedia({ ...body, content: body?.message }) : undefined;
  return {
    ...who,
    userName: text(body?.userName, "userName", 150, true),
    userContact: text(body?.userContact, "userContact", 200),
    message: text(body?.message, "message", 4000, true),
    relatedOrderId: text(body?.relatedOrderId, "relatedOrderId", 100) || undefined,
    requestId: text(body?.requestId, "requestId", 100) || undefined,
    ...(media ? { attachments: await supportFiles.resolve(media.attachmentIds, who), location: media.location } : {})
  };
}
export function registerSupportRoutes(app: express.Express) {
  // Staff uses the existing storage session; external paths always require the server API key.
  app.use(["/api/support", "/api/tickets", "/api/external/support"], requireDriverAccess);
  // External prefix requires the server key; a staff browser cookie is insufficient.
  app.get("/api/external/support/push-events", wrap(async (_req, res) => {
    res.set("Cache-Control", "no-store").json(await supportStorage.pendingPushes());
  }));
  app.get("/api/external/support/push-events/:id", wrap(async (req, res) => {
    const events = await supportStorage.pendingPushes(text(req.params.id, "eventId", 100, true));
    res.set("Cache-Control", "no-store").json(events[0] || null);
  }));
  app.post("/api/external/support/push-events/:id/accepted", wrap(async (req, res) => {
    await supportStorage.acknowledgePush(text(req.params.id, "eventId", 100, true));
    res.json({ accepted: true });
  }));
  registerSupportMediaRoutes(app, "/api/support/tickets", () => undefined);
  registerSupportMediaRoutes(app, "/api/external/support/:userType/:userId/chats", identity);
  app.get("/api/support/files/:id", wrap(async (req, res) => supportFiles.serve(req.params.id, res, undefined, Boolean(req.query.download))));
  const files = "/api/external/support/:userType/:userId/files";
  app.post(files, express.raw({ type: "application/octet-stream", limit: "4mb" }), wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) supportError(400, "Send file bytes as application/octet-stream");
    let name: string;
    try { name = decodeURIComponent(req.get("x-file-name") || ""); } catch { supportError(400, "Invalid file name"); }
    res.status(201).json(await supportFiles.upload(identity(req), req.body, name!, uploadUuid(req.get("x-upload-id"))));
  }));
  app.get(`${files}/:id`, wrap(async (req, res) => supportFiles.serve(req.params.id, res, identity(req), Boolean(req.query.download))));
  app.get(["/api/support/tickets", "/api/tickets"], wrap(async (_req, res) => {
    res.set("Cache-Control", "private, no-store").json(await supportStorage.list());
  }));
  app.get(["/api/support/tickets/:id", "/api/tickets/:id"], wrap(async (req, res) => {
    const chat = await supportStorage.get(req.params.id, undefined, before(req));
    if (!chat) supportError(404, "Chat not found");
    res.set("Cache-Control", "private, no-store").json(chat);
  }));
  app.post(["/api/support/tickets", "/api/tickets"], wrap(async (req, res) => {
    res.status(201).json(await supportStorage.create(await creation(req.body), true));
  }));
  app.put(["/api/support/tickets/:id", "/api/tickets/:id"], wrap(async (req, res) => {
    const data: Record<string, string> = {};
    for (const [field, allowed] of [["status", statuses], ["priority", priorities], ["category", categories]] as const)
      if (req.body?.[field] !== undefined) {
        if (!allowed.includes(req.body[field])) supportError(400, `Invalid ${field}`);
        data[field] = req.body[field];
      }
    if (req.body?.assignedTo !== undefined) data.assignedTo = text(req.body.assignedTo, "assignedTo", 150);
    if (!Object.keys(data).length) supportError(400, "No supported updates");
    res.json(await supportStorage.update(req.params.id, data));
  }));
  app.post(["/api/support/tickets/:id/messages", "/api/tickets/:id/messages"], wrap(async (req, res) => {
    if (req.body?.isInternalNote !== undefined && typeof req.body.isInternalNote !== "boolean")
      supportError(400, "Invalid isInternalNote");
    res.status(201).json(await supportStorage.addMessage(req.params.id, {
      ...supportMessageMedia(req.body),
      content: text(req.body?.content, "content", 4000), senderName: "AT Support Agent",
      senderRole: "support_agent", isInternalNote: req.body?.isInternalNote === true,
      clientMessageId: text(req.body?.clientMessageId, "clientMessageId", 100) || undefined
    }));
  }));
  app.post("/api/support/tickets/:id/read", wrap(async (req, res) => {
    const seq = req.body?.throughSequence;
    if (!Number.isSafeInteger(seq) || seq < 0) supportError(400, "throughSequence must be a non-negative integer");
    await supportStorage.markRead(req.params.id, seq); res.json({ success: true });
  }));
  const path = "/api/external/support/:userType/:userId/chats";
  app.get(path, wrap(async (req, res) => {
    res.set("Cache-Control", "private, no-store").json(await supportStorage.list(identity(req)));
  }));
  app.post(path, wrap(async (req, res) => {
    res.status(201).json(await supportStorage.create(await creation(req.body, identity(req)), false));
  }));
  app.get(`${path}/:id`, wrap(async (req, res) => {
    const chat = await supportStorage.get(req.params.id, identity(req), before(req));
    if (!chat) supportError(404, "Chat not found");
    res.set("Cache-Control", "private, no-store").json(chat);
  }));
  app.post(`${path}/:id/messages`, wrap(async (req, res) => {
    const owner = identity(req);
    const chat = await supportStorage.get(req.params.id, owner);
    if (!chat) supportError(404, "Chat not found");
    // The client cannot impersonate support or create internal notes.
    res.status(201).json(await supportStorage.addMessage(req.params.id, {
      ...supportMessageMedia(req.body),
      content: text(req.body?.content, "content", 4000), senderName: chat.userName,
      senderRole: owner.userType === "driver" ? "driver" : "user", isInternalNote: false,
      clientMessageId: text(req.body?.clientMessageId, "clientMessageId", 100) || undefined
    }, owner));
  }));
  app.post(`${path}/:id/read`, wrap(async (req, res) => {
    const seq = req.body?.throughSequence;
    if (!Number.isSafeInteger(seq) || seq < 0) supportError(400, "throughSequence must be a non-negative integer");
    await supportStorage.markRead(req.params.id, seq, identity(req)); res.json({ success: true });
  }));
  app.use(["/api/support", "/api/tickets", "/api/external/support"],
    (error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const status = [400, 404, 409, 413, 503].includes(error?.status) ? error.status : 503;
      res.status(status).json({
        error: status === 503 ? "Support storage is temporarily unavailable" : error.message
      });
    });
}