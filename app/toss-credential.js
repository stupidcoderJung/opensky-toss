// The Toss voice worker has a disposable Electron HOME. Its owner has a
// stable account home that survives in-place upgrades.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { saveFile } = require("./save-file");

const purpose = Buffer.from("ohana/opensky/openai-voice/v1");

function read(file) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error("Unsafe voice storage");
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function syncDir(dir) {
  const fd = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function credential(home) {
  if (!path.isAbsolute(home)) throw Error("Missing account home");
  const config = path.join(home, ".config/ohana/opensky");
  const data = path.join(home, ".local/share/ohana/opensky");
  const master = path.join(config, "voice.wrap");
  const file = path.join(data, "voice.enc");

  function wrappingKey() {
    try {
      return read(master);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    // Publish a complete key without replacing a concurrent first save.
    const temp = master + "." + crypto.randomUUID();
    saveFile(temp, crypto.randomBytes(32));
    try {
      fs.linkSync(temp, master);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      fs.unlinkSync(temp);
    }
    syncDir(config);
    return read(master);
  }

  return {
    load() {
      let record;
      try {
        record = read(file);
      } catch (error) {
        if (error.code === "ENOENT") return "";
        throw error;
      }
      if (record.length <= 28) throw Error("Incomplete voice record");
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        read(master),
        record.subarray(0, 12),
      );
      decipher.setAAD(purpose);
      decipher.setAuthTag(record.subarray(12, 28));
      return Buffer.concat([
        decipher.update(record.subarray(28)),
        decipher.final(),
      ]).toString();
    },
    save(value) {
      for (const dir of [config, data])
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", wrappingKey(), iv);
      cipher.setAAD(purpose);
      const body = Buffer.concat([cipher.update(value), cipher.final()]);
      saveFile(file, Buffer.concat([iv, cipher.getAuthTag(), body]));
      syncDir(data);
    },
  };
}

module.exports = { credential };
