/**
 * CRM transport for TRUSTED application backends only.
 * Never ship the CRM key in Flutter, browser or React Native application bundles.
 */
export class SosClientError extends Error {
  constructor(message, status) { super(message); this.status = status; this.retryable = status === 0 || status >= 500 || status === 429; }
}
export function createSosClient({ baseUrl, apiKey, fetchImpl = globalThis.fetch }) {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))
    throw new Error("Use HTTPS outside loopback development");
  if (!apiKey || typeof fetchImpl !== "function") throw new Error("A backend CRM key and fetch implementation are required");
  const base = baseUrl.replace(/\/+$/, "");
  const id = value => encodeURIComponent(String(value));
  const identity = (type, userId) => {
    if (!["driver", "passenger"].includes(type)) throw new Error("Invalid SOS user type");
    return `/api/external/sos/${type}/${id(userId)}`;
  };
  async function request(path, method = "GET", body) {
    let response;
    try { response = await fetchImpl(base + path, {
      method, headers: { "x-api-key": apiKey, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000)
    }); } catch { throw new SosClientError("Delivery not confirmed; retain and retry the SAME request/sample ID.", 0); }
    let data;
    try { data = await response.json(); } catch { throw new SosClientError("CRM returned an invalid response", response.status >= 500 ? response.status : 502); }
    if (!response.ok) throw new SosClientError(data.error || "SOS request failed", response.status);
    return data;
  }
  return {
    registerTrip: trip => request(`/api/external/sos/trips/${id(trip.id)}`, "PUT", { trip }),
    raiseSos: (type, userId, payload) => request(identity(type, userId) + "/alerts", "POST", payload),
    getSos: (type, userId, alertId) => request(identity(type, userId) + `/alerts/${id(alertId)}`),
    listSos: (type, userId) => request(identity(type, userId) + "/alerts"),
    sendTripLocation: (type, userId, tripId, sample) =>
      request(identity(type, userId) + `/trips/${id(tripId)}/location`, "POST", sample),
    sendSosLocation: (type, userId, alertId, sample) =>
      request(identity(type, userId) + `/alerts/${id(alertId)}/location`, "POST", sample)
  };
}
// Persist this exact object in your app/backend outbox before sending.
// Do not call again to generate a new UUID after an uncertain delivery.
export function createSosRequest(trip, { reason = "", requestId = crypto.randomUUID(), location } = {}) {
  return JSON.parse(JSON.stringify({ requestId, tripId: trip.id, trip, reason,
    ...(location ? { location } : {}) }));
}

/**
 * Explicitly start after user consent, not on application startup.
 * sendLocation and readSosStatus call YOUR app backend using its normal user auth.
 * No CRM API key belongs in this tracker.
 * Native apps may supply their platform geolocation adapter.
 */
export function startSosLocationTracking({
  sendLocation, readSosStatus, onError = () => {}, geolocation = globalThis.navigator?.geolocation,
  intervalMs = 2000, makeSampleId = () => crypto.randomUUID()
}) {
  if (!geolocation?.watchPosition || !geolocation?.clearWatch) throw new Error("GPS is unavailable; SOS can still be sent without it.");
  if (typeof sendLocation !== "function" || intervalMs < 2000) throw new Error("A location sender and interval >= 2000ms are required");
  let stopped = false, sending = false, pending = null, latest = null, checking = false;
  let timer, statusTimer, watchId;
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer); clearInterval(statusTimer);
    if (watchId !== undefined) geolocation.clearWatch(watchId);
    latest = null; pending = null;
  }
  async function tick() {
    if (stopped || sending) return;
    if (!pending && latest) { pending = { sampleId: makeSampleId(), location: latest }; latest = null; }
    if (!pending) return;
    sending = true;
    try {
      await sendLocation(JSON.parse(JSON.stringify(pending)));
      pending = null;
    } catch (error) {
      onError(error);
      if ([400, 401, 403, 404, 409].includes(error?.status)) stop();
    } finally { sending = false; }
  }
  async function checkStatus() {
    if (stopped || checking || !readSosStatus) return;
    checking = true;
    try { if ((await readSosStatus()).status === "resolved") stop(); }
    catch (error) { onError(error); if ([401, 403, 404].includes(error?.status)) stop(); }
    finally { checking = false; }
  }
  watchId = geolocation.watchPosition(position => {
    if (stopped) return;
    latest = { latitude: position.coords.latitude, longitude: position.coords.longitude,
      accuracyMeters: position.coords.accuracy, capturedAt: new Date(position.timestamp).toISOString() };
  }, error => { onError(error); if (error.code === 1) stop(); },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
  if (stopped) geolocation.clearWatch(watchId);
  else {
    timer = setInterval(tick, intervalMs);
    if (readSosStatus) statusTimer = setInterval(checkStatus, 5000);
  }
  return { stop, flush: tick, checkStatus, get stopped() { return stopped; } };
}
