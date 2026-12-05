import assert from "node:assert/strict";
import test from "node:test";
import {
  formatDeviceInvite,
  formatScanDropServerInvite,
  formatWebDavInvite,
  parseAnyInvite,
} from "../src/lib/qrInvite.ts";

const FP = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("round-trips device invite with pairing and server", () => {
  const uri = formatDeviceInvite({
    code: "123 456",
    pairing: "654 321",
    name: "My Work PC",
    server: "relay.example.com:4433",
    fp: FP,
  });
  assert.ok(uri.startsWith("airhand://device?"));
  const parsed = parseAnyInvite(uri);
  assert.deepEqual(parsed, {
    kind: "device",
    code: "123456",
    pairing: "654321",
    name: "My Work PC",
    server: "relay.example.com:4433",
    fp: FP,
  });
});

test("round-trips webdav invite", () => {
  const uri = formatWebDavInvite({
    url: "https://dav.example.com/airhand/",
    username: "alice",
    password: "s3cret&value=1",
    remoteFile: "sync.json",
  });
  const parsed = parseAnyInvite(uri);
  assert.deepEqual(parsed, {
    kind: "webdav",
    url: "https://dav.example.com/airhand/",
    username: "alice",
    password: "s3cret&value=1",
    remoteFile: "sync.json",
  });
});

test("round-trips scandrop server and parses scandrop room URL", () => {
  const serverUri = formatScanDropServerInvite("https://drop.example.com/");
  assert.deepEqual(parseAnyInvite(serverUri), {
    kind: "scandropServer",
    url: "https://drop.example.com/",
  });

  const room = parseAnyInvite("https://drop.example.com/?room=abcd1234#k=secretkey");
  assert.deepEqual(room, {
    kind: "scandropRoom",
    url: "https://drop.example.com/?room=abcd1234#k=secretkey",
    roomId: "abcd1234",
  });
});

test("parses server invite", () => {
  const parsed = parseAnyInvite(`airhand://server?addr=relay.example.com:4433&fp=${FP}&name=Home`);
  assert.deepEqual(parsed, {
    kind: "server",
    addr: "relay.example.com:4433",
    fp: FP,
    name: "Home",
  });
});
