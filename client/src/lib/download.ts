import { IOS } from "./ios";

export async function saveDownload(blob: Blob, name: string) {
  if (IOS) {
    const { invoke } = await import("@tauri-apps/api/core");
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(name)));
    await invoke("save_download", await blob.arrayBuffer(), { headers: { "x-filename": encoded } });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
