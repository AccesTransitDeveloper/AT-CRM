import test from "node:test";
import assert from "node:assert/strict";
import { detectFileType } from "../server/driverStorageRoutes.js";
import { hasDriverKey, requireDriverAccess, issueDriverSession } from "../server/driverStorageAuth.js";
import type { Request, Response } from "express";

test("file signatures reject renamed active content and detect allowed formats", () => {
  assert.equal(detectFileType(Buffer.from("<script>alert(1)</script>")), undefined);
  assert.equal(detectFileType(Buffer.from("%PDF-1.4\n")), "application/pdf");
  assert.equal(detectFileType(Buffer.from([137,80,78,71,13,10,26,10])), "image/png");
  assert.equal(detectFileType(Buffer.from([255,216,255,224])), "image/jpeg");
  assert.equal(detectFileType(Buffer.from("RIFFxxxxWEBP")), "image/webp");
});

test("external authentication accepts only the configured header, never URL keys or legacy keys", () => {
  const previous = process.env.DRIVER_APPLICATION_API_KEY;
  process.env.DRIVER_APPLICATION_API_KEY = "unit-test-only-secret-not-a-real-credential";
  try {
    const request = (headers: Record<string, string> = {}, path = "/api/external/driver-applications") =>
      ({ get: (name: string) => headers[name], originalUrl: path, headers, method: "GET" }) as unknown as Request;
    assert.equal(hasDriverKey(request({ "x-api-key": process.env.DRIVER_APPLICATION_API_KEY })), true);
    assert.equal(hasDriverKey(request({ "x-api-key": "at_live_sec_9941a87b41e9" })), false);
    assert.equal(hasDriverKey(request({}, "/api/external/driver-applications?apiKey=unit-test-only-secret-not-a-real-credential")), false);
    let cookie = "", nextCalled = false, status = 0;
    const response = {
      cookie: (_name: string, value: string, options: any) => {
        assert.equal(options.httpOnly, true); assert.equal(options.sameSite, "strict"); cookie = `at_driver_storage=${value}`;
      },
      json: () => undefined,
      status: (value: number) => { status = value; return response; }
    } as unknown as Response;
    issueDriverSession({ ...request(), body: { key: process.env.DRIVER_APPLICATION_API_KEY } } as Request, response);
    requireDriverAccess(request({ cookie }), response, () => { nextCalled = true; });
    assert.equal(nextCalled, false); assert.equal(status, 401);
    status = 0;
    requireDriverAccess(request({ cookie }, "/api/drivers"), response, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    nextCalled = false;
    const csrf = request({ cookie, origin: "https://evil.example", host: "crm.example" }, "/api/drivers");
    csrf.method = "POST";
    requireDriverAccess(csrf, response, () => { nextCalled = true; });
    assert.equal(status, 403); assert.equal(nextCalled, false);
  } finally {
    if (previous === undefined) delete process.env.DRIVER_APPLICATION_API_KEY;
    else process.env.DRIVER_APPLICATION_API_KEY = previous;
  }
});