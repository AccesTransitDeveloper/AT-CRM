import { createHash } from "node:crypto";
import type { SosLocation, SosPerson, SosTrip, SosUserType } from "../src/lib/sosTypes.js";
export function sosError(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
export function sosText(value: unknown, field: string, max = 200, required = true): string {
  const normalized = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (normalized === undefined && !required) return "";
  if (typeof normalized !== "string" || normalized.trim().length > max ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(normalized) || (required && !normalized.trim()))
    sosError(400, `Invalid ${field}`);
  return (normalized as string).trim();
}
export function sosType(value: unknown): SosUserType {
  if (value !== "driver" && value !== "passenger") sosError(400, "userType must be driver or passenger");
  return value as SosUserType;
}
export function sosUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value))
    sosError(400, `${field} must be a stable UUID v4`);
  return (value as string).toLowerCase();
}
function date(value: unknown, field: string): string {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) sosError(400, `Invalid ${field}`);
  return new Date(value as string).toISOString();
}
export function sosLocation(value: unknown): SosLocation {
  const v = value as SosLocation;
  if (!v || typeof v !== "object" || !Number.isFinite(v.latitude) || Math.abs(v.latitude) > 90 ||
      !Number.isFinite(v.longitude) || Math.abs(v.longitude) > 180)
    sosError(400, "Invalid GPS coordinates");
  const capturedAt = date(v.capturedAt, "capturedAt");
  if (Date.parse(capturedAt) > Date.now() + 120000) sosError(400, "GPS timestamp is too far in the future");
  const result: SosLocation = { latitude: v.latitude, longitude: v.longitude, capturedAt };
  if (v.accuracyMeters !== undefined) {
    if (!Number.isFinite(v.accuracyMeters) || v.accuracyMeters < 0 || v.accuracyMeters > 100000)
      sosError(400, "Invalid GPS accuracy");
    result.accuracyMeters = v.accuracyMeters;
  }
  return result;
}
function person(value: any, field: string): SosPerson {
  return { id: sosText(value?.id, `${field}.id`, 100), name: sosText(value?.name, `${field}.name`, 200),
    phone: sosText(value?.phone, `${field}.phone`, 100),
    ...(value?.email ? { email: sosText(value.email, `${field}.email`, 200) } : {}),
    ...(value?.alternatePhone ? { alternatePhone: sosText(value.alternatePhone, `${field}.alternatePhone`, 100) } : {}) };
}
export function sosTrip(value: any, id: string): SosTrip {
  if (!value || typeof value !== "object" || Array.isArray(value)) sosError(400, "A complete trip snapshot is required");
  if (sosText(value.id, "trip.id", 100) !== id) sosError(400, "Trip ID does not match");
  const result: SosTrip = { id, status: sosText(value.status, "trip.status", 100),
    driver: person(value.driver, "driver"), passenger: person(value.passenger, "passenger"),
    pickupAddress: sosText(value.pickupAddress, "pickupAddress", 1000),
    dropoffAddress: sosText(value.dropoffAddress, "dropoffAddress", 1000) };
  for (const key of ["tripNumber", "currency", "notes"] as const) {
    if (value[key] !== undefined) result[key] = sosText(value[key], key, key === "notes" ? 4000 : 100, false);
  }
  for (const key of ["startedAt", "scheduledAt"] as const)
    if (value[key] !== undefined) result[key] = date(value[key], key);
  for (const key of ["pickupLocation", "dropoffLocation"] as const)
    if (value[key] !== undefined) result[key] = sosLocation(value[key]);
  if (value.fareAmount !== undefined) {
    if (typeof value.fareAmount !== "number" || !Number.isFinite(value.fareAmount) || value.fareAmount < 0)
      sosError(400, "Invalid fareAmount");
    result.fareAmount = value.fareAmount;
  }
  if (value.vehicle !== undefined) {
    if (!value.vehicle || typeof value.vehicle !== "object" || Array.isArray(value.vehicle)) sosError(400, "Invalid vehicle");
    result.vehicle = {};
    for (const key of ["plate", "makeModel", "type", "tlcLicenseNumber"] as const)
      if (value.vehicle[key] !== undefined) result.vehicle[key] = sosText(value.vehicle[key], `vehicle.${key}`, 200, false);
  }
  if (value.details !== undefined) {
    if (!value.details || typeof value.details !== "object" || Array.isArray(value.details) ||
        Buffer.byteLength(JSON.stringify(value.details)) > 16000) sosError(400, "Invalid trip details (maximum 16 KB)");
    result.details = value.details;
  }
  return result;
}
export function sosHash(value: unknown): string {
  const canonical = (v: any): any => v && typeof v === "object"
    ? Array.isArray(v) ? v.map(canonical) : Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
