export type SosUserType = "driver" | "passenger";
export type SosStatus = "new" | "acknowledged" | "resolved";
export interface SosPerson {
  id: string;
  name: string;
  phone: string;
  email?: string;
  alternatePhone?: string;
}
export interface SosLocation {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  capturedAt: string;
}
export interface SosPosition extends SosLocation {
  receivedAt: string;
}
export interface SosTrip {
  id: string;
  tripNumber?: string;
  status: string;
  passenger: SosPerson;
  driver: SosPerson;
  pickupAddress: string;
  dropoffAddress: string;
  pickupLocation?: SosLocation;
  dropoffLocation?: SosLocation;
  scheduledAt?: string;
  startedAt?: string;
  fareAmount?: number;
  currency?: string;
  vehicle?: { plate?: string; makeModel?: string; type?: string; tlcLicenseNumber?: string };
  notes?: string;
  details?: Record<string, unknown>;
}
export interface SosAlert {
  id: string;
  requestId: string;
  callerType: SosUserType;
  callerId: string;
  tripId: string;
  trip: SosTrip;
  reason: string;
  status: SosStatus;
  revision: number;
  assignedTo: string;
  dispatcherNote: string;
  createdAt: string;
  updatedAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  locations: Partial<Record<SosUserType, SosPosition>>;
}
export interface SosFeed {
  alerts: SosAlert[];
  serverTime: string;
}
export interface SosUpdate {
  status: "acknowledged" | "resolved";
  expectedRevision: number;
  assignedTo: string;
  dispatcherNote?: string;
}
