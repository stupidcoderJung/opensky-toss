const test = require("node:test");
const assert = require("node:assert/strict");
const { submit, requests } = require("../app/toss-request");
const { defaults } = require("../app/providers");
const text = "계산기 열어 줘";
const flow = "shell:4";
const action = { action: "open", text: "calculator", effect: "none" };
const tool = (step = action, id = "one") => ({
  type: "function_call",
  status: "completed",
  call_id: id,
  name: "desktop",
  arguments: JSON.stringify({ steps: [step] }),
});
const reply = (...output) => Response.json({ status: "completed", output });
const done = () =>
  reply({
    type: "message",
    content: [{ type: "output_text", text: "완료했습니다." }],
  });
const fixture = (...responses) => onScreen("home", ...responses);
function onScreen(app, ...responses) {
  const calls = [],
    network = [],
    controls = [];
  let n = 0;
  const run = async (cmd, signal, expectedFlow) => {
    assert.equal(signal.aborted, false);
    assert.equal(expectedFlow, flow);
    calls.push(cmd);
    if (cmd.steps[0].action === "screenshot") {
      n++;
      return {
        ok: true,
        screen: {
          app,
          panel: "closed",
          controls,
          labels: ["private label"],
        },
        view: "view" + n,
        image: {
          path: "shot" + n,
          app,
          masked: app === "camera",
          local_only: false,
        },
      };
    }
    assert.equal(cmd.view, "view" + n);
    if (cmd.steps[0].action === "open") app = cmd.steps[0].app;
    return { ok: true, status: "verified", screen: { app } };
  };
  const options = {
    run,
    key: () => "synthetic",
    text,
    flow,
    load: async (image) => "data:image/png;base64," + image.path,
    signal: new AbortController().signal,
    send: async (url, init) => {
      network.push({ url, ...init });
      return responses.shift() || done();
    },
  };
  return { calls, network, options, controls };
}
test("Opensky's original loop sends the latest image, tool receipt and reasoning in order", async () => {
  const reasoning = { type: "reasoning", id: "r", summary: [] };
  const { calls, network, options } = fixture(
    reply(reasoning, tool()),
    reply(tool({ action: "click", x: 500, y: 300, effect: "none" }, "two")),
    done(),
  );
  assert.equal(await submit(options), "answered");
  assert.deepEqual(
    calls.map((c) => c.steps[0].action),
    ["screenshot", "open", "screenshot", "tap", "screenshot"],
  );
  assert.equal(network.length, 3);
  const [first, second] = network.map((r) => JSON.parse(r.body));
  assert.equal(network[0].url, "https://api.openai.com/v1/responses");
  assert.equal(network[0].redirect, "error");
  assert.equal(first.store, false);
  assert.equal(first.parallel_tool_calls, false);
  assert.equal(first.model, defaults.openai);
  assert.equal(first.tools[0].name, "desktop");
  assert.match(first.instructions, /O-Hana/);
  assert.doesNotMatch(first.instructions, /YouTube|유튜브|double_click|macOS/);
  const actions =
    first.tools[0].parameters.properties.steps.items.properties.action.enum;
  for (const name of [
    "click",
    "type",
    "press",
    "swipe",
    "open",
    "wait",
    "click_control",
  ])
    assert.ok(actions.includes(name));
  assert.doesNotMatch(first.instructions, /scroll|\bdy\b/i);
  assert.ok(!actions.includes("scroll"));
  const props = first.tools[0].parameters.properties.steps.items.properties;
  assert.ok(!Object.hasOwn(props, "dy"));
  for (const field of ["x1", "y1", "x2", "y2", "duration_ms"])
    assert.equal(props[field].type, "integer");
  assert.equal(first.input[0].content[0].text, text);
  assert.match(first.input[0].content.at(-1).image_url, /shot1$/);
  assert.deepEqual(second.input[1], reasoning);
  assert.equal(second.input[3].type, "function_call_output");
  assert.equal(second.input[3].call_id, "one");
  assert.match(second.input.at(-1).content.at(-1).image_url, /shot2$/);
  assert.doesNotMatch(network[1].body, /shot1|private label|synthetic|shell:4/);
});
test("a new website can be chosen without an app or phrase mapping", async () => {
  const url = "https://example.org/results?q=flowers";
  const { options, calls } = fixture(reply(tool({ ...action, text: url })));
  await submit({ ...options, text: "꽃을 찾아 줘" });
  assert.deepEqual(calls[1].steps, [
    { action: "open", app: url, effect: "none" },
  ]);
});

