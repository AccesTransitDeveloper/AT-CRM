import type { MtaActionStatus, MtaDetail, MtaPage } from "./mtaTypes";

export class MtaApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}
async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const mutation = path.startsWith("/trips/") && options.method && options.method !== "GET";
  const unknown = () => new MtaApiError("The result is unknown. Refresh the trip before trying again.", 0, "MTA_WRITE_OUTCOME_UNKNOWN");
  let response: Response;
  try { response = await fetch(`/api/mta${path}`, { credentials: "same-origin", ...options }); }
  catch (error) {
    if (mutation) throw unknown();
    throw error;
  }
  let body: any;
  try { body = await response.json(); } catch {
    if (mutation) throw unknown();
    throw new MtaApiError("AT MTA returned an invalid response. Please refresh.", response.status);
  }
  if (!response.ok) throw new MtaApiError(body.error || "AT MTA request failed", response.status, body.code);
  if (path.startsWith("/trips/") && (!body?.trip || !Number.isSafeInteger(body.trip.id) || body.trip.source !== "at_mta" ||
    (body.driver && (typeof body.driver.externalDriverId !== "string" || body.driver.externalDriverId !== body.trip.assignedDriverId)))) {
    if (mutation) throw unknown();
    throw new MtaApiError("AT MTA returned invalid trip details.", 502, "MTA_INVALID_RESPONSE");
  }
  if (path.startsWith("/trips?") && (body?.source !== "at_mta" || !Array.isArray(body.trips) || !Array.isArray(body.drivers)))
    throw new MtaApiError("AT MTA returned an invalid trip list.", 502, "MTA_INVALID_RESPONSE");
  return body as T;
}
const write = <T>(path: string, method: string, body?: unknown) => request<T>(path, {
  method, headers: { "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) })
});

export const mtaApi = {
  login: (password: string) => write<{ authenticated: true }>("/access", "POST", { password }),
  logout: () => write<{ authenticated: false }>("/access", "DELETE"),
  getPage: (params: { offset?: number; limit?: number; status?: string; broker?: string } = {}, signal?: AbortSignal) =>
    request<MtaPage>(`/trips?${new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]))}`, { signal }),
  getTrip: (id: number, signal?: AbortSignal) => request<MtaDetail>(`/trips/${id}`, { signal }),
  assign: (id: number, driverId: number) => write<MtaDetail>(`/trips/${id}/assign`, "POST", { driver_id: driverId }),
  rematch: (id: number) => write<MtaDetail>(`/trips/${id}/rematch`, "POST"),
  updateStatus: (id: number, status: MtaActionStatus) => write<MtaDetail>(`/trips/${id}/status`, "PATCH", { status })
};
