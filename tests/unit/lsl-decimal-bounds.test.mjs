import test from "node:test";
import assert from "node:assert/strict";
import { compileLsl, initCustomWorld, getScene, runCommand } from "../../dist/js-entry.js";

function buildBoundsSource(hotspotLine) {
  return [
    "#lang lsl",
    'Title is "Decimal Bounds Test".',
    'Hall is a room at "/hall".',
    'Courtyard is a room at "/courtyard".',
    "Courtyard is north of Hall.",
    "Lamp is a thing in Hall.",
    hotspotLine,
    "",
  ].join("\n");
}

test("compileLsl accepts valid decimal hotspot and exit-hotspot bounds with exact coordinates", () => {
  const validCases = [
    { x: 0.5, y: 0.5, w: 99.5, h: 99.5 },
    { x: 0.1, y: 0.2, w: 99.9, h: 99.8 },
    { x: 33.3, y: 14.23, w: 66.7, h: 85.77 },
    { x: 0, y: 0, w: 0.1, h: 0.1 },
  ];

  for (const c of validCases) {
    const thingLine = `The hotspot of Lamp is at ${c.x}, ${c.y} size ${c.w} by ${c.h}.`;
    const resThing = compileLsl(buildBoundsSource(thingLine));
    assert.equal(
      resThing.ok,
      true,
      `Expected valid thing hotspot (${thingLine}), got errors: ${JSON.stringify(resThing.errors)}`,
    );
    const hallRoute = resThing.blueprint.routes.find((r) => r.id === "hall");
    assert.ok(hallRoute, "Expected hall route in blueprint");
    assert.deepEqual(hallRoute.hotspots.lamp, c);

    const exitLine = `The exit north of Hall is at ${c.x}, ${c.y} size ${c.w} by ${c.h}.`;
    const resExit = compileLsl(buildBoundsSource(exitLine));
    assert.equal(
      resExit.ok,
      true,
      `Expected valid exit hotspot (${exitLine}), got errors: ${JSON.stringify(resExit.errors)}`,
    );
    const hallExitRoute = resExit.blueprint.routes.find((r) => r.id === "hall");
    assert.ok(hallExitRoute, "Expected hall route in exit blueprint");
    assert.deepEqual(hallExitRoute.exitHotspots.north, c);
  }
});

test("compileLsl rejects out-of-range decimal hotspot and exit-hotspot bounds at semantic validation (not lexer)", () => {
  const invalidCases = [
    "-0.1, 0 size 10 by 10",
    "99.5, 0 size 0.6 by 10",
    "0, 99.5 size 10 by 0.6",
    "0, 0 size 100.1 by 10",
    "0, 0 size 10 by 100.1",
  ];

  for (const coords of invalidCases) {
    const thingLine = `The hotspot of Lamp is at ${coords}.`;
    const resThing = compileLsl(buildBoundsSource(thingLine));
    assert.equal(resThing.ok, false, `Expected failure for thing hotspot: ${thingLine}`);
    assert.equal(resThing.errors.length > 0, true);
    assert.equal(resThing.errors[0].line, 7);
    assert.match(
      resThing.errors[0].message,
      /^Hotspot bounds must satisfy/,
      `Expected semantic bounds error for ${thingLine}, got: ${resThing.errors[0].message}`,
    );

    const exitLine = `The exit north of Hall is at ${coords}.`;
    const resExit = compileLsl(buildBoundsSource(exitLine));
    assert.equal(resExit.ok, false, `Expected failure for exit hotspot: ${exitLine}`);
    assert.equal(resExit.errors.length > 0, true);
    assert.equal(resExit.errors[0].line, 7);
    assert.match(
      resExit.errors[0].message,
      /^Exit hotspot bounds must satisfy/,
      `Expected semantic bounds error for ${exitLine}, got: ${resExit.errors[0].message}`,
    );
  }
});

