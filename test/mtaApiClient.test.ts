import assert from "node:assert/strict";
import test from "node:test";
import { mtaApi, MtaApiError } from "../src/lib/mtaApi.js";

test("browser-to-CRM network or malformed write responses are unknown outcomes, never false failures/successes", async () => {
  const previous = globalThis.fetch;
  try {
    for (const failure of ["network", "html", "bad-envelope"]) {
      globalThis.fetch = (async () => {
        if (failure === "network") throw new TypeError("Connection reset after write");
        return new Response(failure === "html" ? "<html>Gateway</html>" : JSON.stringify({ success: true }), {
          status: 200, headers: { "Content-Type": failure === "html" ? "text/html" : "application/json" }
        });
      }) as typeof fetch;
      await assert.rejects(mtaApi.assign(101, 7),
        (error: any) => error instanceof MtaApiError && error.code === "MTA_WRITE_OUTCOME_UNKNOWN");
    }
    globalThis.fetch = (async (_input: any, options: RequestInit) => {
      assert.equal(options.credentials, "same-origin");
      assert.deepEqual(JSON.parse(String(options.body)), { driver_id: 7 });
      return new Response(JSON.stringify({ trip: { id: 101, source: "at_mta" }, driver: null }), {
        headers: { "Content-Type": "application/json" }
      });
    }) as typeof fetch;
    assert.equal((await mtaApi.assign(101, 7)).trip.id, 101);
    globalThis.fetch = (async () => new Response(JSON.stringify({
      trip: { id: 101, source: "at_mta", assignedDriverId: 7 },
      driver: { id: 7, externalDriverId: "core-driver-8" }
    }), { headers: { "Content-Type": "application/json" } })) as typeof fetch;
    await assert.rejects(mtaApi.assign(101, 7),
      (error: any) => error.code === "MTA_WRITE_OUTCOME_UNKNOWN", "A mismatched participant never becomes confirmed UI success");
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "Conflict", code: "MTA_STATE_CONFLICT" }), {
      status: 409, headers: { "Content-Type": "application/json" }
    })) as typeof fetch;
    await assert.rejects(mtaApi.assign(101, 7), (error: any) => error.status === 409 && error.code === "MTA_STATE_CONFLICT");
  } finally { globalThis.fetch = previous; }
});
