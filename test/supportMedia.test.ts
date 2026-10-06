import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { del } from "@vercel/blob";
import { createApp } from "../server.js";
import { supportFileType, supportMessageMedia } from "../server/supportMedia.js";

test("support media validates coordinates, formats, inline image signatures and message limits", () => {
  assert.deepEqual(supportMessageMedia({ location: { latitude: 0, longitude: 0 } }),
    { attachmentIds: [], location: { latitude: 0, longitude: 0 } });
  for (const body of [
    {}, { content: 42 }, { attachmentIds: "wrong" }, { attachmentIds: Array(6).fill(`file-${randomUUID()}`) },
    { location: { latitude: 91, longitude: 0 } }, { location: { latitude: 0, longitude: -181 } },
    { location: { latitude: "40", longitude: 0 } }, { location: { latitude: NaN, longitude: 0 } }
  ]) assert.throws(() => supportMessageMedia(body), (error: any) => error.status === 400);
  for (const name of ["script.html", "picture.svg", "run.exe", "script.js"])
    assert.throws(() => supportFileType(name, Buffer.from("test")), (error: any) => error.status === 400);
  assert.throws(() => supportFileType("fake.png", Buffer.from("<script>")), (error: any) => error.status === 400);
  assert.equal(supportFileType("notes.csv", Buffer.from("a,b")), "text/csv");
  assert.equal(supportFileType("notes.docx", Buffer.from("PK")), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
});

const configured = Boolean(process.env.EXTERNAL_DATABASE_URL && process.env.DRIVER_APPLICATION_API_KEY && process.env.BLOB_READ_WRITE_TOKEN);
test("private support files and locations: both directions, isolation, notes, retries, downloads and persistence",
  { skip: !configured }, async () => {
    const marker = `support-media-test-${randomUUID()}`;
    const sql = neon(process.env.EXTERNAL_DATABASE_URL!);
    const key = process.env.DRIVER_APPLICATION_API_KEY!;
    let server: Server;
    let base: string;
    async function start() {
      server = createApp().listen(0, "127.0.0.1");
      await once(server, "listening");
      base = `http://127.0.0.1:${(server.address() as any).port}`;
    }
    async function stop() {
      await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
    }
    async function req(path: string, method = "GET", data?: object) {
      const r = await fetch(base + path, { method, headers: { "x-api-key": key, "Content-Type": "application/json" },
        ...(data ? { body: JSON.stringify(data) } : {}) });
      return { status: r.status, data: await r.json() };
    }
    async function upload(prefix: string, name: string, bytes: Buffer, uploadId = randomUUID()) {
      const r = await fetch(base + prefix + "/attachments", { method: "POST", headers: {
        "x-api-key": key, "Content-Type": "application/octet-stream", "x-file-name": encodeURIComponent(name),
        "x-upload-id": uploadId }, body: bytes });
      return { status: r.status, data: await r.json() };
    }
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6Y/0AAAAASUVORK5CYII=", "base64");
    const fileBytes = Buffer.from("a,b\n1,2\n");
    await start();
    try {
      const prefix = `/api/external/support/driver/${marker}/chats`;
      const chat = await req(prefix, "POST", { userName: "Synthetic media user", message: "Media test" });
      assert.equal(chat.status, 201);
      const customer = prefix + "/" + chat.data.id;
      const staff = "/api/support/tickets/" + chat.data.id;
      const location = { latitude: 40.7128, longitude: -74.006, label: "Synthetic pickup" };
      const first = await req(customer + "/messages", "POST", { content: "", location, clientMessageId: "location-1" });
      assert.equal(first.status, 201);
      assert.deepEqual(first.data.messages.at(-1).location, location);
      const replay = await req(customer + "/messages", "POST", { content: "", location, clientMessageId: "location-1" });
      assert.equal(replay.data.messages.length, first.data.messages.length);
      assert.equal((await req(customer + "/messages", "POST", {
        location: { ...location, latitude: 41 }, clientMessageId: "location-1"
      })).status, 409);
      assert.equal((await req(customer + "/messages", "POST", { content: 3 })).status, 400);
      assert.equal((await upload(customer, "run.exe", Buffer.from("test"))).status, 400);
      assert.equal((await upload(customer, "fake.png", Buffer.from("not PNG"))).status, 400);
      assert.equal((await upload(customer, "big.txt", Buffer.alloc(4 * 1024 * 1024 + 1))).status, 413);
      const uploadId = randomUUID();
      const photo = await upload(customer, "фото.png", png, uploadId);
      assert.equal(photo.status, 201);
      assert.equal(photo.data.mimeType, "image/png");
      assert.equal(photo.data.size, png.length);
      const duplicatePhoto = await upload(customer, "фото.png", png, uploadId);
      assert.equal(duplicatePhoto.status, 200);
      assert.equal(duplicatePhoto.data.id, photo.data.id);
      assert.equal((await upload(customer, "фото.png", Buffer.concat([png, Buffer.from("changed")]), uploadId)).status, 409);
      const csv = await upload(customer, "table.csv", fileBytes);
      assert.equal(csv.status, 201);
      const sent = await req(customer + "/messages", "POST", {
        attachmentIds: [photo.data.id, csv.data.id], location, clientMessageId: "files-1"
      });
      assert.equal(sent.status, 201);
      assert.deepEqual(sent.data.messages.at(-1).attachments.map((a: any) => a.id), [photo.data.id, csv.data.id]);
      const filesReplay = await req(customer + "/messages", "POST", {
        attachmentIds: [photo.data.id, csv.data.id], location, clientMessageId: "files-1"
      });
      assert.equal(filesReplay.data.messages.length, sent.data.messages.length);
      assert.equal((await req(customer + "/messages", "POST", {
        attachmentIds: [csv.data.id], location, clientMessageId: "files-1"
      })).status, 409);
      const downloaded = await fetch(base + customer + "/attachments/" + photo.data.id, { headers: { "x-api-key": key } });
      assert.equal(downloaded.status, 200);
      assert.match(downloaded.headers.get("content-disposition")!, /^inline/);
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), png);
      const asFile = await fetch(base + staff + "/attachments/" + csv.data.id, { headers: { "x-api-key": key } });
      assert.equal(asFile.status, 200);
      assert.match(asFile.headers.get("content-disposition")!, /^attachment/);
      assert.deepEqual(Buffer.from(await asFile.arrayBuffer()), fileBytes);
      assert.equal((await fetch(base + staff + "/attachments/" + photo.data.id)).status, 401);
      const passenger = `/api/external/support/passenger/${marker}/chats/${chat.data.id}`;
      assert.equal((await req(passenger + "/attachments/" + photo.data.id)).status, 404);
      assert.equal((await upload(passenger, "file.txt", fileBytes)).status, 404);
      const second = await req(prefix, "POST", { userName: "Synthetic media user", message: "Second chat" });
      assert.equal((await req(prefix + "/" + second.data.id + "/messages", "POST", { attachmentIds: [photo.data.id] })).status, 404);
      const secret = await upload(staff, "private.txt", Buffer.from("PRIVATE NOTE FILE"));
      assert.equal(secret.status, 201);
      // Unsent staff drafts and private note attachments are both inaccessible externally.
      assert.equal((await req(customer + "/attachments/" + secret.data.id)).status, 404);
      assert.equal((await req(staff + "/messages", "POST", {
        content: "", attachmentIds: [secret.data.id], location, isInternalNote: true
      })).status, 201);
      const publicChat = await req(customer);
      assert.ok(!JSON.stringify(publicChat.data).includes(secret.data.id));
      assert.equal((await req(customer + "/attachments/" + secret.data.id)).status, 404);
      const answerFile = await upload(staff, "reply.pdf", Buffer.from("%PDF-1.4\nSynthetic document\n%%EOF"));
      assert.equal(answerFile.status, 201);
      assert.equal((await req(staff + "/messages", "POST", {
        attachmentIds: [answerFile.data.id], clientMessageId: "answer-1"
      })).status, 201);
      assert.equal((await fetch(base + customer + "/attachments/" + answerFile.data.id, { headers: { "x-api-key": key } })).status, 200);
      await stop(); await start();
      const restored = await req(customer);
      assert.ok(restored.data.messages.some((m: any) => m.attachments.some((a: any) => a.id === photo.data.id)));
      assert.ok(restored.data.messages.some((m: any) => m.location?.label === location.label));
      assert.ok(!JSON.stringify(restored.data).includes("blob_path"));
      // Preserve the parallel application's pre-chat upload API and field aliases.
      const legacyPath = `/api/external/support/driver/${marker}/files`;
      const legacyUpload = await fetch(base + legacyPath, { method: "POST", headers: {
        "x-api-key": key, "Content-Type": "application/octet-stream",
        "x-file-name": "application.txt", "x-upload-id": randomUUID()
      }, body: fileBytes });
      assert.equal(legacyUpload.status, 201);
      const legacyFile = await legacyUpload.json();
      assert.equal(legacyFile.fileType, "text/plain");
      assert.equal(legacyFile.sizeBytes, fileBytes.length);
      const legacyLocation = { latitude: 40.7, longitude: -74, accuracyMeters: 8, capturedAt: "2026-10-06T12:00:00.000Z" };
      const legacyChat = await req(prefix, "POST", {
        userName: "Synthetic legacy app user", message: "Application file",
        attachmentIds: [legacyFile.id], location: legacyLocation, requestId: "legacy-create"
      });
      assert.equal(legacyChat.status, 201);
      assert.deepEqual(legacyChat.data.messages[0].location, legacyLocation);
      assert.equal(legacyChat.data.messages[0].attachments[0].mimeType, "text/plain");
      assert.equal((await req(prefix, "POST", {
        userName: "Synthetic legacy app user", message: "Application file",
        attachmentIds: [legacyFile.id], location: legacyLocation, requestId: "legacy-create"
      })).data.id, legacyChat.data.id);
      assert.equal((await req(prefix, "POST", {
        userName: "Synthetic legacy app user", message: "Application file",
        attachmentIds: [], location: legacyLocation, requestId: "legacy-create"
      })).status, 409);
      assert.equal((await req(customer + "/messages", "POST", {
        attachmentIds: [legacyFile.id], location: legacyLocation, clientMessageId: "legacy-message"
      })).status, 201);
      assert.equal((await fetch(base + legacyPath + "/" + legacyFile.id, { headers: { "x-api-key": key } })).status, 200);
      assert.equal((await req(`/api/external/support/passenger/${marker}/files/${legacyFile.id}`)).status, 404);
    } finally {
      await stop();
      const files = await sql`SELECT f.blob_path FROM crm_support_chat_files f JOIN crm_support_tickets t ON t.id=f.ticket_id WHERE t.external_user_id=${marker}`;
      const legacy = await sql`SELECT blob_path FROM crm_support_application_files WHERE user_id=${marker}`;
      await sql`DELETE FROM crm_support_tickets WHERE external_user_id=${marker}`;
      await sql`DELETE FROM crm_support_application_files WHERE user_id=${marker}`;
      for (const file of [...files, ...legacy]) await del(file.blob_path);
    }
  });
