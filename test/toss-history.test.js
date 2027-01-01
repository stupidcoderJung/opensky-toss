const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const { history } = require("../app/toss-history");

test("only explicit development TRACE keeps screens", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "flower-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, ".config/ohana");
  await fs.mkdir(dir, { recursive: true });
  for (const config of [
    "TRACE",
    "off",
    "development INFO",
    "development DEBUG",
    "development TRACE",
  ]) {
    await fs.writeFile(path.join(dir, "flower.log"), config);
    let out = "";
    let started = false;
    const trace = history(root, () => {
      started = true;
      const stdin = new PassThrough();
      stdin.on("data", (data) => (out += data));
      return { stdin, on() {} };
    });
    trace.write("request", { text: "test", password: "secret" });
    trace.write("device", {
      arguments: JSON.stringify({ password: "secret" }),
      output: [{ image_url: "data:image/png;base64,BBBB" }],
    });
    trace.write("screen", "data:image/png;base64,AAAA");
    trace.end("answered");
    for (let i = 0; i < 50 && !out; i++)
      await new Promise((r) => setTimeout(r, 3));
    assert.equal(started, config.startsWith("development "));
    assert.equal(
      out.includes("request"),
      /DEBUG|development TRACE/.test(config),
    );
    assert.equal(out.includes("AAAA"), config === "development TRACE");
    assert.ok(!out.includes("secret"));
    assert.ok(!out.includes("BBBB"));
    assert.equal(out.includes("answered"), started);
  }
});