test("a request about the current page starts with its existing tab", async () => {
  const { options, calls, network } = onScreen("internet");
  const goal = "이 페이지를 요약해 줘";
  assert.equal(await submit({ ...options, text: goal }), "answered");
  const payload = JSON.parse(network[0].body);
  assert.match(payload.instructions, /current page/i);
  assert.match(payload.instructions, /do not search/i);
  assert.equal(payload.input[0].content[0].text, goal);
  assert.match(payload.input[0].content[1].text, /"app":"internet"/);
  assert.deepEqual(
    calls.map((c) => c.steps[0].action),
    ["screenshot"],
  );
});

test("a masked camera or idle assistant allows observation and returning home", async () => {
  for (const app of ["camera", "assistant"]) {
    const { options, network, controls } = onScreen(
      app,
      reply(tool({ ...action, text: "home" })),
    );
    controls.push({
      ref: "c1",
      enabled: true,
      name: "private control",
      bounds: [30, 200, 80, 80],
    });
    const reg = registry();
    assert.equal(
      await submit({ ...options, discover: reg.discover }),
      "verified",
    );
    const payload = JSON.parse(network[0].body);
    assert.ok(payload.input[0].content[1].text.includes('"app":"' + app + '"'));
    assert.match(payload.input[0].content.at(-1).image_url, /shot1$/);
    assert.doesNotMatch(network[0].body, /private control/);
    assert.deepEqual(
      payload.tools.map((t) => t.name),
      ["desktop"],
    );
    assert.match(network[1].body, /ohana_load/);
  }
});

test("camera and assistant reject desktop input and device tools", async () => {
  for (const app of ["camera", "assistant"]) {
    const reg = registry();
    for (const call of [
      tool({ action: "click", effect: "none", x: 300, y: 400 }),
      tool({ action: "click_control", effect: "none", ref: "c1" }),
      tool(action),
      device("ohana_load", { skills: ["example"] }),
    ]) {
      const f = onScreen(app, reply(call));
      await submit({ ...f.options, discover: reg.discover });
      assert.equal(f.network.length, 1);
      assert.equal(f.calls.length, 1);
    }
    assert.deepEqual(reg.calls, []);
  }
});

test("restricted origins require the shell's exact capture flags", async () => {
  for (const [app, override] of [
    ["camera", { masked: false }],
    ["camera", { masked: undefined }],
    ["camera", { local_only: true }],
    ["camera", { app: "assistant" }],
    ["assistant", { masked: true }],
    ["settings", { masked: true }],
  ]) {
    const { options, network } = onScreen(app);
    const run = async (...args) => {
      const result = await options.run(...args);
      Object.assign(result.image, override);
      return result;
    };
    assert.equal(await submit({ ...options, run }), "changed");
    assert.equal(network.length, 0);
  }
});

