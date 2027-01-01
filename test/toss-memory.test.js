const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, writeFile, rm } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { openMemory, withMemory } = require("../app/toss-memory");

test(
  "memory helper has a private pipe, uses one invocation and closes on EOF",
  { skip: process.platform === "win32", timeout: 10000 },
  async (t) => {
    const runtime = await mkdtemp(path.join(os.tmpdir(), "remember-"));
    t.after(() => rm(runtime, { recursive: true, force: true }));
    const cli = path.join(runtime, "cli");
    await writeFile(
      cli,
      `#!${process.execPath}
const assert=require("node:assert/strict");
assert.deepEqual(process.argv.slice(2),["remember","serve"]);
assert.equal(process.env.PRIVATE_VALUE,undefined);
let stored;
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
  const p=JSON.parse(line);
  if(p.op==="observe")stored=p.image_url;
  if(p.op==="end_turn")stored=undefined;
  console.log(JSON.stringify(p.op==="call"?{ok:true,image_url:stored}:{ok:true}));
});
`,
      { mode: 0o700 },
    );
    const memory = openMemory({
      OHANA_DESKTOP_CLI: cli,
      XDG_RUNTIME_DIR: runtime,
      PRIVATE_VALUE: "omitted",
    });
    t.after(() => memory.close());
    const skills = withMemory(undefined, memory);
    const image_url = "data:image/png;base64," + "A".repeat(256 * 1024);
    await memory.send({ op: "observe", app: "ink", image_url });
    const fn = {
      name: "ohana_remember",
      arguments: '{"action":"recall","id":"current"}',
    };
    const { output } = await skills.call("r", fn);
    assert.equal(output[1].image_url, image_url);
    await memory.send({ op: "end_turn" });
    assert.equal((await skills.call("r2", fn)).output, '{"ok":true}');
    memory.close();
    await assert.rejects(memory.send({ op: "end_turn" }));
  },
);

test("malformed memory calls do not reach the helper or device tools", async () => {
  const skills = withMemory(undefined, {
    send: () => assert.fail("unexpected send"),
  });
  const { output } = await skills.call("x", {
    name: "ohana_remember",
    arguments: "{",
  });
  assert.equal(JSON.parse(output).ok, false);
});
