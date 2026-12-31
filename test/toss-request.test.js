const test = require("node:test");
const assert = require("node:assert/strict");
const { submit, requests } = require("../app/toss-request");
const { defaults } = require("../app/providers");
const text = "계산기 열어 줘";
const flow = "shell:4";
const action = { action: "open", app: "calculator", effect: "none" };
const tool = (step = action) => ({
  type: "function_call",
  status: "completed",
  call_id: "one",
  name: "desktop",
  arguments: JSON.stringify(step),
});
const reply = (...output) => Response.json({ status: "completed", output });
function fixture(result = reply(tool())) {
  const calls = [],
    network = [];
  const run = async (cmd, signal, expectedFlow) => {
    assert.equal(signal.aborted, false);
    calls.push(cmd);
    if (cmd.steps[0].action === "observe") {
      assert.equal(expectedFlow, flow);
      return {
        ok: true,
        screen: { app: "home", panel: "closed", labels: ["private label"] },
        view: "view",
      };
    }
    return { ok: true, status: "verified", screen: { app: "calculator" } };
  };
  const options = {
    run,
    key: () => "synthetic",
    text,
    flow,
    signal: new AbortController().signal,
    send: async (url, init) => {
      network.push({ url, ...init });
      return result;
    },
  };
  return { calls, network, options };
}
test("one explicit request sends only text and uses the view acquired before asking", async () => {
  const { calls, network, options } = fixture();
  assert.equal(await submit(options), "verified");
  assert.equal(network.length, 1);
  const [http] = network,
    body = JSON.parse(http.body);
  assert.equal(http.url, "https://api.openai.com/v1/responses");
  assert.equal(http.redirect, "error");
  assert.equal(body.input, text);
  assert.equal(body.model, defaults.openai);
  assert.equal(body.store, false);
  assert.equal(body.parallel_tool_calls, false);
  assert.equal(body.tool_choice, "auto");
  assert.equal(body.tools[0].name, "desktop");
  assert.doesNotMatch(http.body, /private label|synthetic|input_image|shell:4/);
  assert.deepEqual(calls[1], { view: "view", steps: [action] });
});
test("the model chooses the app; do not infer calculator from the prompt", async () => {
  const { options, calls } = fixture(
    reply(tool({ ...action, app: "calendar" })),
  );
  assert.equal(await submit(options), "unknown");
  assert.equal(calls[1].steps[0].app, "calendar");
});
test("never act on message text, mixed output, bad tools, or an interrupted stream", async () => {
  const message = {
    type: "message",
    content: [{ type: "output_text", text: JSON.stringify(action) }],
  };
  for (const r of [
    reply(message),
    reply(tool(), tool()),
    reply(message, tool()),
    reply({ ...tool(), name: "other" }),
    reply({ ...tool(), arguments: "{" }),
    reply({ ...tool(), status: "incomplete" }),
    reply(tool({ ...action, app: "camera" })),
    reply(tool({ ...action, extra: true })),
    reply(tool({ ...action, effect: "delete" })),
    reply(tool({ ...action, action: "tap" })),
    Response.json({ status: "incomplete", output: [tool()] }),
  ]) {
    const { calls, options } = fixture(r);
    assert.notEqual(await submit(options), "verified");
    assert.equal(calls.length, 1);
  }
});
test("missing key, invalid view and cancellation prevent transmission or dispatch", async () => {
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
  const { calls, options, network } = fixture(
    new Response("sensitive content", { status: 401 }),
  );
  assert.equal(await submit(options), "auth");
  assert.equal(calls.length, 1);
  assert.equal(network.length, 1);
});
test("voice pipe accepts a single request, stops on cancellation and ignores stale cancels", async () => {
  const { options } = fixture();
  const lines = [];
  const control = requests({
    ...options,
    emit: (line) => lines.push(line),
    send: async (url, init) =>
      new Promise((resolve, reject) =>
        init.signal.addEventListener("abort", () => reject(init.signal.reason)),
      ),
  });
  const command = "submit " + JSON.stringify({ id: "10", flow, text });
  control(command);
  control("cancel 9");
  control("submit " + JSON.stringify({ id: "11", flow, text }));
  await new Promise(setImmediate);
  assert.deepEqual(lines, ["request 11 busy"]);
  control("cancel 10");
  await new Promise(setImmediate);
  assert.deepEqual(lines, ["request 11 busy", "request 10 canceled"]);
});