test("camera and assistant cannot be entered midway through another request", async () => {
  for (const app of ["camera", "assistant"]) {
    const click = { action: "click", effect: "none", x: 300, y: 400 };
    const f = onScreen(app, reply(tool(click)));
    const run = async (...args) => {
      const result = await f.options.run(...args);
      if (f.calls.length === 1) {
        result.screen.app = "home";
        result.image = { path: "initial" };
      }
      return result;
    };
    assert.equal(await submit({ ...f.options, run }), "changed");
    assert.equal(f.network.length, 1);
  }
});
test("only a complete single supported step may reach the driver", async () => {
  for (const r of [
    reply(tool(), tool()),
    reply({ ...tool(), name: "other" }),
    reply({ ...tool(), arguments: "{" }),
    reply({ ...tool(), status: "incomplete" }),
    reply({ type: "message", content: [] }, tool()),
    reply(tool({ ...action, effect: "delete" })),
    reply(tool({ ...action, extra: 123 })),
    reply(tool({ ...action, text: "camera" })),
    reply(tool({ ...action, text: "assistant" })),
    reply(tool({ ...action, text: "file:///etc/passwd" })),
    reply(tool({ ...action, text: "https://user:pass@example.com/" })),
    reply({
      ...tool(),
      arguments: JSON.stringify({ steps: [action, action] }),
    }),
    Response.json({ status: "incomplete", output: [tool()] }),
  ]) {
    const { options, calls } = fixture(r);
    assert.notEqual(await submit(options), "verified");
    assert.ok(calls.every((c) => c.steps[0].action === "screenshot"));
  }
});
test("an uncertain write and a duplicate tool ID are never replayed", async () => {
  const { calls, options } = fixture(reply(tool()), reply(tool()));
  assert.notEqual(await submit(options), "verified");
  assert.equal(calls.filter((c) => c.view).length, 1);
  const f = fixture(reply(tool()));
  assert.equal(
    await submit({
      ...f.options,
      run: (cmd, ...rest) =>
        cmd.view ? { ok: false, id: "id" } : f.options.run(cmd, ...rest),
    }),
    "unknown",
  );
  assert.equal(f.network.length, 1);
});
test("cancellation, bad frame and missing credentials stop the loop", async () => {
  const { calls, options, network } = fixture();
  assert.equal(await submit({ ...options, key: () => "" }), "unconfigured");
  assert.equal(
    await submit({ ...options, run: async () => ({ ok: false }) }),
    "changed",
  );
  assert.equal(network.length, 0);
  const controller = new AbortController();
  assert.equal(
    await submit({
      ...options,
      signal: controller.signal,
      send: async () => {
        controller.abort();
        return reply(tool());
      },
    }),
    "canceled",
  );
  assert.equal(calls.length, 1);
});
test("no retry or disclosure of provider errors", async () => {
  const { options, network } = fixture(
    new Response("sensitive content", { status: 401 }),
  );
  assert.equal(await submit(options), "auth");
  assert.equal(network.length, 1);
});
test("one request in flight and no voice auto-submit", async () => {
  const { options } = fixture();
  const lines = [];
  const control = requests({
    ...options,
    emit: (line) => {
      if (line.startsWith("request ")) lines.push(line);
    },
    send: async (url, init) =>
      new Promise((resolve, reject) =>
        init.signal.addEventListener("abort", () => reject(init.signal.reason)),
      ),
  });
  control("text just a draft");
  control("submit " + JSON.stringify({ id: "10", flow, text }));
  control("cancel 9");
  control("submit " + JSON.stringify({ id: "11", flow, text }));
  await new Promise(setImmediate);
  assert.deepEqual(lines, ["request 11 busy"]);
  control("cancel 10");
  await new Promise(setImmediate);
  assert.deepEqual(lines, ["request 11 busy", "request 10 canceled"]);
});
test("web navigation is not a verified outcome and the planner can choose a point", async () => {
  const open = () => reply(tool({ ...action, text: "https://example.org/" }));
  const click = { action: "click", effect: "none", x: 123, y: 456 };
  for (const follow of [done(), reply(tool(click, "second"))]) {
    const { options, network, calls } = fixture(open(), follow);
    const run = async (...args) => {
      const reply = await options.run(...args);
      if (reply.screen.app !== "home") reply.screen.app = "internet";
      return reply;
    };
    assert.equal(await submit({ ...options, run }), "answered");
    const payload = JSON.parse(network[1].body);
    assert.equal(payload.input[0].content[0].text, text);
    assert.match(payload.instructions, /Choose small details/);
    assert.match(payload.input.at(-1).content[1].text, /"playback":null/);
    assert.deepEqual(
      payload.tools[0].parameters.properties.steps.items.properties.effect.enum,
      ["none"],
    );
    if (network.length > 2)
      assert.deepEqual(calls[3].steps, [{ ...click, action: "tap" }]);
  }
});

