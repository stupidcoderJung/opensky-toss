// Compose only the syllable being entered, never rewrite earlier text.
const tossLetter = (() => {
  const first = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
  const vowels = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
  const last = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ";
  const pairs = {
    ㅗㅏ: "ㅘ",
    ㅗㅐ: "ㅙ",
    ㅗㅣ: "ㅚ",
    ㅜㅓ: "ㅝ",
    ㅜㅔ: "ㅞ",
    ㅜㅣ: "ㅟ",
    ㅡㅣ: "ㅢ",
    ㄱㅅ: "ㄳ",
    ㄴㅈ: "ㄵ",
    ㄴㅎ: "ㄶ",
    ㄹㄱ: "ㄺ",
    ㄹㅁ: "ㄻ",
    ㄹㅂ: "ㄼ",
    ㄹㅅ: "ㄽ",
    ㄹㅌ: "ㄾ",
    ㄹㅍ: "ㄿ",
    ㄹㅎ: "ㅀ",
    ㅂㅅ: "ㅄ",
  };
  const split = Object.fromEntries(
    Object.entries(pairs).map(([k, v]) => [v, k]),
  );
  const block = (a, b, c = " ") =>
    String.fromCharCode(
      44032 +
        (first.indexOf(a) * 21 + vowels.indexOf(b)) * 28 +
        last.indexOf(c),
    );
  return (prev, key) => {
    const del = key === "⌫";
    const v = vowels.includes(key);
    const n = prev.charCodeAt(0) - 44032;
    if (!(n >= 0 && n < 11172)) {
      if (del) return split[prev]?.[0] || "";
      if (prev && first.includes(prev) && v) return block(prev, key);
      return pairs[prev + key] || prev + key;
    }
    const a = first[Math.floor(n / 588)],
      b = vowels[Math.floor(n / 28) % 21],
      c = last[n % 28];
    if (del) {
      if (c !== " ") return block(a, b, split[c]?.[0]);
      return split[b] ? block(a, split[b][0]) : a;
    }
    if (c === " ") {
      if (pairs[b + key]) return block(a, pairs[b + key]);
      if (last.indexOf(key) > 0) return block(a, b, key);
    } else {
      if (v) return block(a, b, split[c]?.[0]) + block(split[c]?.[1] || c, key);
      if (pairs[c + key]) return block(a, b, pairs[c + key]);
    }
    return prev + key;
  };
})();
if (typeof module !== "undefined") module.exports = tossLetter;

function tossKeyboard(field, board, initial = "한") {
  let language = initial,
    shift = false,
    composing = -1;
  const end = () => {
    composing = -1;
  };
  field.addEventListener("pointerdown", end);
  field.addEventListener("keydown", end);
  field.addEventListener("blur", end);
  board.onpointerdown = (e) => e.preventDefault();
  function type(key) {
    field.focus({ preventScroll: true });
    let start = field.selectionStart;
    const stop = field.selectionEnd;
    const del = key === "⌫";
    const joined =
      language === "한" && start === stop && start > 0 && composing === start;
    let value = del ? "" : key;
    if (joined) value = tossLetter(field.value[--start], key);
    else if (del && start === stop)
      start -= Array.from(field.value.slice(0, start)).pop()?.length || 0;
    field.setRangeText(value, start, stop, "end");
    composing =
      language === "한" && /[ㄱ-ㅎㅏ-ㅣ가-힣]$/.test(value)
        ? field.selectionEnd
        : -1;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.scrollLeft = field.scrollWidth;
    if (shift) {
      shift = false;
      render();
    }
  }
  function render() {
    const rows =
      language === "123"
        ? ["1234567890", "@#%&*-+()", "!?/:;,._"]
        : language === "한"
          ? [
              shift ? "ㅃㅉㄸㄲㅆㅛㅕㅑㅒㅖ" : "ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔ",
              "ㅁㄴㅇㄹㅎㅗㅓㅏㅣ",
              "ㅋㅌㅊㅍㅠㅜㅡ",
            ]
          : ["qwertyuiop", "asdfghjkl", "zxcvbnm"].map((s) =>
              shift ? s.toUpperCase() : s,
            );
    const key = (label, fn, style = "") =>
      h("button" + style, { onclick: fn || (() => type(label)) }, label);
    const row = (...keys) => h(".keyrow", null, ...keys);
    const switchTo = (next) => {
      end();
      shift = false;
      language = next;
      render();
    };
    board.replaceChildren(
      ...rows.map((line, i) =>
        row(
          i === 2 &&
            key(
              "⇧",
              () => {
                shift = !shift;
                render();
              },
              shift ? ".shift.on" : ".shift",
            ),
          [...line].map((c) => key(c)),
          i === 2 && key("⌫", null, ".erase"),
        ),
      ),
      row(
        key(language === "123" ? "ABC" : "123", () =>
          switchTo(language === "123" ? "ABC" : "123"),
        ),
        key(language === "한" ? "ABC" : "한글", () =>
          switchTo(language === "한" ? "ABC" : "한"),
        ),
        key("간격", () => type(" "), ".space"),
        key(".", () => type(".")),
        key(
          "내리기",
          () => {
            end();
            board.hidden = true;
            field.blur();
          },
          ".lower",
        ),
      ),
    );
  }
  render();
}
