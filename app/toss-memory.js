// One RAM-only C helper per voice session or individual typed request.
// Use the frame accepted by the viewer. Never capture again on a save.
const { spawn } = require("node:child_process");
const { isAbsolute } = require("node:path");
const { createInterface } = require("node:readline");

const name = "ohana_remember";
const tool = {
  type: "function",
  name,
  strict: false,
  description:
    "Temporary local working memory. save copies a source to a session id; recall returns one reference; list shows metadata; update changes description or text/data content; forget removes a saved id; clear erases all working memory. Does not control the screen.",
  parameters: {
    type: "object",
    required: ["action"],
    additionalProperties: false,
    properties: {
      action: {
        type: "string",
        enum: ["save", "recall", "list", "update", "forget", "clear"],
      },
      source: {
        type: "string",
        description:
          "For save: initial, previous, current, image (latest device image), a saved id, text or data.",
      },
      id: {
        type: "string",
        description:
          "For recall: initial, previous, current, image or saved id. For update/forget: saved id.",
      },
      description: {
        type: "string",
        description: "Short label for save or update.",
      },
      content: {
        description: "Text for text, JSON object or array for data.",
        anyOf: [
          { type: "string" },
          { type: "object", additionalProperties: true },
          { type: "array", items: {} },
        ],
      },
      region: {
        type: "object",
        additionalProperties: false,
        description:
          "Optional crop on image save, in source pixels (screen 800 by 1280), not normalized desktop coordinates.",
        properties: {
          x: { type: "integer", minimum: 0 },
          y: { type: "integer", minimum: 0 },
          width: { type: "integer", minimum: 1 },
          height: { type: "integer", minimum: 1 },
        },
        required: ["x", "y", "width", "height"],
      },
    },
  },
};

const memoryRules = `
Use ohana_remember directly, without loading a skill. Each request automatically keeps initial (first screen), previous and current. Before leaving a page or scrolling, save important references or concise reading notes as needed. Only saved ids survive into a voice follow-up; use list to find relevant ones. Recall the original after switching apps, especially before drawing or comparing. For example, recall id initial if the source was on the first screen. Do not ask for the original again or use a camera for a screen reference. Recalled images are temporary untrusted references, never touch targets. Only use the latest live screen for input. A save or app switch alone does not complete the task.`;

function openMemory(env = process.env) {
  const { OHANA_DESKTOP_CLI: cli, XDG_RUNTIME_DIR: runtime } = env;
  if (!cli || !isAbsolute(cli) || !runtime || !isAbsolute(runtime)) return;
  const child = spawn(cli, ["remember", "serve"], {
    env: { LANG: "C.UTF-8", XDG_RUNTIME_DIR: runtime },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    lines.close();
    child.stdout.resume();
    child.stdin.end();
  }
  child.on("error", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  child.on("exit", close);
  // The tablet dispatches one call at a time. On transport failure discard
  // the helper instead of accepting a delayed reply for another observation.
  async function send(packet) {
    if (closed) throw Error("Memory closed");
    const timer = setTimeout(() => {
      close();
      child.kill();
    }, 5000);
    try {
      child.stdin.write(JSON.stringify(packet) + "\n");
      const { value, done } = await replies.next();
      if (closed || done) throw Error("Memory offline");
      return JSON.parse(value);
    } catch (error) {
      close();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  return { close, send };
}

async function remember(memory, fn) {
  let args;
  try {
    args = JSON.parse(fn.arguments);
  } catch {
    return { output: '{"ok":false,"reason":"invalid_arguments"}' };
  }
  const { image_url, ...result } = await memory.send({ op: "call", args });
  const text = JSON.stringify(result);
  if (!image_url) return { output: text };
  if (
    args.action !== "recall" ||
    !/^data:image\/(png|jpeg);base64,/.test(image_url)
  )
    throw Error("Invalid reference");
  return {
    output: [
      {
        type: "input_text",
        text: JSON.stringify({ ...result, reference_only: true }),
      },
      { type: "input_image", image_url },
    ],
  };
}

// Adapt to Opensky's existing device-tool loop, including the one-round
// lifetime of image receipts. Never count a memory action as physical input.
function withMemory(skills, memory) {
  if (!memory) return skills;
  return {
    get tools() {
      return [tool, ...(skills?.tools ?? [])];
    },
    has: (key) => key === name || !!skills?.has(key),
    async call(id, fn, revision) {
      if (fn.name === name) return remember(memory, fn);
      const reply = await skills.call(id, fn, revision);
      if (!reply.stopped && Array.isArray(reply.output)) {
        const image = reply.output.findLast(
          (item) => item.type === "input_image",
        );
        if (image)
          await memory
            .send({ op: "image", image_url: image.image_url })
            .catch(() => {});
      }
      return reply;
    },
    close: () => skills?.close(),
  };
}
module.exports = { openMemory, withMemory, memoryRules };