test("the tablet accepts one finger swipe, then shows a fresh frame", async () => {
  const step = {
    action: "swipe",
    effect: "none",
    x1: 450,
    y1: 700,
    x2: 450,
    y2: 350,
    duration_ms: 320,
  };
  const inBrowser =
    (run) =>
    async (...args) => {
      const result = await run(...args);
      result.screen.app = "internet";
      result.screen.viewport = [0, 84, 800, 920];
      return result;
    };
  const { options, calls, network } = fixture(reply(tool(step)), done());
  assert.equal(
    await submit({ ...options, run: inBrowser(options.run) }),
    "answered",
  );
  assert.deepEqual(
    calls.map((c) => c.steps[0].action),
    ["screenshot", "swipe", "screenshot"],
  );
  assert.deepEqual(calls[1].steps, [step]);
  const first = JSON.parse(network[0].body);
  assert.match(JSON.stringify(first.input), /swipe_bounds.*\[0,66,1000,784\]/);
  assert.match(network[1].body, /shot2/);
  const { validate, tool: original } = require("../app/commands");
  assert.throws(() => validate([step]));
  assert.ok(original.parameters.properties.steps.items.properties.dy);
  for (const bad of [
    { ...step, dy: 400 },
    { ...step, duration_ms: 1 },
    { action: "scroll", dy: 400, effect: "none" },
  ]) {
    const rejected = fixture(reply(tool(bad)));
    await submit({ ...rejected.options, run: inBrowser(rejected.options.run) });
    assert.equal(rejected.calls.filter((c) => c.view).length, 0);
  }
});

function device(name, args, id = "index") {
  return { ...tool(undefined, id), name, arguments: JSON.stringify(args) };
}

// A skill unknown to the app proves that discovery needs no product mapping.
function registry() {
  const calls = [];
  const schema = (name) => ({
    name,
    type: "function",
    parameters: { type: "object", properties: {} },
    strict: false,
  });
  let closed = 0;
  const discover = async (initial, signal) => {
    assert.equal(initial, flow);
    const tools = [schema("ohana_load")];
    return {
      tools,
      has: (name) => tools.some((t) => t.name === name),
      async call(id, fn, revision) {
        signal.throwIfAborted();
        calls.push([id, fn.name, JSON.parse(fn.arguments), revision]);
        if (fn.name === "ohana_load") {
          tools.push(schema("ohana_example_trace"));
          return { output: '{"ok":true,"instructions":{"example":"guide"}}' };
        }
        return {
          output: [
            { type: "input_text", text: '{"ok":true,"count":2}' },
            { type: "input_image", image_url: "data:image/png;base64,pixels" },
          ],
        };
      },
      close() {
        closed++;
      },
    };
  };
  return { calls, discover, closed: () => closed };
}

test("an app already open can discover a new Hax skill and continue with desktop", async () => {
  const reg = registry();
  const load = device("ohana_load", { skills: ["example"] });
  const trace = device("ohana_example_trace", { value: 7 }, "draw");
  const { options, network } = fixture(
    reply(load),
    reply(trace),
    reply(tool({ action: "click", x: 400, y: 300, effect: "none" }, "tap")),
    done(),
  );
  let n = 0;
  const run = async (...args) => {
    const result = await options.run(...args);
    result.screen.app = "ink";
    result.screen.revision = "rev" + ++n;
    return result;
  };
  const goal = "여기에 더해 줘";
  const turn = { ...options, text: goal, discover: reg.discover, run };
  assert.equal(await submit(turn), "answered");
  assert.equal(reg.closed(), 1);
  const [first, second, third, fourth] = network.map((r) => JSON.parse(r.body));
  assert.equal(first.input[0].content[0].text, goal);
  assert.match(first.instructions, /ohana_load/);
  assert.doesNotMatch(first.instructions, /ohana_example_trace|ohana_ink_draw/);
  assert.deepEqual(
    first.tools.map((t) => t.name),
    ["desktop", "ohana_load"],
  );
  assert.equal(second.tools.at(-1).name, "ohana_example_trace");
  assert.equal(second.input.at(-2).call_id, "index");
  assert.match(second.input.at(-2).output, /guide/);
  assert.equal(third.input.at(-2).call_id, "draw");
  assert.equal(third.input.at(-2).output[1].type, "input_image");
  assert.match(third.input.at(-1).content.at(-1).image_url, /shot3/);
  assert.doesNotMatch(JSON.stringify(fourth), /pixels|shot3/);
  assert.deepEqual(reg.calls, [
    ["index", "ohana_load", { skills: ["example"] }, "rev1"],
    ["draw", "ohana_example_trace", { value: 7 }, "rev2"],
  ]);
  await submit(turn);
  assert.equal(JSON.parse(network.at(-1).body).tools.length, 2);
  assert.equal(reg.closed(), 2);
});

