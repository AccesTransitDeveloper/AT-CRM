import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { randomUUID } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { registerSosRoutes } from "../server/sosRoutes.js";
import { issueDriverSession } from "../server/driverStorageAuth.js";
import { sosLocation, sosTrip } from "../server/sosValidation.js";
import { createSosClient, createSosRequest, startSosLocationTracking } from "../integrations/sos-client.mjs";
import type { SosTrip, SosLocation } from "../src/lib/sosTypes.js";

const sampleTrip = (id: string): SosTrip => ({
  id, tripNumber: "SYNTHETIC-001", status: "on_trip",
  driver: { id: `${id}-driver`, name: "Synthetic Driver", phone: "+1-555-0101", email: "driver@example.invalid" },
  passenger: { id: `${id}-passenger`, name: "Synthetic Passenger", phone: "+1-555-0102" },
  pickupAddress: "Synthetic pickup", dropoffAddress: "Synthetic dropoff",
  vehicle: { plate: "TEST-ONLY", makeModel: "Synthetic vehicle", type: "WAV" },
  fareAmount: 25, currency: "USD", notes: "Synthetic test data only", details: { assistance: "Wheelchair" }
});
const fix = (latitude = 40.7, seconds = 0): SosLocation => ({
  latitude, longitude: -74, accuracyMeters: 5, capturedAt: new Date(Date.now() + seconds * 1000).toISOString()
});
test("SOS strictly validates trip contacts and GPS without inventing a position", () => {
  assert.deepEqual(sosTrip(sampleTrip("test"), "test"), sampleTrip("test"));
  assert.throws(() => sosTrip({ ...sampleTrip("test"), driver: { id: "driver" } }, "test"));
  assert.throws(() => sosTrip(sampleTrip("test"), "other"));
  for (const latitude of [NaN, 91, "40.7", null]) assert.throws(() => sosLocation({ ...fix(), latitude }));
  assert.throws(() => sosLocation({ ...fix(), accuracyMeters: -1 }));
  assert.throws(() => sosLocation({ ...fix(), capturedAt: "2026" }));
  assert.throws(() => sosLocation(fix(40, 121)));
});
test("both-app SDK preserves request IDs and GPS retries, and stops on resolution", async () => {
  const trip = sampleTrip("sdk");
  const payload = createSosRequest(trip);
  const immutableName = payload.trip.driver.name; trip.driver.name = "Mutated";
  assert.equal(payload.trip.driver.name, immutableName);
  const requests: { url: string; init: RequestInit }[] = [];
  const client = createSosClient({ baseUrl: "https://crm.example.invalid", apiKey: "synthetic-sdk-key",
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), init: init! });
      return new Response(JSON.stringify({ id: "sos-test", status: "new" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch });
  await client.raiseSos("driver", "driver/id", payload);
  await client.raiseSos("passenger", "rider id", payload);
  assert.ok(requests[0].url.includes("/driver/driver%2Fid/alerts"));
  assert.ok(requests[1].url.includes("/passenger/rider%20id/alerts"));
  assert.deepEqual(JSON.parse(requests[0].init.body as string), JSON.parse(requests[1].init.body as string));
  let onPosition: PositionCallback = () => {};
  let cleared = false, count = 0;
  const sent: any[] = [];
  const tracking = startSosLocationTracking({
    geolocation: {
      watchPosition: callback => { onPosition = callback; return 7; },
      clearWatch: id => { assert.equal(id, 7); cleared = true; }
    }, onError: () => {}, readSosStatus: async () => ({ status: "resolved" }),
    sendLocation: async sample => { sent.push(sample); if (++count === 1) throw new Error("synthetic network loss"); }
  });
  onPosition({ coords: { latitude: 40.7, longitude: -74, accuracy: 5 }, timestamp: Date.now() } as GeolocationPosition);
  await tracking.flush(); await tracking.flush();
  assert.equal(sent.length, 2); assert.deepEqual(sent[0], sent[1]);
  await tracking.checkStatus(); assert.ok(tracking.stopped); assert.ok(cleared);
  let deniedCleared = false;
  const denied = startSosLocationTracking({
    geolocation: {
      watchPosition: (_position, error) => { error?.({ code: 1, message: "Denied" } as GeolocationPositionError); return 9; },
      clearWatch: id => { assert.equal(id, 9); deniedCleared = true; }
    }, sendLocation: async () => {}
  });
  assert.ok(denied.stopped); assert.ok(deniedCleared);
});
test("persistent SOS: both callers, contact pairing, positions, urgency, staff action and isolation", {
  skip: !process.env.EXTERNAL_DATABASE_URL || !process.env.DRIVER_APPLICATION_API_KEY
}, async () => {
  const marker = `sos-test-${randomUUID()}`; const trip = sampleTrip(marker); const sql = neon(process.env.EXTERNAL_DATABASE_URL!);
  const key = process.env.DRIVER_APPLICATION_API_KEY!;
  const app = express(); app.use(express.json());
  app.post("/api/driver-storage/session", issueDriverSession); registerSosRoutes(app);
  const server = app.listen(0, "127.0.0.1"); await new Promise<void>(r => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  async function req(path: string, method = "GET", body?: unknown, extra?: Record<string, string>) {
    const response = await fetch(base + path, { method, headers: {
      "Content-Type": "application/json", "x-api-key": key, ...extra
    }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  }
  const driver = `/api/external/sos/driver/${trip.driver.id}`;
  const passenger = `/api/external/sos/passenger/${trip.passenger.id}`;
  const payload = createSosRequest(trip, { location: fix(), reason: "Synthetic urgent help" });
  try {
    assert.equal((await fetch(base + "/api/sos/alerts")).status, 401);
    assert.equal((await req("/api/external/sos/passenger/not-owner/alerts", "POST", payload)).status, 404);
    const created = await req(driver + "/alerts", "POST", payload);
    assert.equal(created.status, 201); const alert = created.body;
    assert.equal(alert.callerType, "driver"); assert.equal(alert.trip.passenger.phone, trip.passenger.phone);
    assert.equal(alert.trip.vehicle.plate, "TEST-ONLY"); assert.equal(alert.locations.driver.latitude, 40.7);
    assert.equal(alert.locations.passenger, undefined);
    assert.equal((await req(driver + "/alerts", "POST", payload)).body.id, alert.id);
    assert.equal((await req(driver + "/alerts", "POST", { ...payload, reason: "changed" })).status, 409);
    const taps = await Promise.all(Array.from({ length: 3 }, () => req(driver + "/alerts", "POST",
      { ...payload, requestId: randomUUID() })));
    assert.ok(taps.every(result => result.body.id === alert.id));
    assert.equal((await req(passenger + `/alerts/${alert.id}`)).status, 404);
    assert.equal((await req(`/api/external/sos/driver/not-owner/trips/${trip.id}/location`, "POST",
      { sampleId: randomUUID(), location: fix() })).status, 404);
    const fresh = { sampleId: randomUUID(), location: fix(40.8, 1) };
    assert.equal((await req(passenger + `/trips/${trip.id}/location`, "POST", fresh)).status, 200);
    assert.equal((await req(passenger + `/trips/${trip.id}/location`, "POST", fresh)).status, 200);
    assert.equal((await req(passenger + `/trips/${trip.id}/location`, "POST",
      { ...fresh, location: { ...fresh.location, latitude: 40.9 } })).status, 409);
    assert.equal((await req(passenger + `/trips/${trip.id}/location`, "POST",
      { sampleId: randomUUID(), location: fix(39, -60) })).status, 200);
    const withBoth = await req("/api/sos/alerts/" + alert.id);
    assert.equal(withBoth.body.locations.passenger.latitude, 40.8);
    assert.equal((await req("/api/sos/alerts/" + alert.id, "PATCH",
      { status: "resolved", expectedRevision: 1, assignedTo: "Synthetic Dispatcher", dispatcherNote: "Too early" })).status, 409);
    const acknowledged = await req("/api/sos/alerts/" + alert.id, "PATCH",
      { status: "acknowledged", expectedRevision: 1, assignedTo: "Synthetic Dispatcher" });
    assert.equal(acknowledged.status, 200); assert.equal(acknowledged.body.revision, 2);
    assert.equal((await req("/api/sos/alerts/" + alert.id, "PATCH",
      { status: "acknowledged", expectedRevision: 1, assignedTo: "Other Dispatcher" })).status, 409);
    const secondPress = await req(driver + "/alerts", "POST", { ...payload, requestId: randomUUID() });
    assert.equal(secondPress.status, 201); assert.notEqual(secondPress.body.id, alert.id);
    const passengerPress = await req(passenger + "/alerts", "POST", createSosRequest(trip, { reason: "Passenger SOS" }));
    assert.equal(passengerPress.status, 201); assert.equal(passengerPress.body.callerType, "passenger");
    assert.equal(passengerPress.body.trip.driver.phone, trip.driver.phone);
    assert.equal((await req("/api/sos/alerts/" + alert.id, "PATCH",
      { status: "resolved", expectedRevision: 2, assignedTo: "Synthetic Dispatcher" })).status, 400);
    const closure = { status: "resolved", expectedRevision: 2, assignedTo: "Synthetic Dispatcher", dispatcherNote: "Synthetic response completed" };
    assert.equal((await req("/api/sos/alerts/" + alert.id, "PATCH", closure)).status, 200);
    assert.equal((await req("/api/sos/alerts/" + alert.id, "PATCH", closure)).status, 200);
    assert.equal((await req(driver + `/alerts/${alert.id}/location`, "POST",
      { sampleId: randomUUID(), location: fix() })).status, 409);
    assert.equal((await req(passenger + `/trips/${trip.id}/location`, "POST",
      { sampleId: randomUUID(), location: fix(41, 2) })).status, 200);
    assert.equal((await req("/api/sos/alerts/" + alert.id)).body.locations.passenger.latitude, 40.8);
    assert.equal((await req(driver + "/alerts", "POST", payload)).body.status, "resolved");
    const feed = await req("/api/sos/alerts");
    assert.ok(!feed.body.alerts.some((item: any) => item.id === alert.id));
    assert.ok(feed.body.alerts.some((item: any) => item.id === secondPress.body.id));
    assert.ok((await req("/api/sos/alerts?status=all")).body.alerts.some((item: any) => item.id === alert.id));
    // A fresh application instance reads the exact durable incident from Neon.
    const freshApp = express(); freshApp.use(express.json()); registerSosRoutes(freshApp);
    const freshServer = freshApp.listen(0, "127.0.0.1");
    await new Promise<void>(r => freshServer.once("listening", r));
    try {
      const response = await fetch(`http://127.0.0.1:${(freshServer.address() as any).port}/api/sos/alerts/${alert.id}`, {
        headers: { "x-api-key": key }
      });
      assert.equal((await response.json()).dispatcherNote, closure.dispatcherNote);
    } finally { freshServer.closeAllConnections(); await new Promise<void>(r => freshServer.close(() => r())); }
    const session = await req("/api/driver-storage/session", "POST", { key });
    assert.equal(session.status, 200);
    const sessionResponse = await fetch(base + "/api/driver-storage/session", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key })
    });
    const cookie = sessionResponse.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await fetch(base + driver + "/alerts", { headers: { cookie } })).status, 401);
    assert.equal((await fetch(base + "/api/sos/alerts/" + secondPress.body.id, {
      method: "PATCH", headers: { cookie, Origin: "https://other.example.invalid", "Content-Type": "application/json" },
      body: JSON.stringify({ status: "acknowledged", expectedRevision: 1, assignedTo: "Synthetic" })
    })).status, 403);
    assert.equal((await req("/api/external/sos/trips/" + trip.id, "PUT", {
      trip: { ...trip, status: "completed" }
    })).status, 200);
    assert.equal((await req(passenger + `/trips/${trip.id}/location`, "POST",
      { sampleId: randomUUID(), location: fix() })).status, 409);
    assert.equal((await req(driver + `/alerts/${secondPress.body.id}/location`, "POST",
      { sampleId: randomUUID(), location: fix() })).status, 200);
  } finally {
    await sql`DELETE FROM crm_sos_alerts WHERE trip_id=${marker}`;
    await sql`DELETE FROM crm_sos_locations WHERE trip_id=${marker}`;
    await sql`DELETE FROM crm_sos_trips WHERE id=${marker}`;
    server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));
  }
});
