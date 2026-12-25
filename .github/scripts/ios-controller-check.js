// Copied into client/src only for the simulator build. The distributable IPA has already been archived.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { api, toProblem } from "./lib/api";
import { openSession } from "./lib/actions";
import { t } from "./lib/i18n";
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

let controllerStage = "CONTROLLER_INITIALIZE";

// The stage occupies the whole display above the optional Android navigation row.
// Fit shares the controls' safe area. Fill must cover the full stage, including the insets.
function checkPhoneViewport(fit) {
  return until(() => {
    const stage = document.querySelector(".phone-session .stage")?.getBoundingClientRect();
    const nav = document.querySelector(".phone-nav")?.getBoundingClientRect();
    const canvas = document.querySelector(".phone-canvas");
    const screen = canvas?.querySelector(".remote-screen")?.getBoundingClientRect();
    if (!stage || !screen || !screen.width || !screen.height || canvas.classList.contains("safe-fit") !== fit) return false;
    const near = (a, b) => Math.abs(a - b) <= 1;
    if (!near(stage.left, 0) || !near(stage.top, 0) || !near(stage.right, innerWidth) ||
        !near(stage.bottom + (nav?.height ?? 0), window.visualViewport?.height ?? innerHeight)) return false;
    const expected = fit ? document.querySelector(".phone-handle-area")?.getBoundingClientRect() : stage;
    const box = canvas.getBoundingClientRect();
    if (!expected || !box.width || !box.height ||
        !["top", "right", "bottom", "left"].every(edge => near(box[edge], expected[edge]))) return false;
    const [inner, outer] = fit ? [screen, box] : [box, screen];
    return inner.left >= outer.left - 1 && inner.top >= outer.top - 1 &&
      inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1 &&
      (near(inner.width, outer.width) || near(inner.height, outer.height));
  }, fit ? "complete frame inside safe area" : "edge-to-edge video");
}

