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

test("assistant is readable in place but never an open or touch target", async () => {
  const { screen, observe, run, effects } = fixture();
  screen.app = "assistant";
  const { view } = await observe();
  assert.ok(view);
  assert.equal(
    (await run(request("open", { app: "assistant" }, view))).ok,
    false,
  );
  assert.equal((await run(request("tap", { x: 500, y: 500 }, view))).ok, false);
  const next = await observe();
  const open = request("open", { app: "calculator" }, next.view);
  assert.equal((await run(open)).ok, false);
  assert.deepEqual(effects, []);
  screen.keyboard.active = true;
  assert.equal((await observe()).ok, false);
  screen.keyboard.active = false;
  const before = await observe();
  assert.equal((await run(request("home", {}, before.view))).screen.app, "home");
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

function webFixture(change = {}) {
  const effects = [];
  const flow = "shell:3";
  const home = {
    app: "home",
    panel: "closed",
    focused: true,
    keyboard: { active: false, sensitive: false },
    revision: "shell:1",
    width: 800,
    height: 1280,
    controls: [],
  };
  const page = {
    app: "internet",
    session: "web",
    revision: "web:2",
    tab: 1,
    document: 2,
    focused: true,
    visible: true,
    loading: false,
    load_failed: false,
    http_status: 200,
    url: "https://example.org/",
    sandbox: true,
    tabs: [{ url: "private" }],
  };
  const run = desktop("shell", async (action, args, guard) => {
    if (action === "state")
      return {
        app: effects.length ? "internet" : "home",
        flow: effects.length && change.takeover ? "shell:4" : flow,
        standby: false,
      };
    if (action === "screen.observe")
      return effects.length
        ? {
            app: "internet",
            focused: true,
            tab: 1,
            document: 2,
            revision: "web:2",
            width: 800,
            height: 1280,
          }
        : home;
    if (action === "web.state") return { ...page, ...change };
    effects.push({ action, args, guard });
    return action === "app.open"
      ? { app: "internet" }
      : { ...page, document: 0, loading: true };
  });
  const open = async (app) => {
    const { view } = await run(request("observe"));
    return run(request("open", { app }, view));
  };
  return { open, effects };
}

test("new browser destinations use the home guard, never reveal tab data", async () => {
  const { open, effects } = webFixture();
  const url = "https://example.org/results?q=flowers";
  const result = await open(url);
  assert.equal(result.screen.app, "internet");
  assert.doesNotMatch(JSON.stringify(result), /private|example/);
  assert.equal(effects.length, 1);
  assert.equal(effects[0].action, "web.open");
  assert.deepEqual(effects[0].args, [url, "new"]);
  assert.equal(effects[0].guard.flow, "shell:3");
  assert.equal(effects[0].guard.revision, "shell:1");
  assert.equal(effects[0].guard.id, result.id);
});
test("opening the browser alone does not choose a site", async () => {
  const { open, effects } = webFixture();
  assert.ok((await open("internet")).ok);
  assert.deepEqual(effects[0].args, ["internet"]);
});
test("a load failure, changed tab or takeover stops a launch", async () => {
  for (const change of [
    { load_failed: true },
    { tab: 2 },
    { session: "other" },
    { takeover: true },
  ]) {
    const { open, effects } = webFixture(change);
    assert.equal((await open("https://example.org/")).ok, false);
    assert.equal(effects.length, 1);
  }
});
test("no raw, local, non-web or credential URLs reach a browser", async () => {
  for (const value of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://127.0.0.1/",
    "https://localhost/",
    "https://a:b@foo.org/",
    "http://example.org",
    "https://example.org:8443/",
  ]) {
    const { open, effects } = webFixture();
    assert.equal((await open(value)).ok, false);
    assert.equal(effects.length, 0);
  }
});
const swipe = { x1: 500, y1: 750, x2: 450, y2: 250, duration_ms: 400 };

function webTouchFixture({
  dispatched = true,
  viewport = [0, 84, 800, 1112],
} = {}) {
  const page = {
    app: "internet",
    session: "web",
    tab: 4,
    document: 1,
    visible: true,
    focused: true,
    sandbox: true,
    http_status: 200,
    url: "https://example.org/",
    revision: "web:2",
  };
  const effects = [],
    reads = [];
  const run = desktop("shell", async (action, args, guard) => {
    if (action === "state") return { flow: "shell:1", app: "internet" };
    if (action === "web.state") return { ...page };
    if (action === "web.read") {
      reads.push(guard.revision);
      page.revision = "web:3";
      return { ...page, data: { elements: [] } };
    }
    if (action === "screen.observe")
      return { ...page, controls: [], viewport: page.viewport ?? viewport };
    if (action === "screen.capture") {
      assert.equal(guard.revision, "web:3");
      page.revision = "web:4";
      return {
        app: "internet",
        tab: 4,
        document: 1,
        revision: page.revision,
        path: "test",
        scope: "display",
        width: 800,
        height: 1280,
        focused: true,
        controls: [],
        viewport,
      };
    }
    effects.push({ action, guard, args });
    return { dispatched };
  });
  return { run, effects, reads, page };
}

test("web touches consume the latest screen capture revision, never the DOM revision", async () => {
  const { run, effects } = webTouchFixture();
  const shot = await run(request("screenshot"));
  assert.equal(shot.ok, true);
  const click = request("tap", { x: 500, y: 500 }, shot.view);
  assert.ok((await run(click)).ok);
  assert.equal(effects[0].guard.revision, "web:4");
  assert.deepEqual(effects[0].args, ["400", "640"]);
  assert.equal((await run(click)).ok, false);
  assert.equal(effects.length, 1);
});

test("a web swipe uses the captured pixels once, without another DOM read", async () => {
  const { run, effects, reads } = webTouchFixture();
  const shot = await run(request("screenshot"));
  const move = request("swipe", swipe, shot.view);
  const reply = await run(move);
  assert.equal(reply.status, "delivered");
  assert.deepEqual(reads, ["web:2"]);
  assert.deepEqual(effects, [
    {
      action: "input.swipe",
      args: ["400", "960", "360", "320", "400"],
      guard: { id: reply.id, flow: "shell:1", revision: "web:4" },
    },
  ]);
  assert.equal((await run(move)).ok, false);
  assert.equal(effects.length, 1);
});

test("invalid or unsafe swipes never dispatch", async () => {
  for (const patch of [
    { x1: -1 },
    { x2: 1001 },
    { y1: 700.5 },
    { y2: "250" },
    { y1: 54 },
    { y2: 934 },
    { duration_ms: 99 },
    { duration_ms: 1201 },
    { duration_ms: 300.5 },
    { duration_ms: undefined },
    { dy: 500 },
    { x2: 539, y2: 750 },
  ]) {
    const { run, effects } = webTouchFixture({ viewport: [0, 0, 800, 1280] });
    const shot = await run(request("screenshot"));
    const move = request("swipe", { ...swipe, ...patch }, shot.view);
    assert.equal((await run(move)).ok, false);
    assert.equal(effects.length, 0);
  }
  for (const viewport of [[0, 321, 800, 800], [0, 100, 800, 860]]) {
    const { run, effects } = webTouchFixture({ viewport });
    const shot = await run(request("screenshot"));
    assert.equal((await run(request("swipe", swipe, shot.view))).ok, false);
    assert.equal(effects.length, 0);
  }
});

test("swipes require a fresh focused browser screenshot and a delivery receipt", async () => {
  for (const mode of ["observe", "stale", "blur", "resize", "cancel", "uncertain"]) {
    const { run, effects, page } = webTouchFixture({ dispatched: false });
    const shot = await run(request(mode === "observe" ? "observe" : "screenshot"));
    if (mode === "stale") page.revision = "web:5";
    if (mode === "blur") page.focused = false;
    if (mode === "resize") page.viewport = [0, 84, 800, 1000];
    const move = request("swipe", swipe, shot.view);
    const reply = await run(move, mode === "cancel" ? AbortSignal.abort() : undefined);
    assert.equal(reply.ok, false);
    if (mode === "uncertain") {
      assert.equal(reply.reason, "outcome_unknown");
      assert.equal((await run(move)).ok, false);
    }
    assert.equal(effects.length, mode === "uncertain" ? 1 : 0);
  }
  const { run, effects } = fixture();
  const shot = await run(request("observe"));
  assert.equal((await run(request("swipe", swipe, shot.view))).ok, false);
  assert.equal((await run(request("scroll", { dy: 300 }, shot.view))).ok, false);
  assert.equal(effects.length, 0);
});

test("browser inputs use the new DOM guard and only submit a focused search", async () => {
  const { webInput } = require("../app/toss-web");
  const screen = { tab: 4, document: 2 };
  const guard = { flow: "epoch:5", id: "step", revision: "web:2" };
  const effects = [];
  const field = {
    tag: "input",
    type: "search",
    id: 7,
    enabled: true,
    protected: false,
    focused: true,
  };
  const call = async (action, args, bound) => {
    if (action === "web.read") {
      assert.equal(bound.revision, guard.revision);
      return { ...screen, revision: "web:3", data: { elements: [field] } };
    }
    assert.deepEqual(bound, { ...guard, revision: "web:3" });
    effects.push([action, args]);
  };
  const act = (step) => webInput(call, step, screen, guard);
  const type = { action: "type", text: "봄꽃" };
  const enter = { action: "press", text: "enter" };
  await act(type);
  await act(enter);
  field.type = "text";
  await assert.rejects(act(enter));
  field.protected = true;
  await assert.rejects(act(type));
  field.protected = false;
  field.focused = false;
  await assert.rejects(act(type));
  assert.deepEqual(effects, [
    ["web.fill", ["7", "봄꽃"]],
    ["web.keyboard", ["key", "Return"]],
  ]);
});

test("only a stable, empty DOM can fall back to a protected capture", async () => {
  const { captureWeb } = require("../app/toss-web");
  const page = {
    app: "internet",
    session: "web",
    tab: 4,
    document: 1,
    visible: true,
    focused: true,
    sandbox: true,
    http_status: 200,
    url: "https://example.org/",
    revision: "web:2",
  };
  for (const mode of ["canvas", "auth", "changed"]) {
    let captures = 0;
    const call = async (action, args, guard) => {
      if (action === "state") return { flow: "shell:1", app: "internet" };
      if (action === "web.state") return { ...page };
      if (action === "web.read") {
        if (mode === "changed") page.document++;
        page.revision = "web:3";
        throw Object.assign(Error(), {
          code: mode === "auth" ? "sensitive_document" : "dom_empty_use_web_capture",
        });
      }
      assert.equal(action, "screen.capture");
      captures++;
      assert.equal(guard.revision, "web:3");
      return { ...page, scope: "display", width: 800, height: 1280 };
    };
    const shot = captureWeb(call, "shell:1");
    if (mode === "canvas") assert.equal((await shot).s.tab, 4);
    else await assert.rejects(shot);
    assert.equal(captures, mode === "canvas" ? 1 : 0);
  }
});
