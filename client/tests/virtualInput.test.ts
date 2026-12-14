import { test } from "node:test";
import assert from "node:assert/strict";
import { clampFloatingPosition, keyLabel, keyboardRows, keyStroke, modifiers, toggleModifier, VirtualPad } from "../src/lib/virtualInput.ts";

test("the virtual keyboard includes the full 104-key layout and right-side modifiers", () => {
  const codes = new Set([...Object.values(keyboardRows).flat(2), ...modifiers]);
  for (const code of ["ControlRight", "MetaRight", "ShiftRight", "AltRight", "End", "Pause", "NumpadEnter",
    "NumpadDecimal", "ContextMenu", "Slash", "Backquote", "Backslash", "F12", "PrintScreen"]) assert.ok(codes.has(code));
  assert.equal(codes.size, 107); // standard layout plus IntlBackslash, NumpadEqual and NumpadComma
  assert.equal(keyLabel("Digit2", true, "windows"), "@");
  assert.equal(keyLabel("MetaLeft", false, "mac"), "⌘");
  assert.equal(keyLabel("Backslash", true, "linux"), "|");
});

test("one-shot modifiers clear after a chord. Locked modifiers survive until tapped again", () => {
  const first = toggleModifier({}, "ControlLeft");
  const mods = toggleModifier(toggleModifier(first, "ShiftLeft"), "ShiftLeft");
  const { codes, next } = keyStroke(mods, "Escape");
  assert.deepEqual(codes, ["ControlLeft", "ShiftLeft", "Escape"]);
  assert.deepEqual(next, { ShiftLeft: "locked" });
  assert.deepEqual(toggleModifier(next, "ShiftLeft"), {});
});

test("floating mouse controls stay inside the remote view and clamp after it resizes", () => {
  assert.deepEqual(clampFloatingPosition({ left: 280, top: 220 }, 400, 300, 120, 100), { left: 272, top: 192 });
  assert.deepEqual(clampFloatingPosition({ left: -40, top: -20 }, 400, 300, 120, 100), { left: 8, top: 8 });
  assert.deepEqual(clampFloatingPosition({ left: 260, top: 180 }, 220, 160, 240, 190), { left: 8, top: 8 });
});

test("the floating shell follows raw finger travel only during one-finger motion", () => {
  const { pad, events, down, up } = fixture();
  pad.speed = 2;
  down(1);
  assert.equal(pad.move(1, 11, 10), undefined);
  assert.deepEqual(pad.move(1, 22, 4), { dx: 12, dy: -6 });
  assert.deepEqual(events[0], { type: "mouseDelta", dx: 24, dy: -12 });
  down(2);
  assert.equal(pad.move(2, 10, 22), undefined);
  up(2);
  assert.equal(pad.move(1, 34, 30), undefined);
  up(1);
  assert.deepEqual(events.map(e => e.type), ["mouseDelta", "wheel"]);
});

function fixture() {
  const events: any[] = [];
  const pad = new VirtualPad(batch => events.push(...batch));
  const down = (id: number) => pad.start(id, 10, 10, 0);
  const up = (id: number) => pad.end(id, 120);
  return { pad, events, down, up };
}

test("a tap clicks, a two-finger tap right-clicks and long presses never leak a tap", () => {
  const { pad, events, down, up } = fixture();
  down(1);
  pad.move(1, 11, 10);
  up(1);
  down(1); down(2); up(2); up(1);
  down(1); pad.end(1, 400);
  assert.deepEqual(events.map(e => [e.button, e.down]), [["left", true], ["left", false], ["right", true], ["right", false]]);
});

test("mouse-shaped left and right zones send their own click when tapped", () => {
  const { pad, events, down } = fixture();
  down(1); pad.end(1, 120, "right");
  down(1); pad.end(1, 120, "left");
  assert.deepEqual(events.map(e => [e.button, e.down]), [
    ["right", true], ["right", false], ["left", true], ["left", false],
  ]);
});

test("the mouse touchpad moves the pointer, clicks on taps, and averages two-finger scroll", () => {
  const { pad, events, down, up } = fixture();
  down(1); up(1);
  down(1); down(2); up(2); up(1);
  down(1); down(2);
  pad.move(1, 10, 20); pad.move(2, 10, 20);
  up(1); up(2);
  assert.deepEqual(events.map(event => event.type === "mouseButton"
    ? [event.type, event.button, event.down]
    : [event.type, event.dx, event.dy]), [
    ["mouseButton", "left", true], ["mouseButton", "left", false],
    ["mouseButton", "right", true], ["mouseButton", "right", false],
    ["wheel", 0, 7], ["wheel", 0, 8],
  ]);
});

test("pointer movement keeps fractions and two-finger scroll does not jump after the first finger lifts", () => {
  const { pad, events, down, up } = fixture();
  down(1);
  pad.move(1, 13, 10);
  pad.move(1, 14, 10);
  up(1);
  down(1); down(2);
  pad.move(1, 10, 30); pad.move(2, 10, 30);
  up(1); pad.move(2, 80, 80); up(2);
  assert.deepEqual(events.map(e => [e.type, e.dx, e.dy]), [
    ["mouseDelta", 4, 0], ["mouseDelta", 2, 0], ["wheel", 0, 15], ["wheel", 0, 15],
  ]);
});

test("cancellation releases every held button once and suppresses late taps", () => {
  const { pad, events, down, up } = fixture();
  pad.press("left", true);
  pad.press("left", true);
  pad.press("middle", true);
  down(5); down(6);
  pad.cancel(); pad.cancel();
  up(5); up(6);
  assert.deepEqual(events.map(e => [e.button, e.down]), [["left", true], ["middle", true], ["left", false], ["middle", false]]);
});
