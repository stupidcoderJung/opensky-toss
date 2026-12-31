// Toss only. The shell owns the activation switch and matches the Korean
// prefix. Audio and provider authentication stay in Opensky.
const { wave } = require("./speech");
const { bridge } = require("./toss-bridge");
const { createInterface } = require("node:readline");

async function recognize(pcm, key, signal, request = fetch) {
  const form = new FormData();
  form.append("file", new Blob([Buffer.from(wave(pcm,16000).split(",")[1],"base64")],
    { type: "audio/wav" }), "speech.wav");
  form.append("model", "gpt-transcribe");
  form.append("languages[]", "ko");
  form.append("response_format", "json");
  const response = await request("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST", headers: { Authorization: "Bearer " + key },
    body: form, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    redirect: "error",
  });
  if (!response.ok) throw Error("Speech unavailable");
  const { text } = await response.json();
  if (typeof text !== "string") throw Error("Invalid transcript");
  return text.replace(/[\p{Cc}\s]+/gu," ").trim();
}

// O-Hana's 16 kHz wake gate in 20 ms units. Retain at most one follow-up
// during the round trip, and discard it unless the shell accepts the call.
class Listener {
  constructor(send, read) {
    this.send = send;
    this.read = read;
    this.controller = new AbortController();
    this.reset();
  }
  reset() {
    this.mode = "wake";
    this.parts = [];
    this.pending = [];
    this.active = false;
    this.quiet = this.elapsed = 0;
    this.send("ready");
  }
  stop() {
    this.controller.abort();
    this.mode = "stopped";
    this.pending = this.parts = [];
  }
  reply(command) {
    if (this.mode !== "checking") return;
    if (command !== "follow") return this.reset();
    const next = this.pending;
    this.pending = [];
    this.cooldown = 0;
    this.mode = "request";
    this.elapsed = 0;
    for (const block of next) this.push(block);
  }
  push(block) {
    if (this.mode === "checking") {
      if (this.pending.length < 300) this.pending.push(block);
      return;
    }
    if (this.mode !== "wake" && this.mode !== "request") return;
    if (this.cooldown > 0) { this.cooldown--; return; }
    const wake = this.mode === "wake";
    let peak = 0, sum = 0;
    for (let i=0; i<640; i+=2) {
      const v = block.readInt16LE(i);
      peak = Math.max(peak, Math.abs(v));
      sum += v*v;
    }
    const loud = peak >= 1200 && sum >= 320*350**2;
    this.parts.push(block);
    if (!this.active) {
      if (this.parts.length > 10) this.parts.shift();
      if (!loud) {
        if (!wake && ++this.elapsed >= 400) this.reset();
        return;
      }
      this.active = true;
      this.elapsed = 0;
    }
    this.quiet = loud ? 0 : this.quiet+1;
    this.elapsed++;
    if (this.parts.length < (wake ? 300 : 750) && this.quiet < (wake ? 20 : 35)) return;
    const pcm = Buffer.concat(this.parts);
    this.parts = [];
    this.active = false;
    this.quiet = 0;
    this.mode = wake ? "checking" : "transcribing";
    if (!wake) this.send("transcribing");
    this.read(pcm, this.controller.signal).then((text) => {
      if (this.controller.signal.aborted) return;
      if (wake) {
        this.cooldown = Math.max(0, 30-this.pending.length);
        this.send("probe " + text);
      } else {
        if (text) this.send("text " + text);
        this.reset();
      }
    }).catch(() => {
      if (this.controller.signal.aborted) return;
      this.stop();
      this.send("error");
    });
  }
}

function start({ configured, key, settings, quit, desktop }) {
  let server, listener, client;
  const send = (s) => process.stdout.write("ohana:" + s + "\n");
  const idle = () => send(configured() ? "paused" : "unconfigured");
  function stop() {
    listener?.stop();
    listener = null;
    server?.close();
    server = null;
    client?.destroy();
    client = null;
  }
  function enable() {
    if (!configured() || server) return;
    send("disconnected");
    const active = server = bridge((socket) => {
      if (active !== server) {
        socket.destroy();
        return { push() {}, stop() {} };
      }
      client = socket;
      listener = new Listener((event) => {
        send(event);
        if (event === "error") stop();
      }, (pcm, signal) => recognize(pcm, key(), signal));
      return listener;
    }, () => {
      if (active !== server) return;
      listener = client = null;
      if (!active.listening) {
        server = null;
        send("error");
      } else send("disconnected");
    });
  }
  const request = require("./toss-request").requests({ run: desktop, key, emit: send });
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (command) => {
    if (command.startsWith("submit ") || command.startsWith("cancel ")) request(command);
    else if (command === "settings") { request("stop"); stop(); settings(); }
    else if (command === "enable") enable();
    else if (command === "pause") { stop(); idle(); }
    else if (["follow","reset"].includes(command)) listener?.reply(command);
  });
  lines.on("close", () => { request("stop"); stop(); quit(); });
  idle();
  return idle;
}
module.exports = { start, Listener, recognize };