// Exercise the shipping iOS session controls in WKWebView before sending test input.
async function checkSessionControls() {
  const visible = selector => until(() => {
    const element = document.querySelector(selector);
    const bounds = element?.getBoundingClientRect();
    return bounds?.width && bounds.height && element;
  }, "session controls");
  controllerStage = "CONTROLLER_SESSION_UI_ORB";
  const orb = await visible(".phone-session .phone-orb");
  if (document.querySelector(".titlebar, .toolbar")) throw new Error("desktop session chrome");
  controllerStage = "CONTROLLER_SESSION_UI_FULLSCREEN";
  await api.setWindowFullscreen(true);
  controllerStage = "CONTROLLER_SESSION_UI_FIT";
  await checkPhoneViewport(true);
  controllerStage = "CONTROLLER_SESSION_UI_DOCK";
  orb.click();
  controllerStage = "CONTROLLER_SESSION_UI_SHORTCUTS";
  const more = await visible(`.phone-pill button[aria-label="${t("session.moreControls")}"]`);
  await until(() => {
    const actions = [...document.querySelectorAll(".phone-pill button")]
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    return actions.length === 6 && actions[0].getAttribute("aria-label") === t("virtual.keyboard") &&
      actions[1].getAttribute("aria-label") === t("virtual.mouse") && actions[4] === more && actions[5] === orb;
  }, "right-docked shortcut order");
  controllerStage = "CONTROLLER_SESSION_UI_ACTIONS";
  more.click();
  const action = key => [...document.querySelectorAll(".phone-actions button")]
    .find(button => button.textContent === t(key));
  await visible(".phone-primary");
  controllerStage = "CONTROLLER_SESSION_UI_MODES";
  action("virtual.mode").click();
  const modes = await visible(".phone-modes");
  if (modes.children.length !== 3) throw new Error("input modes");
  document.querySelector(".phone-back").click();
  await visible(".phone-primary");
  for (const fit of [false, true]) {
    controllerStage = fit ? "CONTROLLER_SESSION_UI_REFIT" : "CONTROLLER_SESSION_UI_FILL";
    action("scale.title").click();
    await visible(".phone-sheet .scale-menu");
    const label = t(fit ? "scale.fitScreen" : "scale.fill");
    const button = [...document.querySelectorAll(".scale-menu button")].find(item => item.textContent === label);
    if (!button) throw new Error("phone display modes");
    button.click();
    await visible(".phone-orb");
    await checkPhoneViewport(fit);
    orb.click();
    (await visible(`.phone-pill button[aria-label="${t("session.moreControls")}"]`)).click();
    await visible(".phone-primary");
  }
  controllerStage = "CONTROLLER_SESSION_UI_QUALITY";
  action("session.quality").click();
  await visible(".phone-sheet .quality-panel .uu-liq-bar");
  document.querySelector(".phone-sheet header button:last-child").click();
  (await visible(".phone-orb")).click();
  const keyboard = await visible(`.phone-pill button[aria-label="${t("virtual.keyboard")}"]`);
  controllerStage = "CONTROLLER_SESSION_UI_KEYBOARD";
  keyboard.click();
  await visible(".vi-keys");
  const functions = Array.from(document.querySelectorAll(".vi-tabs button"))
    .find(button => button.textContent === t("virtual.functions"));
  controllerStage = "CONTROLLER_SESSION_UI_FUNCTION_KEYS";
  functions.click();
  await visible('.vi-key[data-code="F12"]');
  await visible('.vi-key[data-code="PrintScreen"]');
  controllerStage = "CONTROLLER_SESSION_UI_SYSTEM_INPUT";
  document.querySelector(".vi-input-mode button:last-child").click();
  await visible(".vi-text textarea");
  document.querySelector(".vi-input-mode button:first-child").click();
  await visible('.vi-key[data-code="F1"]');
  controllerStage = "CONTROLLER_SESSION_UI_MOUSE";
  document.querySelector(".vi-close").click();
  (await visible(".phone-orb")).click();
  (await visible(`.phone-pill button[aria-label="${t("virtual.mouse")}"]`)).click();
  (await visible(".vi-tools button")).click();
  const restore = await visible(".vi-restore");
  // Put the minimized mouse over the normal right-hand dock. Both must be tappable.
  restore.style.setProperty("--vi-left", "100%");
  restore.style.setProperty("--vi-top", "35%");
  controllerStage = "CONTROLLER_SESSION_UI_FLOATING_MOUSE";
  await until(() => [orb, restore].every(button => {
    const r = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }), "overlapping floating controls");
  controllerStage = "CONTROLLER_SESSION_UI_MOUSE_RESTORE";
  restore.click();
  await visible(".vi-mouse-device");
  orb.click();
  controllerStage = "CONTROLLER_SESSION_UI_MOUSE_EXIT";
  (await visible(`.phone-pill button[aria-label="${t("virtual.exitMouse")}"]`)).click();
  await visible(".phone-orb");
}

const sessionFailures = new Map([
  "accountRequired", "directRequired", "codeNotFound", "hostOffline", "hostBusy",
  "pairingRequired", "pairingFailed", "pairingUnavailable", "serverTimeout",
  "serverUnreachable", "certMismatch", "hostKeyChanged", "rateLimited", "notConnected",
].map(kind => [kind, "SESSION_" + kind.replace(/[A-Z]/g, "_$&").toUpperCase()]));

