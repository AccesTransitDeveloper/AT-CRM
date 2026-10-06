import { safeFetchJson } from "./api";
import { requestStorageAccess } from "./storageAccess";
import type { NewSupportChat, SupportAttachment, SupportChat, SupportReply } from "./supportTypes";

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let result = await safeFetchJson<T>(path, { credentials: "same-origin", ...options });
  if (result.status === 401 && result.code === "DRIVER_STORAGE_AUTH_REQUIRED") {
    await requestStorageAccess();
    result = await safeFetchJson<T>(path, { credentials: "same-origin", ...options });
  }
  if (!result.ok || result.data === undefined) throw new Error(result.error || "Support request failed");
  return result.data;
}
const json = (method: string, body: unknown): RequestInit => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
});
export const supportApi = {
  upload: (id: string, file: File, uploadId: string) => request<SupportAttachment>(
    `/api/support/tickets/${encodeURIComponent(id)}/attachments`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name), "x-upload-id": uploadId }, body: file
    }),
  attachmentUrl: (id: string, fileId: string, download = false) =>
    `${fileId.startsWith("file-")
      ? `/api/support/tickets/${encodeURIComponent(id)}/attachments/${encodeURIComponent(fileId)}`
      : `/api/support/files/${encodeURIComponent(fileId)}`}${download ? "?download=1" : ""}`,
  list: () => request<SupportChat[]>("/api/support/tickets"),
  get: (id: string, before?: number) => request<SupportChat>(
    `/api/support/tickets/${encodeURIComponent(id)}${before ? `?before=${before}` : ""}`
  ),
  create: (data: NewSupportChat) => request<SupportChat>("/api/support/tickets", json("POST", data)),
  update: (id: string, data: Partial<Pick<SupportChat, "status" | "category" | "priority" | "assignedTo">>) =>
    request<SupportChat>(`/api/support/tickets/${encodeURIComponent(id)}`, json("PUT", data)),
  reply: (id: string, data: SupportReply) =>
    request<SupportChat>(`/api/support/tickets/${encodeURIComponent(id)}/messages`, json("POST", data)),
  markRead: (id: string, throughSequence: number) => request<{ success: true }>(
    `/api/support/tickets/${encodeURIComponent(id)}/read`, json("POST", { throughSequence })
  )
};