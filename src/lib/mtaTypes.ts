/** Operational fields from the user-supplied AT MTA OpenAPI contract.
 * Credentials, push endpoints and broker callback secrets are never public. */
export interface MtaDriver {
  id: number;
  externalDriverId: string;
  name: string;
  phone: string;
  vehicle: string;
  licensePlate: string | null;
  tlcLicenseNumber: string | null;
  lat: string | null;
  lng: string | null;
  isAvailable: boolean;
  isOnline: boolean;
  mtaConsentAccepted: boolean;
  mtaConsentVersion: string | null;
  mtaConsentAcceptedAt: string | null;
  mtaConsentRevokedAt: string | null;
  coreDocsReady: boolean;
  coreDocsUpdatedAt: string | null;
  activeOfferTripId: number | null;
  offerExpiresAt: string | null;
  activeTripId: number | null;
  locationUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MtaTrip {
  source: "at_mta";
  sourceKey: string;
  id: number;
  brokerTripId: string;
  broker: string;
  status: string;
  pickupLat: string;
  pickupLng: string;
  pickupAddress: string;
  dropoffLat: string;
  dropoffLng: string;
  dropoffAddress: string;
  passengerName: string;
  passengerPhone: string;
  scheduledTime: string | null;
  insuranceType: string;
  assignedDriverId: string | null;
  assignedDriverName: string | null;
  assignedDriverVehicle: string | null;
  atOrderId: string | null;
  etaMinutes: string | null;
  fareCents: number | null;
  copayCents: number | null;
  createdAt: string;
  updatedAt: string;
  partnerConfirmationStatus: string | null;
  partnerConfirmationError: string | null;
  partnerConfirmationAttemptedAt: string | null;
}

export interface MtaPage {
  source: "at_mta";
  trips: MtaTrip[];
  drivers: MtaDriver[];
  offset: number;
  limit: number;
  nextOffset: number | null;
  receivedAt: string;
  pollIntervalMs: number;
}
export interface MtaDetail {
  trip: MtaTrip;
  driver: MtaDriver | null;
  receivedAt: string;
}
export type MtaActionStatus = "driver_arrived" | "trip_started" | "trip_completed" | "cancelled";
export const mtaTransitions: Record<string, MtaActionStatus[]> = {
  pending_match: ["cancelled"], offered: ["cancelled"],
  booked: ["driver_arrived", "cancelled"],
  driver_arrived: ["trip_started", "cancelled"],
  trip_started: ["trip_completed"],
  trip_completed: [], cancelled: []
};
export const canAssignMtaDriver = (status: string) => ["pending_match", "offered"].includes(status);

export function mtaLocation(driver: MtaDriver | null, now = Date.now()) {
  if (!driver) return null;
  const coordinate = (value: unknown) => {
    if (typeof value === "number") return value;
    if (typeof value === "string" && value.trim() !== "") return Number(value);
    return NaN;
  };
  const lat = coordinate(driver.lat), lng = coordinate(driver.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const time = driver.locationUpdatedAt ? Date.parse(driver.locationUpdatedAt) : NaN;
  return { lat, lng, updatedAt: driver.locationUpdatedAt,
    stale: !driver.isOnline || !Number.isFinite(time) || time > now + 60000 || now - time > 120000 };
}
