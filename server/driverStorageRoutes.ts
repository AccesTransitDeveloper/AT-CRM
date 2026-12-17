import express from "express";
import { put, get, del } from "@vercel/blob";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { db } from "./db.js";
import { driverStorage } from "./driverStorage.js";
import { getApplicationDecision } from "./driverApplicationReview.js";
import { requireDriverAccess, issueDriverSession } from "./driverStorageAuth.js";
import { adminPanelClient } from "./adminPanelClient.js";
import type { Driver, ComplianceDocument, ComplianceDocType } from "../src/types.js";
import { syncEngine } from "./syncEngine.js";

const vehicles = ["Green", "Go", "Plus", "XL", "Black", "Black XL", "WAV"];
const statuses = ["applied", "under_review", "active", "suspended", "rejected"];
const docTypes = ["tlc_license", "driver_license", "insurance", "registration", "inspection", "vehicle_photo", "custom"];
const automatedCheckStatuses = ["passed", "manual_review", "failed"] as const;

export function buildApplicationReviewPayload(driver: Driver, documents: ComplianceDocument[]) {
  const status = driver.status === "active"
    ? "approved"
    : driver.status === "rejected"
      ? "rejected"
      : "pending_review";
  const verifiedFiles = documents
    .filter(doc => doc.driverId === driver.id && doc.status === "verified" && Boolean(doc.fileUrl))
    .map(doc => ({
      docType: doc.docType,
      fileUrl: doc.fileUrl,
      ...(doc.expiryDate ? { expiresOn: doc.expiryDate } : {}),
    }));
  return {
    id: driver.id,
    status,
    ...(driver.rejectionReason ? { rejectionReason: driver.rejectionReason } : {}),
    ...(driver.automatedCheckStatus ? { automatedCheckStatus: driver.automatedCheckStatus } : {}),
    ...(driver.automatedCheckFailures?.length ? { automatedCheckFailures: driver.automatedCheckFailures } : {}),
    verifiedFiles,
  };
}
const wrap = (handler: (req: express.Request, res: express.Response) => Promise<unknown>) =>
  (req: express.Request, res: express.Response, next: express.NextFunction) => {
    handler(req, res).catch(next);
  };
function invalid(message: string): never { throw Object.assign(new Error(message), { status: 400 }); }

