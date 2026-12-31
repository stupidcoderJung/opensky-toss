// O-Hana Desktop Driver. One local Opensky tool call per observation.
// The parent C shell supplies both endpoints and its session epoch.
// No shell commands, renderer IPC, credential access or provider requests.
const { execFile } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  openWeb,
  webInput,
  captureWeb,
  publicURL,
  active,
  pixel,
  swipeFields,
  swipePixels,
} = require("./toss-web");
const exec = promisify(execFile);

const apps = [
  "home",
  "calendar",
  "stopwatch",
  "calculator",
  "ink",
  "files",
  "system",
  "settings",
  "camera",
];
const fields = new Map([
  ["observe", []],
  ["screenshot", []],
  ["open", ["app"]],
  ["home", []],
  ["tap", ["x", "y"]],
  ["type", ["text"]],
  ["press", ["text"]],
  ["swipe", swipeFields],
  ["click_control", ["ref"]],
]);
const failure = (reason) => ({ ok: false, reason });
const coordinate = (x) => Number.isInteger(x) && x >= 0 && x <= 1000;
function valid(request) {
  if (
    !request ||
    !Array.isArray(request.steps) ||
    request.steps.length !== 1 ||
    Object.keys(request).some((k) => k !== "steps" && k !== "view")
  )
    return false;
  const [step] = request.steps;
  const names = fields.get(step?.action);
  if (
    !names ||
    step.effect !== "none" ||
    Object.keys(step).some(
      (k) => k !== "action" && k !== "effect" && !names.includes(k),
    )
  )
    return false;
  switch (step.action) {
    case "open":
      return (
        apps.includes(step.app) ||
        step.app === "internet" ||
        !!publicURL(step.app)
      );
    case "type":
      return (
        typeof step.text === "string" &&
        !!step.text &&
        step.text.length <= 512 &&
        !/[\x00-\x1f]/.test(step.text)
      );
    case "press":
      return ["enter", "escape"].includes(step.text);
    case "swipe":
      return !!swipePixels(step);
    case "tap":
      return coordinate(step.x) && coordinate(step.y);
    case "click_control":
      return typeof step.ref === "string";
    default:
      return true;
  }
}

// Only this adapter translates typed steps into fixed CLI verbs. The C CLI
// checks the service build and the daemon checks flow and revision at dispatch.
function transport(cli, socket) {
  return async (action, args = [], guard = {}) => {
    const id = guard.id || randomUUID();
    const argv = ["--id", id, "--timeout", "8"];
    if (guard.flow) argv.push("--flow", guard.flow);
    if (guard.revision) argv.push("--if", guard.revision);
    argv.push(action, ...args);
    let output;
    try {
      output = (
        await exec(cli, argv, {
          timeout: 9500,
          maxBuffer: 1024 * 1024,
          env: { LANG: "C.UTF-8", OHANA_SOCK: socket },
        })
      ).stdout;
    } catch (error) {
      output = error.stdout;
    }
    const r = JSON.parse(output);
    if (
      r.protocol !== "ohana/1" ||
      r.request_id !== id ||
      r.action !== action
    )
      throw Error("unverified");
    if (!r.ok || r.status !== "verified" || !r.result) {
      const error = Error("unverified");
      if (
        action === "web.read" &&
        r.status === "failed" &&
        r.reason === "dom_empty_use_web_capture"
      )
        error.code = "dom_empty_use_web_capture";
      throw error;
    }
    return r.result;
  };
}

