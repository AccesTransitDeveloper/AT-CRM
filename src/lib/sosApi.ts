import { safeFetchJson } from "./api";
import { requestStorageAccess } from "./storageAccess";
import type { SosAlert, SosFeed, SosUpdate } from "./sosTypes";

export class SosApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const upstream = options?.signal;
  const cancel = () => controller.abort(upstream?.reason);
  upstream?.addEventListener("abort", cancel, { once: true });
  if (upstream?.aborted) cancel();
  const timeout = setTimeout(() => controller.abort(new DOMException("SOS request timed out", "TimeoutError")), 12000);
  try {
    const result = await safeFetchJson<T>(path, {
      credentials: "same-origin", cache: "no-store", ...options, signal: controller.signal
    });
    if (!result.ok || result.data === undefined) throw new SosApiError(result.error || "SOS request failed", result.status || 0);
    return result.data;
  } finally {
    clearTimeout(timeout);
    upstream?.removeEventListener("abort", cancel);
  }
}
export const sosApi = {
  // Background polling must never repeatedly open a credentials dialog.
  list: (status: "active" | "all" = "active", signal?: AbortSignal) =>
    request<SosFeed>(`/api/sos/alerts?status=${status}`, { signal }),
  get: (id: string) => request<SosAlert>(`/api/sos/alerts/${encodeURIComponent(id)}`),
  update: (id: string, data: SosUpdate) => request<SosAlert>(`/api/sos/alerts/${encodeURIComponent(id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data)
  }),
  connect: async () => { await requestStorageAccess(); return sosApi.list(); }
};
