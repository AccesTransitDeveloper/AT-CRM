import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { MtaClient, MtaServiceError } from "../server/mtaClient.js";
import { publicTrip, publicDriver, assignedDriver, uniqueRecords } from "../server/mtaPublicData.js";
import { registerMtaRoutes } from "../server/mtaRoutes.js";
import { mtaLocation } from "../src/lib/mtaTypes.js";
import { restrictFinancialResponses } from "../server/financialVisibility.js";

const password = "fixture-MTA-password", signingKey = "fixture-MTA-signing-key-not-production";
const staffPassword = "fixture-CRM-dispatch-password";
const timestamp = "2026-10-08T19:00:00.000Z";
const rawDriver = {
  id: 7, externalDriverId: "core-driver-8", name: "Fixture Driver", phone: "+1 555 010 0200",
  vehicle: "WAV", licensePlate: "FIXTURE", tlcLicenseNumber: "TLC-FIXTURE",
  lat: "40.7", lng: "-73.8", locationUpdatedAt: timestamp,
  isAvailable: true, isOnline: true, mtaConsentAccepted: true, coreDocsReady: true,
  activeTripId: null, pushEndpoint: "private-push-credential", createdAt: timestamp, updatedAt: timestamp
};
const rawTrip = {
  id: 101, brokerTripId: "BROKER-FIXTURE-101", broker: "Fixture Broker", status: "pending_match",
  pickupLat: "40.71", pickupLng: "-73.81", pickupAddress: "Fixture Pickup",
  dropoffLat: "40.72", dropoffLng: "-73.82", dropoffAddress: "Fixture Destination",
  passengerName: "Fixture Passenger", passengerPhone: "+1 555 010 0100", insuranceType: "Fixture",
  assignedDriverId: "core-driver-8", assignedDriverName: "Fixture Driver", assignedDriverVehicle: "WAV",
  scheduledTime: timestamp, atOrderId: "AT-FIXTURE-101", fareCents: 2226, copayCents: null,
  partnerConfirmationStatus: null, partnerConfirmationError: null,
  brokerHmacSecret: "private-broker-credential", brokerCallbackUrl: "https://private.example.test/callback",
  commissionCents: 334, createdAt: timestamp, updatedAt: timestamp,
  brokerData: { tripReference: "BROKER-FIXTURE-101", passenger: { name: "Fixture Passenger", phone: "+1 555 010 0100" },
    headers: { Authorization: "private-header" }, hmac: "private-signature",
    commissionRate: 0.15, notes: "Wheelchair pickup.\nAT commission 15%." }
};
function fakeService(integrationCredential = password) {
  const calls: { path: string; method: string; body: any }[] = [];
  let trip = structuredClone(rawTrip);
  let expireNextRead = false, expireNextWrite = false, ambiguousWrite = false, conflict = false;
  let malformedWrite = false, contradictoryAssignment = false;
  const response = (body: any, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
  const fetcher = (async (input: any, options: RequestInit = {}) => {
    const url = new URL(String(input)), path = url.pathname.replace(/^\/api/, ""), method = options.method || "GET";
    assert.equal(url.origin, "https://mta-accessibletransit.com");
    assert.equal(options.redirect, "error", "Never send credentials through redirects");
    const body = options.body ? JSON.parse(String(options.body)) : undefined;
    calls.push({ path, method, body });
    if (path === "/auth/login") {
      if (body.password !== password) return response({ error: "Invalid upstream administrator credential" }, 401);
      return response({}, 200, { "Set-Cookie": "connect.sid=fixture-cookie; Path=/; HttpOnly" });
    }
    assert.equal(new Headers(options.headers).get("Cookie"), "connect.sid=fixture-cookie");
    if (path === "/auth/me") return response({ authenticated: true, role: "administrator" });
    if (method === "GET" && expireNextRead) { expireNextRead = false; return response({}, 401); }
    if (method !== "GET" && expireNextWrite) { expireNextWrite = false; return response({}, 401); }
    if (method === "GET") {
      if (path === "/mta/drivers") return response([rawDriver]);
      if (path === "/mta/trips") {
        const offset = Number(url.searchParams.get("offset") || 0);
        const limit = Number(url.searchParams.get("limit") || 50);
        return response(offset > 0 ? [] : [trip, trip].slice(0, limit));
      }
      if (path === "/mta/trips/101") return response(trip);
      return response({ error: "Not found" }, 404);
    }
    if (conflict) return response({ error: "private-upstream-error" }, 409);
    if (path.endsWith("/assign")) {
      assert.equal(body.driver_id, 7, "Assign uses internal ID, never the external string ID");
      trip = { ...trip, status: "booked", assignedDriverId: contradictoryAssignment ? "other-driver" : rawDriver.externalDriverId,
        partnerConfirmationStatus: "pending" };
    } else if (path.endsWith("/status")) {
      trip = { ...trip, status: body.status };
    } else if (path.endsWith("/rematch")) {
      trip = { ...trip, status: "pending_match", assignedDriverId: null };
    }
    if (ambiguousWrite) throw new TypeError("private-network-error");
    if (malformedWrite) return new Response("<html>Gateway</html>", { headers: { "Content-Type": "text/html" } });
    return response(path.endsWith("/rematch") ? { success: true } : trip);
  }) as typeof fetch;
  return {
    client: new MtaClient({ fetcher, password: () => integrationCredential }), calls,
    setExpireRead: () => { expireNextRead = true; },
    setExpireWrite: () => { expireNextWrite = true; },
    setAmbiguous: () => { ambiguousWrite = true; },
    setConflict: () => { conflict = true; },
    setMalformed: () => { malformedWrite = true; },
    setContradictory: () => { contradictoryAssignment = true; },
    setStatus: (status: string) => { trip = { ...trip, status }; }
  };
}
async function withServer(fn: (context: {
  base: string; cookie: string; service: ReturnType<typeof fakeService>
}) => Promise<void>) {
  const service = fakeService(), app = express();
  app.use(express.json());
  app.use("/api", restrictFinancialResponses);
  registerMtaRoutes(app, { client: service.client,
    credentials: { password: () => staffPassword, signingKey: () => signingKey, integrationPassword: () => password } });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const login = await fetch(`${base}/api/mta/access`, {
      method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ password: staffPassword })
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.getSetCookie()[0];
    assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Path=\/api\/mta/);
    const cookie = setCookie.split(";")[0];
    await fn({ base, cookie, service });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
function headers(base: string, cookie: string) { return { Origin: base, Cookie: cookie, "Content-Type": "application/json" }; }

test("MTA operational projection preserves contacts and namespaces, not callback/push credentials or commission", () => {
  const trip = publicTrip(rawTrip, true), driver = publicDriver(rawDriver);
  const output = JSON.stringify({ trip, driver });
  const arbitrary = publicTrip({ ...rawTrip, brokerData: {
    innocuous: { value: "opaque-upstream-credential", link: "https://example.invalid/callback/opaque-value" },
    unexpected: [{ label: "opaque-header-value" }]
  } }, true);
  assert.equal("brokerData" in arbitrary, false);
  assert.doesNotMatch(JSON.stringify(arbitrary), /opaque-|callback|innocuous|unexpected/);
  assert.doesNotMatch(output, /private-|commission|комисси|15%|pushEndpoint|brokerCallbackUrl|hmac/i);
  assert.equal(trip.source, "at_mta"); assert.equal(trip.sourceKey, "at_mta:trip:101");
  assert.equal(trip.brokerTripId, rawTrip.brokerTripId);
  assert.equal(trip.atOrderId, rawTrip.atOrderId);
  assert.equal(trip.passengerPhone, rawTrip.passengerPhone);
  assert.equal(driver.phone, rawDriver.phone); assert.equal(driver.tlcLicenseNumber, rawDriver.tlcLicenseNumber);
  assert.equal(trip.fareCents, 2226); assert.equal(trip.copayCents, null);
  assert.equal(assignedDriver(trip, [driver])?.id, 7);
  assert.equal(assignedDriver(trip, [{ ...driver, id: 8 }, driver]), null, "Ambiguous external IDs are never paired");
  assert.equal(assignedDriver({ ...trip, assignedDriverId: "7" }, [driver]), null, "Internal/external IDs are not interchangeable");
  assert.equal(uniqueRecords([rawTrip, rawTrip], value => publicTrip(value)).length, 1);
  assert.equal(rawTrip.commissionCents, 334, "Projection does not mutate stored/upstream records");
});

test("MTA GPS uses the actual driver timestamp, flags offline/stale/unknown time, never uses route as passenger GPS", () => {
  const driver = publicDriver(rawDriver), now = Date.parse(timestamp) + 60000;
  assert.equal(mtaLocation(driver, now)?.stale, false);
  assert.equal(mtaLocation(driver, now + 180000)?.stale, true);
  assert.equal(mtaLocation({ ...driver, locationUpdatedAt: null }, now)?.stale, true);
  assert.equal(mtaLocation({ ...driver, isOnline: false }, now)?.stale, true);
  assert.equal(mtaLocation({ ...driver, lat: "" }, now), null);
  assert.equal(mtaLocation({ ...driver, lat: "91" }, now), null);
  assert.equal(mtaLocation({ ...driver, lat: 40.7, lng: -73.8 } as any, now)?.stale, false, "Unexpected numeric coordinates do not crash the view");
  assert.equal(mtaLocation({ ...driver, lat: undefined } as any, now), null);
  assert.equal(mtaLocation({ ...driver, lat: {} } as any, now), null);
  assert.equal(mtaLocation(null, now), null);
});

test("MTA reads coalesce and reconnect expired sessions; writes are never retried automatically", async () => {
  const service = fakeService();
  await Promise.all([service.client.request("/mta/drivers"), service.client.request("/mta/drivers")]);
  assert.equal(service.calls.filter(call => call.path === "/auth/login").length, 1);
  assert.equal(service.calls.filter(call => call.path === "/mta/drivers").length, 1);
  service.client.invalidate(); service.setExpireRead();
  await service.client.request("/mta/drivers");
  assert.equal(service.calls.filter(call => call.path === "/auth/login").length, 2);
  service.setExpireWrite();
  await assert.rejects(service.client.request("/mta/trips/101/assign", "POST", { driver_id: 7 }),
    (error: any) => error instanceof MtaServiceError && error.status === 401);
  assert.equal(service.calls.filter(call => call.path.endsWith("/assign")).length, 1);
});

test("MTA login is independent of mobile API keys/demo roles and signed sessions resist tampering/CSRF", async () => {
  await assert.rejects(fakeService(staffPassword).client.authenticate(),
    (error: any) => error instanceof MtaServiceError, "CRM staff credentials cannot authenticate at AT MTA");
  await withServer(async ({ base, cookie, service }) => {
    const rejected = await fetch(`${base}/api/mta/access`, {
      method: "POST", headers: headers(base, ""), body: JSON.stringify({ password })
    });
    assert.equal(rejected.status, 401, "The upstream administrator password is not a CRM staff credential");
    assert.doesNotMatch(JSON.stringify(service.calls), new RegExp(staffPassword), "Staff passwords never reach AT MTA");
    // The fake upstream explicitly rejects any password except its own administrator credential.
    const upstream = await service.client.request("/auth/me");
    assert.equal(upstream.authenticated, true);
    const denied = await fetch(`${base}/api/mta/trips`, { headers: { "x-user-role": "admin", "x-api-key": "mobile-driver-key" } });
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).code, "MTA_STAFF_AUTH_REQUIRED");
    assert.match(denied.headers.get("cache-control")!, /private, no-store/);
    const tampered = await fetch(`${base}/api/mta/trips`, { headers: { Cookie: cookie + "x" } });
    assert.equal(tampered.status, 401);
    const crossOrigin = await fetch(`${base}/api/mta/trips/101/assign`, {
      method: "POST", headers: headers("https://attacker.example.test", cookie), body: JSON.stringify({ driver_id: 7 })
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal(service.calls.filter(call => call.path.endsWith("/assign")).length, 0);
    const logout = await fetch(`${base}/api/mta/access`, { method: "DELETE", headers: headers(base, cookie) });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get("set-cookie")!, /Expires=Thu, 01 Jan 1970/);
  });
});

