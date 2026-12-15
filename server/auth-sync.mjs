import { createHash } from "node:crypto";

const repoWatchers = new Map();
const repoFileLocks = new Map();
const MAX_WATCHERS_PER_USER = 12;
const DEFAULT_WATCH_TIMEOUT_MS = 25_000;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseDocument(bytes, label) {
  let document;
  try {
    document = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!isRecord(document) || !isRecord(document.profiles)) {
    throw new Error(`${label} has an invalid sync document shape`);
  }
  return document;
}

function profileUpdatedAt(profile) {
  const value = Number(profile?.updatedAt);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function validProfileId(profileId) {
  return (
    /^[A-Za-z0-9._-]{1,128}$/.test(profileId) &&
    !["__proto__", "constructor", "prototype"].includes(profileId)
  );
}

export function repoRevision(bytes) {
  return `"${createHash("sha256").update(bytes).digest("hex")}"`;
}

/** Merge account sync documents so a stale device cannot erase other device profiles. */
export function mergeSyncDocuments(previousBytes, incomingBytes) {
  const incoming = parseDocument(incomingBytes, "incoming sync document");
  const previous = previousBytes
    ? parseDocument(previousBytes, "stored sync document")
    : { schemaVersion: 0, updatedAt: 0, latestProfileId: "", profiles: {}, backups: [] };
  const profiles = Object.assign(Object.create(null), previous.profiles);

  for (const [profileId, candidate] of Object.entries(incoming.profiles)) {
    if (!validProfileId(profileId) || !isRecord(candidate)) continue;
    const current = profiles[profileId];
    if (!isRecord(current) || profileUpdatedAt(candidate) >= profileUpdatedAt(current)) {
      profiles[profileId] = candidate;
    }
  }

  const latest = Object.entries(profiles).reduce(
    (best, [profileId, profile]) =>
      profileUpdatedAt(profile) > best.updatedAt
        ? { profileId, updatedAt: profileUpdatedAt(profile) }
        : best,
    { profileId: "", updatedAt: 0 },
  );
  const document = {
    ...previous,
    ...incoming,
    schemaVersion: Math.max(Number(previous.schemaVersion) || 0, Number(incoming.schemaVersion) || 0),
    updatedAt: Math.max(Number(previous.updatedAt) || 0, Number(incoming.updatedAt) || 0),
    latestProfileId: latest.profileId || incoming.latestProfileId || previous.latestProfileId || "",
    profiles,
    backups: Array.isArray(incoming.backups) ? incoming.backups : [],
  };
  return Buffer.from(JSON.stringify(document, null, 2));
}

function watcherKey(userId, fileName) {
  return `${userId}\u0000${fileName}`;
}

function repoProfileRevisions(bytes) {
  if (bytes === null) return {};
  try {
    const document = parseDocument(bytes, "stored sync document");
    return Object.fromEntries(
      Object.entries(document.profiles)
        .filter(([profileId, profile]) => validProfileId(profileId) && isRecord(profile))
        .map(([profileId, profile]) => [
          profileId,
          createHash("sha256").update(JSON.stringify(profile)).digest("hex"),
        ]),
    );
  } catch {
    return {};
  }
}

function sendRepoSnapshot(res, revision, profileRevisions) {
  if (res.destroyed || res.writableEnded) return;
  const body = JSON.stringify({ revision, profileRevisions });
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ETag: revision,
  });
  res.end(body);
}

function sendWatcherLimit(res, revision) {
  if (res.destroyed || res.writableEnded) return;
  const body = JSON.stringify({ error: "too_many_watchers" });
  res.writeHead(429, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ETag: revision,
  });
  res.end(body);
}

/** Serialize read/merge/write cycles for one account file across Repo and WebDAV routes. */
export async function withRepoFileLock(userId, fileName, action) {
  const key = watcherKey(userId, fileName);
  const previous = repoFileLocks.get(key) || Promise.resolve();
  let release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  const current = previous.then(() => barrier);
  repoFileLocks.set(key, current);

  await previous;
  try {
    return await action();
  } finally {
    release();
    if (repoFileLocks.get(key) === current) repoFileLocks.delete(key);
  }
}

export function notifyRepoChanged(userId, fileName) {
  const key = watcherKey(userId, fileName);
  for (const wake of [...(repoWatchers.get(key) || [])]) wake();
}

/** Wait for an authenticated caller's own repository file revision to change. */
export function waitForRepoChange({
  req,
  res,
  userId,
  fileName,
  currentBytes,
  timeoutMs = DEFAULT_WATCH_TIMEOUT_MS,
}) {
  const currentSnapshot = () => {
    const bytes = currentBytes();
    return {
      revision: bytes === null ? '"missing"' : repoRevision(bytes),
      profileRevisions: repoProfileRevisions(bytes),
    };
  };
  const initialSnapshot = currentSnapshot();
  const requestedRevision = req.headers["if-none-match"];
  if (typeof requestedRevision !== "string" || requestedRevision !== initialSnapshot.revision) {
    return sendRepoSnapshot(res, initialSnapshot.revision, initialSnapshot.profileRevisions);
  }

  const key = watcherKey(userId, fileName);
  let watchers = repoWatchers.get(key);
  if (!watchers) {
    watchers = new Set();
    repoWatchers.set(key, watchers);
  }
  let userWatcherCount = 0;
  for (const [watchKey, entries] of repoWatchers) {
    if (watchKey.startsWith(`${userId}\u0000`)) userWatcherCount += entries.size;
  }
  if (userWatcherCount >= MAX_WATCHERS_PER_USER) {
    if (watchers.size === 0) repoWatchers.delete(key);
    return sendWatcherLimit(res, initialSnapshot.revision);
  }

  let settled = false;
  const cleanup = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    watchers.delete(wake);
    if (watchers.size === 0) repoWatchers.delete(key);
    req.removeListener("aborted", cleanup);
    res.removeListener("close", cleanup);
  };
  const finish = () => {
    if (settled) return;
    const snapshot = currentSnapshot();
    cleanup();
    sendRepoSnapshot(res, snapshot.revision, snapshot.profileRevisions);
  };
  const wake = () => {
    if (currentSnapshot().revision !== initialSnapshot.revision) finish();
  };
  const timer = setTimeout(finish, timeoutMs);
  timer.unref?.();
  watchers.add(wake);
  req.once("aborted", cleanup);
  res.once("close", cleanup);

  // Close the registration race with a write between the first read and watcher add.
  wake();
}
