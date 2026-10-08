import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";
import { ensureSosSchema, sosStorage } from "../server/sosStorage.js";
import { registerSosRetentionRoutes } from "../server/sosRetentionRoutes.js";
import { retentionStatement, runSosGpsRetention, runScheduledSosGpsRetention, SOS_GPS_RETENTION_POLICY } from "../server/sosRetention.js";

test("Vercel config remains valid JSON and preserves daily cron and existing API rewrite", () => {
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.ok(config.crons.some((job: any) => job.path === "/api/cron/sos-gps-retention" && job.schedule === "0 3 * * *"));
  assert.ok(config.rewrites.some((route: any) => route.source === "/api/(.*)" && route.destination === "/api/index"));
  assert.equal(config.functions["api/index.ts"].maxDuration, 30);
});

test("approved policy is fixed; dry-run shares selection but contains no DELETE", () => {
  assert.equal(SOS_GPS_RETENTION_POLICY.days, 30);
  assert.equal(SOS_GPS_RETENTION_POLICY.closedSos, "indefinite");
  assert.match(retentionStatement(true), /interval '720 hours'/);
  assert.ok(!/\bDELETE\b/i.test(retentionStatement(true)));
  assert.match(retentionStatement(false), /DELETE FROM crm_sos_locations/);
  assert.equal(retentionStatement(true).split("), selected")[0], retentionStatement(false).split("), selected")[0]);
});

test("scheduled cleanup drains batches, but dry-run stays non-destructive and single-pass", async () => {
  let calls = 0;
  const run: typeof runSosGpsRetention = async options => {
    calls++;
    return { dryRun: options?.dryRun !== false, policy: SOS_GPS_RETENTION_POLICY,
      serverTime: "2026-10-09T00:00:00.000Z", cutoff: "2026-09-09T00:00:00.000Z",
      eligibleInBatch: 2, deleted: options?.dryRun === false ? 2 : 0, hasMore: calls < 3 };
  };
  const preview = await runScheduledSosGpsRetention({}, run);
  assert.equal(calls, 1); assert.equal(preview.deleted, 0); assert.equal(preview.hasMore, true);
  calls = 0;
  const result = await runScheduledSosGpsRetention({ dryRun: false }, run);
  assert.equal(result.batches, 3); assert.equal(result.deleted, 6); assert.equal(result.hasMore, false);
});

