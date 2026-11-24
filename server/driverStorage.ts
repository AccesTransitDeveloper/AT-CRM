import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import type { Driver, ComplianceDocument } from "../src/types.js";

function sqlClient() {
  if (!process.env.EXTERNAL_DATABASE_URL) throw new Error("Driver database is not configured");
  return neon(process.env.EXTERNAL_DATABASE_URL);
}

let schemaReady: Promise<void> | undefined;
export async function ensureDriverSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const sql = sqlClient();
      await sql.transaction([
        sql`CREATE TABLE IF NOT EXISTS crm_driver_applications (
          id text PRIMARY KEY, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now())`,
        sql`CREATE TABLE IF NOT EXISTS crm_driver_files (
          id uuid PRIMARY KEY, blob_path text NOT NULL UNIQUE, file_name text NOT NULL,
          mime_type text NOT NULL, size_bytes integer NOT NULL CHECK (size_bytes > 0),
          created_at timestamptz NOT NULL DEFAULT now())`,
        sql`CREATE TABLE IF NOT EXISTS crm_driver_documents (
          id text PRIMARY KEY, driver_id text NOT NULL, payload jsonb NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now())`,
        sql`CREATE INDEX IF NOT EXISTS crm_driver_documents_driver_idx ON crm_driver_documents(driver_id)`,
        sql`CREATE UNIQUE INDEX IF NOT EXISTS crm_driver_documents_type_idx
          ON crm_driver_documents (driver_id, (payload->>'docType'))`
      ]);
    })().catch(error => { schemaReady = undefined; throw error; });
  }
  await schemaReady;
}

export const driverStorage = {
  async getApplicationReview(id: string) {
    await ensureDriverSchema();
    const sql = sqlClient();
    const [rows] = await sql.transaction([
      sql`SELECT a.payload AS application,
        (SELECT COALESCE(jsonb_agg(d.payload), '[]'::jsonb)
         FROM crm_driver_documents d WHERE d.driver_id = a.id) AS documents
        FROM crm_driver_applications a WHERE a.id = ${id}`,
    ]);
    if (!rows[0]) return;
    return { driver: rows[0].application as Driver, documents: rows[0].documents as ComplianceDocument[] };
  },
  async load() {
    await ensureDriverSchema();
    const sql = sqlClient();
    const [drivers, documents] = await sql.transaction([
      sql`SELECT payload FROM crm_driver_applications ORDER BY created_at DESC`,
      sql`SELECT payload FROM crm_driver_documents ORDER BY updated_at DESC`
    ]);
    return {
      drivers: drivers.map(row => row.payload as Driver),
      documents: documents.map(row => row.payload as ComplianceDocument)
    };
  },
  async saveDriver(driver: Driver) {
    await ensureDriverSchema();
    const sql = sqlClient();
    await sql`INSERT INTO crm_driver_applications (id, payload) VALUES (${driver.id}, ${JSON.stringify(driver)}::jsonb)
      ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = now()`;
    return driver;
  },
  async createApplication(driver: Driver, documents: ComplianceDocument[]) {
    await ensureDriverSchema();
    const sql = sqlClient();
    await sql.transaction([
      sql`INSERT INTO crm_driver_applications (id, payload) VALUES (${driver.id}, ${JSON.stringify(driver)}::jsonb)`,
      ...documents.map(doc => sql`INSERT INTO crm_driver_documents (id, driver_id, payload)
        VALUES (${doc.id}, ${doc.driverId}, ${JSON.stringify(doc)}::jsonb)`)
    ]);
  },
  async deleteDriver(id: string) {
    await ensureDriverSchema();
    const sql = sqlClient();
    await sql.transaction([
      sql`DELETE FROM crm_driver_documents WHERE driver_id = ${id}`,
      sql`DELETE FROM crm_driver_applications WHERE id = ${id}`
    ]);
  },
  async saveDocument(doc: ComplianceDocument, original?: ComplianceDocument) {
    const sql = sqlClient();
    if (original) {
      const updated = await sql`UPDATE crm_driver_documents SET payload = ${JSON.stringify(doc)}::jsonb, updated_at = now()
        WHERE id = ${doc.id} AND payload = ${JSON.stringify(original)}::jsonb RETURNING id`;
      if (!updated.length) throw Object.assign(new Error("Document changed in another session. Refresh and retry."), { status: 409 });
    } else {
      try {
        await sql`INSERT INTO crm_driver_documents (id, driver_id, payload)
          VALUES (${doc.id}, ${doc.driverId}, ${JSON.stringify(doc)}::jsonb)`;
      } catch (error: any) {
        if (error.code === "23505") throw Object.assign(new Error("Document changed in another session. Refresh and retry."), { status: 409 });
        throw error;
      }
    }
    return doc;
  },
  async deleteDocument(id: string) {
    const sql = sqlClient();
    const rows = await sql`DELETE FROM crm_driver_documents WHERE id = ${id} RETURNING id`;
    return rows.length > 0;
  },
  async addFile(path: string, name: string, mime: string, size: number) {
    await ensureDriverSchema();
    const sql = sqlClient();
    const id = randomUUID();
    await sql`INSERT INTO crm_driver_files (id, blob_path, file_name, mime_type, size_bytes)
      VALUES (${id}, ${path}, ${name}, ${mime}, ${size})`;
    return { id, fileUrl: `/api/driver-files/${id}`, fileName: name, fileType: mime, sizeBytes: size };
  },
  async getFile(id: string) {
    await ensureDriverSchema();
    if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
    const sql = sqlClient();
    const rows = await sql`SELECT * FROM crm_driver_files WHERE id = ${id}::uuid`;
    return rows[0];
  },
  async validateFileUrl(url: unknown, photo = false) {
    if (typeof url !== "string" || !/^\/api\/driver-files\/[0-9a-f-]{36}$/i.test(url)) {
      throw new Error("Upload the file to private storage first; external URLs are not accepted");
    }
    const file = await this.getFile(url.split("/").pop()!);
    if (!file || (photo && !String(file.mime_type).startsWith("image/"))) throw new Error("Invalid uploaded file");
    return file;
  }
};