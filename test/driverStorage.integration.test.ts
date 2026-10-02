import test from "node:test";
import assert from "node:assert/strict";
import { neon } from "@neondatabase/serverless";
import { del } from "@vercel/blob";
import { createApp } from "../server.js";
import { driverStorage } from "../server/driverStorage.js";
import { db } from "../server/db.js";
import { syncEngine } from "../server/syncEngine.js";
import type { Server } from "node:http";
import { once } from "node:events";

const configured = Boolean(process.env.EXTERNAL_DATABASE_URL && process.env.BLOB_READ_WRITE_TOKEN && process.env.DRIVER_APPLICATION_API_KEY);
test("real private file and application survive fresh server/cache, with durable edit, review and delete", { skip: !configured }, async () => {
  let server: Server | undefined, driverId = "", fileId = "";
  const realSync = syncEngine.syncDrivers;
  // Test only this request's CRM-owned records; upstream integration has separate contract tests.
  syncEngine.syncDrivers = async () => ({ created: 0, updated: 0, total: 0 });
  const keyHeaders = { "x-api-key": process.env.DRIVER_APPLICATION_API_KEY! };
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");
  async function start() {
    server = createApp().listen(0, "127.0.0.1"); await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as any).port}`;
  }
  async function stop() {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
  }
  try {
    let base = await start();
    const noAuth = await fetch(`${base}/api/external/driver-applications`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
    });
    assert.equal(noAuth.status, 401);
    const invalid = await fetch(`${base}/api/external/driver-files`, {
      method: "POST", headers: { ...keyHeaders, "Content-Type": "application/octet-stream" }, body: "<html>not a PDF</html>"
    });
    assert.equal(invalid.status, 400);
    const uploaded = await fetch(`${base}/api/external/driver-files`, {
      method: "POST", headers: { ...keyHeaders, "Content-Type": "application/octet-stream", "x-file-name": "storage-integration-test.pdf" }, body: pdf
    });
    assert.equal(uploaded.status, 201, "Private Blob upload must succeed");
    const asset = await uploaded.json(); fileId = asset.id;
    const made = await fetch(`${base}/api/external/driver-applications`, {
      method: "POST", headers: { ...keyHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "Storage integration test", phone: "TEST-NOT-A-PHONE", status: "active", documents: { driverLicense: asset.fileUrl } })
    });
    assert.equal(made.status, 201);
    const application = (await made.json()).driver; driverId = application.id;
    assert.equal(application.status, "applied");
    assert.equal(application.documents.driverLicense, asset.fileUrl);
    assert.equal((await fetch(`${base}${asset.fileUrl}`)).status, 401);
    await stop();
    db.deleteDriver(driverId); db.hydrateDriverStorage([], []);
    base = await start();
    const restored = await fetch(`${base}/api/drivers/${driverId}`, { headers: keyHeaders });
    assert.equal(restored.status, 200);
    assert.equal((await restored.json()).documents.driverLicense, asset.fileUrl);
    const downloaded = await fetch(`${base}${asset.fileUrl}`, { headers: keyHeaders });
    assert.equal(downloaded.status, 200);
    assert.ok(Buffer.from(await downloaded.arrayBuffer()).equals(pdf));
    const edited = await fetch(`${base}/api/drivers/${driverId}`, {
      method: "PUT", headers: { ...keyHeaders, "Content-Type": "application/json" }, body: '{"notes":"Persisted test note"}'
    });
    assert.equal(edited.status, 200);
    const docsResponse = await fetch(`${base}/api/compliance/documents?driverId=${driverId}`, { headers: keyHeaders });
    const documents = await docsResponse.json();
    assert.equal(documents.length, 1);
    const reviewed = await fetch(`${base}/api/compliance/documents/${documents[0].id}/verify`, {
      method: "PUT", headers: { ...keyHeaders, "Content-Type": "application/json" }, body: '{"status":"verified"}'
    });
    assert.equal(reviewed.status, 200);
    const durable = await driverStorage.load();
    assert.equal(durable.drivers.find(d => d.id === driverId)?.notes, "Persisted test note");
    assert.equal(durable.documents.find(d => d.id === documents[0].id)?.status, "verified");
    const deleted = await fetch(`${base}/api/drivers/${driverId}`, { method: "DELETE", headers: keyHeaders });
    assert.equal(deleted.status, 200);
    assert.equal((await driverStorage.load()).drivers.some(d => d.id === driverId), false);
  } finally {
    await stop(); syncEngine.syncDrivers = realSync;
    if (driverId) await driverStorage.deleteDriver(driverId);
    if (fileId) {
      const file = await driverStorage.getFile(fileId);
      if (file) await del(file.blob_path);
      const sql = neon(process.env.EXTERNAL_DATABASE_URL!);
      await sql`DELETE FROM crm_driver_files WHERE id = ${fileId}::uuid`;
    }
  }
});