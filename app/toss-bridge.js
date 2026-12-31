// The Mac companion sends 20 ms of mono S16LE at 16 kHz. OHM2 prepends
// an output-boundary marker. This input-only client never plays sound.
const net = require("node:net");

function frames(push) {
  let pending = Buffer.alloc(0);
  let stride = 0;
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    if (!stride) {
      if (pending.length < 8) return;
      const protocol = pending.toString("latin1", 0, 4);
      if (!["OHM1", "OHM2"].includes(protocol) ||
          pending.readUInt32LE(4) !== 0x00100110) throw Error("Invalid microphone format");
      stride = protocol === "OHM2" ? 644 : 640;
      pending = pending.subarray(8);
    }
    while (pending.length >= stride) {
      push(Buffer.from(pending.subarray(stride - 640, stride)));
      pending = pending.subarray(stride);
    }
  };
}

function bridge(connect, disconnected) {
  let current;
  const server = net.createServer((socket) => {
    if (current) return socket.destroy();
    current = socket;
    let session;
    const receive = frames((block) => {
      session ??= connect(socket);
      session.push(block);
    });
    socket.setTimeout(3000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      try { receive(chunk); } catch { socket.destroy(); }
    });
    socket.once("close", () => {
      current = null;
      session?.stop();
      disconnected();
    });
  });
  // Same USB-only address used by the existing bridge and Wi-Fi tunnel.
  server.on("error", () => {
    disconnected();
    server.close();
  });
  server.listen(17740, "172.16.42.1");
  return server;
}

module.exports = { frames, bridge };
