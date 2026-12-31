// Local-only portrait interface. No new privileged IPC or persistent transcript.
(() => {
  if (new URLSearchParams(location.search).get("tablet") !== "1") return;
  document.documentElement.classList.add("tablet");
  const home = h(
    "button.homeKey",
    {
      "aria-label": "홈으로 돌아가기",
      title: "홈 (F10)",
      onclick: () => sky.home(),
    },
    icon('<path d="m3 10 9-7 9 7v10H15v-7H9v7H3z"/>'),
    "홈",
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        e.key !== "F10" ||
        e.repeat ||
        e.isComposing ||
        !e.isTrusted ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.shiftKey
      )
        return;
      e.preventDefault();
      sky.home();
    },
    true,
  );
  const logo = () => h("img", { src: "../assets/icon.svg", alt: "" });
  if (document.getElementById("win")) {
    const progress = h("span");
    const top = h("header.tabletTop", null, home, logo(), "Opensky", progress);
    document.getElementById("win").prepend(top);
    window.tabletStep = (name, index, total) => {
      $("win").dataset.screen = name;
      progress.textContent = index + " / " + total;
      top.style.setProperty("--progress", (100 * index) / total + "%");
      $("view").scrollTop = 0;
    };

    return;
  }
  const status = h("button.connection", { onclick: () => local("연결 상태") });
  const head = h(
    "header.tabletTop",
    null,
    home,
    logo(),
    "Opensky",
    status,
    $("gear"),
  );
  const backdrop = h("canvas.ridges", { "aria-hidden": "true" });
  const mountains = new Sky(backdrop);
  mountains.height = 0.19;
  mountains.draw(1200);
  const info = h("p");
  const hero = h(
    ".intro",
    null,
    backdrop,
    h("h1", null, "무엇이 궁금하세요?"),
    info,
  );
  const log = h("section.thread", { role: "log", "aria-label": "대화" });
  const board = h("section.touchkeys", {
    hidden: true,
    "aria-label": "화면 키보드",
  });
  const connectAI = h(
    "button",
    { onclick: () => openSettings("switch") },
    draw("go"),
    "AI 연결",
  );
  const actions = h(
    ".suggestions",
    null,
    connectAI,
    ...[
      ["기기 정보", "here"],
      ["도움말", "chat"],
    ].map(([label, symbol]) =>
      h("button", { onclick: () => local(label) }, draw(symbol), label),
    ),
  );
  const foot = h(".composer", null, actions, $("command"), board);
  const content = h(".conversation", null, hero, log);
  panel.prepend(head, content);
  panel.append(foot);
  tossKeyboard(input, board);
  const bottom = () => {
    content.scrollTop = content.scrollHeight;
  };
  new ResizeObserver(bottom).observe(content);
  function add(text, who) {
    if (!text) return;
    hero.hidden = true;
    log.append(
      h(
        ".turn." + who,
        null,
        h(
          "small",
          null,
          who === "mine" ? "나" : who === "local" ? "기기 안내" : "Opensky",
        ),
        h("div", null, text),
      ),
    );
    while (log.childElementCount > 60) log.firstChild.remove();
    bottom();
  }
  function state() {
    return (
      (prefs?.configured ? "AI 설정 있음 · 연결 미확인" : "AI 미연결") +
      "\n화면 제어 · Weston에서 지원되지 않음\n음성 · " +
      (prefs?.voice ? "설정됨 · 작동 미확인" : "꺼짐")
    );
  }
  function local(text) {
    if (
      !prefs ||
      mode !== "idle" ||
      busy ||
      voice ||
      lesson ||
      !$("settings").hidden ||
      !$("sheet").hidden
    )
      return false;
    let answer;
    if (text === "연결 상태") answer = state();
    else if (text === "기기 정보")
      answer =
        "오하나 본체 · Ubuntu ARM64\n화면 " +
        screen.width +
        " × " +
        screen.height +
        " · 배율 " +
        devicePixelRatio +
        "\nWeston · 터치와 키보드 입력";
    else if (text === "도움말")
      answer =
        "아래 입력창을 누르면 한글과 영문을 입력할 수 있어요. 위쪽 설정에서 AI를 선택할 수 있어요. 이 대화는 앱을 종료하면 사라져요.";
    else if (!prefs.configured)
      answer =
        "아직 AI가 연결되지 않아 답할 수 없어요. 입력한 내용은 전송하지 않았어요. 기기 정보와 연결 상태는 여기서 확인할 수 있어요.";
    if (!answer) return false;
    add(text, "mine");
    add(answer, "local");
    return true;
  }
  input.addEventListener("click", () => {
    if (!$("sheet").hidden && $("sheet").dataset.kind === "reply") closeSheet();
    if ($("sheet").hidden && mode === "idle") {
      board.hidden = false;
      bottom();
    }
  });
  content.addEventListener("click", () => {
    board.hidden = true;
  });
  $("command").addEventListener(
    "submit",
    (e) => {
      const text = input.value.trim();
      if (
        !text ||
        !prefs ||
        lesson ||
        busy ||
        voice ||
        mode !== "idle" ||
        !$("settings").hidden
      )
        return;
      if (!$("sheet").hidden && $("sheet").dataset.kind === "reply")
        closeSheet();
      board.hidden = true;
      if (local(text)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        input.value = "";
        refresh();
      } else if (prefs.configured) add(text, "mine");
    },
    true,
  );
  const update = () => {
    const settings = !$("settings").hidden;
    const idle = mode === "idle" && !busy && !voice && !lesson;
    if (!idle || settings || !$("sheet").hidden) board.hidden = true;
    status.hidden = settings || !idle || !$("sheet").hidden;
    actions.hidden = status.hidden;
    connectAI.hidden = !!prefs?.configured;
    const label = !prefs
      ? "확인 중"
      : prefs.configured
        ? "AI 설정됨"
        : "AI 미연결";
    if (status.textContent !== label) status.textContent = label;
    const line = prefs?.configured
      ? "AI 설정이 있어요. 연결 상태를 확인해 보세요."
      : "AI 연결 전에도 기기 정보를 확인할 수 있어요.";
    if (info.textContent !== line) info.textContent = line;
    if (idle && !settings && $("sheet").hidden && !hint)
      input.placeholder = "메시지 입력";
  };
  const observer = new MutationObserver(update);
  for (const el of [$("settings"), $("sheet"), $("words"), $("gear")])
    observer.observe(el, {
      attributes: true,
      attributeFilter: ["hidden"],
      childList: true,
    });
  window.tabletArchive = () => {
    const node = $("sheet").querySelector(".reply");
    if (node) add(node.innerText, "answer");
  };
  update();
})();
