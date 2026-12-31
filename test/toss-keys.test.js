const test = require("node:test");
const assert = require("node:assert/strict");
const letter = require("../app/toss-keys");
test("Toss two-set keyboard joins and splits syllables", () => {
  for (const [keys, expected] of Object.entries({
    ㅇㅏㄴㄴㅕㅇ: "안녕",
    ㅌㅗㅅㅡ: "토스",
    ㄱㅏㅂㅅㅇㅣ: "값이",
    ㄷㅏㄹㄱㅣ: "달기",
    ㄱㅗㅏㄴ: "관",
    ㅆㅓ: "써",
    ㄱㅏㄴㅏ: "가나",
    "ㄱㅏㅂㅅ⌫": "갑",
    "ㄱㅗㅏ⌫": "고",
    "ㅌㅗ⌫": "ㅌ",
  })) {
    let out = "";
    for (const k of keys) out = out.slice(0, -1) + letter(out.slice(-1), k);
    assert.equal(out, expected);
  }
});