function desktop(epoch, call) {
  let last;
  async function read(flow, webCapture, signal) {
    const state = await call("state");
    if (
      state.flow?.split(":")[0] !== epoch ||
      (flow && flow !== state.flow) ||
      state.standby ||
      (!apps.includes(state.app) &&
        state.app !== "internet" &&
        state.app !== "assistant")
    )
      return null;
    if (state.app === "internet") {
      if (webCapture) return captureWeb(call, state.flow, signal);
      const page = await call("web.state");
      const s = await call("screen.observe");
      if (
        !active(page) ||
        !s.focused ||
        s.app !== state.app ||
        page.revision !== s.revision ||
        page.tab !== s.tab ||
        page.document !== s.document
      )
        return null;
      return { s, flow: state.flow };
    }
    const s = await call("screen.observe");
    if (
      s.app !== state.app ||
      !s.focused ||
      s.power === "standby" ||
      !s.keyboard ||
      s.keyboard.active ||
      s.keyboard.sensitive ||
      s.width !== 800 ||
      s.height !== 1280 ||
      !s.revision?.startsWith(epoch + ":") ||
      !Array.isArray(s.controls)
    )
      return null;
    return { s, flow: state.flow };
  }
  function bind({ s, flow, image }) {
    const view = randomBytes(12).toString("hex");
    const controls = s.controls.map((c, i) => ({
      ...c,
      ref: "c" + view.slice(0, 12) + "-" + (i + 1),
    }));
    last = {
      view,
      flow,
      revision: s.revision,
      controls,
      captured: !!image,
      viewport: image?.viewport?.slice(),
      at: performance.now(),
    };
    return { view, screen: { ...s, controls } };
  }
  return async (request, signal, initialFlow) => {
    if (!valid(request)) return failure("invalid_request");
    const [step] = request.steps;
    const { action } = step;
    const previous = last;
    const reading = action === "observe" || action === "screenshot";
    if (
      !reading &&
      (!previous ||
        previous.view !== request.view ||
        performance.now() - previous.at > 30000)
    )
      return failure("observe_first");
    last = null;
    let id;
    try {
      signal?.throwIfAborted();
      const current = await read(
        reading ? initialFlow : previous.flow,
        action === "screenshot",
        signal,
      );
      if (!current) return failure("screen_unavailable");
      const { s, flow } = current;
      const revision = s.revision;
      if (reading) {
        let image = current.image;
        if (action === "screenshot" && !image) {
          image = await call("screen.capture", [], { revision });
          if (
            image.local_only !== false ||
            image.revision !== revision ||
            !image.focused ||
            image.app !== s.app ||
            image.width !== s.width ||
            image.height !== s.height
          )
            return failure("invalid_capture");
        }
        signal?.throwIfAborted();
        if (initialFlow && (await call("state")).flow !== initialFlow)
          return failure("interrupted");
        return {
          ok: true,
          status: "verified",
          ...bind(current),
          image,
          playback: current.playback,
        };
      }
      if (revision !== previous.revision) return failure("observation_changed");
      const app = action === "home" ? "home" : step.app;
      const web = s.app === "internet";
      // Assistant is an observation source. Only returning home is supported.
      if (s.app === "assistant" && app !== "home")
        return failure("unsupported");
      if (app === "internet" || publicURL(app)) {
        if (!web && (s.app !== "home" || s.panel !== "closed"))
          return failure("open_home_first");
        signal?.throwIfAborted();
        id = randomUUID();
        return await openWeb(call, app, { id, flow, revision }, signal, web);
      }
      if (web) {
        if (
          !previous.captured ||
          (action === "swipe" &&
            (!Array.isArray(previous.viewport) ||
              previous.viewport.length !== 4 ||
              previous.viewport.some((v, i) => v !== s.viewport?.[i]))) ||
          action === "click_control" ||
          (app && app !== "home")
        )
          return failure("unsupported");
        signal?.throwIfAborted();
        id = randomUUID();
        if (app === "home") {
          await call("web.home", [], { id, flow, revision });
          const after = await read(flow);
          if (after?.s.app !== "home") throw Error("Not home");
          return { ok: true, id, status: "verified", ...bind(after) };
        }
        return await webInput(call, step, s, { id, flow, revision }, signal);
      }
      if (["type", "press", "swipe"].includes(action))
        return failure("unsupported");
      let args;
      if (app) args = [app];
      else if (action === "tap")
        args = [pixel(step.x, s.width), pixel(step.y, s.height)];
      else {
        const index = previous.controls.findIndex((c) => c.ref === step.ref);
        const old = previous.controls[index],
          c = s.controls[index];
        if (
          !c?.enabled ||
          !c.name ||
          c.name !== old.name ||
          !c.bounds.every((v, i) => v === old.bounds[i])
        )
          return failure("control_changed");
        const [x, y, w, h] = c.bounds;
        args = [x + Math.floor(w / 2), y + Math.floor(h / 2)];
      }
      signal?.throwIfAborted();
      id = randomUUID();
      const result = await call(
        app ? "app.open" : "input.tap",
        args.map(String),
        { id, flow, revision },
      );
      const after = await read(flow);
      if (
        !after ||
        (app
          ? after.s.app !== app
          : result.events !== 2 || !result.released || result.wake_only)
      )
        return { ...failure("outcome_unknown"), id };
      return {
        ok: true,
        id,
        status: app ? "verified" : "delivered",
        ...bind(after),
      };
    } catch {
      // A broken connection after dispatch is never a reason to tap again.
      return id
        ? { ...failure("outcome_unknown"), id }
        : failure("interrupted");
    }
  };
}

function start(env = process.env) {
  const {
    OHANA_DESKTOP_CLI: cli,
    OHANA_SOCK: socket,
    OHANA_DESKTOP_FLOW: flow,
    XDG_RUNTIME_DIR: runtime,
  } = env;
  if (
    !cli ||
    !path.isAbsolute(cli) ||
    !socket ||
    !path.isAbsolute(socket) ||
    path.dirname(socket) !== runtime ||
    !/^[a-f0-9-]{36}:\d+$/.test(flow)
  )
    return null;
  const { local, listen } = require("./toss-desktop-ipc");
  const file = socket + ".desktop";
  if (!local(file)) return null;
  const run = desktop(flow.split(":")[0], transport(cli, socket));
  const server = listen(file, run);
  return { run, close: () => server.close() };
}
module.exports = { desktop, start, nativeApps: Object.freeze(apps) };
