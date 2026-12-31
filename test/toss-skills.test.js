const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { openSkills } = require("../app/toss-skills");

async function fixture(t, body) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "toss-skill-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const hax = path.join(dir, "worker");
  const session = randomUUID() + ":3";
  const env = {
    OHANA_DESKTOP_HAX: hax,
    OHANA_DESKTOP_CLI: path.join(dir, "cli"),
    OHANA_DESKTOP_FLOW: session,
    OHANA_SOCK: path.join(dir, "test.sock"),
    XDG_RUNTIME_DIR: dir,
    PRIVATE_TEST_VALUE: "not-for-the-worker",
  };
  await fs.writeFile(
    hax,
    `#!${process.execPath}
const fs = require("node:fs");
const assert = require("node:assert/strict");
assert.deepEqual(process.argv.slice(2), ["--device-tools"]);
assert.equal(process.env.OHANA_FLOW, "${session}");
assert.equal(process.env.PRIVATE_TEST_VALUE, undefined);
assert.equal(process.env.HOME, undefined);
const schema = name => ({type:"function", name, parameters:{type:"object"}});
console.log(JSON.stringify({tools:[schema("ohana_load")]}));
process.stdin.once("data", chunk => {
  const call = JSON.parse(chunk);
  assert.equal(call.revision, "latest");
  assert.equal(call.name, "ohana_load");
  ${body}
});`,
    { mode: 0o700 },
  );
  const controller = new AbortController();
  t.after(() => controller.abort());
  const client = await openSkills(session, controller.signal, env);
  return { client, controller, dir };
}

const call = { name: "ohana_load", arguments: '{"skills":["example"]}' };
const options = { skip: process.platform === "win32", timeout: 10000 };
test("the private Hax child receives the bound flow and adds schemas", options, async (t) => {
  const { client } = await fixture(
    t,
    `console.log(JSON.stringify({
       id: call.id, tools:[schema("ohana_example_state")], result:{ok:true}
     }));`,
  );
  assert.deepEqual(client.tools.map((t) => t.name), ["ohana_load"]);
  await assert.rejects(client.call("bad", { name: "bash" }, "latest"));
  const r = await client.call("first", call, "latest");
  assert.equal(JSON.parse(r.output).ok, true);
  assert.ok(client.has("ohana_example_state"));
  client.close();
  await assert.rejects(client.call("late", call, "latest"));
});

test("cancellation drains a child finishing an image response", options, async (t) => {
  const { client, controller, dir } = await fixture(
    t,
    `// Keep the in-flight operation alive even if stdin reaches EOF first.
     setTimeout(() => process.exit(1), 5000);
     process.on("SIGTERM", () => {
       process.stdout.write("x".repeat(1024 * 1024), () => {
         fs.writeFileSync(process.env.XDG_RUNTIME_DIR + "/done","yes");
         process.exit(0);
       });
     });
     fs.writeFileSync(process.env.XDG_RUNTIME_DIR + "/ready","yes");`,
  );
  const pending = assert.rejects(client.call("first", call, "latest"));
  async function waitFor(file) {
    for (let i = 0; i < 200; ++i) {
      if ((await fs.readdir(dir)).includes(file)) return;
      await delay(10);
    }
    assert.fail(file);
  }
  await waitFor("ready");
  controller.abort();
  await pending;
  await waitFor("done");
});
