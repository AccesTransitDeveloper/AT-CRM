import type { SosAlert, SosFeed, SosLocation, SosTrip, SosUserType } from "../src/lib/sosTypes.js";
export class SosClientError extends Error { status: number; retryable: boolean; constructor(message: string, status: number); }
export interface SosRequest { requestId: string; tripId: string; trip: SosTrip; reason: string; location?: SosLocation }
export interface SosSample { sampleId: string; location: SosLocation }
export function createSosClient(options: { baseUrl: string; apiKey: string; fetchImpl?: typeof fetch }): {
  registerTrip(trip: SosTrip): Promise<{ trip: SosTrip; serverTime: string }>;
  raiseSos(type: SosUserType, userId: string, payload: SosRequest): Promise<SosAlert & { locationWarning?: string }>;
  getSos(type: SosUserType, userId: string, alertId: string): Promise<SosAlert>;
  listSos(type: SosUserType, userId: string): Promise<SosFeed>;
  sendTripLocation(type: SosUserType, userId: string, tripId: string, sample: SosSample): Promise<{ accepted: boolean; serverTime: string }>;
  sendSosLocation(type: SosUserType, userId: string, alertId: string, sample: SosSample): Promise<{ accepted: boolean; serverTime: string }>;
};
export function createSosRequest(trip: SosTrip, options?: { reason?: string; requestId?: string; location?: SosLocation }): SosRequest;
export function startSosLocationTracking(options: {
  sendLocation(sample: SosSample): Promise<unknown>;
  readSosStatus?(): Promise<{ status: string }>;
  onError?(error: unknown): void;
  geolocation?: Pick<Geolocation, "watchPosition" | "clearWatch">;
  intervalMs?: number;
  makeSampleId?(): string;
}): { stop(): void; flush(): Promise<void>; checkStatus(): Promise<void>; readonly stopped: boolean };
