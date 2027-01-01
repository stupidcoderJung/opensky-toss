// Toss only. The shell owns the activation switch and matches the Korean
// prefix. Audio and provider authentication stay in Opensky.
const { wave, Speech } = require("./speech");
const { Wake } = require("./wake");
const { spokenStop } = require("./languages");
const { requests, quickVoice } = require("./toss-request");
const { bridge } = require("./toss-bridge");
const { createInterface } = require("node:readline");

async function recognize(pcm, key, signal, request = fetch) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([Buffer.from(wave(pcm, 16000).split(",")[1], "base64")], {
      type: "audio/wav",
    }),
    "speech.wav",
  );
  form.append("model", "gpt-transcribe");
  form.append("languages[]", "ko");
  form.append("response_format", "json");
  const response = await request(
    "https://api.openai.com/v1/audio/transcriptions",
    {
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: form,
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      redirect: "error",
    },
  );
  if (!response.ok) throw Error("Speech unavailable");
  const { text } = await response.json();
  if (typeof text !== "string") throw Error("Invalid transcript");
  return text.replace(/[\p{Cc}\s]+/gu, " ").trim();
}

// The tablet keeps the Korean wake gate. Feed its audio and any overlap
// into the desktop listener when the shell accepts the call.
class Listener {
  constructor(send, read) {
    this.send = send;
    this.read = read;
    this.wake = new Wake({});
    this.reset();
  }
  reset() {
    this.stop();
    this.controller = new AbortController();
    this.mode = "wake";
    this.active = false;
    this.quiet = 0;
    this.send("ready");
  }
  stop() {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.speech?.reset();
    this.wake.stop();
    this.mode = "stopped";
    if (this.session) {
      this.session.closed = true;
      this.session.memory?.close();
      delete this.session.memory;
    }
    this.session = this.text = null;
    this.parts = [];
    this.pending = [];
  }
  reply(command) {
    if (command === "reset") return this.reset();
    if (this.mode !== "checking") return;
    // Seed Wake.check's handoff. The transcript only indicates whether
    // the user started the request in the first recording.
    this.wake.woken = {
      parts: this.parts,
      more: command === "inline",
      quiet: this.quiet,
    };
    this.parts = [];
    this.session = {};
    this.speech = new Speech(
      () => clearTimeout(this.timer),
      (audio, pending) => this.finish(audio, pending),
      null,
      16000,
    );
    const { signal } = this.controller;
    this.speech.useLocalTranscription(
      async (audio, cancel) => {
        const pcm = Buffer.from(audio.split(",")[1], "base64").subarray(44);
        const text = await this.read(pcm, AbortSignal.any([signal, cancel]));
        return text
          .replace(
            /^[\s\p{P}]*야[\s\p{P}]*하나야(?=$|[\s\p{P}])[\s\p{P}]*/u,
            "",
          )
          .trim();
      },
      null,
      quickVoice,
    );
    this.cooldown = 0;
    this.listen();
    const next = this.pending;
    this.pending = [];
    for (const block of next) this.push(block);
  }
  listen() {
    this.mode = "request";
    this.timer = setTimeout(() => this.reset(), 10000);
    this.timer.unref?.();
  }
  async finish(audio, pending) {
    const { signal } = this.controller;
    this.mode = "transcribing";
    this.send("transcribing");
    try {
      const text = await this.speech.transcript(audio, signal, pending);
      if (signal.aborted) return;
      if (!text || spokenStop(text)) return this.reset();
      this.mode = "submitted";
      this.text = text;
      this.timer = setTimeout(() => this.reset(), 3000);
      this.timer.unref?.();
      this.send("text " + text);
    } catch {
      if (!signal.aborted) this.fail();
    }
  }
  claim(text) {
    if (this.mode !== "submitted" || this.text !== text) return null;
    clearTimeout(this.timer);
    this.mode = "working";
    this.text = null;
    return this.session;
  }
  done(session, status) {
    if (this.mode !== "working" || this.session !== session) return;
    if (!["verified", "answered"].includes(status)) return this.reset();
    this.listen();
    this.send("listening");
  }
  fail() {
    this.stop();
    this.send("error");
  }
  push(block) {
    if (this.mode === "checking") {
      if (this.pending.length >= 800) return this.reset();
      this.pending.push(block);
      return;
    }
    if (this.mode === "request") {
      for (const part of this.wake.follow(block, 16000)) {
        if (this.mode !== "request") break;
        this.speech.push(part);
      }
      return;
    }
    if (this.mode !== "wake") return;
    if (this.cooldown > 0) {
      this.cooldown--;
      return;
    }
    let peak = 0,
      sum = 0;
    for (let i = 0; i < 640; i += 2) {
      const v = block.readInt16LE(i);
      peak = Math.max(peak, Math.abs(v));
      sum += v * v;
    }
    const loud = peak >= 1200 && sum >= 320 * 350 ** 2;
    this.parts.push(block);
    if (!this.active) {
      if (this.parts.length > 10) this.parts.shift();
      if (!loud) return;
      this.active = true;
    }
    this.quiet = loud ? 0 : this.quiet + 1;
    if (this.parts.length < 300 && this.quiet < 20) return;
    this.mode = "checking";
    const { signal } = this.controller;
    this.read(Buffer.concat(this.parts), signal)
      .then((text) => {
        if (signal.aborted) return;
        this.cooldown = Math.max(0, 30 - this.pending.length);
        this.send("probe " + text);
      })
      .catch(() => {
        if (!signal.aborted) this.fail();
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
    const active = (server = bridge(
      (socket) => {
        if (active !== server) {
          socket.destroy();
          return { push() {}, stop() {} };
        }
        client = socket;
        listener = new Listener(
          (event) => {
            send(event);
            if (event === "error") stop();
          },
          (pcm, signal) => recognize(pcm, key(), signal),
        );
        return listener;
      },
      () => {
        if (active !== server) return;
        listener = client = null;
        if (!active.listening) {
          server = null;
          send("error");
        } else send("disconnected");
      },
    ));
  }
  const request = requests({
    run: desktop,
    history: require("./toss-history").history,
    key,
    emit: send,
    voiceSession: (text) => listener?.claim(text),
    voiceDone: (session, status) => listener?.done(session, status),
  });
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (command) => {
    if (/^(submit|cancel|hold|resume) /.test(command)) request(command);
    else if (command === "settings") {
      request("stop");
      stop();
      settings();
    } else if (command === "enable") enable();
    else if (command === "pause") {
      stop();
      idle();
    } else if (["inline", "follow", "reset"].includes(command))
      listener?.reply(command);
  });
  lines.on("close", () => {
    request("stop");
    stop();
    quit();
  });
  idle();
  return idle;
}
module.exports = { start, Listener, recognize };
