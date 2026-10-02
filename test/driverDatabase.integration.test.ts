import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { driverStorage } from "../server/driverStorage.js";
import { syncEngine } from "../server/syncEngine.js";
import { db } from "../server/db.js";
import { once } from "node:events";

test("Neon applications persist after cache loss, edits and status changes; deletion persists", {
  skip: !process.env.EXTERNAL_DATABASE_URL || !process.env.DRIVER_APPLICATION_API_KEY
}, async () => {
  const headers = { "x-api-key": process.env.DRIVER_APPLICATION_API_KEY!, "Content-Type": "application/json" };
  const originalSync = syncEngine.syncDrivers;
  syncEngine.syncDrivers = async () => ({ created: 0, updated: 0, total: 0 });
  const server = createApp().listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  let id = "";
  try {
    const badInput = await fetch(`${base}/api/external/driver-applications`, { method: "POST", headers, body: '{"fullName":""}' });
    assert.equal(badInput.status, 400);
    const created = await fetch(`${base}/api/external/driver-applications`, {
      method: "POST", headers, body: '{"fullName":"Database persistence check","phone":"TEST-NOT-REAL","vehicleType":"WAV","status":"active"}'
    });
    assert.equal(created.status, 201);
    const driver = (await created.json()).driver; id = driver.id;
    assert.equal(driver.status, "applied"); assert.equal(driver.isWheelchairAccessible, true);
    assert.deepEqual(driver.documents, { driverLicense: "", insurance: "", registration: "" });
    db.deleteDriver(id);
    const restored = await fetch(`${base}/api/drivers/${id}`, { headers });
    assert.equal(restored.status, 200); assert.equal((await restored.json()).id, id);
    const edited = await fetch(`${base}/api/drivers/${id}`, { method: "PUT", headers, body: '{"notes":"Saved in Neon"}' });
    assert.equal(edited.status, 200);
    const status = await fetch(`${base}/api/drivers/${id}/status`, { method: "POST", headers, body: '{"status":"under_review"}' });
    assert.equal(status.status, 200);
    const stored = (await driverStorage.load()).drivers.find(d => d.id === id)!;
    assert.equal(stored.notes, "Saved in Neon"); assert.equal(stored.status, "under_review");
    assert.equal((await fetch(`${base}/api/drivers/${id}`, { method: "DELETE", headers })).status, 200);
    assert.equal((await fetch(`${base}/api/drivers/${id}`, { headers })).status, 404);
  } finally {
    syncEngine.syncDrivers = originalSync;
    if (id) { await driverStorage.deleteDriver(id); db.deleteDriver(id); }
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});