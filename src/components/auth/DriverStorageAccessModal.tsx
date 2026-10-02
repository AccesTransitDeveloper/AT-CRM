import React, { useEffect, useState } from "react";

export function DriverStorageAccessModal() {
  const [access, setAccess] = useState<{resolve: () => void; reject: (error: Error) => void} | null>(null);
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const listener = (event: Event) => {
      setAccess((event as CustomEvent).detail);
      setError(""); setKey("");
    };
    window.addEventListener("driver-storage-access", listener);
    return () => window.removeEventListener("driver-storage-access", listener);
  }, []);
  if (!access) return null;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const response = await fetch("/api/driver-storage/session", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Access denied");
      setKey(""); setAccess(null); access.resolve();
    } catch (error: any) { setError(error.message || "Connection failed"); }
    finally { setBusy(false); }
  };
  return <div className="fixed inset-0 z-[200] bg-slate-950/90 flex items-center justify-center p-4">
    <form onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="storage-access-title"
      className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 text-white space-y-4">
      <h2 id="storage-access-title" className="text-xl font-semibold">Private driver storage</h2>
      <p className="text-sm text-slate-400">Enter the driver storage access key to view applications, photographs and documents. Access expires after 8 hours.</p>
      <label className="block text-sm">Storage access key
        <input autoFocus required type="password" autoComplete="off" value={key} onChange={e => setKey(e.target.value)}
          className="mt-2 w-full rounded-lg bg-slate-950 border border-slate-700 p-3" />
      </label>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <div className="flex justify-end gap-3">
        <button type="button" disabled={busy} onClick={() => {
          access.reject(new Error("Storage access cancelled")); setAccess(null); setKey("");
        }} className="px-4 py-2 rounded-lg bg-slate-800">Cancel</button>
        <button disabled={busy} className="px-4 py-2 rounded-lg bg-sky-600">{busy ? "Connecting…" : "Unlock storage"}</button>
      </div>
    </form>
  </div>;
}