test("real CRM MTA handlers paginate, deduplicate and expose the exact assigned contact/operational detail", async () => {
  await withServer(async ({ base, cookie, service }) => {
    const response = await fetch(`${base}/api/mta/trips?limit=2&offset=0&broker=Fixture%20Broker`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.equal(page.trips.length, 1); assert.equal(page.nextOffset, 2); assert.equal(page.pollIntervalMs, 60000);
    assert.doesNotMatch(JSON.stringify(page), /commission|private-|pushEndpoint/i);
    const detail = await (await fetch(`${base}/api/mta/trips/101`, { headers: { Cookie: cookie } })).json();
    assert.equal(detail.driver.id, 7); assert.equal(detail.driver.externalDriverId, detail.trip.assignedDriverId);
    assert.equal(detail.trip.partnerConfirmationStatus, null, "No invented partner confirmation");
    assert.equal("brokerData" in detail.trip, false);
    const next = await (await fetch(`${base}/api/mta/trips?limit=2&offset=2`, { headers: { Cookie: cookie } })).json();
    assert.equal(next.trips.length, 0); assert.equal(next.nextOffset, null);
    for (const params of ["limit=0", "offset=-1", "limit=1000", "status[]=booked"])
      assert.equal((await fetch(`${base}/api/mta/trips?${params}`, { headers: { Cookie: cookie } })).status, 400);
    assert.ok(service.calls.some(call => call.path === "/mta/drivers"));
  });
});

test("dispatcher assignment/status/rematch are verified upstream before success; booked replacement and financial edits are rejected", async () => {
  await withServer(async ({ base, cookie, service }) => {
    const mutate = (operation: string, body?: any) => fetch(`${base}/api/mta/trips/101/${operation}`, {
      method: operation === "status" ? "PATCH" : "POST", headers: headers(base, cookie),
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    assert.equal((await mutate("assign", { driver_id: "core-driver-8" })).status, 400);
    const assigned = await mutate("assign", { driver_id: 7 });
    assert.equal(assigned.status, 200);
    const data = await assigned.json();
    assert.equal(data.trip.status, "booked"); assert.equal(data.driver.id, 7);
    assert.equal(data.trip.partnerConfirmationStatus, "pending", "Local booking is not broker confirmation");
    assert.equal((await mutate("assign", { driver_id: 7 })).status, 409);
    assert.equal((await mutate("rematch")).status, 409);
    assert.equal((await mutate("status", { status: "trip_completed" })).status, 409);
    assert.equal((await mutate("status", { status: "driver_arrived", total_fare_cents: 2226 })).status, 400);
    for (const status of ["driver_arrived", "trip_started", "trip_completed"]) {
      const changed = await mutate("status", { status });
      assert.equal(changed.status, 200); assert.equal((await changed.json()).trip.status, status);
    }
    assert.equal((await mutate("status", { status: "cancelled" })).status, 409);
    service.setStatus("offered");
    const rematched = await mutate("rematch");
    assert.equal(rematched.status, 200);
    const queued = await rematched.json();
    assert.equal(queued.trip.status, "pending_match"); assert.equal(queued.driver, null);
  });
});

test("upstream conflicts are visible, no optimistic success or leaking raw upstream errors", async () => {
  await withServer(async ({ base, cookie, service }) => {
    service.setConflict();
    const response = await fetch(`${base}/api/mta/trips/101/assign`, {
      method: "POST", headers: headers(base, cookie), body: JSON.stringify({ driver_id: 7 })
    });
    assert.equal(response.status, 409);
    assert.doesNotMatch(JSON.stringify(await response.json()), /private-/);
    const detail = await (await fetch(`${base}/api/mta/trips/101`, { headers: { Cookie: cookie } })).json();
    assert.equal(detail.trip.status, "pending_match");
    assert.equal(service.calls.filter(call => call.path.endsWith("/assign")).length, 1);
  });
});

test("ambiguous or malformed mutation responses require reconciliation, never replay or claim success", async () => {
  for (const failure of ["network", "html", "contradiction"]) {
    await withServer(async ({ base, cookie, service }) => {
      if (failure === "network") service.setAmbiguous();
      if (failure === "html") service.setMalformed();
      if (failure === "contradiction") service.setContradictory();
      const response = await fetch(`${base}/api/mta/trips/101/assign`, {
        method: "POST", headers: headers(base, cookie), body: JSON.stringify({ driver_id: 7 })
      });
      assert.ok(response.status >= 400);
      assert.equal((await response.json()).code, "MTA_WRITE_OUTCOME_UNKNOWN");
      assert.equal(service.calls.filter(call => call.path.endsWith("/assign")).length, 1);
      const actual = await (await fetch(`${base}/api/mta/trips/101`, { headers: { Cookie: cookie } })).json();
      assert.equal(actual.trip.status, "booked", "Refresh reconciles a write applied before response failure");
    });
  }
});
