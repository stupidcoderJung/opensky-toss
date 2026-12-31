const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { execFile, execFileSync } = require("node:child_process");
const { listen } = require("../app/toss-desktop-ipc");

function address(t) {
  const dir = fs.mkdtempSync("/tmp/ohana-ipc-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "flower.sock.desktop");
}

async function serve(t, handle, file = address(t)) {
  const server = listen(file, handle);
  await once(server, "listening");
  t.after(() => server.close());
  return file;
}

async function send(file, line) {
  const socket = net.createConnection({ path: file });
  socket.write(line);
  const parts = [];
  for await (const chunk of socket) parts.push(chunk);
  return JSON.parse(Buffer.concat(parts));
}

function run(file, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [require.resolve("../scripts/toss-desktop")],
      {
        env: {
          ELECTRON_RUN_AS_NODE: "1",
          OHANA_SOCK: file.replace(/\.desktop$/, ""),
        },
        timeout: 5000,
      },
      (error, stdout, stderr) => {
        if (stderr || !stdout) return reject(error || Error("No reply"));
        resolve([error?.code ?? 0, JSON.parse(stdout)]);
      },
    );
    child.stdin.end(input);
  });
}

test("CLI sends one UTF-8 object and uses the driver's exit status", async (t) => {
  const received = [];
  const file = await serve(t, async (request) => {
    received.push(request);
    return { ok: !!request.text };
  });
  assert.deepEqual(await run(file, '{"text":"오하나"}\n'), [0, { ok: true }]);
  assert.deepEqual(await run(file, "{}"), [1, { ok: false }]);
  assert.deepEqual(received, [{ text: "오하나" }, {}]);
  assert.equal((await run("1234", "{}"))[0], 1);
  assert.equal((await run(file, "{}\n{}\n"))[0], 1);
  assert.equal(received.length, 2);
});

test("malformed or incomplete messages cannot start an action", async (t) => {
  let count = 0;
  const file = await serve(t, async () => {
    count++;
    throw Error("private text");
  });
  for (const line of [
    "null\n",
    "[]\n",
    "{\n",
    "{}\n{}\n",
    Buffer.from([123, 34, 255, 34, 58, 48, 125, 10]),
    "a".repeat(65537),
  ]) {
    assert.deepEqual(await send(file, line), {
      ok: false,
      reason: "invalid_request",
    });
  }
  const socket = net.createConnection({ path: file });
  socket.on("error", () => {});
  socket.end("{}");
  socket.resume();
  await once(socket, "close");
  assert.equal(count, 0);
  assert.deepEqual(await send(file, "{}\n"), {
    ok: false,
    reason: "driver_error",
  });
  assert.equal(count, 1);
});

test("a disconnect cancels work but keeps the lock until it settles", async (t) => {
  const started = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const release = Promise.withResolvers();
  const file = await serve(t, async (_, signal) => {
    signal.addEventListener("abort", () => stopped.resolve(), { once: true });
    started.resolve();
    await release.promise;
    return { ok: true };
  });
  const socket = net.createConnection({ path: file });
  socket.write("{}\n");
  await started.promise;
  assert.equal((await send(file, "{}\n")).reason, "busy");
  socket.destroy();
  await stopped.promise;
  assert.equal((await send(file, "{}\n")).reason, "busy");
  release.resolve();
  assert.deepEqual(await send(file, "{}\n"), { ok: true });
});

test("an occupied socket and a regular file are never replaced", async (t) => {
  const file = await serve(t, async () => ({ ok: true }));
  fs.writeFileSync(file + "x", "keep");
  for (const name of [file, file + "x"]) {
    const other = listen(name, () => {});
    const [error] = await once(other, "error");
    assert.equal(error.code, "EADDRINUSE");
  }
  assert.deepEqual(await send(file, "{}\n"), { ok: true });
  assert.equal(fs.readFileSync(file + "x", "utf8"), "keep");
});

test("a stale socket left by a terminated worker can be reused", async (t) => {
  const file = address(t);
  execFileSync(
    process.execPath,
    [
      "-e",
      'require("net").createServer().listen(process.argv[1], () => process.exit())',
      file,
    ],
    { env: { ELECTRON_RUN_AS_NODE: "1" } },
  );
  assert.ok(fs.lstatSync(file).isSocket());
  await serve(t, async () => ({ ok: true }), file);
  assert.deepEqual(await send(file, "{}\n"), { ok: true });
});

test("a handler timeout aborts work and sends a single failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = Promise.withResolvers();
  const file = await serve(t, (_, signal) => {
    started.resolve(signal);
    return new Promise((resolve) => {
      signal.onabort = () => resolve({ ok: true });
    });
  });
  const reply = send(file, "{}\n");
  const signal = await started.promise;
  t.mock.timers.tick(30000);
  assert.ok(signal.aborted);
  assert.deepEqual(await reply, { ok: false, reason: "timeout" });
});

test("the server never accepts a network address", () => {
  for (const address of [1234, "1234", "localhost:1234", "", "/tmp/a\0b"])
    assert.throws(() => listen(address, () => {}), /local socket path/);
});
