let pending: Promise<void> | undefined;

export function requestStorageAccess(): Promise<void> {
  if (!pending) {
    pending = new Promise<void>((resolve, reject) => {
      window.dispatchEvent(new CustomEvent("driver-storage-access", {
        detail: { resolve, reject }
      }));
    }).finally(() => { pending = undefined; });
  }
  return pending;
}