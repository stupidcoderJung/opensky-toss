const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { credential } = require("../app/toss-credential");

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "toss-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return {
    home,
    master: path.join(home, ".config/ohana/opensky/voice.wrap"),
    file: path.join(home, ".local/share/ohana/opensky/voice.enc"),
  };
}

test("a new launch restores a private record outside the release", (t) => {
  const { home, file, master } = fixture(t);
  const store = credential(home);
  assert.equal(store.load(), "");
  assert.deepEqual(fs.readdirSync(home), []);
  const value = randomUUID();
  store.save(value);
  for (const name of [master, file]) {
    assert.equal(fs.statSync(name).mode & 0o777, 0o600);
    assert.ok(!fs.readFileSync(name).includes(value));
  }
  assert.equal(credential(home).load(), value);
  const first = fs.readFileSync(file);
  store.save(value);
  assert.ok(!first.equals(fs.readFileSync(file)));
  store.save("replacement");
  assert.equal(credential(home).load(), "replacement");
});

test("reject damaged or foreign data without changing it", (t) => {
  const { home, file, master } = fixture(t);
  const store = credential(home);
  store.save(randomUUID());
  const data = fs.readFileSync(file);
  data[20] ^= 1;
  fs.writeFileSync(file, data);
  assert.throws(() => store.load());
  assert.deepEqual(fs.readFileSync(file), data);
  fs.unlinkSync(master);
  assert.throws(() => store.load());
  assert.ok(!fs.existsSync(master));
  store.save("new");
  assert.equal(store.load(), "new");
  fs.writeFileSync(master, Buffer.alloc(32));
  assert.throws(() => store.load());
});

test("unsafe permissions prevent load and replacement", (t) => {
  const { home, file, master } = fixture(t);
  const store = credential(home);
  store.save(randomUUID());
  const original = fs.readFileSync(file);
  fs.chmodSync(master, 0o644);
  assert.throws(() => store.load());
  assert.throws(() => store.save("changed"));
  assert.deepEqual(fs.readFileSync(file), original);
});

test("changing release directory and Electron profile preserves the connection", (t) => {
  const { home } = fixture(t);
  const { execFileSync } = require("node:child_process");
  for (const version of ["old", "new"]) {
    const cwd = path.join(home, version);
    fs.mkdirSync(cwd);
    for (const name of ["toss-credential.js", "save-file.js"])
      fs.copyFileSync(
        path.join(__dirname, "../app", name),
        path.join(cwd, name),
      );
    const action =
      version === "old"
        ? 'store.save("test fixture")'
        : 'if (store.load() !== "test fixture") process.exit(1)';
    execFileSync(
      process.execPath,
      [
        "-e",
        'const store = require("./toss-credential").credential(process.argv[1]);' +
          action,
        home,
      ],
      { cwd, env: { HOME: cwd, ELECTRON_RUN_AS_NODE: "1" } },
    );
  }
});
