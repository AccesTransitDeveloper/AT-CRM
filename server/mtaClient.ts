const origin = "https://mta-accessibletransit.com/api";
export const MTA_POLL_MS = 60000;

export class MtaServiceError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
type Options = {
  fetcher?: typeof fetch;
  password?: () => string | undefined;
  timeoutMs?: number;
};
export class MtaClient {
  private cookie = "";
  private authenticatedAt = 0;
  private authenticating?: Promise<void>;
  private cache = new Map<string, { until: number; value: unknown }>();
  private reads = new Map<string, Promise<unknown>>();
  private generation = 0;
  private fetcher: typeof fetch;
  private password: () => string | undefined;
  private timeoutMs: number;
  constructor(options: Options = {}) {
    this.fetcher = options.fetcher ?? fetch;
    this.password = options.password ?? (() => process.env.MTA_ADMIN_PASSWORD);
    this.timeoutMs = options.timeoutMs ?? 10000;
  }
  private async send(path: string, method: string, body?: unknown, cookie = this.cookie): Promise<Response> {
    return this.fetcher(`${origin}${path}`, {
      method, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs),
      headers: { Accept: "application/json", ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  }
  private async json(response: Response): Promise<any> {
    if (!response.headers.get("content-type")?.includes("application/json"))
      throw new MtaServiceError(502, "MTA_INVALID_RESPONSE", "AT MTA returned an invalid response.");
    // Bound response memory, including responses without Content-Length.
    const reader = response.body?.getReader();
    if (!reader) throw new MtaServiceError(502, "MTA_INVALID_RESPONSE", "AT MTA returned an empty response.");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 2 * 1024 * 1024) {
          await reader.cancel();
          throw new Error("Response limit exceeded");
        }
        chunks.push(part.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new MtaServiceError(502, "MTA_INVALID_RESPONSE", "AT MTA returned an invalid or oversized response.");
    } finally { reader.releaseLock(); }
  }
  async authenticate(force = false): Promise<void> {
    if (!force && this.cookie && Date.now() - this.authenticatedAt < 5 * 60000) return;
    if (this.authenticating) return this.authenticating;
    this.authenticating = (async () => {
      const password = this.password();
      if (!password) throw new MtaServiceError(503, "MTA_NOT_CONFIGURED", "AT MTA integration is not configured.");
      try {
        const login = await this.send("/auth/login", "POST", { password }, "");
        if (!login.ok) throw new Error("Upstream authentication denied");
        const cookie = login.headers.getSetCookie().map(value => value.split(";")[0])
          .find(value => value.startsWith("connect.sid="));
        if (!cookie || cookie.length > 2048) throw new Error("Missing upstream session");
        const identity = await this.send("/auth/me", "GET", undefined, cookie);
        if (!identity.ok) throw new Error("Missing upstream identity");
        const data = await this.json(identity);
        if (data.authenticated !== true || !["administrator", "dispatcher"].includes(data.role))
          throw new Error("Unsupported upstream role");
        this.cookie = cookie;
        this.authenticatedAt = Date.now();
      } catch {
        this.cookie = "";
        this.authenticatedAt = 0;
        throw new MtaServiceError(502, "MTA_AUTH_UNAVAILABLE", "Cannot authenticate with AT MTA. Check the integration configuration.");
      }
    })();
    try { await this.authenticating; } finally { this.authenticating = undefined; }
  }
  invalidate() { this.generation++; this.cache.clear(); this.reads.clear(); }
  async request(path: string, method = "GET", body?: unknown): Promise<any> {
    const read = method === "GET";
    if (read) {
      const cached = this.cache.get(path);
      if (cached && cached.until > Date.now()) return cached.value;
      const pending = this.reads.get(path);
      if (pending) return pending;
    }
    const generation = this.generation;
    const work = (async () => {
      await this.authenticate();
      let response: Response;
      try {
        response = await this.send(path, method, body);
        if (response.status === 401) {
          this.cookie = ""; this.authenticatedAt = 0; this.invalidate();
          // Reconnect reads only. Never replay a mutation automatically.
          if (read) {
            await this.authenticate();
            response = await this.send(path, method, body);
          }
        }
      } catch (error) {
        if (!read) this.invalidate();
        if (error instanceof MtaServiceError) throw error;
        throw new MtaServiceError(read ? 502 : 504,
          read ? "MTA_UNAVAILABLE" : "MTA_WRITE_OUTCOME_UNKNOWN",
          read ? "AT MTA is unavailable. Displayed data may be outdated." :
            "The result of this action is unknown. Refresh the trip before trying again.");
      }
      if (!response.ok) {
        const status = response.status;
        const message = status === 409 ? "The trip changed or this action is no longer permitted. Refresh it." :
          status === 403 ? "AT MTA does not permit this action." :
          status === 404 ? "The AT MTA trip or driver was not found." :
          status === 401 ? "The AT MTA session expired. Refresh before trying again." :
          status === 400 ? "AT MTA rejected the request. Check the trip and driver." :
          "AT MTA could not confirm the request. Refresh the trip.";
        if (!read) this.invalidate();
        throw new MtaServiceError([400, 401, 403, 404, 409, 429].includes(status) ? status : 502,
          !read && status >= 500 ? "MTA_WRITE_OUTCOME_UNKNOWN" : `MTA_UPSTREAM_${status}`, message);
      }
      let value: any;
      try { value = await this.json(response); } catch (error) {
        if (!read) {
          this.invalidate();
          throw new MtaServiceError(504, "MTA_WRITE_OUTCOME_UNKNOWN",
            "The result of this action is unknown. Refresh the trip before trying again.");
        }
        throw error;
      }
      if (read && generation === this.generation) {
        if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(path, { until: Date.now() + 5000, value });
      } else this.invalidate();
      return value;
    })();
    if (read) this.reads.set(path, work);
    try { return await work; } finally {
      if (read && this.reads.get(path) === work) this.reads.delete(path);
    }
  }
}
export const mtaClient = new MtaClient();