test("the skill guide's browser ID and desktop alias open the same target", async () => {
  for (const name of ["internet", "browser"]) {
    const reg = registry();
    const { options, calls } = fixture(
      reply(device("ohana_load", { skills: ["apps"] })),
      reply(tool({ ...action, text: name })),
      done(),
    );
    assert.equal(
      await submit({ ...options, discover: reg.discover }),
      "answered",
    );
    const writes = calls.filter((cmd) => cmd.view);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].steps[0].app, "internet");
  }
});

test("a partially delivered gesture stops the turn before any further request", async () => {
  const { options, network } = fixture(
    reply(device("ohana_input_hold", { x: 100, y: 240 })),
    reply(tool()),
  );
  const discover = async () => ({
    tools: [],
    has: () => true,
    call: async () => ({ stopped: "unknown" }),
    close() {},
  });
  assert.equal(await submit({ ...options, discover }), "unknown");
  assert.equal(network.length, 1);
});

test("unloaded, mixed and repeated device calls have no side effects", async () => {
  const load = device("ohana_load", { skills: ["example"] });
  const trace = device("ohana_example_trace", {});
  for (const [expected, ...responses] of [
    [0, reply(trace)],
    [0, reply(device("bash", {}))],
    [0, reply(load, trace)],
    [1, reply(load), reply(trace)],
    [1, reply(load), reply(tool(), trace)],
  ]) {
    const reg = registry();
    const { options, calls } = fixture(...responses);
    assert.notEqual(
      await submit({ ...options, discover: reg.discover }),
      "answered",
    );
    assert.equal(reg.calls.length, expected);
    assert.equal(reg.closed(), 1);
    assert.ok(calls.every((cmd) => !cmd.view));
  }
});

test("device gestures respect read-only screens and reserved strips", async () => {
  for (const [app, y] of [
    ["ink", 30],
    ["ink", 1196],
    ["settings", 300],
    ["internet", 300],
  ]) {
    const { options } = fixture(
      reply(device("ohana_input_hold", { x: 50, y })),
    );
    let invoked = false;
    const status = await submit({
      ...options,
      run: async (...args) => {
        const frame = await options.run(...args);
        frame.screen.app = app;
        return frame;
      },
      discover: async () => ({
        tools: [],
        has: () => true,
        close() {},
        async call() {
          invoked = true;
        },
      }),
    });
    assert.equal(status, "unsupported");
    assert.equal(invoked, false);
  }
});

const submitTask = "submit " + JSON.stringify({ id: "7", text, flow });

test("hold discards a stale model plan and keeps the completed tool receipt", async () => {
  const pending = Promise.withResolvers();
  const { options, calls, network } = fixture(
    reply(tool()),
    pending.promise,
    done(),
  );
  const lines = [];
  const control = requests({ ...options, emit: (line) => lines.push(line) });
  control(submitTask);
  await new Promise(setImmediate);
  assert.equal(network.length, 2);
  control("hold 6");
  control("hold 7");
  control("hold 7");
  control("resume 6");
  pending.resolve(
    reply(tool({ action: "click", x: 400, y: 500, effect: "none" }, "stale")),
  );
  await new Promise(setImmediate);
  assert.equal(lines.at(-1), "held 7");
  assert.equal(calls.length, 3);
  control("resume 7");
  control("resume 7");
  await new Promise(setImmediate);
  assert.deepEqual(
    calls.map((c) => c.steps[0].action),
    ["screenshot", "open", "screenshot", "screenshot"],
  );
  assert.match(network[2].body, /shot3/);
  assert.doesNotMatch(network[2].body, /shot2|stale/);
  assert.match(JSON.parse(network[2].body).instructions, /Carry on/);
  assert.ok(
    JSON.parse(network[2].body).input.some(
      (v) => v.call_id === "one" && v.type === "function_call_output",
    ),
  );
  assert.deepEqual(
    lines.filter((l) => /^(held|resumed|request) /.test(l)),
    ["held 7", "resumed 7", "request 7 verified"],
  );
});

test("a held request can be canceled before its first frame", async () => {
  for (const command of ["cancel 7", "stop"]) {
    const { options, calls, network } = fixture();
    const lines = [];
    const control = requests({ ...options, emit: (line) => lines.push(line) });
    control(submitTask);
    control("hold 7");
    await new Promise(setImmediate);
    assert.deepEqual(lines, ["held 7"]);
    control(command);
    control("resume 7");
    await new Promise(setImmediate);
    assert.deepEqual(lines, ["held 7", "request 7 canceled"]);
    assert.equal(calls.length + network.length, 0);
  }
});