test("compileLsl and initCustomWorld preserve exact integers and decimal property numbers", () => {
  const src = [
    "#lang lsl",
    'Title is "Numeric Parity".',
    "A Item is a kind of thing.",
    "A Item has a number called price and a number called delta and a number called zeroed.",
    'Shop is a room at "/shop".',
    'Widget is an Item in Shop with price 4.99 and delta -0.25 and zeroed -0.',
    "The hotspot of Widget is at 12.5, 25 size 50.25 by 40.",
    "The player starts in Shop.",
    "",
  ].join("\n");

  const res = compileLsl(src);
  assert.equal(res.ok, true, `Expected compileLsl ok, got: ${JSON.stringify(res.errors)}`);
  const state = initCustomWorld(src, "numeric-parity");
  const scene = getScene(state);
  const widget = scene.allThings.find((t) => t.id === "widget");
  assert.ok(widget, "Expected widget in scene");
  assert.equal(widget.properties.price, 4.99);
  assert.equal(widget.properties.delta, -0.25);
  assert.equal(Object.is(widget.properties.zeroed, 0), true);
  assert.deepEqual(scene.room.hotspots.widget, { x: 12.5, y: 25, w: 50.25, h: 40 });
});

test("runCommand update coerces decimal, negative, integer, and zero numeric properties", () => {
  const src = [
    "#lang lsl",
    'Title is "Runtime Numeric Update".',
    "A Item is a kind of thing.",
    "A Item has a number called price.",
    'Shop is a room at "/shop".',
    "Widget is an Item in Shop with price 1.5.",
    "The player starts in Shop.",
    "",
  ].join("\n");

  const s0 = initCustomWorld(src, "runtime-numeric-update");

  const r1 = runCommand(s0, "update widget price 4.99");
  assert.equal(r1.ok, true);
  assert.equal(r1.status, 200);
  assert.equal(r1.scene.allThings.find((t) => t.id === "widget").properties.price, 4.99);

  const r2 = runCommand(r1.state, "update widget price -0.25");
  assert.equal(r2.ok, true);
  assert.equal(r2.status, 200);
  assert.equal(r2.scene.allThings.find((t) => t.id === "widget").properties.price, -0.25);

  const r3 = runCommand(r2.state, "update widget price 4");
  assert.equal(r3.ok, true);
  assert.equal(r3.status, 200);
  assert.equal(r3.scene.allThings.find((t) => t.id === "widget").properties.price, 4);

  const r4 = runCommand(r3.state, "update widget price -0");
  assert.equal(r4.ok, true);
  assert.equal(r4.status, 200);
  assert.equal(Object.is(r4.scene.allThings.find((t) => t.id === "widget").properties.price, 0), true);

  const r5 = runCommand(r4.state, "update widget price 0.0");
  assert.equal(r5.ok, true);
  assert.equal(r5.status, 200);
  assert.equal(Object.is(r5.scene.allThings.find((t) => t.id === "widget").properties.price, 0), true);

  const rBad = runCommand(r5.state, "update widget price notanumber");
  assert.equal(rBad.ok, false);
  assert.equal(rBad.status, 422);
  assert.equal(Object.is(rBad.scene.allThings.find((t) => t.id === "widget").properties.price, 0), true);
});

test("unique number constraint blocks 200 vs 200.0 collision with HTTP 422", () => {
  const src = [
    "#lang lsl",
    'Title is "Unique Number Parity".',
    "A Item is a kind of thing.",
    "A Item has a unique number called code.",
    'Shop is a room at "/shop".',
    "Gadget is an Item in Shop with code 200.",
    "Widget is an Item in Shop with code 100.",
    "The player starts in Shop.",
    "",
  ].join("\n");

  const s0 = initCustomWorld(src, "unique-number-parity");

  const rColl = runCommand(s0, "update widget code 200.0");
  assert.equal(rColl.ok, false);
  assert.equal(rColl.status, 422);
  assert.equal(rColl.scene.allThings.find((t) => t.id === "widget").properties.code, 100);

  const rOk = runCommand(s0, "update widget code 200.5");
  assert.equal(rOk.ok, true);
  assert.equal(rOk.status, 200);
  assert.equal(rOk.scene.allThings.find((t) => t.id === "widget").properties.code, 200.5);
});
