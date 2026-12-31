// A single UTF-8 JSON object per direction on a local stream. The caller
// keeps its side open until it receives a reply, so a disconnect can cancel.
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { setImmediate: nextTurn } = require("node:timers/promises");

const requestLimit = 64 * 1024;
const responseLimit = 8 * 1024 * 1024;
const failure = (reason) => ({ ok: false, reason });

function local(file) {
  return (
    typeof file === "string" &&
    path.isAbsolute(file) &&
    !file.includes("\0") &&
    Buffer.byteLength(file) <= (process.platform === "darwin" ? 103 : 107)
  );
}

function read(stream, limit, ms, allowEOF = false) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    const timer = setTimeout(() => finish("timeout"), ms);
    const closed = () => finish("unavailable");
    const ended = () => finish(allowEOF ? null : "unavailable");
    function receive(chunk) {
      bytes += chunk.length;
      const lf = chunk.indexOf(10);
      if (bytes > limit || (lf !== -1 && lf !== chunk.length - 1))
        return finish("invalid_request");
      chunks.push(chunk);
      if (lf !== -1) finish();
    }
    function finish(reason) {
      clearTimeout(timer);
      stream.off("data", receive);
      stream.off("close", closed);
      stream.off("error", closed);
      stream.off("end", ended);
      if (reason) return reject(reason);
      try {
        const text = new TextDecoder("utf8", { fatal: true }).decode(
          Buffer.concat(chunks),
        );
        const object = JSON.parse(text);
        if (object && typeof object === "object" && !Array.isArray(object))
          return resolve(object);
      } catch {}
      reject("invalid_request");
    }
    stream.on("data", receive);
    stream.once("close", closed);
    stream.once("error", closed);
    stream.once("end", ended);
  });
}

function ownedSocket(file) {
  try {
    const stat = fs.lstatSync(file, { bigint: true });
    if (stat.isSocket() && stat.uid === BigInt(process.getuid())) return stat;
  } catch {}
}

// A killed worker may leave a socket in its private runtime directory.
// Never remove a live listener, a replacement, or a non-socket.
function bind(server, file) {
  const old = ownedSocket(file);
  if (!old) return server.listen({ path: file });
  const probe = net.createConnection({ path: file });
  let stale = false;
  let closed = false;
  const cancel = () => {
    closed = true;
    probe.destroy();
  };
  server.once("close", cancel);
  probe.setTimeout(1000, () => probe.destroy());
  probe.on("connect", () => probe.destroy());
  probe.on("error", (error) => {
    stale = error.code === "ECONNREFUSED";
  });
  probe.on("close", () => {
    server.off("close", cancel);
    if (closed) return;
    const current = ownedSocket(file);
    if (
      stale &&
      current?.dev === old.dev &&
      current.ino === old.ino &&
      current.ctimeNs === old.ctimeNs
    ) {
      try {
        fs.unlinkSync(file);
      } catch {}
    }
    server.listen({ path: file });
  });
}

function listen(file, handle) {
  if (!local(file)) throw Error("Expected a local socket path");
  let busy = false;
  const server = net.createServer(async (socket) => {
    const controller = new AbortController();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => controller.abort());
    socket.once("end", () => controller.abort());
    const send = (value) => {
      if (!socket.writable) return;
      const line = JSON.stringify(value) + "\n";
      if (Buffer.byteLength(line) > responseLimit) throw Error("Large reply");
      socket.setTimeout(5000, () => socket.destroy());
      socket.end(line, () => socket.destroy());
    };
    let request;
    try {
      request = await read(socket, requestLimit, 5000);
    } catch (reason) {
      return send(failure(reason));
    }
    if (controller.signal.aborted || socket.destroyed) return;
    if (busy) return send(failure("busy"));
    busy = true;
    const timer = setTimeout(() => {
      controller.abort();
      send(failure("timeout"));
    }, 30000);
    try {
      // Let a pending EOF cancel a client that already went away.
      await nextTurn();
      if (controller.signal.aborted || socket.destroyed) return;
      const reply = await handle(request, controller.signal);
      if (!controller.signal.aborted)
        send(typeof reply?.ok === "boolean" ? reply : failure("driver_error"));
    } catch {
      send(failure("driver_error"));
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  });
  // Leave audio working when another instance owns the endpoint.
  server.on("error", () => {});
  bind(server, file);
  return server;
}

module.exports = { listen, local, read, requestLimit, responseLimit, failure };
