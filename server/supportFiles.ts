// Compatibility for the application's pre-chat, identity-scoped file API.
import { neon } from "@neondatabase/serverless";
import { createHash, randomUUID } from "node:crypto";
import { put, get, del } from "@vercel/blob";
import { Readable } from "node:stream";
import type { Response } from "express";
import { supportError, type SupportIdentity } from "./supportStorage.js";
import type { SupportAttachment, SupportLocation } from "../src/lib/supportTypes.js";

export const MAX_SUPPORT_FILE_BYTES = 4 * 1024 * 1024;
let ready: Promise<void> | undefined;
function sqlClient() {
  if (!process.env.EXTERNAL_DATABASE_URL) supportError(503, "Support storage is not configured");
  return neon(process.env.EXTERNAL_DATABASE_URL!);
}
async function schema() {
  if (!ready) ready = (async () => {
    const sql = sqlClient();
    await sql.transaction([
      sql`CREATE TABLE IF NOT EXISTS crm_support_application_files (
        id uuid PRIMARY KEY, user_type text NOT NULL, user_id text NOT NULL,
        upload_id uuid NOT NULL, blob_path text NOT NULL, file_name text NOT NULL,
        mime_type text NOT NULL, size_bytes integer NOT NULL, content_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_type,user_id,upload_id))`,
      sql`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
          AND table_name='crm_support_files' AND column_name='upload_id') THEN
          INSERT INTO crm_support_application_files
            SELECT id,user_type,user_id,upload_id,blob_path,file_name,mime_type,size_bytes,content_hash,created_at
            FROM crm_support_files ON CONFLICT DO NOTHING;
        END IF;
      END $$`
    ]);
  })().catch(error => { ready = undefined; throw error; });
  await ready;
}
export function uploadUuid(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
    supportError(400, "A UUID v4 upload ID is required");
  return value as string;
}
export function supportFileType(bytes: Buffer, name: string): string {
  if (!bytes.length || bytes.length > MAX_SUPPORT_FILE_BYTES) supportError(413, "Files must be between 1 byte and 4 MiB");
  if (!name || name.length > 180 || /[\x00-\x1f\x7f/\\]/.test(name)) supportError(400, "Invalid file name");
  const ext = name.split(".").pop()!.toLowerCase();
  const starts = (signature: number[]) => bytes.subarray(0, signature.length).equals(Buffer.from(signature));
  if (["jpg", "jpeg"].includes(ext) && starts([255, 216, 255])) return "image/jpeg";
  if (ext === "png" && starts([137, 80, 78, 71, 13, 10, 26, 10])) return "image/png";
  if (ext === "webp" && bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (ext === "gif" && ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString())) return "image/gif";
  if (ext === "pdf" && bytes.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  const zipped: Record<string, string> = {
    zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  };
  if (zipped[ext] && (starts([80, 75, 3, 4]) || starts([80, 75, 5, 6]) || starts([80, 75, 7, 8]))) return zipped[ext];
  const office: Record<string, string> = { doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint" };
  if (office[ext] && starts([208, 207, 17, 224, 161, 177, 26, 225])) return office[ext];
  if (["txt", "csv"].includes(ext) && !bytes.includes(0)) {
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { supportError(400, "Text files must be UTF-8"); }
    return ext === "csv" ? "text/csv" : "text/plain";
  }
  supportError(400, "Unsupported file format or signature");
}
function attachment(row: any): SupportAttachment {
  return { id: row.id, fileName: row.file_name, mimeType: row.mime_type, size: Number(row.size_bytes),
    fileType: row.mime_type, sizeBytes: Number(row.size_bytes) };
}
export function supportLocation(value: unknown): SupportLocation | undefined {
  if (value === undefined || value === null) return undefined;
  const v = value as SupportLocation;
  if (!v || typeof v !== "object" || !Number.isFinite(v.latitude) || Math.abs(v.latitude) > 90 ||
      !Number.isFinite(v.longitude) || Math.abs(v.longitude) > 180 ||
      typeof v.accuracyMeters !== "number" || !Number.isFinite(v.accuracyMeters) || v.accuracyMeters < 0 ||
      v.accuracyMeters > 100000 || typeof v.capturedAt !== "string" || !Number.isFinite(Date.parse(v.capturedAt)))
    supportError(400, "Invalid location");
  return { latitude: v.latitude, longitude: v.longitude, accuracyMeters: v.accuracyMeters,
    capturedAt: new Date(v.capturedAt!).toISOString() };
}
export const supportFiles = {
  async get(id: string, owner?: SupportIdentity) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) supportError(404, "File not found");
    await schema(); const sql = sqlClient();
    const rows = await sql`SELECT * FROM crm_support_application_files WHERE id=${id}::uuid AND
      (${owner?.userType || null}::text IS NULL OR (user_type=${owner?.userType || null} AND user_id=${owner?.userId || null}))`;
    if (!rows[0]) supportError(404, "File not found");
    return rows[0];
  },
  async upload(owner: SupportIdentity, bytes: Buffer, name: string, uploadId: string): Promise<SupportAttachment> {
    const mime = supportFileType(bytes, name); uploadUuid(uploadId); await schema(); const sql = sqlClient();
    const hash = createHash("sha256").update(bytes).digest("hex");
    const verify = (row: any) => {
      if (row.content_hash !== hash || row.file_name !== name || row.mime_type !== mime)
        supportError(409, "Upload ID was already used for a different file");
      return attachment(row);
    };
    const existing = await sql`SELECT * FROM crm_support_application_files WHERE user_type=${owner.userType} AND user_id=${owner.userId} AND upload_id=${uploadId}::uuid`;
    if (existing[0]) return verify(existing[0]);
    const blob = await put(`support-files/${randomUUID()}/${name}`, bytes, { access: "private", contentType: mime, addRandomSuffix: true });
    // A DB timeout may have committed. Retain the Blob until the outcome is known.
    await sql`INSERT INTO crm_support_application_files(id,user_type,user_id,upload_id,blob_path,file_name,mime_type,size_bytes,content_hash)
      VALUES (${randomUUID()}::uuid,${owner.userType},${owner.userId},${uploadId}::uuid,${blob.pathname},${name},${mime},${bytes.length},${hash})
      ON CONFLICT(user_type,user_id,upload_id) DO NOTHING`;
    const saved = await sql`SELECT * FROM crm_support_application_files WHERE user_type=${owner.userType} AND user_id=${owner.userId} AND upload_id=${uploadId}::uuid`;
    if (saved[0].blob_path !== blob.pathname) await del(blob.pathname).catch(() => undefined);
    return verify(saved[0]);
  },
  async resolve(value: unknown, owner: SupportIdentity): Promise<SupportAttachment[]> {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 5 || value.some(v => typeof v !== "string") || new Set(value).size !== value.length)
      supportError(400, "Supply up to five distinct attachment IDs");
    return Promise.all(value.map(async id => attachment(await this.get(id, owner))));
  },
  async serve(id: string, res: Response, owner?: SupportIdentity, download = false) {
    const row = await this.get(id, owner);
    const blob = await get(row.blob_path, { access: "private", useCache: false });
    if (!blob || blob.statusCode !== 200) supportError(404, "File not found");
    res.set({ "Content-Type": row.mime_type,
      "Content-Disposition": `${!download && row.mime_type.startsWith("image/") ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" });
    const stream = Readable.fromWeb(blob.stream as any);
    stream.on("error", () => res.destroy()); stream.pipe(res);
  }
};
