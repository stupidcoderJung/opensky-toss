// Diagnostics only. Never await disk, child startup or flushing from the task.
const { spawn } = require("node:child_process");
const { readFile } = require("node:fs/promises");
const { userInfo } = require("node:os");
const { join } = require("node:path");

function history(home = userInfo().homedir, launch = spawn) {
  const start = Date.now();
  let child,
    level,
    pending = [];
  function disable() {
    pending = null;
    level = null;
    child?.stdin?.destroy();
  }
  function write(kind, value, ms = Date.now()) {
    try {
      if (pending) {
        if (pending.length >= 32) return disable();
        pending.push([kind, value, ms]);
        return;
      }
      if (!level || (kind !== "status" && level === "development INFO")) return;
      if (kind === "screen" && level !== "development TRACE") return;
      const data =
        kind === "screen"
          ? value.slice("data:image/png;base64,".length)
          : JSON.stringify(value, (key, v) => {
              if (
                /^(image_url|authorization|cookie|api[_-]?key|password|access_token)$/i.test(
                  key,
                )
              )
                return "[redacted]";
              if (typeof v === "string" && /^\s*[{\[]/.test(v)) {
                try {
                  return JSON.parse(v);
                } catch {
                  /* Plain text. */
                }
              }
              return typeof v === "string"
                ? v.replace(
                    /data:image\/[^\s"]+|Bearer\s+[\w.-]+|sk-[\w-]{12,}/gi,
                    "[redacted]",
                  )
                : v;
            });
      const line = JSON.stringify({ kind, data, ms }) + "\n";
      if (
        child.stdin.writableLength + Buffer.byteLength(line) >
        16 * 1024 * 1024
      )
        return disable();
      child.stdin.write(line);
      if (kind === "status") child.stdin.end();
    } catch {
      disable();
    }
  }
  readFile(join(home, ".config/ohana/flower.log"), "utf8")
    .then((config) => {
      if (
        !pending ||
        ![
          "development INFO",
          "development DEBUG",
          "development TRACE",
        ].includes(config)
      )
        return disable();
      child = launch(
        "/usr/local/bin/ohana",
        ["flower.history", "record", config],
        {
          env: { HOME: home },
          stdio: ["pipe", "ignore", "ignore"],
        },
      );
      child.on("error", disable);
      child.stdin.on("error", disable);
      level = config;
      const queue = pending;
      pending = null;
      for (const event of queue) write(...event);
    })
    .catch(disable);
  return {
    write,
    end(status) {
      write("status", { status, elapsed_ms: Date.now() - start });
    },
  };
}
module.exports = { history };
