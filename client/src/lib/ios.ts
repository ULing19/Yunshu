// Tauri supplies the target to its frontend build, including the simulator.
export const IOS = import.meta.env?.VITE_AIRHAND_PLATFORM === "ios" ||
  (typeof navigator !== "undefined" && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)));
