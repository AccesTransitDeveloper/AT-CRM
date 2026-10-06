import test, { mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerSupportRoutes } from "../server/supportRoutes.js";
import { supportFiles, supportFileType, supportLocation, uploadUuid, MAX_SUPPORT_FILE_BYTES } from "../server/supportFiles.js";
import { supportStorage, supportError } from "../server/supportStorage.js";

test("application support files validate signatures, sizes and safe supported formats", () => {
  assert.equal(supportFileType(Buffer.from("%PDF-test"), "receipt.pdf"), "application/pdf");
  assert.equal(supportFileType(Buffer.from([255,216,255,0]), "photo.jpg"), "image/jpeg");
  assert.equal(supportFileType(Buffer.from([137,80,78,71,13,10,26,10]), "photo.png"), "image/png");
  assert.equal(supportFileType(Buffer.from("GIF89a"), "photo.gif"), "image/gif");
  assert.equal(supportFileType(Buffer.from("hello"), "note.txt"), "text/plain");
  assert.equal(supportFileType(Buffer.from("a,b\n1,2"), "report.csv"), "text/csv");
  for (const ext of ["zip","docx","xlsx","pptx"]) assert.ok(supportFileType(Buffer.from([80,75,3,4]), `document.${ext}`));
  for (const ext of ["doc","xls","ppt"]) assert.ok(supportFileType(Buffer.from([208,207,17,224,161,177,26,225]), `document.${ext}`));
  for (const name of ["../photo.jpg", "photo.html", "photo.svg", "app.exe", "note.js"]) assert.throws(() => supportFileType(Buffer.from("<html>"), name));
  assert.throws(() => supportFileType(Buffer.from("not an image"), "photo.jpg"));
  assert.throws(() => supportFileType(Buffer.alloc(MAX_SUPPORT_FILE_BYTES + 1), "large.txt"));
  assert.throws(() => supportFileType(Buffer.alloc(0), "empty.txt"));
  assert.throws(() => supportFileType(Buffer.from([0xff]), "invalid.txt"));
});
test("application locations and upload UUIDs validate without coercing invalid coordinates", () => {
  const value = { latitude: 40.7, longitude: -74, accuracyMeters: 5, capturedAt: "2026-10-06T12:00:00Z" };
  assert.equal(supportLocation(value)!.capturedAt, "2026-10-06T12:00:00.000Z");
  for (const patch of [{ latitude: 91 }, { longitude: "42" }, { accuracyMeters: -1 }, { capturedAt: "invalid" }])
    assert.throws(() => supportLocation({ ...value, ...patch }));
  assert.equal(uploadUuid("01234567-89ab-4cde-8fab-0123456789ab"), "01234567-89ab-4cde-8fab-0123456789ab");
  assert.throws(() => uploadUuid("invalid"));
});
test("application attachments preserve identity isolation and metadata compatibility", async () => {
  const previousKey = process.env.DRIVER_APPLICATION_API_KEY;
  process.env.DRIVER_APPLICATION_API_KEY = "synthetic-crm-key";
  const fileId = "01234567-89ab-4cde-8fab-0123456789ab";
  const get = mock.method(supportFiles, "get", async (id, owner) => {
    if (id !== fileId || owner?.userType !== "driver" || owner?.userId !== "42") supportError(404, "File not found");
    return { id, file_name: "photo.jpg", mime_type: "image/jpeg", size_bytes: 4 };
  });
  const created: any[] = [];
  const create = mock.method(supportStorage, "create", async (data, staff) => {
    created.push({ data, staff }); return { id: "chat-test" } as any;
  });
  const app = express(); app.use(express.json()); registerSupportRoutes(app);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>(r => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/external/support`;
  const headers = { "x-api-key": "synthetic-crm-key", "Content-Type": "application/json" };
  const body = { userName: "Synthetic Driver", message: "Please review", attachmentIds: [fileId],
    userType: "passenger", userId: "other", senderRole: "support_agent" };
  try {
    assert.equal((await fetch(base + "/driver/42/chats", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status, 401);
    assert.equal((await fetch(base + "/driver/42/chats", { method: "POST", headers, body: JSON.stringify(body) })).status, 201);
    assert.equal(created[0].data.userType, "driver"); assert.equal(created[0].data.userId, "42"); assert.equal(created[0].staff, false);
    assert.deepEqual(created[0].data.attachments, [{ id: fileId, fileName: "photo.jpg", mimeType: "image/jpeg",
      size: 4, fileType: "image/jpeg", sizeBytes: 4 }]);
    assert.equal((await fetch(base + "/passenger/42/chats", { method: "POST", headers, body: JSON.stringify(body) })).status, 404);
    assert.equal((await fetch(base + "/driver/other/chats", { method: "POST", headers, body: JSON.stringify(body) })).status, 404);
    assert.equal((await fetch(base + "/driver/42/chats", { method: "POST", headers,
      body: JSON.stringify({ ...body, attachmentIds: [fileId, fileId] }) })).status, 400);
    assert.equal(created.length, 1);
  } finally {
    get.mock.restore(); create.mock.restore();
    if (previousKey === undefined) delete process.env.DRIVER_APPLICATION_API_KEY;
    else process.env.DRIVER_APPLICATION_API_KEY = previousKey;
    server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));
  }
});
