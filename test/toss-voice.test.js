const test = require("node:test");
const assert = require("node:assert/strict");
const { frames } = require("../app/toss-bridge");
const { Listener, recognize } = require("../app/toss-voice");
const tick = () => new Promise(setImmediate);
function feed(mic, loud, quiet) {
  for (let i = 0; i < loud + quiet; i++)
    mic.push(Buffer.alloc(640, i < loud ? 12 : 0));
}
test("fragmented OHM1 and OHM2, including packet markers", () => {
  for (const sync of [false, true]) {
    const packet = Buffer.concat([
      Buffer.from(sync ? "OHM2" : "OHM1"),
      Buffer.from([16, 1, 16, 0]),
      Buffer.alloc(sync ? 4 : 0, 7),
      Buffer.alloc(640, 3),
    ]);
    const parts = [];
    const receive = frames((b) => parts.push(b));
    for (const b of packet) receive(Buffer.from([b]));
    assert.deepEqual(parts, [Buffer.alloc(640, 3)]);
  }
  assert.throws(() => frames(() => {})(Buffer.alloc(8)));
});
test("quiet stays local, one wake followed by one request, no late result", async () => {
  const output = [],
    sizes = [];
  const mic = new Listener(
    (s) => output.push(s),
    async (pcm) => {
      sizes.push(pcm.length);
      return sizes.length === 1 ? "야 하나야" : "유튜브 틀어";
    },
  );
  feed(mic, 0, 450);
  assert.deepEqual(sizes, []);
  feed(mic, 30, 20);
  feed(mic, 32, 60);
  await tick();
  assert.deepEqual(output, ["ready", "probe 야 하나야"]);
  mic.reply("follow");
  await tick();
  assert.deepEqual(output.slice(2), ["transcribing", "text 유튜브 틀어"]);
  mic.reply("reset");
  feed(mic, 340, 0);
  mic.stop();
  await tick();
  assert.equal(sizes.at(-1), 300 * 640);
  assert.equal(output.at(-1), "ready");
});
test("no follow-up on miss, request expires, network failure stops", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let good = true;
  const out = [];
  const mic = new Listener(
    (s) => out.push(s),
    async () => {
      if (!good) throw Error();
      return "Hey Opensky";
    },
  );
  feed(mic, 40, 20);
  await tick();
  mic.reply("reset");
  assert.equal(out.at(-1), "ready");
  feed(mic, 80, 20);
  await tick();
  mic.reply("follow");
  t.mock.timers.tick(10000);
  assert.equal(out.at(-1), "ready");
  good = false;
  feed(mic, 32, 20);
  await tick();
  assert.equal(out.at(-1), "error");
});
test("OpenAI receives only a WAV and Korean transcription options (mock)", async () => {
  const result = await recognize(
    Buffer.alloc(640),
    "fixture",
    new AbortController().signal,
    async (url, options) => {
      assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
      assert.equal(options.redirect, "error");
      assert.equal(options.body.get("model"), "gpt-transcribe");
      assert.equal(options.body.get("languages[]"), "ko");
      assert.equal(options.body.get("file").size, 684);
      return { ok: true, json: async () => ({ text: "야\n하나야" }) };
    },
  );
  assert.equal(result, "야 하나야");
});
test("the first syllable after a quick positive wake check is retained", async () => {
  const sizes = [];
  const mic = new Listener(
    () => {},
    async (pcm) => {
      sizes.push(pcm.length);
      return "야 하나야";
    },
  );
  feed(mic, 28, 20);
  await tick();
  mic.reply("follow");
  feed(mic, 17, 60);
  await tick();
  assert.ok(sizes[1] >= 17 * 640);
});
test("inline speech keeps the audio through a 900ms gap and accepts a follow-up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [],
    sizes = [],
    signals = [];
  const mic = new Listener(
    (e) => events.push(e),
    async (pcm, signal) => {
      signals.push(signal);
      sizes.push(pcm.length);
      return sizes.length === 1
        ? "야 하나야 내일"
        : pcm.length >= 131 * 640
          ? "야 하나야, 내일 서울 날씨 알려줘."
          : sizes.length === 2
            ? "야 하나야 내일"
            : "그럼 부산은?";
    },
  );
  feed(mic, 50, 20);
  feed(mic, 0, 25);
  feed(mic, 36, 59);
  await tick();
  mic.reply("inline");
  await tick();
  assert.deepEqual(events, ["ready", "probe 야 하나야 내일"]);
  feed(mic, 0, 1);
  await tick();
  assert.equal(events.at(-1), "text 내일 서울 날씨 알려줘.");
  assert.ok(sizes.at(-1) >= 131 * 640);
  assert.equal(signals[1].aborted, true);
  assert.equal(mic.claim("unrelated"), null);
  const session = mic.claim("내일 서울 날씨 알려줘.");
  assert.ok(session);
  assert.equal(mic.claim("내일 서울 날씨 알려줘."), null);
  t.mock.timers.tick(12000);
  mic.done(session, "answered");
  assert.equal(events.at(-1), "listening");
  feed(mic, 30, 60);
  await tick();
  assert.equal(mic.claim("그럼 부산은?"), session);
  mic.done(session, "verified");
  t.mock.timers.tick(9999);
  assert.equal(events.at(-1), "listening");
  t.mock.timers.tick(1);
  assert.equal(events.at(-1), "ready");
  mic.done(session, "answered");
  assert.equal(events.at(-1), "ready");
});
test("exact local navigation can finish at 260ms, stop and late speech never submit", async () => {
  const events = [];
  const words = ["야 하나야", "아래로 스크롤해 줘", "듣기 중지"];
  const mic = new Listener(
    (e) => events.push(e),
    async () => words.shift(),
  );
  feed(mic, 50, 20);
  await tick();
  mic.reply("follow");
  feed(mic, 0, 30);
  feed(mic, 35, 12);
  await tick();
  assert.equal(events.length, 2);
  feed(mic, 0, 1);
  await tick();
  assert.equal(events.at(-1), "text 아래로 스크롤해 줘");
  const session = mic.claim("아래로 스크롤해 줘");
  mic.done(session, "verified");
  feed(mic, 30, 60);
  await tick();
  assert.equal(events.at(-1), "ready");
  assert.equal(events.filter((e) => e.startsWith("text ")).length, 1);
});
test("closing or replacing a session cannot submit a late transcript", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const events = [];
  const later = Promise.withResolvers();
  let probe = true;
  const mic = new Listener(
    (e) => events.push(e),
    async () => {
      if (probe) {
        probe = false;
        return "야 하나야";
      }
      return later.promise;
    },
  );
  feed(mic, 35, 20);
  await tick();
  mic.reply("follow");
  feed(mic, 0, 30);
  feed(mic, 35, 60);
  assert.equal(events.at(-1), "transcribing");
  mic.stop();
  later.resolve("계산기 열어 줘");
  await tick();
  assert.equal(events.at(-1), "transcribing");
  assert.equal(mic.claim("계산기 열어 줘"), null);
});
test("empty results do not reopen a dismissed voice target", async () => {
  const events = [];
  const mic = new Listener(
    (e) => events.push(e),
    async () => (events.length === 1 ? "야 하나야" : ""),
  );
  feed(mic, 35, 20);
  await tick();
  mic.reply("follow");
  feed(mic, 0, 30);
  feed(mic, 35, 60);
  await tick();
  assert.deepEqual(events, [
    "ready",
    "probe 야 하나야",
    "transcribing",
    "ready",
  ]);
});

test("returning to wake mode drops the voice conversation helper", () => {
  let closed = 0;
  const mic = new Listener(
    () => {},
    async () => "",
  );
  mic.session = {
    memory: {
      close() {
        closed++;
      },
    },
  };
  mic.reset();
  mic.stop();
  assert.equal(closed, 1);
});