export function detectFileType(bytes: Buffer) {
  if (bytes.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return undefined;
}
async function driverInput(body: any, creating: boolean): Promise<Partial<Driver>> {
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid("Invalid driver payload");
  const data: any = {};
  for (const field of ["fullName", "phone", "email", "tlcLicenseNumber", "fhvLicenseNumber", "accountId", "vehicleMakeModel", "vehiclePlate", "notes"]) {
    if (body[field] !== undefined) {
      if (typeof body[field] !== "string" || body[field].length > (field === "notes" ? 15000 : 250)) invalid(`Invalid ${field}`);
      data[field] = body[field].trim();
    }
  }
  if (body.automatedCheckStatus !== undefined) {
    if (!automatedCheckStatuses.includes(body.automatedCheckStatus)) invalid("Invalid automatedCheckStatus");
    data.automatedCheckStatus = body.automatedCheckStatus;
  }
  if (body.automatedCheckFailures !== undefined) {
    if (!Array.isArray(body.automatedCheckFailures) || body.automatedCheckFailures.length > 30 ||
      body.automatedCheckFailures.some((v: unknown) => typeof v !== "string" || v.length > 500)) {
      invalid("Invalid automatedCheckFailures");
    }
    data.automatedCheckFailures = body.automatedCheckFailures.map((v: string) => v.trim()).filter(Boolean);
  }
  if (creating && (!data.fullName || !data.phone)) invalid("fullName and phone are required");
  if (body.vehicleType !== undefined) {
    if (!vehicles.includes(body.vehicleType)) invalid("Invalid vehicleType");
    data.vehicleType = body.vehicleType;
  }
  if (body.vehicleYear !== undefined) {
    const year = Number(body.vehicleYear);
    if (!Number.isInteger(year) || year < 1980 || year > new Date().getFullYear() + 2) invalid("Invalid vehicleYear");
    data.vehicleYear = year;
  }
  if (body.operatingBoroughs !== undefined) {
    if (!Array.isArray(body.operatingBoroughs) || body.operatingBoroughs.length > 30 ||
      body.operatingBoroughs.some((v: unknown) => typeof v !== "string" || v.length > 100)) invalid("Invalid operatingBoroughs");
    data.operatingBoroughs = body.operatingBoroughs;
  }
  if (body.avatarUrl !== undefined) {
    if (body.avatarUrl) await driverStorage.validateFileUrl(body.avatarUrl, true).catch(e => invalid(e.message));
    data.avatarUrl = body.avatarUrl || undefined;
  }
  if (body.documents !== undefined) {
    if (!body.documents || typeof body.documents !== "object" || Array.isArray(body.documents)) invalid("Invalid documents");
    data.documents = { driverLicense: "", insurance: "", registration: "" };
    for (const key of ["driverLicense", "insurance", "registration", "tlcDiamond"]) {
      const value = body.documents[key];
      if (value) {
        await driverStorage.validateFileUrl(value).catch(e => invalid(e.message));
        data.documents[key] = value;
      }
    }
  }
  return data;
}

export function registerDriverStorageRoutes(app: express.Express) {
  app.post("/api/driver-storage/session", issueDriverSession);
  app.delete("/api/driver-storage/session", (_req, res) => {
    res.clearCookie("at_driver_storage", { path: "/api" }); res.json({ success: true });
  });

  app.use(["/api/drivers", "/api/compliance", "/api/stats"], requireDriverAccess,
    (req, res, next) => {
      driverStorage.load().then(async data => {
        db.hydrateDriverStorage(data.drivers, data.documents);
        res.locals.storageDocuments = structuredClone(data.documents);
        const id = req.params.id || req.body?.driverId || req.originalUrl.match(/^\/api\/drivers\/([^/?]+)/)?.[1];
        if (id && !id.startsWith("app-") && !db.getDriverById(id)) await syncEngine.syncDrivers();
        next();
      }).catch(next);
    });
  app.use(["/api/driver-files", "/api/external/driver-files", "/api/external/driver-applications"], requireDriverAccess);

  // This is for the registration server, never for browser or Flutter clients.
  app.get("/api/external/driver-applications/:id/review", wrap(async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const id = req.params.id;
    if (!/^app-[0-9a-f-]{36}$/i.test(id)) invalid("Invalid application ID");
    const review = await driverStorage.getApplicationReview(id);
    if (!review) return res.status(404).json({ error: "Application not found" });
    const driver = review.driver as Partial<Driver>;
    res.json({
      id,
      status: getApplicationDecision(review.driver, review.documents),
      ...(driver.rejectionReason ? { rejectionReason: driver.rejectionReason } : {}),
      ...(driver.automatedCheckStatus ? { automatedCheckStatus: driver.automatedCheckStatus } : {}),
      ...(driver.automatedCheckFailures?.length ? { automatedCheckFailures: driver.automatedCheckFailures } : {}),
      verifiedFiles: review.documents
        .filter(doc => doc.status === "verified")
        .map(doc => ({ docType: doc.docType, fileUrl: doc.fileUrl, expiresOn: doc.expiryDate })),
    });
  }));

  app.post(["/api/driver-files", "/api/external/driver-files"],
    express.raw({ type: "application/octet-stream", limit: "4mb" }), wrap(async (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) invalid("Send file bytes as application/octet-stream");
      const mime = detectFileType(req.body);
      if (!mime) invalid("Only PDF, JPEG, PNG and WebP files are accepted");
      let name: string;
      try { name = decodeURIComponent(req.get("x-file-name") || "document"); }
      catch { invalid("Invalid file name encoding"); }
      name = name!.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 180) || "document";
      const blob = await put(`driver-files/${randomUUID()}/${name}`, req.body, {
        access: "private", contentType: mime, addRandomSuffix: true
      });
      try {
        const saved = await driverStorage.addFile(blob.pathname, name, mime, req.body.length);
        res.status(201).json(saved);
      } catch (error) {
        await del(blob.pathname).catch(() => undefined);
        throw error;
      }
    }));
  app.get("/api/driver-files/:id", wrap(async (req, res) => {
    const file = await driverStorage.getFile(req.params.id);
    if (!file) return res.status(404).json({ error: "File not found" });
    const result = await get(file.blob_path, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200) return res.status(404).json({ error: "File not found" });
    res.set({
      "Content-Type": file.mime_type,
      "Content-Disposition": `${req.query.download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"
    });
    const stream = Readable.fromWeb(result.stream as any);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  }));

  app.post(["/api/drivers", "/api/external/driver-applications"], wrap(async (req, res) => {
    const data = await driverInput(req.body, true);
    const expiryDates = req.body.documentExpiryDates ?? {};
    if (typeof expiryDates !== "object" || expiryDates === null || Array.isArray(expiryDates) ||
        Object.values(expiryDates).some(value => typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
      invalid("Invalid document expiry dates");
    }
    const driver: Driver = {
      id: `app-${randomUUID()}`, fullName: data.fullName!, phone: data.phone!, email: data.email || "",
      tlcLicenseNumber: data.tlcLicenseNumber || "", fhvLicenseNumber: data.fhvLicenseNumber,
      accountId: data.accountId, vehicleType: data.vehicleType || "Green",
      vehicleMakeModel: data.vehicleMakeModel || "", vehiclePlate: data.vehiclePlate || "",
      vehicleYear: data.vehicleYear || new Date().getFullYear(), isWheelchairAccessible: data.vehicleType === "WAV",
      documents: data.documents || { driverLicense: "", insurance: "", registration: "" },
      operatingBoroughs: data.operatingBoroughs || [], status: "applied", rating: 0, totalTrips: 0,
      joinedDate: new Date().toISOString().slice(0, 10), isOnline: false, notes: data.notes, avatarUrl: data.avatarUrl,
      automatedCheckStatus: data.automatedCheckStatus,
      automatedCheckFailures: data.automatedCheckFailures,
    };
    const documents: ComplianceDocument[] = [];
    for (const [field, docType, expiryKey] of [
      ["driverLicense", "driver_license", "driver_license"],
      ["insurance", "insurance", "insurance"],
      ["registration", "registration", "inspection_reg"],
    ] as const) {
      const url = driver.documents[field];
      if (!url) continue;
      const file = await driverStorage.validateFileUrl(url);
      documents.push({
        id: `doc-${randomUUID()}`, driverId: driver.id, driverName: driver.fullName,
        docType, title: docType.replace("_", " "), isMandatory: true,
        fileUrl: url, fileName: file.file_name, fileSize: `${file.size_bytes} bytes`, fileType: file.mime_type,
        expiryDate: expiryDates[expiryKey],
        uploadedAt: new Date().toISOString(), uploadedBy: req.path.includes("/external/") ? "driver" : "staff",
        status: "pending_review", version: 1, history: [],
      });
    }
    await driverStorage.createApplication(driver, documents);
    db.updateDriver(driver.id, driver) || db.createDriver(driver);
    res.status(201).json(req.path.includes("/external/") ? { success: true, driver } : driver);
  }));
  app.put("/api/drivers/:id", wrap(async (req, res) => {
    const driver = db.getDriverById(req.params.id);
    if (!driver) return res.status(404).json({ error: "Driver not found" });
    if (!driver.id.startsWith("app-")) return res.status(409).json({ error: "Edit live driver profiles in the Admin Panel" });
    const updates = await driverInput(req.body, false);
    const saved = { ...driver, ...updates };
    saved.isWheelchairAccessible = saved.vehicleType === "WAV";
    await driverStorage.saveDriver(saved);
    db.updateDriver(saved.id, saved);
    res.json(saved);
  }));
  app.post("/api/drivers/:id/status", wrap(async (req, res) => {
    const driver = db.getDriverById(req.params.id);
    if (!driver) return res.status(404).json({ error: "Driver not found" });
    if (!statuses.includes(req.body.status)) invalid("Invalid status");
    const reason = req.body.rejectionReason;
    if (reason !== undefined && (typeof reason !== "string" || reason.length > 5000)) invalid("Invalid rejectionReason");
    if (driver.external_id || driver.externalId) {
      if (!await adminPanelClient.pushDriverStatusUpdate(driver.external_id || driver.externalId!, req.body.status, reason)) {
        return res.status(502).json({ error: "Admin Panel rejected the status update" });
      }
    }
    const saved = { ...driver, status: req.body.status, rejectionReason: reason };
    if (driver.id.startsWith("app-")) {
      await driverStorage.saveDriver(saved);
      if (req.body.status === "active") {
        const docs = db.getComplianceDocuments({ driverId: driver.id });
        const originals = (res.locals.storageDocuments as ComplianceDocument[]) || [];
        for (const existing of docs) {
          if (existing.status === "pending_review") {
            const verified = db.verifyComplianceDocument(
              existing.id,
              "verified",
              "Authenticated storage user",
              "driver_manager",
              "Approved with driver application",
            );
            if (verified) {
              const original = originals.find(d => d.id === verified.id);
              await driverStorage.saveDocument(verified, original);
            }
          }
        }
      }
    }
    db.updateDriver(saved.id, saved);
    res.json(saved);
  }));
  app.delete("/api/drivers/:id", wrap(async (req, res) => {
    const driver = db.getDriverById(req.params.id);
    if (!driver) return res.status(404).json({ error: "Driver not found" });
    if (!driver.id.startsWith("app-")) return res.status(409).json({ error: "Delete live drivers in the Admin Panel" });
    await driverStorage.deleteDriver(driver.id);
    db.deleteDriver(driver.id);
    res.json({ success: true });
  }));

  app.get("/api/compliance/drivers/:id/documents", (req, res) =>
    res.json(db.getComplianceDocuments({ driverId: req.params.id })));
  app.post(["/api/compliance/documents", "/api/compliance/documents/upload"], wrap(async (req, res) => {
    const { driverId, docType, fileUrl } = req.body;
    if (typeof driverId !== "string" || !db.getDriverById(driverId)) invalid("Unknown driverId");
    if (!docTypes.includes(docType)) invalid("Invalid docType");
    const file = await driverStorage.validateFileUrl(fileUrl).catch(e => invalid(e.message));
    if (req.body.expiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(req.body.expiryDate)) invalid("Invalid expiryDate");
    const doc = db.createOrUploadComplianceDocument({
      driverId, docType: docType as ComplianceDocType, fileUrl,
      fileName: file.file_name, fileType: file.mime_type, fileSize: `${file.size_bytes} bytes`,
      title: typeof req.body.title === "string" ? req.body.title.slice(0, 250) : undefined,
      expiryDate: req.body.expiryDate || undefined, uploadedBy: req.get("x-api-key") ? "driver" : "staff"
    }, "driver_manager", "Authenticated storage user");
    const original = (res.locals.storageDocuments as ComplianceDocument[]).find(d => d.driverId === driverId && d.docType === docType);
    if (!original) doc.id = `doc-${randomUUID()}`;
    if (!req.body.expiryDate) doc.expiryDate = undefined;
    await driverStorage.saveDocument(doc, original);
    res.status(201).json(doc);
  }));
  app.put("/api/compliance/documents/:id/verify", wrap(async (req, res) => {
    if (!["verified", "rejected", "pending_review"].includes(req.body.status)) invalid("Invalid verification status");
    if (req.body.expiryDate !== undefined && req.body.expiryDate !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(req.body.expiryDate)) {
      invalid("Invalid expiryDate");
    }
    const doc = db.verifyComplianceDocument(req.params.id, req.body.status, "Authenticated storage user",
      "driver_manager", typeof req.body.reviewerComment === "string" ? req.body.reviewerComment.slice(0, 5000) : undefined);
    if (!doc) return res.status(404).json({ error: "Document not found" });
    if (typeof req.body.expiryDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.body.expiryDate)) {
      doc.expiryDate = req.body.expiryDate;
    }
    const original = (res.locals.storageDocuments as ComplianceDocument[]).find(d => d.id === doc.id);
    await driverStorage.saveDocument(doc, original);
    res.json(doc);
  }));
  app.delete("/api/compliance/documents/:id", wrap(async (req, res) => {
    if (!await driverStorage.deleteDocument(req.params.id)) return res.status(404).json({ error: "Document not found" });
    const data = await driverStorage.load();
    db.hydrateDriverStorage(data.drivers, data.documents);
    res.json({ success: true });
  }));
  app.use((error: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    // Do not log connection strings, blob tokens, or provider error objects.
    res.status(error.status || (error.type === "entity.too.large" ? 413 : 503)).json({
      error: [400, 409].includes(error.status) ? error.message : error.type === "entity.too.large"
        ? "File exceeds the 4 MB upload limit" : "Persistent driver storage is unavailable. No success was recorded."
    });
  });
}