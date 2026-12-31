// Pipe a single JSON request to the running flower worker. No request data
// in arguments or environment, and no repeat if the reply is lost.
const net = require("node:net");
const {
  local,
  read,
  requestLimit,
  responseLimit,
  failure,
} = require("../app/toss-desktop-ipc");

async function main() {
  const file = process.env.OHANA_SOCK + ".desktop";
  let socket;
  try {
    if (!local(file)) return failure("unavailable");
    const request = await read(process.stdin, requestLimit, 5000, true);
    socket = net.createConnection({ path: file });
    socket.on("error", () => socket.destroy());
    socket.write(JSON.stringify(request) + "\n");
    const reply = await read(socket, responseLimit, 35000);
    if (typeof reply.ok === "boolean") return reply;
    return failure("unavailable");
  } catch (reason) {
    return failure(
      ["timeout", "invalid_request"].includes(reason) ? reason : "unavailable",
    );
  } finally {
    process.stdin.destroy();
    socket?.destroy();
  }
}

main().then((reply) => {
  process.exitCode = reply.ok ? 0 : 1;
  process.stdout.write(JSON.stringify(reply) + "\n");
});