test("a capture already in flight at pause is never sent", async () => {
  const loading = Promise.withResolvers();
  const { options, calls, network } = fixture(done());
  const lines = [];
  const control = requests({
    ...options,
    load: (image) =>
      image.path === "shot1" ? loading.promise : options.load(image),
    emit: (line) => lines.push(line),
  });
  control(submitTask);
  await new Promise(setImmediate);
  control("hold 7");
  loading.resolve("data:image/png;base64,old");
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert.equal(network.length, 0);
  control("resume 7");
  await new Promise(setImmediate);
  assert.equal(network.length, 1);
  assert.match(network[0].body, /shot2/);
  assert.doesNotMatch(network[0].body, /base64,old/);
  assert.equal(lines.at(-1), "request 7 answered");
});

test("even a brief pause invalidates a pending Hax call or final answer", async () => {
  for (const late of [
    reply(device("ohana_load", { skills: ["example"] })),
    done(),
  ]) {
    const reg = registry();
    const pending = Promise.withResolvers();
    const { options, network } = fixture(pending.promise, done());
    const lines = [];
    const control = requests({
      ...options,
      discover: reg.discover,
      emit: (line) => lines.push(line),
    });
    control(submitTask);
    await new Promise(setImmediate);
    control("hold 7");
    control("resume 7");
    pending.resolve(late);
    await new Promise(setImmediate);
    assert.deepEqual(reg.calls, []);
    assert.equal(reg.closed(), 1);
    assert.equal(network.length, 2);
    assert.match(network[1].body, /shot2/);
    assert.equal(JSON.parse(network[1].body).input[0].content[0].text, text);
    assert.equal(lines.filter((l) => l.startsWith("answer ")).length, 1);
    assert.equal(lines.at(-1), "request 7 answered");
  }
});

test("a hold invalidating a read waits for resume before taking a new view", async () => {
  const { options, calls, network } = fixture(done());
  const first = Promise.withResolvers();
  const lines = [];
  const control = requests({
    ...options,
    async run(...args) {
      const result = await options.run(...args);
      return calls.length === 1 ? first.promise : result;
    },
    emit: (line) => lines.push(line),
  });
  control(submitTask);
  await new Promise(setImmediate);
  control("hold 7");
  first.resolve({ ok: false, reason: "stale_screen" });
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert.equal(network.length, 0);
  control("resume 7");
  await new Promise(setImmediate);
  assert.equal(network.length, 1);
  assert.match(network[0].body, /shot2/);
  assert.equal(lines.at(-1), "request 7 answered");
});

test("only complete supported voice shortcuts bypass the model", async () => {
  const { quickVoice } = require("../app/toss-request");
  for (const name of [text, "아래로 스크롤해 줘.", "브라우저 열어줘"])
    assert.equal(quickVoice(name), true);
  for (const name of [
    "계산기",
    "계산기 열어 줘 그리고",
    "open downloads",
    "type hello",
  ])
    assert.equal(quickVoice(name), false);
  const { options, network, calls } = onScreen("internet");
  const turn = { ...options, session: {} };
  assert.equal(await submit(turn), "verified");
  assert.deepEqual(
    calls.map((c) => c.steps[0].app || c.steps[0].action),
    ["screenshot", "home", "screenshot", "calculator"],
  );
  assert.equal(network.length, 0);
  assert.equal(
    await submit({ ...turn, text: "계산기 열어 줘 그리고" }),
    "answered",
  );
  assert.equal(network.length, 1);
  assert.equal(JSON.parse(network[0].body).input.length, 1);
});

test("local voice scrolling uses a fresh browser viewport and no model", async () => {
  for (const [words, sign] of [
    ["아래로 스크롤", 1],
    ["위로 스크롤", -1],
  ]) {
    const { options, calls, network } = onScreen("internet");
    const run = async (...args) => {
      const result = await options.run(...args);
      result.screen.viewport = [0, 160, 800, 620];
      return result;
    };
    assert.equal(
      await submit({ ...options, run, session: {}, text: words }),
      "answered",
    );
    assert.equal(network.length, 0);
    assert.equal(calls.length, 2);
    const [step] = calls[1].steps;
    assert.equal(step.action, "swipe");
    assert.equal(step.effect, "none");
    assert.equal(Math.sign(step.y1 - step.y2), sign);
    for (const y of [step.y1, step.y2]) assert.ok(y >= 125 && y < 610);
  }
});