async function testController() {
  const progress = label => saveDownload(new Blob([label]), "step-" + label + ".txt");
  let authStage = "auth-runtime-enabled";
  if (fixture.authMode) controllerStage = "CONTROLLER_AUTH_LOGIN";
  if (fixture.authMode) {
    // auth_state is a native pre-login command. appInfo is an authenticated
    // console RPC and cannot be used to probe the logged-out gate.
    const authEnabled = !!(await invoke("auth_state")).enabled;
    await progress(authEnabled ? "auth-runtime-enabled" : "auth-runtime-disabled");
    if (!authEnabled) throw new Error("AUTH_RUNTIME_DISABLED");
    let statusDenied = false;
    try { await invoke("ios_share_state"); } catch { statusDenied = true; }
    if (!statusDenied) throw new Error("AUTH_PERMISSION_STATE");
    let shareDenied = false;
    try { await invoke("ios_share_start"); } catch { shareDenied = true; }
    if (!shareDenied) throw new Error("AUTH_PERMISSION_START");
    await progress("auth-permissions-verified");
    const loginCard = await until(() => document.querySelector(".auth-card"), "AUTH_GATE_RENDER");
    const loginTitle = loginCard.querySelector("h1")?.textContent?.trim() ?? "";
    const tabs = loginCard.querySelectorAll('[role="tab"]');
    if (!loginTitle || tabs.length !== 3) throw new Error("AUTH_GATE_MARKUP");
    await progress("auth-gate-visible");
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
    }, "AUTH_PASSWORD_FORM");
    await progress("auth-password-form-visible");
    if (!loginCard.querySelector('input[type="tel"]')?.getAttribute("placeholder") ||
        !loginCard.querySelector('input[type="password"]')?.getAttribute("placeholder")) {
      throw new Error("AUTH_FIELD_LABELS");
    }
    await progress("auth-login-form-visible");
    await new Promise(resolve => setTimeout(resolve, 20000));
    authStage = "auth-qr-polling";
    await progress(authStage);
    const accountApi = api.account;
    if (!accountApi) throw new Error("AUTH_RUNTIME_DISABLED");
    const qrPoll = accountApi.qrPoll.bind(accountApi);
    accountApi.qrPoll = async qrId => {
      try {
        return await qrPoll(qrId);
      } catch (error) {
        const problem = toProblem(error);
        const message = [
          problem?.detail,
          error?.message,
          error?.detail,
          typeof error === "string" ? error : null,
          (() => { try { return JSON.stringify(error); } catch { return null; } })(),
        ].filter(Boolean).join(" ");
        const match = message.match(/AUTH:storage_error:(path|encode|keychain_write|session_file|keychain_cleanup)\b/);
        await progress(match ? "auth-storage-" + match[1] : "auth-qr-poll-rejected");
        throw error;
      }
    };
    loginCard.querySelectorAll('[role="tab"]')[0].click();
    await until(() => store.get().account?.enabled && store.get().account.loggedIn,
      "mock QR account login");
    authStage = "auth-login-observed";
    await progress(authStage);
    authStage = "auth-appinfo-started";
    await progress(authStage);
    const nativeState = await invoke("auth_state");
    await progress(nativeState.loggedIn ? "auth-native-session-present" : "auth-native-session-missing");
    if (!nativeState.loggedIn) throw new Error("AUTH_NATIVE_SESSION_MISSING");
    await Promise.race([
      api.appInfo(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("AUTH_APPINFO_TIMEOUT")), 15000)),
    ]);
    authStage = "auth-appinfo-complete";
    await progress(authStage);
    await progress("console");
  }
  const expectedUserId = fixture.authMode ? store.get().account?.userId : undefined;
  if (fixture.authMode && !expectedUserId) throw new Error("AUTH_NATIVE_SESSION_MISSING");
  controllerStage = "CONTROLLER_IDLE_SHARE_STATE";
  const idleShare = await invoke("ios_share_state");
  if (idleShare.running || idleShare.capturing || idleShare.code || idleShare.pairingCode) {
    throw new Error("A fresh iPhone unexpectedly advertised an active share");
  }
  await until(() => store.get().iosHost === null, "fresh controller without a hosting identity");
  controllerStage = "CONTROLLER_SSH_PROBE";
  await until(async () => {
    const peers = await invoke("ssh_probe_targets", { targets: [[fixture.sshHost, "", "", fixture.sshPort]] });
    return peers.some(peer => peer.sshOpen && peer.banner.startsWith("SSH-"));
  }, "SSH banner probe");
  await progress("ssh-probe");
  controllerStage = "CONTROLLER_SSH_CONNECT";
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
    }, expectedUserId });
    controllerStage = "CONTROLLER_SSH_INTERACTIVE";
    await until(() => decodeOutput().includes("test-shell-ready"), "interactive shell ready");
    await invoke("ssh_input", { sid, data: btoa("terminal-roundtrip\r"), expectedUserId });
    await until(() => decodeOutput().includes("echo:terminal-roundtrip"), "interactive shell input");
  } finally {
    unlisten();
  }
  controllerStage = "CONTROLLER_SSH_EXEC";
  await until(async () => {
    try { return (await invoke("ssh_exec_quick", {sid, cmd: "printf apple-controller", expectedUserId})).trim() === "apple-controller"; }
    catch { return false; }
  }, "SSH exec");
  controllerStage = "CONTROLLER_SFTP";
  const data = btoa("Airhand SFTP round trip");
  const write = await invoke("ssh_sftp", {sid, req: {op: "write", path: fixture.path, offset: 0, truncate: true, data}, expectedUserId});
  const read = await invoke("ssh_sftp", {sid, req: {op: "read", path: fixture.path, offset: 0, len: 128}, expectedUserId});
  if (write.kind !== "ok" || read.data !== data) throw new Error("SFTP byte comparison");
  await saveDownload(new Blob([atob(read.data)]), "sftp.txt");
  for (const action of ["restart", "shutdown"]) {
    let rejected = false;
    try { await invoke("ssh_power", { sid, action, expectedUserId }); }
    catch (error) { rejected = String(error).includes("exit status 1"); }
    if (!rejected) throw new Error("SSH power rejection was not reported");
  }
  await progress("ssh-power-denied");
  await invoke("ssh_close", {sid});
  await progress("ssh");

  controllerStage = "CONTROLLER_WEBDAV";
  const dav = {...await api.webdav.loadConfig(expectedUserId), url: fixture.dav, username: "fixture-user", password: "disposable-dav-password", remoteFile: "sync.json", backupRetention: 1, autoSync: false};
  await api.webdav.saveConfig(dav, expectedUserId);
  const savedDav = await api.webdav.loadConfig(expectedUserId);
  if (savedDav.username !== dav.username || savedDav.password !== dav.password) throw new Error("WebDAV credentials did not survive saving");
  const backup = await api.webdav.backup({shared: {appleTest: "round trip"}}, expectedUserId);
  const found = await api.webdav.test(dav, expectedUserId);
  if (!backup.ok || !found.profiles.some(p => p.platform === "ios")) throw new Error("WebDAV profile readback");
  const sourceProfile = fixture.authMode ? "__all__" : backup.profiles[0].profileId;
  const restored = await api.webdav.restore({sourceProfile, syncServer: false, syncSettings: true, syncDevices: true}, {}, expectedUserId);
  if (!restored.ok || restored.appliedShared?.appleTest !== "round trip") throw new Error("WebDAV restore");

  await progress("dav");
  controllerStage = "CONTROLLER_SERVER_CONFIG";
  const app = await api.saveServer(fixture.relay, fixture.relayFp);
  if (!app.pinned || !app.configured) throw new Error("relay not pinned");
  store.setApp(app);
  await until(async () => (await api.serverStatus()).state === "connected", "relay configuration");
  await progress("relay-connected");
  controllerStage = "CONTROLLER_SESSION";
  const quality = {codec: "h264", fps: 24, bitrateKbps: 1200, maxShort: 720, adaptive: false};
  const options = {pairing: fixture.pairing};
  await openSession(fixture.code, quality, options);
  if (!fixture.authMode) {
    // Code lookup needs an account. A manually addressed LAN peer still requires pairing.
    controllerStage = "CONTROLLER_PUBLIC_DENIAL";
    const state = store.get();
    if (state.draft?.error?.kind !== "accountRequired" || state.sessions.length !== 0) {
      throw new Error("expected unauthenticated lookup to be rejected");
    }
    await progress("account-required");
    controllerStage = "CONTROLLER_SESSION";
    await openSession(fixture.directAddr, quality, options);
  }
  const session = await until(() => {
    const {draft, sessions} = store.get();
    if (draft?.error) {
      controllerStage = sessionFailures.get(draft.error.kind) ?? "CONTROLLER_SESSION";
      throw new Error("session failed");
    }
    return sessions.find(s => s.sid !== null);
  }, "paired controller session");
  await progress("session-connected");
  controllerStage = "CONTROLLER_FRAME_DECODE";
  // The size callback is emitted only after VideoDecoder outputs a frame in the actual WebKit worker.
  await until(() => session.frames.some(f => f.w > 16 && f.h > 9), "H.264 frame decode");
  await progress("frame-decoded");
  controllerStage = "CONTROLLER_DIRECT_PATH";
  await until(() => session.stats.direct && session.state === "live", "direct media path");
  await progress("direct-path");
  controllerStage = "CONTROLLER_SESSION_UI";
  await checkSessionControls();
  await progress("session-ui");
  // The disposable video fixture identifies as Windows and has no OS lock screen.
  // Drive the UI event locally, then use the real native vault and session transport.
  controllerStage = "CONTROLLER_UNLOCK";
  session.onEvent({ type: "lockState", locked: true });
  const unlock = await until(() => document.querySelector(".phone-unlock button:first-child:not(:disabled)"), "unlock shortcut");
  unlock.click();
  const input = await until(() => document.querySelector(".device-control-dialog input[type=password]"), "unlock setup");
  const save = await until(() => document.querySelector(".device-control-dialog .btn-primary:not(:disabled)"), "unlock option load");
  if (save.textContent !== t("unlock.saveAndSend")) throw new Error("missing first unlock action");
  input.value = "disposable-fixture";
  save.click();
  await until(() => !document.querySelector(".device-control-dialog") && session.unlockBusy, "unlock sent");
  const saved = await api.unlockVault.configured(session.sid);
  if (!saved || saved.autoUnlock || saved.method !== "auto" || !saved.submit) throw new Error("unlock options");
  session.onEvent({ type: "lockState", locked: false });
  await until(() => !document.querySelector(".phone-unlock") && !session.unlockBusy, "unlock completed");
  await session.configureUnlock(null, null);
  if (await api.unlockVault.configured(session.sid)) throw new Error("credential removal");
  await progress("unlock");
  if (fixture.authMode) {
    controllerStage = "CONTROLLER_RESUME";
    const before = session.sid;
    let backgrounded = false;
    let resumed = false;
    let freshStats = false;
    let disconnected = false;
    const visibility = () => {
      if (document.hidden) backgrounded = true;
      else if (backgrounded) resumed = true;
    };
    document.addEventListener("visibilitychange", visibility);
    const unsubscribe = session.addEventListener(event => {
      if (event.type === "closed" && !disconnected) {
        disconnected = true;
        const reasons = {
          consoleLost: "CONTROLLER_RESUME_CONSOLE",
          hostUnresponsive: "CONTROLLER_RESUME_SILENCE",
          directRequired: "CONTROLLER_RESUME_PATH",
          sessionEnded: "CONTROLLER_RESUME_ENDED",
        };
        controllerStage = reasons[event.reason?.kind] ?? "CONTROLLER_RESUME_CLOSED";
      }
      if (resumed && event.type === "stats" && event.direct) freshStats = true;
    });
    try {
      await progress("switch-app");
      await until(() => {
        if (disconnected || session.sid !== before) throw new Error("session ended during an app switch");
        return freshStats && session.state === "live" && session.visible;
      }, "live after switching apps");
      await progress("resume");
    } finally {
      unsubscribe();
      document.removeEventListener("visibilitychange", visibility);
    }
  }
  controllerStage = "CONTROLLER_INPUT";
  session.sendText(`Yunshu ${fixture.authMode ? "account" : "public"} input round trip`);
}

testController().then(() => saveDownload(new Blob(["passed"]), "controller-result.txt"))
  .catch(e => {
    // Never persist exception text: network errors can contain fixture URLs or
    // request details. The stage and fixed error code are sufficient to debug.
    const message = String(e?.message ?? "");
    const code = ["AUTH_RUNTIME_DISABLED", "AUTH_PERMISSION_STATE", "AUTH_PERMISSION_START",
      "AUTH_GATE_RENDER", "AUTH_GATE_MARKUP", "AUTH_PASSWORD_FORM", "AUTH_FIELD_LABELS",
      "AUTH_NATIVE_SESSION_MISSING", "AUTH_STORAGE_ERROR", "AUTH_APPINFO_TIMEOUT"].includes(message)
      ? message : controllerStage;
    return saveDownload(new Blob(["failed:" + code]), "controller-result.txt");
  });
