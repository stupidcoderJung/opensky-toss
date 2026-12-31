// A single explicit submission from the home composer. No screenshots,
// model-generated coordinates or general desktop commands in this path.
const { OpenAI, readResponse } = require("./openai");
const { defaults } = require("./providers");

const apps = [
  "calculator",
  "calendar",
  "stopwatch",
  "ink",
  "system",
  "settings",
  "files",
];
const tool = {
  type: "function",
  name: "desktop",
  strict: true,
  description: "Open one built-in O-Hana app named by the user.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["action", "app", "effect"],
    properties: {
      action: { type: "string", enum: ["open"] },
      app: { type: "string", enum: apps },
      effect: { type: "string", enum: ["none"] },
    },
  },
};

function selection(output) {
  const actions = output.filter((item) => item?.type !== "reasoning");
  const [call] = actions;
  if (
    actions.length !== 1 ||
    call?.type !== "function_call" ||
    call.status !== "completed" ||
    !call.call_id ||
    call.name !== "desktop" ||
    typeof call.arguments !== "string"
  )
    return;
  const step = JSON.parse(call.arguments);
  if (
    step?.action === "open" &&
    step.effect === "none" &&
    apps.includes(step.app) &&
    Object.keys(step).length === 3
  )
    return step.app;
}

async function submit({ text, flow, run, key, signal, send = fetch }) {
  if (!run) return "unavailable";
  if (!key()) return "unconfigured";
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  let dispatched = false;
  try {
    const view = await run(
      { steps: [{ action: "observe", effect: "none" }] },
      deadline,
      flow,
    );
    if (
      !view.ok ||
      view.screen.app !== "home" ||
      view.screen.panel !== "closed"
    )
      return "changed";
    deadline.throwIfAborted();
    const response = await send(OpenAI.endpoint, {
      method: "POST",
      redirect: "error",
      signal: deadline,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + key(),
      },
      body: JSON.stringify({
        model: defaults.openai,
        stream: false,
        store: false,
        parallel_tool_calls: false,
        instructions:
          "Decide whether the user explicitly asks to launch exactly one supported app on O-Hana. Use the desktop tool once only for that request. For negations, questions about apps, multiple actions, ambiguous targets or unsupported tasks, respond without calling any tool.",
        input: text,
        tools: [tool],
        tool_choice: "auto",
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return (
        { 401: "auth", 403: "access", 404: "model", 429: "limit" }[
          response.status
        ] || "provider"
      );
    }
    const { output } = await readResponse(response, deadline, () => {});
    deadline.throwIfAborted();
    const app = selection(output);
    if (!app) return "unsupported";
    dispatched = true;
    const result = await run(
      { view: view.view, steps: [{ action: "open", app, effect: "none" }] },
      deadline,
    );
    if (!result.ok) return result.id ? "unknown" : "changed";
    return result.status === "verified" && result.screen.app === app
      ? "verified"
      : "unknown";
  } catch {
    if (dispatched) return "unknown";
    return signal.aborted
      ? "canceled"
      : deadline.aborted
        ? "timeout"
        : "provider";
  }
}

// Only the existing private parent pipe accepts billable requests. The local
// desktop socket never sees text or credentials.
function requests({ run, key, emit, send }) {
  let active;
  return (line) => {
    if (line === "stop" || line === "cancel " + active?.id) {
      active?.controller.abort();
      return;
    }
    if (!line.startsWith("submit ")) return;
    let data;
    try {
      data = JSON.parse(line.slice(7));
    } catch {
      return;
    }
    const { id, text, flow } = data || {};
    if (
      typeof id !== "string" ||
      !/^\d{1,20}$/.test(id) ||
      typeof flow !== "string" ||
      !flow ||
      typeof text !== "string" ||
      !text.trim() ||
      Buffer.byteLength(text) > 1023
    )
      return;
    if (active) {
      if (active.id !== id) emit("request " + id + " busy");
      return;
    }
    const controller = new AbortController();
    active = { id, controller };
    submit({ text, flow, run, key, send, signal: controller.signal })
      .catch(() => "unavailable")
      .then((status) => {
        active = null;
        emit("request " + id + " " + status);
      });
  };
}
module.exports = { submit, requests };