test("only the same live voice session gets the last four pairs of text", async () => {
  const { options, network } = fixture();
  const session = {};
  for (let n = 0; n < 6; n++) {
    assert.equal(
      await submit({ ...options, session, text: "질문 " + n }),
      "answered",
    );
  }
  const recent = JSON.parse(network[5].body).input;
  assert.equal(recent.length, 9);
  assert.equal(recent[0].content, "질문 1");
  assert.equal(recent[1].content, "완료했습니다.");
  assert.equal(recent.at(-1).content[0].text, "질문 5");
  for (const other of [{}, undefined]) {
    assert.equal(
      await submit({ ...options, session: other, text: "다른 질문" }),
      "answered",
    );
    assert.equal(JSON.parse(network.at(-1).body).input.length, 1);
  }
});

test("reject stale voice submissions and rearm only after reporting completion", async () => {
  const { options, calls, network } = fixture();
  const session = {};
  const lines = [];
  const control = requests({
    ...options,
    voiceSession: (words) => words === text && session,
    voiceDone(current, status) {
      assert.equal(current, session);
      lines.push("rearm " + status);
    },
    emit: (line) => lines.push(line),
  });
  const voice = (words) =>
    "submit " + JSON.stringify({ id: "7", text: words, flow, voice: true });
  control(voice("늦은 요청"));
  assert.deepEqual(lines, ["request 7 canceled"]);
  control(voice(text));
  control("hold 7");
  await new Promise(setImmediate);
  assert.ok(calls.every((c) => !c.view));
  control("cancel 7");
  await new Promise(setImmediate);
  assert.deepEqual(lines.slice(-2), ["request 7 canceled", "rearm canceled"]);
  assert.ok(calls.every((c) => !c.view));
  control(voice(text));
  await new Promise(setImmediate);
  assert.deepEqual(lines.slice(-2), ["request 7 verified", "rearm verified"]);
  assert.equal(calls.filter((c) => c.view).length, 1);
  assert.equal(network.length, 0);
});

test("a stale or uncertain local action never falls through to the model", async () => {
  for (const stale of [true, false]) {
    const { options, network, calls } = onScreen("internet");
    const run = async (...args) => {
      const result = await options.run(...args);
      if (stale) result.screen.panel = "open";
      else if (args[0].view) return { ok: false, id: "uncertain" };
      return result;
    };
    assert.equal(
      await submit({ ...options, run, session: {} }),
      stale ? "changed" : "unknown",
    );
    assert.equal(calls.filter((c) => c.view).length, stale ? 0 : 1);
    assert.equal(network.length, 0);
  }
});

test("diagnostic events leave the model payload and next turn alone", async () => {
  const events = [];
  const { options, network } = fixture(reply(tool()), done());
  const session = {};
  assert.equal(
    await submit({
      ...options,
      text: "please perform the test",
      session,
      log: (kind, data) => events.push({ kind, data }),
    }),
    "verified",
  );
  assert.deepEqual(
    events.map((e) => e.kind),
    [
      "observe",
      "screen",
      "http",
      "model",
      "execute",
      "result",
      "observe",
      "screen",
      "http",
      "model",
    ],
  );
  assert.equal(events[3].data.calls[0].function.name, "desktop");
  assert.equal(events.at(-1).data.answer, "완료했습니다.");
  assert.equal(session.history.length, 2);
  assert.ok(!JSON.stringify(session.history).includes("shot"));
  assert.ok(!JSON.stringify(events).includes("synthetic"));
  assert.ok(!network[1].body.includes("elapsed_ms"));
});

