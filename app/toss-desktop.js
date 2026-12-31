// O-Hana Desktop Driver. One local Opensky tool call per observation.
// The parent C shell supplies both endpoints and its session epoch.
// No shell commands, renderer IPC, credential access or provider requests.
const { execFile } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const path = require("node:path");
const { promisify } = require("node:util");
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
  ["click_control", ["ref"]],
]);
const failure = (reason) => ({ ok: false, reason });
const coordinate = (x) => Number.isInteger(x) && x >= 0 && x <= 1000;
const pixel = (n, size) => Math.min(size - 1, Math.floor((n * size) / 1000));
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
      return apps.includes(step.app);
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
      r.action !== action ||
      !r.ok ||
      r.status !== "verified" ||
      !r.result
    )
      throw Error("unverified");
    return r.result;
  };
}

function desktop(epoch, call) {
  let last;
  async function read(flow) {
    const state = await call("state");
    if (
      state.flow?.split(":")[0] !== epoch ||
      (flow && flow !== state.flow) ||
      state.standby ||
      !apps.includes(state.app)
    )
      return null;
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
  function bind({ s, flow }) {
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
      const current = await read(reading ? initialFlow : previous.flow);
      if (!current) return failure("screen_unavailable");
      const { s, flow } = current;
      const revision = s.revision;
      if (reading) {
        let image;
        if (action === "screenshot") {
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
        return { ok: true, status: "verified", ...bind(current), image };
      }
      if (revision !== previous.revision) return failure("observation_changed");
      const app = action === "home" ? "home" : step.app;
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
module.exports = { desktop, start };
