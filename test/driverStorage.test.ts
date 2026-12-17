import test from "node:test";
import assert from "node:assert/strict";
import { detectFileType, buildApplicationReviewPayload } from "../server/driverStorageRoutes.js";
import { hasDriverKey, requireDriverAccess, issueDriverSession } from "../server/driverStorageAuth.js";
import type { Request, Response } from "express";
import type { Driver, ComplianceDocument } from "../src/types.js";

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

test("buildApplicationReviewPayload maps CRM driver status and verified files for onboarding app sync", () => {
  const baseDriver: Driver = {
    id: "app-00000000-0000-4000-8000-000000000099",
    fullName: "Manual Review Driver",
    phone: "+15550199",
    email: "driver@example.com",
    tlcLicenseNumber: "1234567",
    vehicleType: "Green",
    vehicleMakeModel: "",
    vehiclePlate: "",
    vehicleYear: 2026,
    isWheelchairAccessible: false,
    documents: { driverLicense: "/api/driver-files/1", insurance: "", registration: "" },
    operatingBoroughs: [],
    status: "applied",
    rating: 0,
    totalTrips: 0,
    joinedDate: "2026-12-15",
    isOnline: false,
    automatedCheckStatus: "failed",
    automatedCheckFailures: ["TLC driver license: not active in NYC Open Data"],
  };
  const docs: ComplianceDocument[] = [
    {
      id: "doc-1",
      driverId: baseDriver.id,
      driverName: baseDriver.fullName,
      docType: "driver_license",
      title: "driver license",
      isMandatory: true,
      fileUrl: "/api/driver-files/1",
      fileName: "dl.png",
      fileSize: "100 bytes",
      fileType: "image/png",
      expiryDate: "2029-05-03",
      uploadedAt: "2026-12-15T00:00:00Z",
      uploadedBy: "driver",
      status: "verified",
      version: 1,
      history: [],
    },
    {
      id: "doc-2",
      driverId: baseDriver.id,
      driverName: baseDriver.fullName,
      docType: "insurance",
      title: "insurance",
      isMandatory: true,
      fileUrl: "/api/driver-files/2",
      fileName: "ins.png",
      fileSize: "100 bytes",
      fileType: "image/png",
      uploadedAt: "2026-12-15T00:00:00Z",
      uploadedBy: "driver",
      status: "pending_review",
      version: 1,
      history: [],
    },
  ];

  const pending = buildApplicationReviewPayload(baseDriver, docs);
  assert.equal(pending.status, "pending_review");
  assert.equal(pending.automatedCheckStatus, "failed");
  assert.equal(pending.verifiedFiles.length, 1);
  assert.deepEqual(pending.verifiedFiles[0], {
    docType: "driver_license",
    fileUrl: "/api/driver-files/1",
    expiresOn: "2029-05-03",
  });

  const approved = buildApplicationReviewPayload({ ...baseDriver, status: "active" }, docs);
  assert.equal(approved.status, "approved");

  const rejected = buildApplicationReviewPayload(
    { ...baseDriver, status: "rejected", rejectionReason: "Expired license" },
    docs,
  );
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.rejectionReason, "Expired license");
});