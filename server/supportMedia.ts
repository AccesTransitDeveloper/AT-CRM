import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import express from "express";
import { put, get, del } from "@vercel/blob";
import { supportStorage, supportError, type SupportIdentity } from "./supportStorage.js";
import type { SupportLocation, SupportMessage } from "../src/lib/supportTypes.js";
import { supportFiles } from "./supportFiles.js";

export const MAX_SUPPORT_FILE_SIZE = 4 * 1024 * 1024;
// Active web content and executables are deliberately not accepted.
const formats: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  gif: "image/gif", heic: "image/heic", heif: "image/heif", avif: "image/avif",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet",
  zip: "application/zip", "7z": "application/x-7z-compressed", rar: "application/vnd.rar",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm"
};
export function supportFileType(name: string, bytes: Buffer): string {
  const ext = name.split(".").at(-1)?.toLowerCase() || "";
  const mime = formats[ext];
  if (!mime) supportError(400, "Unsupported file format");
  // Only signature-verified raster images may be rendered inline.
  if (mime === "image/jpeg" && !(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff))
    supportError(400, "Invalid JPEG file");
  if (mime === "image/png" && !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    supportError(400, "Invalid PNG file");
  if (mime === "image/gif" && !["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString()))
    supportError(400, "Invalid GIF file");
  if (mime === "image/webp" && !(bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"))
    supportError(400, "Invalid WebP file");
  return mime;
}
export function supportMessageMedia(body: any) {
  if (body?.content !== undefined && typeof body.content !== "string") supportError(400, "Invalid content");
  const attachmentIds = body?.attachmentIds === undefined ? [] : body.attachmentIds;
  if (!Array.isArray(attachmentIds) || attachmentIds.length > 5 ||
      attachmentIds.some(id => typeof id !== "string" || !/^(file-)?[a-f0-9-]{36}$/i.test(id)) ||
      new Set(attachmentIds).size !== attachmentIds.length)
    supportError(400, "Invalid attachmentIds (maximum 5)");
  let location: SupportLocation | undefined;
  if (body?.location !== undefined) {
    const value = body.location;
    if (!value || typeof value.latitude !== "number" || !Number.isFinite(value.latitude) ||
        Math.abs(value.latitude) > 90 || typeof value.longitude !== "number" ||
        !Number.isFinite(value.longitude) || Math.abs(value.longitude) > 180 ||
        (value.label !== undefined && (typeof value.label !== "string" || value.label.length > 200)))
      supportError(400, "Invalid location coordinates");
    location = { latitude: value.latitude, longitude: value.longitude,
      ...(value.label?.trim() ? { label: value.label.trim() } : {}) };
    if (value.accuracyMeters !== undefined) {
      if (typeof value.accuracyMeters !== "number" || !Number.isFinite(value.accuracyMeters) ||
          value.accuracyMeters < 0 || value.accuracyMeters > 100000) supportError(400, "Invalid accuracyMeters");
      location.accuracyMeters = value.accuracyMeters;
    }
    if (value.capturedAt !== undefined) {
      if (typeof value.capturedAt !== "string" || !Number.isFinite(Date.parse(value.capturedAt)))
        supportError(400, "Invalid capturedAt");
      location.capturedAt = new Date(value.capturedAt).toISOString();
    }
  }
  if (!body?.content?.trim() && !attachmentIds.length && !location)
    supportError(400, "A message, attachment or location is required");
  return { attachmentIds: attachmentIds as string[], location };
}
type Owner = (req: express.Request) => SupportIdentity | undefined;
const wrap = (fn: (req: express.Request, res: express.Response) => Promise<unknown>) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => fn(req, res).catch(next);
export function registerSupportMediaRoutes(app: express.Express, prefix: string, owner: Owner) {
  app.post(`${prefix}/:id/attachments`, express.raw({ type: "application/octet-stream", limit: MAX_SUPPORT_FILE_SIZE }),
    wrap(async (req, res) => {
      const identity = owner(req);
      if (!await supportStorage.get(req.params.id, identity)) supportError(404, "Chat not found");
      if (!Buffer.isBuffer(req.body) || !req.body.length) supportError(400, "Send file bytes as application/octet-stream");
      let name: string;
      try { name = decodeURIComponent(req.get("x-file-name") || ""); }
      catch { supportError(400, "Invalid file name"); }
      name = name!.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 180);
      const mime = supportFileType(name, req.body);
      const role: SupportMessage["senderRole"] = !identity ? "support_agent" : identity.userType === "driver" ? "driver" : "user";
      const uploadKey = req.get("x-upload-id") || randomUUID();
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(uploadKey)) supportError(400, "Invalid x-upload-id");
      const prior = await supportStorage.findUpload(req.params.id, role, uploadKey, name, req.body);
      if (prior) return res.status(200).json(prior);
      const blob = await put(`support-files/${randomUUID()}/${name}`, req.body, {
        access: "private", contentType: mime, addRandomSuffix: true
      });
      try {
        const file = await supportStorage.addFile(req.params.id, role, uploadKey, blob.pathname, name, mime, req.body);
        if (file.created === false) await del(blob.pathname);
        res.status(file.created ? 201 : 200).json(file.attachment);
      } catch (error) {
        // An ambiguous database error may have committed this upload.
        if ((error as any)?.status === 409) await del(blob.pathname).catch(() => undefined);
        throw error;
      }
    }));
  app.get(`${prefix}/:id/attachments/:fileId`, wrap(async (req, res) => {
    const identity = owner(req);
    const chat = await supportStorage.get(req.params.id, identity);
    if (!chat) supportError(404, "Chat not found");
    if (!req.params.fileId.startsWith("file-")) {
      if (!chat!.messages.some(message => message.attachments.some(file => file.id === req.params.fileId)))
        supportError(404, "File not found");
      return supportFiles.serve(req.params.fileId, res,
        { userType: chat!.userType, userId: chat!.userId }, Boolean(req.query.download));
    }
    const file = await supportStorage.readFile(req.params.id, req.params.fileId, identity);
    if (!file) supportError(404, "File not found");
    const result = await get(file.blob_path, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200) supportError(404, "File not found");
    const inline = !req.query.download && ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(file.mime_type);
    res.set({
      "Content-Type": file.mime_type,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'"
    });
    const stream = Readable.fromWeb(result.stream as any);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  }));
}
