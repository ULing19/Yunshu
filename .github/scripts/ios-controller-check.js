// Copied into client/src only for the simulator build. The distributable IPA has already been archived.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { api } from "./lib/api";
import { openSession } from "./lib/actions";
import { store } from "./lib/store";
import { saveDownload } from "./lib/download";
import fixture from "./ios-fixture.json";

async function until(check, label) {
  for (let attempt = 0; attempt < 90; attempt++) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(label);
}

async function testController() {
  const progress = label => saveDownload(new Blob([label]), "step-" + label + ".txt");
  if (fixture.authMode) {
    let statusDenied = false;
    try { await invoke("ios_share_state"); } catch { statusDenied = true; }
    if (!statusDenied) throw new Error("Screen sharing details visible before sign-in");
    let shareDenied = false;
    try { await invoke("ios_share_start"); } catch { shareDenied = true; }
    if (!shareDenied) throw new Error("Screen sharing was allowed before account sign-in");
    const loginCard = await until(() => document.querySelector(".auth-card"), "authentication login gate");
    const loginTitle = loginCard.querySelector("h1")?.textContent?.trim() ?? "";
    const tabs = loginCard.querySelectorAll('[role="tab"]');
    if (!loginTitle || tabs.length !== 3) throw new Error("Authentication login gate markup");
    tabs[2].click();
    await until(() => {
      const card = document.querySelector(".auth-card");
      const phone = card?.querySelector('input[type="tel"]');
      const password = card?.querySelector('input[type="password"]');
      const submit = card?.querySelector('form button[type="submit"]');
      const visible = element => {
        const bounds = element?.getBoundingClientRect();
        return !!bounds && bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.top < innerHeight;
      };
      return visible(phone) && visible(password) && visible(submit);
    }, "visible password login form");
    if (!loginCard.querySelector('input[type="tel"]')?.getAttribute("placeholder") ||
        !loginCard.querySelector('input[type="password"]')?.getAttribute("placeholder")) {
      throw new Error("Login form field labels and placeholders must be visible");
    }
    await progress("auth-login-form-visible");
    await new Promise(resolve => setTimeout(resolve, 20000));
    loginCard.querySelectorAll('[role="tab"]')[0].click();
    await until(() => store.get().account?.enabled && store.get().account.loggedIn,
      "mock QR account login");
    await api.appInfo();
    await progress("console");
  }
  const idleShare = await invoke("ios_share_state");
  if (idleShare.running || idleShare.capturing || idleShare.code || idleShare.pairingCode) {
    throw new Error("A fresh iPhone unexpectedly advertised an active share");
  }
  await until(async () => {
    const peers = await invoke("ssh_probe_targets", { targets: [[fixture.sshHost, "", "", fixture.sshPort]] });
    return peers.some(peer => peer.sshOpen && peer.banner.startsWith("SSH-"));
  }, "SSH banner probe");
  let sid;
  const shellOutput = [];
  const unlisten = await listen("ssh-event", event => {
    if ((sid === undefined || event.payload.sid === sid) && event.payload.kind === "output") {
      shellOutput.push(event.payload.data);
    }
  });
  const decodeOutput = () => shellOutput.map(raw => atob(raw)).join("");
  try {
    sid = await invoke("ssh_connect", { config: {
      host: fixture.sshHost, port: fixture.sshPort, username: fixture.user,
      privateKey: fixture.key, enableProbe: false,
    } });
    await until(() => decodeOutput().includes("test-shell-ready"), "interactive shell ready");
    await invoke("ssh_input", { sid, data: btoa("terminal-roundtrip\r") });
    await until(() => decodeOutput().includes("echo:terminal-roundtrip"), "interactive shell input");
  } finally {
    unlisten();
  }
  await until(async () => {
    try { return (await invoke("ssh_exec_quick", {sid, cmd: "printf apple-controller"})).trim() === "apple-controller"; }
    catch { return false; }
  }, "SSH exec");
  const data = btoa("Airhand SFTP round trip");
  const write = await invoke("ssh_sftp", {sid, req: {op: "write", path: fixture.path, offset: 0, truncate: true, data}});
  const read = await invoke("ssh_sftp", {sid, req: {op: "read", path: fixture.path, offset: 0, len: 128}});
  if (write.kind !== "ok" || read.data !== data) throw new Error("SFTP byte comparison");
  await saveDownload(new Blob([atob(read.data)]), "sftp.txt");
  await invoke("ssh_close", {sid});
  await progress("ssh");

  const dav = {...await api.webdav.loadConfig(), url: fixture.dav, remoteFile: "sync.json", backupRetention: 1, autoSync: false};
  await api.webdav.saveConfig(dav);
  const backup = await api.webdav.backup({shared: {appleTest: "round trip"}});
  const found = await api.webdav.test(dav);
  if (!backup.ok || !found.profiles.some(p => p.platform === "ios")) throw new Error("WebDAV profile readback");
  const restored = await api.webdav.restore({sourceProfile: backup.profiles[0].profileId, syncServer: false, syncSettings: true, syncDevices: true}, {});
  if (!restored.ok || restored.appliedShared?.appleTest !== "round trip") throw new Error("WebDAV restore");

  await progress("dav");
  await api.saveServer(fixture.relay, "");
  await until(async () => (await api.serverStatus()).state === "connected", "relay configuration");
  await openSession(fixture.code, {codec: "h264", fps: 24, bitrateKbps: 1200, maxShort: 720, adaptive: false}, {pairing: fixture.pairing});
  const session = await until(() => store.get().sessions.find(s => s.sid !== null), "paired controller session");
  // The size callback is emitted only after VideoDecoder outputs a frame in the actual WebKit worker.
  await until(() => session.frames.some(f => f.w > 16 && f.h > 9), "H.264 frame decode");
  session.sendText(`Yunshu ${fixture.authMode ? "account" : "public"} input round trip`);
}

testController().then(() => saveDownload(new Blob(["passed"]), "controller-result.txt"))
  .catch(e => saveDownload(new Blob(["failed: " + String(e?.message ?? e?.kind ?? e)]), "controller-result.txt"));
