export async function getSystemIdleMilliseconds(): Promise<number | null> {
  if (!("__TAURI_INTERNALS__" in window) || !navigator.userAgent.includes("Windows")) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const idle = await invoke<number | null>("system_idle_ms");
    return typeof idle === "number" && Number.isFinite(idle) && idle >= 0 ? idle : null;
  } catch {
    // The browser and older desktop shells still have window input events.
    return null;
  }
}