test("remember is built in and keeps only the recalled reference beside the live screen", async () => {
  const reg = registry();
  const { options, network, calls } = onScreen(
    "internet",
    reply(tool({ action: "open", text: "home", effect: "none" })),
    reply(tool({ ...action, text: "ink" }, "ink")),
    reply(device("ohana_remember", { action: "recall", id: "initial" }, "ref")),
    reply(device("ohana_remember", { action: "list" }, "list")),
    done(),
  );
  const packets = [];
  let closed = false;
  const createMemory = () => ({
    async send(packet) {
      packets.push(packet);
      if (packet.args?.action === "recall")
        return { ok: true, id: "initial", image_url: packets[0].image_url };
      return { ok: true };
    },
    close() {
      closed = true;
    },
  });
  assert.equal(
    await submit({ ...options, discover: reg.discover, createMemory }),
    "answered",
  );
  const bodies = network.map((r) => JSON.parse(r.body));
  assert.deepEqual(
    bodies[0].tools.map((t) => t.name),
    ["desktop", "ohana_remember", "ohana_load"],
  );
  assert.match(bodies[0].instructions, /reference/i);
  assert.deepEqual(
    packets.filter((p) => p.op === "observe").map((p) => p.app),
    ["internet", "home", "ink", "ink", "ink"],
  );
  assert.equal(calls.filter((c) => c.view).length, 2);
  assert.equal(reg.calls.length, 0);
  assert.doesNotMatch(network[2].body, /shot1/);
  const reference = bodies[3].input.at(-2);
  assert.equal(reference.call_id, "ref");
  assert.match(reference.output[0].text, /reference_only/);
  assert.match(reference.output[1].image_url, /shot1$/);
  assert.match(bodies[3].input.at(-1).content.at(-1).image_url, /shot4$/);
  assert.doesNotMatch(network[4].body, /shot1|shot4/);
  assert.ok(closed);
});

test("the same helper survives follow-up turns but resets automatic slots and never enters history", async () => {
  let starts = 0,
    closed = 0;
  const session = {},
    packets = [];
  const createMemory = () => {
    starts++;
    return {
      send: async (p) => {
        packets.push(p);
        return { ok: true };
      },
      close: () => closed++,
    };
  };
  for (const args of [
    { action: "save", source: "current" },
    { action: "list" },
  ]) {
    const { options } = fixture(reply(device("ohana_remember", args)), done());
    assert.equal(
      await submit({
        ...options,
        session,
        text: "이것 좀 봐 줘",
        createMemory,
      }),
      "answered",
    );
  }
  assert.equal(starts, 1);
  assert.equal(closed, 0);
  assert.equal(session.history.length, 4);
  assert.doesNotMatch(JSON.stringify(session.history), /image_url|shot1/);
  assert.equal(packets.filter((p) => p.op === "end_turn").length, 2);
  const { options } = fixture(reply(device("unknown", {})));
  await submit({ ...options, session, text: "이것 좀 봐 줘", createMemory });
  assert.equal(closed, 1);
  assert.equal(session.memory, undefined);
});

test("device images become references, recalled images are never re-observed", async () => {
  const reg = registry();
  const { options } = fixture(
    reply(device("ohana_load", { skills: ["example"] })),
    reply(device("ohana_example_trace", {}, "photo")),
    reply(
      device("ohana_remember", { action: "recall", id: "image" }, "recall"),
    ),
    done(),
  );
  const images = [];
  const createMemory = () => ({
    send: async (p) => {
      if (p.op === "image") images.push(p.image_url);
      return p.op === "call"
        ? { ok: true, image_url: images[0] }
        : { ok: true };
    },
    close() {},
  });
  await submit({ ...options, createMemory, discover: reg.discover });
  assert.deepEqual(images, ["data:image/png;base64,pixels"]);
});

test("restricted captures never reach memory, helper failures leave the desktop available", async () => {
  for (const app of ["camera", "assistant", "home"]) {
    let sent = 0;
    const createMemory = () => ({
      send: async () => {
        sent++;
        throw Error("offline");
      },
      close() {},
    });
    const { options, network } = onScreen(app, done());
    assert.equal(await submit({ ...options, createMemory }), "answered");
    assert.equal(sent, app === "home" ? 1 : 0);
    if (app !== "home") assert.doesNotMatch(network[0].body, /ohana_remember/);
  }
});

test("disconnect during skill discovery cannot recreate a closed voice memory", async () => {
  const { Listener } = require("../app/toss-voice");
  const mic = new Listener(
    () => {},
    async () => "",
  );
  const session = (mic.session = {});
  let starts = 0;
  const { options } = fixture(done());
  await submit({
    ...options,
    session,
    text: "원본을 기억해 주세요",
    discover: async () => {
      mic.stop();
    },
    createMemory: () => {
      starts++;
      return { close() {} };
    },
  });
  assert.equal(starts, 0);
  assert.equal(session.memory, undefined);
});
