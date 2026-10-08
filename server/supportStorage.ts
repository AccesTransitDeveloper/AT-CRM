import { neon } from "@neondatabase/serverless";
import { randomUUID, createHash } from "node:crypto";
import { classifySupportMessage } from "./supportClassification.js";
import type { NewSupportChat, SupportAttachment, SupportChat, SupportLocation, SupportMessage, SupportUserType } from "../src/lib/supportTypes.js";
import { supportFiles } from "./supportFiles.js";

export interface SupportIdentity { userType: SupportUserType; userId: string }
export function supportError(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
function client() {
  if (!process.env.EXTERNAL_DATABASE_URL) supportError(503, "Support database is not configured");
  return neon(process.env.EXTERNAL_DATABASE_URL!);
}
let schemaReady: Promise<void> | undefined;
async function ensureSchema() {
  if (!schemaReady) schemaReady = (async () => {
    const sql = client();
    await sql.transaction([
      sql`CREATE TABLE IF NOT EXISTS crm_support_tickets (
        id text PRIMARY KEY, user_type text NOT NULL CHECK (user_type IN ('driver','passenger')),
        external_user_id text NOT NULL, request_key text, payload jsonb NOT NULL,
        support_read_sequence bigint NOT NULL DEFAULT 0, client_read_sequence bigint NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`,
      sql`CREATE TABLE IF NOT EXISTS crm_support_messages (
        id text PRIMARY KEY, ticket_id text NOT NULL REFERENCES crm_support_tickets(id) ON DELETE CASCADE,
        sequence bigserial UNIQUE, sender_name text NOT NULL,
        sender_role text NOT NULL CHECK (sender_role IN ('driver','user','support_agent')),
        content text NOT NULL, is_internal_note boolean NOT NULL DEFAULT false,
        client_message_id text, created_at timestamptz NOT NULL DEFAULT clock_timestamp())`,
      sql`ALTER TABLE crm_support_messages ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb`,
      sql`ALTER TABLE crm_support_messages ADD COLUMN IF NOT EXISTS location jsonb`,
      sql`CREATE TABLE IF NOT EXISTS crm_support_chat_files (
        id text PRIMARY KEY, ticket_id text NOT NULL REFERENCES crm_support_tickets(id) ON DELETE CASCADE,
        sender_role text NOT NULL, upload_key text NOT NULL, blob_path text NOT NULL,
        file_name text NOT NULL, mime_type text NOT NULL, size integer NOT NULL, sha256 text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(ticket_id,sender_role,upload_key))`,
      sql`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
          AND table_name='crm_support_files' AND column_name='upload_key') THEN
          INSERT INTO crm_support_chat_files
            SELECT id,ticket_id,sender_role,upload_key,blob_path,file_name,mime_type,size,sha256,created_at
            FROM crm_support_files ON CONFLICT DO NOTHING;
        END IF;
      END $$`,
      sql`CREATE UNIQUE INDEX IF NOT EXISTS crm_support_request_unique
        ON crm_support_tickets(user_type, external_user_id, request_key) WHERE request_key IS NOT NULL`,
      sql`CREATE UNIQUE INDEX IF NOT EXISTS crm_support_message_unique
        ON crm_support_messages(ticket_id, sender_role, client_message_id) WHERE client_message_id IS NOT NULL`,
      sql`CREATE INDEX IF NOT EXISTS crm_support_identity_idx ON crm_support_tickets(user_type, external_user_id)`,
      sql`CREATE INDEX IF NOT EXISTS crm_support_message_order_idx ON crm_support_messages(ticket_id, sequence)`
      ,sql`CREATE TABLE IF NOT EXISTS crm_support_push_outbox (
        event_id text PRIMARY KEY REFERENCES crm_support_messages(id) ON DELETE CASCADE,
        state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','accepted','suppressed')),
        created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz)`,
      sql`CREATE INDEX IF NOT EXISTS crm_support_push_pending ON crm_support_push_outbox(created_at)
        WHERE state='pending'`,
      // The trigger participates in the message transaction: even attachment-only
      // replies survive a crashed HTTP request and cannot miss their push event.
      sql`CREATE OR REPLACE FUNCTION crm_support_enqueue_push() RETURNS trigger AS $$
        BEGIN
          IF NEW.sender_role='support_agent' AND NOT NEW.is_internal_note AND EXISTS(
            SELECT 1 FROM crm_support_tickets WHERE id=NEW.ticket_id AND user_type='passenger') THEN
            INSERT INTO crm_support_push_outbox(event_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
          END IF;
          RETURN NEW;
        END; $$ LANGUAGE plpgsql`,
      sql`DROP TRIGGER IF EXISTS crm_support_enqueue_push_trigger ON crm_support_messages`,
      sql`CREATE TRIGGER crm_support_enqueue_push_trigger AFTER INSERT ON crm_support_messages
        FOR EACH ROW EXECUTE FUNCTION crm_support_enqueue_push()`
    ]);
  })().catch(error => { schemaReady = undefined; throw error; });
  await schemaReady;
}
function message(row: any): SupportMessage {
  return {
    id: row.id, sequence: Number(row.sequence), senderName: row.sender_name, senderRole: row.sender_role,
    content: row.content, timestamp: new Date(row.created_at).toISOString(), isInternalNote: row.is_internal_note,
    attachments: (row.attachments || []).map((file: any) => ({
      ...file, mimeType: file.mimeType || file.fileType, size: file.size ?? file.sizeBytes,
      fileType: file.fileType || file.mimeType, sizeBytes: file.sizeBytes ?? file.size
    })), ...(row.location ? { location: row.location } : {}),
    ...(row.client_message_id ? { clientMessageId: row.client_message_id } : {})
  };
}
function chat(row: any, external: boolean): SupportChat {
  return {
    ...row.payload, id: row.id, userType: row.user_type, userId: row.external_user_id,
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
    assignedTo: external ? "" : row.payload.assignedTo,
    unreadBySupport: external ? 0 : Number(row.support_unread || 0),
    unreadByClient: Number(row.client_unread || 0), lastMessage: row.last_message || "",
    messages: [], hasMoreMessages: false
  };
}
export const supportStorage = {
  async pendingPushes(eventId?: string) {
    await ensureSchema(); const sql = client();
    // Canonical ownership comes from the ticket, never an incoming callback.
    await sql`UPDATE crm_support_push_outbox o SET state='suppressed',completed_at=now()
      FROM crm_support_messages m,crm_support_tickets t
      WHERE o.event_id=m.id AND m.ticket_id=t.id AND o.state='pending' AND
        (t.payload->>'status' IN ('resolved','closed') OR m.sequence<=t.client_read_sequence
         OR o.created_at<now()-interval '7 days')`;
    const rows = await sql`SELECT m.id AS "eventId",m.ticket_id AS "chatId",
      t.external_user_id AS "ownerId",m.sequence::text AS sequence
      FROM crm_support_push_outbox o JOIN crm_support_messages m ON m.id=o.event_id
      JOIN crm_support_tickets t ON t.id=m.ticket_id
      WHERE o.state='pending' AND t.user_type='passenger'
        AND m.sender_role='support_agent' AND NOT m.is_internal_note
        AND (${eventId || null}::text IS NULL OR o.event_id=${eventId || null})
      ORDER BY o.created_at LIMIT 100`;
    return rows;
  },
  async acknowledgePush(eventId: string) {
    await ensureSchema(); const sql = client();
    await sql`UPDATE crm_support_push_outbox SET state='accepted',completed_at=now()
      WHERE event_id=${eventId} AND state='pending'`;
  },
  async findUpload(ticketId: string, role: string, key: string, name: string, bytes: Buffer): Promise<SupportAttachment | undefined> {
    await ensureSchema(); const sql = client();
    const rows = await sql`SELECT * FROM crm_support_chat_files WHERE ticket_id=${ticketId} AND sender_role=${role} AND upload_key=${key}`;
    if (!rows[0]) return undefined;
    if (rows[0].file_name !== name || rows[0].sha256 !== createHash("sha256").update(bytes).digest("hex"))
      supportError(409, "x-upload-id was already used for a different file");
    return fileMetadata(rows[0]);
  },
  async addFile(ticketId: string, role: string, key: string, path: string, name: string, mime: string, bytes: Buffer) {
    await ensureSchema(); const sql = client(); const id = `file-${randomUUID()}`;
    const rows = await sql`INSERT INTO crm_support_chat_files (id,ticket_id,sender_role,upload_key,blob_path,file_name,mime_type,size,sha256)
      VALUES (${id},${ticketId},${role},${key},${path},${name},${mime},${bytes.length},${createHash("sha256").update(bytes).digest("hex")})
      ON CONFLICT DO NOTHING RETURNING id`;
    return { created: rows.length > 0, attachment: (await this.findUpload(ticketId, role, key, name, bytes))! };
  },
  async readFile(ticketId: string, fileId: string, identity?: SupportIdentity) {
    await ensureSchema(); const sql = client();
    const role = identity?.userType === "driver" ? "driver" : "user";
    const rows = await sql`SELECT f.* FROM crm_support_chat_files f WHERE f.ticket_id=${ticketId} AND f.id=${fileId}
      AND (${!identity} OR f.sender_role=${role} OR EXISTS (
        SELECT 1 FROM crm_support_messages m WHERE m.ticket_id=f.ticket_id AND NOT m.is_internal_note
        AND m.attachments @> ${JSON.stringify([{ id: fileId }])}::jsonb))`;
    return rows[0];
  },
  async list(identity?: SupportIdentity): Promise<SupportChat[]> {
    await ensureSchema(); const sql = client(); const external = Boolean(identity);
    const rows = await sql`SELECT t.*,
      (SELECT count(*) FROM crm_support_messages m WHERE m.ticket_id=t.id AND m.sender_role IN ('user','driver')
        AND m.sequence>t.support_read_sequence) AS support_unread,
      (SELECT count(*) FROM crm_support_messages m WHERE m.ticket_id=t.id AND m.sender_role='support_agent'
        AND NOT m.is_internal_note AND m.sequence>t.client_read_sequence) AS client_unread,
      (SELECT coalesce(nullif(m.content,''),CASE WHEN m.location IS NOT NULL THEN 'Location' ELSE 'Attachment' END) FROM crm_support_messages m WHERE m.ticket_id=t.id
        AND (${external}=false OR NOT m.is_internal_note) ORDER BY m.sequence DESC LIMIT 1) AS last_message
      FROM crm_support_tickets t
      WHERE (${identity?.userType || null}::text IS NULL OR
        (t.user_type=${identity?.userType || null} AND t.external_user_id=${identity?.userId || null}))
      ORDER BY t.updated_at DESC, t.id`;
    return rows.map(row => chat(row, external));
  },
  async get(id: string, identity?: SupportIdentity, before?: number): Promise<SupportChat | undefined> {
    await ensureSchema(); const sql = client(); const external = Boolean(identity);
    const rows = await sql`SELECT t.*,
      (SELECT count(*) FROM crm_support_messages m WHERE m.ticket_id=t.id AND m.sender_role IN ('user','driver')
        AND m.sequence>t.support_read_sequence) AS support_unread,
      (SELECT count(*) FROM crm_support_messages m WHERE m.ticket_id=t.id AND m.sender_role='support_agent'
        AND NOT m.is_internal_note AND m.sequence>t.client_read_sequence) AS client_unread,
      (SELECT coalesce(nullif(m.content,''),CASE WHEN m.location IS NOT NULL THEN 'Location' ELSE 'Attachment' END) FROM crm_support_messages m WHERE m.ticket_id=t.id
        AND (${external}=false OR NOT m.is_internal_note) ORDER BY m.sequence DESC LIMIT 1) AS last_message
      FROM crm_support_tickets t WHERE t.id=${id} AND
      (${identity?.userType || null}::text IS NULL OR
        (t.user_type=${identity?.userType || null} AND t.external_user_id=${identity?.userId || null}))`;
    if (!rows[0]) return undefined;
    const messages = await sql`SELECT * FROM crm_support_messages WHERE ticket_id=${id}
      AND (${external}=false OR NOT is_internal_note)
      AND (${before || null}::bigint IS NULL OR sequence<${before || null})
      ORDER BY sequence DESC LIMIT 101`;
    const result = chat(rows[0], external);
    result.hasMoreMessages = messages.length > 100;
    result.messages = messages.slice(0, 100).reverse().map(message);
    return result;
  },
  async create(data: NewSupportChat, staff: boolean): Promise<SupportChat> {
    await ensureSchema(); const sql = client();
    const id = `chat-${randomUUID()}`;
    const initial = classifySupportMessage(data.message);
    const payload = {
      ...initial, ticketNumber: `SUP-${randomUUID().slice(0, 8).toUpperCase()}`,
      userName: data.userName, userContact: data.userContact || "", relatedOrderId: data.relatedOrderId,
      classificationMethod: "first_message_rules", status: "open", assignedTo: "Support Desk"
    };
    const role = staff ? "support_agent" : data.userType === "driver" ? "driver" : "user";
    await sql.transaction([
      sql`INSERT INTO crm_support_tickets (id,user_type,external_user_id,request_key,payload)
        VALUES (${id},${data.userType},${data.userId},${data.requestId || null},${JSON.stringify(payload)}::jsonb)
        ON CONFLICT DO NOTHING`,
      sql`INSERT INTO crm_support_messages (id,ticket_id,sender_name,sender_role,content,attachments,location)
        SELECT ${`msg-${randomUUID()}`},id,${staff ? "AT Support Agent" : data.userName},${role},${data.message},
          ${JSON.stringify(data.attachments || [])}::jsonb,${data.location ? JSON.stringify(data.location) : null}::jsonb
        FROM crm_support_tickets WHERE id=${id}`
    ]);
    let actualId = id;
    if (data.requestId) {
      const existing = await sql`SELECT id FROM crm_support_tickets WHERE user_type=${data.userType}
        AND external_user_id=${data.userId} AND request_key=${data.requestId}`;
      actualId = existing[0].id;
      const first = await sql`SELECT content,attachments,location FROM crm_support_messages WHERE ticket_id=${actualId}
        ORDER BY sequence LIMIT 1`;
      if (first[0].content !== data.message) supportError(409, "requestId was already used for a different message");
      if (JSON.stringify(first[0].attachments.map((file: SupportAttachment) => file.id)) !== JSON.stringify((data.attachments || []).map(file => file.id)) ||
          JSON.stringify(first[0].location ? normalizeLocation(first[0].location) : null) !== JSON.stringify(data.location || null))
        supportError(409, "requestId was already used for different attachments or location");
    }
    return (await this.get(actualId, staff ? undefined : data))!;
  },
  async update(id: string, updates: object): Promise<SupportChat> {
    await ensureSchema(); const sql = client();
    const rows = await sql`UPDATE crm_support_tickets SET payload=payload || ${JSON.stringify(updates)}::jsonb,
      updated_at=clock_timestamp() WHERE id=${id} RETURNING id`;
    if (!rows.length) supportError(404, "Chat not found");
    return (await this.get(id))!;
  },
  async addMessage(id: string, data: {
    content: string; senderName: string; senderRole: SupportMessage["senderRole"];
    isInternalNote: boolean; clientMessageId?: string;
    attachmentIds?: string[]; location?: SupportLocation;
  }, identity?: SupportIdentity): Promise<SupportChat> {
    const ticket = await this.get(id, identity);
    if (!ticket) supportError(404, "Chat not found");
    const sql = client(); const messageId = `msg-${randomUUID()}`;
    const scopedIds = (data.attachmentIds || []).filter(fileId => fileId.startsWith("file-"));
    const files = scopedIds.length ? await sql`SELECT * FROM crm_support_chat_files
      WHERE ticket_id=${id} AND sender_role=${data.senderRole} AND id=ANY(${scopedIds}::text[])` : [];
    if (files.length !== scopedIds.length) supportError(404, "Attachment not found or not owned by sender");
    const legacyFiles = await supportFiles.resolve((data.attachmentIds || []).filter(fileId => !fileId.startsWith("file-")),
      { userType: ticket!.userType, userId: ticket!.userId });
    const attachments = (data.attachmentIds || []).map(fileId =>
      fileId.startsWith("file-") ? fileMetadata(files.find(file => file.id === fileId)) : legacyFiles.find(file => file.id === fileId)!);
    const isClient = data.senderRole !== "support_agent";
    await sql.transaction([
      sql`INSERT INTO crm_support_messages (id,ticket_id,sender_name,sender_role,content,is_internal_note,client_message_id,attachments,location)
        VALUES (${messageId},${id},${data.senderName},${data.senderRole},${data.content},${data.isInternalNote},${data.clientMessageId || null},
          ${JSON.stringify(attachments)}::jsonb,${data.location ? JSON.stringify(data.location) : null}::jsonb)
        ON CONFLICT DO NOTHING`,
      sql`UPDATE crm_support_tickets SET updated_at=clock_timestamp(),
        payload=jsonb_set(payload,'{status}',to_jsonb(CASE
          WHEN ${isClient} AND payload->>'status' IN ('resolved','closed') THEN 'open'
          WHEN NOT ${isClient} AND NOT ${data.isInternalNote} AND payload->>'status'='open' THEN 'in_progress'
          ELSE payload->>'status' END)) WHERE id=${id}
          AND EXISTS(SELECT 1 FROM crm_support_messages WHERE id=${messageId})`
    ]);
    if (data.clientMessageId) {
      const prior = await sql`SELECT content,is_internal_note,attachments,location FROM crm_support_messages WHERE ticket_id=${id}
        AND sender_role=${data.senderRole} AND client_message_id=${data.clientMessageId}`;
      if (prior[0].content !== data.content || prior[0].is_internal_note !== data.isInternalNote ||
          JSON.stringify(prior[0].attachments.map((file: SupportAttachment) => file.id)) !== JSON.stringify(data.attachmentIds || []) ||
          JSON.stringify(prior[0].location ? normalizeLocation(prior[0].location) : null) !== JSON.stringify(data.location || null))
        supportError(409, "clientMessageId was already used for a different message");
    }
    return (await this.get(id, identity))!;
  },
  async markRead(id: string, throughSequence: number, identity?: SupportIdentity) {
    if (!await this.get(id, identity)) supportError(404, "Chat not found");
    const sql = client();
    if (identity) await sql`UPDATE crm_support_tickets SET client_read_sequence=greatest(client_read_sequence,
      least(${throughSequence}::bigint,(SELECT coalesce(max(sequence),0) FROM crm_support_messages WHERE ticket_id=${id})))
      WHERE id=${id}`;
    else await sql`UPDATE crm_support_tickets SET support_read_sequence=greatest(support_read_sequence,
      least(${throughSequence}::bigint,(SELECT coalesce(max(sequence),0) FROM crm_support_messages WHERE ticket_id=${id})))
      WHERE id=${id}`;
  }
};
function fileMetadata(row: any): SupportAttachment {
  return { id: row.id, fileName: row.file_name, mimeType: row.mime_type, size: row.size,
    fileType: row.mime_type, sizeBytes: row.size };
}
function normalizeLocation(value: SupportLocation): SupportLocation {
  return { latitude: value.latitude, longitude: value.longitude, ...(value.label ? { label: value.label } : {}),
    ...(value.accuracyMeters !== undefined ? { accuracyMeters: value.accuracyMeters } : {}),
    ...(value.capturedAt ? { capturedAt: value.capturedAt } : {}) };
}