test("cron rejects application keys, missing config and unsafe query/mode before touching storage", async () => {
  const previousSecret = process.env.CRON_SECRET, previousMode = process.env.SOS_GPS_RETENTION_MODE;
  const calls: boolean[] = [];
  const app = express(); registerSosRetentionRoutes(app, async options => {
    calls.push(options?.dryRun ?? true);
    return { dryRun: options?.dryRun ?? true, policy: SOS_GPS_RETENTION_POLICY,
      serverTime: "2026-10-09T00:00:00.000Z", cutoff: "2026-09-09T00:00:00.000Z",
      eligibleInBatch: 1, deleted: options?.dryRun ? 0 : 1, hasMore: false };
  });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as any).port}/api/cron/sos-gps-retention`;
  const fakeSecret = "synthetic-test-only-scheduler-secret";
  try {
    delete process.env.CRON_SECRET;
    assert.equal((await fetch(url)).status, 503);
    process.env.CRON_SECRET = fakeSecret;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { "x-api-key": fakeSecret } })).status, 401);
    assert.equal((await fetch(url, { headers: { Authorization: "Bearer wrong" } })).status, 401);
    for (const suffix of ["?dryRun=false", "?days=1", "?dryRun=true&dryRun=true"]) {
      assert.equal((await fetch(url + suffix, { headers: { Authorization: `Bearer ${fakeSecret}` } })).status, 400);
    }
    process.env.SOS_GPS_RETENTION_MODE = "typo";
    const response = await fetch(url, { headers: { Authorization: `Bearer ${fakeSecret}` } });
    assert.equal(response.status, 503);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    assert.equal((await fetch(url, { method: "POST" })).status, 404);
    assert.equal(calls.length, 0);
    delete process.env.SOS_GPS_RETENTION_MODE;
    const headers = { Authorization: `Bearer ${fakeSecret}` };
    assert.equal((await (await fetch(url, { headers })).json()).dryRun, true);
    process.env.SOS_GPS_RETENTION_MODE = "execute";
    assert.equal((await (await fetch(url + "?dryRun=true", { headers })).json()).dryRun, true);
    assert.equal((await (await fetch(url, { headers })).json()).dryRun, false);
    assert.deepEqual(calls, [true, true, false]);
  } finally {
    if (previousSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = previousSecret;
    if (previousMode === undefined) delete process.env.SOS_GPS_RETENTION_MODE; else process.env.SOS_GPS_RETENTION_MODE = previousMode;
    server.closeAllConnections(); await new Promise<void>(r => server.close(() => r()));
  }
});

test("Neon cleanup protects trips/SOS, snapshots and receipts; dry-run, boundaries, repeats and concurrent SOS", {
  skip: !process.env.EXTERNAL_DATABASE_URL
}, async () => {
  const sql = neon(process.env.EXTERNAL_DATABASE_URL!);
  const marker = `retention-test-${randomUUID()}`;
  const cases = ["eligible", "active", "unknown", "new", "acknowledged", "recent-close", "missing-snapshot",
    "bad-snapshot", "recent-trip", "recent-received", "recent-captured", "boundary", "concurrent"];
  const ids = cases.map(name => `${marker}-${name}`);
  const id = (name: string) => `${marker}-${name}`;
  const snapshot = { driver: { latitude: 40.7, longitude: -74, capturedAt: "2026-01-01T00:00:00.000Z",
    receivedAt: "2026-01-01T00:00:01.000Z", accuracyMeters: 7 } };
  const tripPayload = {
    status: "completed",
    driver: { id: "synthetic-driver", name: "Synthetic", phone: "+1-555-0101" },
    passenger: { id: "synthetic-passenger", name: "Synthetic", phone: "+1-555-0102" },
    pickupAddress: "Synthetic pickup", dropoffAddress: "Synthetic dropoff"
  };
  await ensureSosSchema();
  try {
    for (const name of cases) {
      const trip = { ...tripPayload, id: id(name),
        status: name === "active" ? "on_trip" : name === "unknown" ? "unknown" : "completed" };
      await sql`INSERT INTO crm_sos_trips(id,payload,updated_at)
        VALUES(${trip.id},${JSON.stringify(trip)}::jsonb,clock_timestamp()-interval '31 days')`;
      await sql`INSERT INTO crm_sos_locations(trip_id,user_type,user_id,sample_id,payload_hash,payload,captured_at,received_at)
        VALUES(${trip.id},'driver','synthetic-driver',${randomUUID()}::uuid,'synthetic-hash',
          ${JSON.stringify(snapshot.driver)}::jsonb,clock_timestamp()-interval '31 days',clock_timestamp()-interval '31 days')`;
      if (["eligible", "new", "acknowledged", "recent-close", "missing-snapshot", "bad-snapshot"].includes(name)) {
        const status = ["new", "acknowledged"].includes(name) ? name : "resolved";
        await sql`INSERT INTO crm_sos_alerts(id,request_id,caller_type,caller_id,trip_id,snapshot,
          reason,status,assigned_to,dispatcher_note,resolved_at,resolved_locations)
          VALUES(${`${trip.id}-alert`},${randomUUID()}::uuid,'driver','synthetic-driver',${trip.id},
            ${JSON.stringify(trip)}::jsonb,'Synthetic reason',${status},'Synthetic dispatcher','Synthetic resolution',
            clock_timestamp()-interval '31 days',
            ${name === "missing-snapshot" ? null : JSON.stringify(name === "bad-snapshot" ? [] : snapshot)}::jsonb)`;
      }
    }
    await sql`UPDATE crm_sos_alerts SET resolved_at=clock_timestamp() WHERE trip_id=${id("recent-close")}`;
    await sql`UPDATE crm_sos_trips SET updated_at=clock_timestamp() WHERE id=${id("recent-trip")}`;
    await sql`UPDATE crm_sos_locations SET received_at=clock_timestamp() WHERE trip_id=${id("recent-received")}`;
    await sql`UPDATE crm_sos_locations SET captured_at=clock_timestamp() WHERE trip_id=${id("recent-captured")}`;
    // Keep these out of the broad synthetic-scope check until their isolated checks.
    await sql`UPDATE crm_sos_trips SET payload=jsonb_set(payload,'{status}','"on_trip"') WHERE id=ANY(${[id("boundary"), id("concurrent")]}::text[])`;
    const receiptId = randomUUID();
    await sql`INSERT INTO crm_sos_requests(caller_type,caller_id,request_id,payload_hash,alert_id)
      VALUES('driver','synthetic-driver',${receiptId}::uuid,'synthetic-hash',${id("eligible") + "-alert"})`;
    const before = await sosStorage.get(id("eligible") + "-alert");
    const preview = await runSosGpsRetention({ tripIds: ids });
    assert.equal(preview.dryRun, true); assert.equal(preview.deleted, 0);
    assert.equal(preview.eligibleInBatch, 1);
    const countsBefore = await sql`SELECT count(*)::int AS count FROM crm_sos_locations WHERE trip_id=ANY(${ids}::text[])`;
    assert.equal(countsBefore[0].count, cases.length);
    const cleaned = await runSosGpsRetention({ tripIds: ids, dryRun: false });
    assert.equal(cleaned.deleted, 1); assert.equal(cleaned.hasMore, false);
    const remaining = await sql`SELECT trip_id FROM crm_sos_locations WHERE trip_id=ANY(${ids}::text[])`;
    assert.deepEqual(remaining.map(r => r.trip_id).sort(), ids.filter(value => value !== id("eligible")).sort());
    assert.deepEqual(await sosStorage.get(id("eligible") + "-alert"), before);
    assert.equal((await sql`SELECT * FROM crm_sos_requests WHERE request_id=${receiptId}::uuid`).length, 1);
    assert.equal((await runSosGpsRetention({ tripIds: ids, dryRun: false })).deleted, 0);

    // Set each relevant timestamp EXACTLY at the transaction's cutoff. The production
    // predicate uses this same transaction_timestamp, avoiding approximate clock tests.
    for (const field of ["captured_at", "received_at", "updated_at", "resolved_at"]) {
      const boundaryId = id("boundary");
      if (field === "resolved_at") {
        await sql`INSERT INTO crm_sos_alerts(id,request_id,caller_type,caller_id,trip_id,snapshot,status,resolved_at,resolved_locations)
          VALUES(${boundaryId + "-alert"},${randomUUID()}::uuid,'driver','synthetic-driver',${boundaryId},
            ${JSON.stringify(tripPayload)}::jsonb,'resolved',clock_timestamp()-interval '31 days',${JSON.stringify(snapshot)}::jsonb)`;
      }
      const exactBoundary = await sql.transaction([
        sql`UPDATE crm_sos_trips SET payload=jsonb_set(payload,'{status}','"completed"'),updated_at=transaction_timestamp()-interval '31 days' WHERE id=${boundaryId}`,
        sql`UPDATE crm_sos_locations SET captured_at=transaction_timestamp()-interval '31 days',received_at=transaction_timestamp()-interval '31 days' WHERE trip_id=${boundaryId}`,
        sql.query(`UPDATE ${field === "updated_at" ? "crm_sos_trips" : field === "resolved_at" ? "crm_sos_alerts" : "crm_sos_locations"}
          SET ${field}=transaction_timestamp()-interval '30 days' WHERE ${field === "updated_at" ? "id" : "trip_id"}=$1`, [boundaryId]),
        sql.query(retentionStatement(true), [[boundaryId]])
      ]);
      assert.equal(exactBoundary[3][0].eligible_in_batch, 0, `exact boundary: ${field}`);
    }
    const justExpired = await sql.transaction([
      sql`UPDATE crm_sos_trips SET updated_at=transaction_timestamp()-interval '30 days 0.001 seconds' WHERE id=${id("boundary")}`,
      sql`UPDATE crm_sos_locations SET captured_at=transaction_timestamp()-interval '30 days 0.001 seconds',
        received_at=transaction_timestamp()-interval '30 days 0.001 seconds' WHERE trip_id=${id("boundary")}`,
      sql`UPDATE crm_sos_alerts SET resolved_at=transaction_timestamp()-interval '30 days 0.001 seconds' WHERE trip_id=${id("boundary")}`,
      sql.query(retentionStatement(true), [[id("boundary")]])
    ]);
    assert.equal(justExpired[3][0].eligible_in_batch, 1);

    await sql`UPDATE crm_sos_trips SET payload=jsonb_set(payload,'{status}','"completed"') WHERE id=${id("concurrent")}`;
    const sleepMarker = `retention-concurrency-${randomUUID()}`;
    const writer = sql.transaction([
      sql.query("LOCK TABLE crm_sos_trips, crm_sos_alerts, crm_sos_locations IN SHARE ROW EXCLUSIVE MODE"),
      sql`INSERT INTO crm_sos_alerts(id,request_id,caller_type,caller_id,trip_id,snapshot)
        VALUES(${id("concurrent") + "-alert"},${randomUUID()}::uuid,'driver','synthetic-driver',${id("concurrent")},${JSON.stringify(tripPayload)}::jsonb)`,
      sql.query(`SELECT pg_sleep(3) /* ${sleepMarker} */`)
    ]);
    // Observe the writer inside its transaction before launching the cleanup.
    let sleeping = false;
    try {
      for (let attempt = 0; attempt < 20 && !sleeping; attempt++) {
        const active = await sql`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE position(${sleepMarker} in query)>0 AND wait_event='PgSleep' AND pid<>pg_backend_pid()`;
        sleeping = active[0].count > 0;
        if (!sleeping) await new Promise(r => setTimeout(r, 50));
      }
      assert.ok(sleeping, "writer must hold the lock before cleanup");
      try {
        const concurrent = await runSosGpsRetention({ tripIds: [id("concurrent")], dryRun: false });
        assert.equal(concurrent.deleted, 0);
      } catch (error: any) {
        assert.match(error.message, /lock timeout/, "only a safe lock timeout is acceptable");
      }
    } finally { await writer; }
    assert.equal((await runSosGpsRetention({ tripIds: [id("concurrent")], dryRun: false })).deleted, 0);
    assert.equal((await sql`SELECT * FROM crm_sos_locations WHERE trip_id=${id("concurrent")}`).length, 1);

    // Bounded batches report backlog truthfully and drain it safely on a repeat.
    const batchId = id("batch"); ids.push(batchId);
    await sql`INSERT INTO crm_sos_trips(id,payload,updated_at)
      VALUES(${batchId},${JSON.stringify(tripPayload)}::jsonb,clock_timestamp()-interval '31 days')`;
    await sql`INSERT INTO crm_sos_locations(trip_id,user_type,user_id,sample_id,payload_hash,payload,captured_at,received_at)
      SELECT ${batchId},'driver','synthetic-driver',gen_random_uuid(),'synthetic-hash',
        ${JSON.stringify(snapshot.driver)}::jsonb,clock_timestamp()-interval '31 days',clock_timestamp()-interval '31 days'
      FROM generate_series(1,${SOS_GPS_RETENTION_POLICY.batchSize + 1})`;
    const batchPreview = await runSosGpsRetention({ tripIds: [batchId] });
    assert.equal(batchPreview.deleted, 0); assert.equal(batchPreview.eligibleInBatch, 5000);
    assert.equal(batchPreview.hasMore, true);
    const firstBatch = await runSosGpsRetention({ tripIds: [batchId], dryRun: false });
    assert.equal(firstBatch.deleted, 5000); assert.equal(firstBatch.hasMore, true);
    const lastBatch = await runSosGpsRetention({ tripIds: [batchId], dryRun: false });
    assert.equal(lastBatch.deleted, 1); assert.equal(lastBatch.hasMore, false);
    await assert.rejects(runSosGpsRetention({ tripIds: [], dryRun: false }), /scope/);
  } finally {
    // Cleanup is explicitly restricted to our UUID-scoped synthetic records.
    await sql`DELETE FROM crm_sos_alerts WHERE trip_id=ANY(${ids}::text[])`;
    await sql`DELETE FROM crm_sos_locations WHERE trip_id=ANY(${ids}::text[])`;
    await sql`DELETE FROM crm_sos_trips WHERE id=ANY(${ids}::text[])`;
  }
});
