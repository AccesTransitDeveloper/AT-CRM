import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";
import type { ComplianceDocType } from "../src/types.js";
import { getApplicationDecision } from "../server/driverApplicationReview.js";
import { driverStorage } from "../server/driverStorage.js";
import { registerDriverStorageRoutes } from "../server/driverStorageRoutes.js";

test("staff activation and verification of this application's files are both required", () => {
  const driver = { id: "app-test", status: "active" as const };
  const documents = (["driver_license", "tlc_license", "custom", "registration", "inspection", "insurance"] as ComplianceDocType[])
    .map(docType => ({ driverId: driver.id, docType, status: "verified" as const, fileUrl: "/api/driver-files/synthetic" }));
  assert.equal(getApplicationDecision(driver, documents), "approved");
  assert.equal(getApplicationDecision({ ...driver, status: "applied" }, documents), "pending_review");
  assert.equal(getApplicationDecision(driver, documents.slice(1)), "pending_review");
  assert.equal(getApplicationDecision(driver, [{ ...documents[0], driverId: "other" }, ...documents.slice(1)]), "pending_review");
  assert.equal(getApplicationDecision(driver, [{ ...documents[0], status: "pending_review" }, ...documents.slice(1)]), "pending_review");
  assert.equal(getApplicationDecision({ ...driver, status: "rejected" }, documents), "rejected");
  assert.equal(getApplicationDecision({ ...driver, status: "suspended" }, documents), "rejected");
  assert.equal(getApplicationDecision(driver, [{ ...documents[0], status: "rejected" }, ...documents.slice(1)]), "rejected");
  assert.equal(getApplicationDecision(driver, [{ ...documents[0], status: "expired" }, ...documents.slice(1)]), "rejected");
});

test("external review is key authenticated and exposes only the decision", async () => {
  const previous = process.env.DRIVER_APPLICATION_API_KEY;
  process.env.DRIVER_APPLICATION_API_KEY = "synthetic-test-key";
  const id = "app-00000000-0000-4000-8000-000000000009";
  const lookup = mock.method(driverStorage, "getApplicationReview", async (requested: string) => {
    assert.equal(requested, id);
    return { driver: { id, status: "applied", fullName: "Synthetic Driver" }, documents: [] };
  });
  const app = express();
  registerDriverStorageRoutes(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/external/driver-applications/${id}/review`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal(lookup.mock.callCount(), 0);
    const response = await fetch(url, { headers: { "x-api-key": "synthetic-test-key" } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await response.json(), { id, status: "pending_review", verifiedFiles: [] });
  } finally {
    lookup.mock.restore();
    if (previous === undefined) delete process.env.DRIVER_APPLICATION_API_KEY;
    else process.env.DRIVER_APPLICATION_API_KEY = previous;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
