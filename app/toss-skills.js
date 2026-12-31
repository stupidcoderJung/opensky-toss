// One local Hax registry per submitted request. The worker has no provider,
// profile, shell or network configuration. Nothing listens on a new socket.
const { spawn } = require("node:child_process");
const path = require("node:path");
const { createInterface } = require("node:readline");

async function openSkills(flow, signal, env = process.env) {
  const {
    OHANA_DESKTOP_HAX: hax,
    OHANA_DESKTOP_CLI: cli,
    OHANA_SOCK: socket,
    XDG_RUNTIME_DIR: runtime,
    OHANA_DESKTOP_FLOW: session,
  } = env;
  if (!hax) return;
  if (
    ![hax, cli, socket, runtime].every((s) => s && path.isAbsolute(s)) ||
    path.dirname(socket) !== runtime ||
    !/^[a-f0-9-]{36}:\d+$/.test(flow) ||
    flow.split(":")[0] !== session?.split(":")[0]
  )
    throw Error("Invalid device session");
  signal.throwIfAborted();
  const child = spawn(hax, ["--device-tools"], {
    env: {
      LANG: "C.UTF-8",
      OHANA_DESKTOP_CLI: cli,
      OHANA_SOCK: socket,
      OHANA_FLOW: flow,
      XDG_RUNTIME_DIR: runtime,
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    lines.close();
    // A large image may still be in flight. Discard the rest so a worker
    // finishing cleanup cannot block forever on a full stdout pipe.
    child.stdout.resume();
    if (signal.aborted) child.kill("SIGTERM");
    child.stdin.end();
  }
  signal.addEventListener("abort", close, { once: true });
  child.on("error", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  const tools = new Map();
  async function receive() {
    const { value, done } = await replies.next();
    signal.throwIfAborted();
    if (done || closed) throw Error("Device tools closed");
    const packet = JSON.parse(value);
    for (const tool of packet.tools ?? []) {
      if (
        tool?.type !== "function" ||
        !/^ohana_[a-z0-9_]+$/.test(tool.name) ||
        tool.parameters?.type !== "object"
      )
        throw Error("Invalid device catalog");
      tools.set(tool.name, tool);
    }
    return packet;
  }
  try {
    await receive();
    if (tools.size !== 1 || !tools.has("ohana_load"))
      throw Error("Missing skill index");
  } catch (error) {
    close();
    throw error;
  }
  return {
    close,
    has: (name) => tools.has(name),
    get tools() {
      return [...tools.values()];
    },
    async call(id, fn, revision) {
      signal.throwIfAborted();
      if (closed || !tools.has(fn.name) || !revision)
        throw Error("Invalid device invocation");
      child.stdin.write(
        JSON.stringify({ id, name: fn.name, arguments: fn.arguments, revision }) +
          "\n",
      );
      const packet = await receive();
      if (packet.id !== id) throw Error("Mismatched device receipt");
      if (packet.stopped)
        return { stopped: packet.stopped === "changed" ? "changed" : "unknown" };
      const text = JSON.stringify(packet.result);
      if (!text) throw Error("Missing device receipt");
      if (!packet.images?.length) return { output: text };
      return {
        output: [
          { type: "input_text", text },
          ...packet.images.map((image_url) => {
            if (!/^data:image\/(png|jpeg);base64,/.test(image_url))
              throw Error("Invalid device image");
            return { type: "input_image", image_url };
          }),
        ],
      };
    },
  };
}

module.exports = { openSkills };
