import type { MtaDriver, MtaTrip } from "../src/lib/mtaTypes.js";
import { MtaServiceError } from "./mtaClient.js";
const strings = (value: any, fields: readonly string[]) =>
  Object.fromEntries(fields.map(key => [key, typeof value[key] === "string" ? value[key] : ""]));
const nullableStrings = (value: any, fields: readonly string[]) =>
  Object.fromEntries(fields.map(key => [key, typeof value[key] === "string" ? value[key] : null]));
const nullableNumbers = (value: any, fields: readonly string[]) =>
  Object.fromEntries(fields.map(key => [key, Number.isSafeInteger(value[key]) && value[key] >= 0 ? value[key] : null]));
function object(value: any) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Number.isSafeInteger(value.id) || value.id <= 0)
    throw new MtaServiceError(502, "MTA_INVALID_RESPONSE", "AT MTA returned an invalid record.");
}
export function publicTrip(value: any, _detail = false): MtaTrip {
  object(value);
  if (typeof value.status !== "string" || typeof value.brokerTripId !== "string" || typeof value.broker !== "string")
    throw new MtaServiceError(502, "MTA_INVALID_RESPONSE", "AT MTA returned an invalid trip.");
  return {
    id: value.id, source: "at_mta", sourceKey: `at_mta:trip:${value.id}`,
    ...strings(value, ["brokerTripId", "broker", "status", "pickupLat", "pickupLng", "pickupAddress",
      "dropoffLat", "dropoffLng", "dropoffAddress", "passengerName", "passengerPhone",
      "insuranceType", "createdAt", "updatedAt"]),
    ...nullableStrings(value, ["scheduledTime", "assignedDriverId", "assignedDriverName", "assignedDriverVehicle",
      "atOrderId", "etaMinutes", "partnerConfirmationStatus", "partnerConfirmationAttemptedAt"]),
    // Upstream errors can include internal URLs or credentials. Return a safe indication.
    partnerConfirmationError: value.partnerConfirmationError ? "Broker confirmation failed. Check AT MTA." : null,
    ...nullableNumbers(value, ["fareCents", "copayCents"])
  } as MtaTrip;
}
export function publicDriver(value: any): MtaDriver {
  object(value);
  if (typeof value.externalDriverId !== "string" || !value.externalDriverId)
    throw new MtaServiceError(502, "MTA_INVALID_RESPONSE", "AT MTA returned an invalid driver.");
  return {
    id: value.id, ...strings(value, ["externalDriverId", "name", "phone", "vehicle", "createdAt", "updatedAt"]),
    ...nullableStrings(value, ["licensePlate", "tlcLicenseNumber", "lat", "lng", "mtaConsentVersion",
      "mtaConsentAcceptedAt", "mtaConsentRevokedAt", "coreDocsUpdatedAt", "offerExpiresAt", "locationUpdatedAt"]),
    ...nullableNumbers(value, ["activeOfferTripId", "activeTripId"]),
    ...Object.fromEntries(["isAvailable", "isOnline", "mtaConsentAccepted", "coreDocsReady"]
      .map(key => [key, value[key] === true]))
  } as MtaDriver;
}
export function uniqueRecords<T extends { id: number }>(value: any, mapper: (value: any) => T): T[] {
  if (!Array.isArray(value)) throw new MtaServiceError(502, "MTA_INVALID_RESPONSE", "AT MTA returned an invalid list.");
  return [...new Map(value.map(item => { const record = mapper(item); return [record.id, record] as const; })).values()];
}
export function assignedDriver(trip: MtaTrip, drivers: MtaDriver[]): MtaDriver | null {
  if (!trip.assignedDriverId) return null;
  const matches = drivers.filter(driver => driver.externalDriverId === trip.assignedDriverId);
  // Ambiguous identity must never disclose the wrong participant's contact/GPS.
  return matches.length === 1 ? matches[0] : null;
}
