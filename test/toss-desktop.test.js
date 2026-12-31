const test = require("node:test");
const assert = require("node:assert/strict");
const { desktop, start } = require("../app/toss-desktop");
const request = (action, args = {}, view) => ({
  steps: [{ action, effect: "none", ...args }],
  ...(view ? { view } : {}),
});

function fixture() {
  const screen = {
    app: "home",
    panel: "closed",
    width: 800,
    height: 1280,
    focused: true,
    keyboard: { active: false, sensitive: false },
    revision: "shell:1",
    controls: [{ name: "계산기", enabled: true, bounds: [325, 804, 150, 120] }],
    labels: [{ text: "계산기", bounds: [330, 900, 100, 20] }],
  };
  const state = { flow: "shell:3", standby: false };
  const effects = [];
  const run = desktop("shell", async (action, args, guard) => {
    if (action === "state")
      return { ...state, app: screen.app, revision: screen.revision };
    if (action === "screen.observe") return structuredClone(screen);
    effects.push({ action, args, guard });
    screen.app = args[0] === "home" ? "home" : "calculator";
    screen.revision = "shell:2";
    return { events: 2, released: true, app: screen.app };
  });
  return {
    screen,
    state,
    effects,
    run,
    observe: () => run(request("observe")),
  };
}

test("observe, open and return home with a fresh view for every action", async () => {
  const { observe, run, effects } = fixture();
  const before = await observe();
  assert.equal(before.screen.labels[0].text, "계산기");
  const after = await run(request("open", { app: "calculator" }, before.view));
  assert.equal(after.screen.app, "calculator");
  assert.equal(effects[0].action, "app.open");
  assert.equal(effects[0].guard.flow, "shell:3");
  assert.equal(effects[0].guard.revision, "shell:1");
  assert.equal((await run(request("home", {}, after.view))).screen.app, "home");
});

test("a control reference is bound once and maps to the center of the control", async () => {
  const { observe, run, effects } = fixture();
  const { screen, view } = await observe();
  const click = request("click_control", { ref: screen.controls[0].ref }, view);
  const result = await run(click);
  assert.equal(result.status, "delivered");
  assert.equal(effects[0].action, "input.tap");
  assert.deepEqual(effects[0].args, ["400", "864"]);
  assert.equal((await run(click)).ok, false);
  assert.equal(effects.length, 1);
});

test("normalized coordinates include the bottom right pixel", async () => {
  const { observe, run, effects } = fixture();
  const { view } = await observe();
  assert.ok((await run(request("tap", { x: 1000, y: 1000 }, view))).ok);
  assert.deepEqual(effects[0].args, ["799", "1279"]);
});

test("reject unknown, ambiguous or high impact steps before dispatch", async () => {
  for (const req of [
    {},
    null,
    { steps: [] },
    request("open", { app: "calculator; id" }),
    request("tap", { x: -1, y: 20 }),
    request("tap", { x: 10, y: 0, effect: "send" }),
    request("home", { ref: "other" }),
    request("tap", { x: 0, y: 1001 }),
    request("click_control", { ref: "absent" }),
    { steps: [...request("home").steps, ...request("home").steps] },
  ]) {
    const { observe, run, effects } = fixture();
    const { view } = await observe();
    assert.equal((await run(req ? { ...req, view } : req)).ok, false);
    assert.equal(effects.length, 0);
  }
});

test("stale frame, focus loss, new user input and protected fields block dispatch", async () => {
  for (const interrupt of [
    (f) => (f.screen.focused = false),
    (f) => (f.screen.revision = "shell:2"),
    (f) => (f.state.flow = "shell:4"),
    (f) => (f.state.flow = "other:3"),
    (f) => (f.screen.keyboard.sensitive = true),
    (f) => (f.screen.keyboard.active = true),
    (f) => (f.state.standby = true),
    (f) => (f.screen.controls[0].name = "other"),
  ]) {
    const f = fixture();
    const { screen, view } = await f.observe();
    interrupt(f);
    assert.equal(
      (
        await f.run(
          request("click_control", { ref: screen.controls[0].ref }, view),
        )
      ).ok,
      false,
    );
    assert.equal(f.effects.length, 0);
  }
});

test("a cancelled request never dispatches", async () => {
  const { observe, run, effects } = fixture();
  const { view } = await observe();
  assert.equal(
    (await run(request("home", {}, view), AbortSignal.abort())).ok,
    false,
  );
  assert.equal(effects.length, 0);
});

test("driver stays off without the shell's explicit socket, CLI and epoch", () => {
  assert.equal(start({}), null);
  assert.equal(
    start({
      OHANA_SOCK: "/run/user/1/test",
      OHANA_DESKTOP_CLI: "ohana",
      OHANA_DESKTOP_FLOW: "shell:0",
    }),
    null,
  );
});

test("a missing receipt never triggers a second effect", async () => {
  let n = 0;
  const run = desktop("shell", async (action) => {
    if (action === "state") return { flow: "shell:0", app: "home" };
    if (action === "screen.observe")
      return {
        app: "home",
        revision: "shell:2",
        focused: true,
        keyboard: { active: false, sensitive: false },
        controls: [],
        width: 800,
        height: 1280,
      };
    ++n;
    throw Error("broken pipe");
  });
  const { view } = await run(request("observe"));
  const msg = request("tap", { x: 200, y: 400 }, view);
  const result = await run(msg);
  assert.equal(result.reason, "outcome_unknown");
  assert.ok(result.id);
  assert.equal((await run(msg)).reason, "observe_first");
  assert.equal(n, 1);
});

test("screen captures reject diagnostic images and mismatched revisions", async () => {
  const screen = {
    app: "home",
    revision: "shell:2",
    focused: true,
    keyboard: { active: false, sensitive: false },
    controls: [],
    width: 800,
    height: 1280,
  };
  const calls = [];
  let image = { ...screen, local_only: true };
  const run = desktop("shell", async (action, args, guard) => {
    if (action === "state") return { flow: "shell:0", app: "home" };
    if (action === "screen.observe") return screen;
    calls.push([action, guard]);
    return image;
  });
  assert.equal((await run(request("screenshot"))).ok, false);
  image = { ...screen, local_only: false, revision: "shell:3" };
  assert.equal((await run(request("screenshot"))).ok, false);
  image = { ...screen, local_only: false };
  assert.ok((await run(request("screenshot"))).ok);
  for (const [op, g] of calls) {
    assert.equal(op, "screen.capture");
    assert.equal(g.revision, screen.revision);
  }
});

test("the first observation cannot adopt a newer input flow", async () => {
  const { run, effects } = fixture();
  const result = await run(request("observe"), undefined, "shell:2");
  assert.equal(result.reason, "screen_unavailable");
  assert.equal(effects.length, 0);
});
