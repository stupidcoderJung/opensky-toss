// The model supplies a destination or chooses a point on a fresh display.
// Only fixed O-Hana verbs cross the CLI boundary. Never evaluate page code.
const { setTimeout: delay } = require("node:timers/promises");
const { isIP } = require("node:net");

function publicURL(value) {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !/^https:\/\//i.test(value) ||
    /[\x00-\x20\\]/.test(value)
  )
    return;
  try {
    const u = new URL(value);
    if (
      u.protocol !== "https:" ||
      u.username ||
      u.password ||
      u.port ||
      !u.hostname.includes(".") ||
      isIP(u.hostname) ||
      u.hostname.includes(":") ||
      /\.(?:local|internal|localhost|test|lan)\.?$/.test(u.hostname)
    )
      return;
    return u.href;
  } catch {}
}
const active = (page) =>
  page.app === "internet" &&
  page.focused &&
  page.visible &&
  page.sandbox &&
  !page.load_failed &&
  !page.loading &&
  page.document > 0 &&
  page.http_status >= 200 &&
  page.http_status < 400 &&
  publicURL(page.url);
const same = (page, screen) =>
  page.tab === screen.tab &&
  page.document === screen.document &&
  page.revision === screen.revision;
const inFlow = (s, flow) =>
  s.flow === flow && !s.standby && s.app === "internet";

// Read-only polling for load, redirect and first paint. Never replay a write.
async function ready(call, flow, signal, target) {
  for (let n = 0; n < 48; n++) {
    if (n) await delay(240, undefined, { signal });
    signal?.throwIfAborted();
    const page = await call("web.state");
    if (
      !page.visible ||
      (target && (page.session !== target.session || page.tab !== target.tab))
    )
      break;
    const state = await call("state");
    if (!inFlow(state, flow)) break;
    if (active(page)) return page;
    if (page.load_failed) break;
  }
  throw Error("Browser not ready");
}

async function captureWeb(call, flow, signal) {
  const page = await ready(call, flow, signal);
  let revision, player;
  try {
    const before = await call("web.read", [], { revision: page.revision });
    if (before.data.external_auth) throw Error("Private page");
    revision = before.revision;
    player = before.data.player;
  } catch (error) {
    // A canvas may have no DOM text. The native capture performs its own
    // sensitive-field check. Never fall back on a privacy or focus error.
    if (error.code !== "dom_empty_use_web_capture") throw error;
    const next = await call("web.state");
    if (
      !active(next) ||
      next.session !== page.session ||
      next.tab !== page.tab ||
      next.document !== page.document ||
      next.url !== page.url ||
      !inFlow(await call("state"), flow)
    )
      throw Error("Changed screen");
    revision = next.revision;
  }
  if (!revision) throw Error("Missing revision");
  const image = await call("screen.capture", [], { revision });
  const current = await call("web.state");
  if (
    !active(current) ||
    current.session !== page.session ||
    !same(current, image) ||
    image.app !== "internet" ||
    image.document !== page.document ||
    image.tab !== page.tab ||
    !image.focused ||
    image.scope !== "display" ||
    image.width !== 800 ||
    image.height !== 1280 ||
    image.viewport_uniform ||
    !inFlow(await call("state"), flow)
  )
    throw Error("Changed screen");
  const playback = player
    ? {
        playing: player.playing === true,
        seconds: player.position,
        duration: player.duration,
      }
    : undefined;
  const { path, capture_ms, ...screen } = image;
  return {
    s: { ...screen, keyboard: { surface: current.keyboard?.surface } },
    image,
    flow,
    playback,
  };
}

async function openWeb(call, app, guard, signal, web) {
  let target;
  if (app === "internet") {
    if (web) throw Error("Browser already open");
    await call("app.open", ["internet"], guard);
  } else {
    const url = publicURL(app);
    if (!url) throw Error("Unsupported destination");
    target = web
      ? await call("web.tab", ["new", url], guard)
      : await call("web.open", [url, "new"], guard);
    if (!target.session || !(target.tab > 0)) throw Error("No tab");
  }
  const page = await ready(call, guard.flow, signal, target);
  return {
    ok: true,
    id: guard.id,
    status: "verified",
    screen: { app: page.app },
  };
}

async function webInput(call, step, screen, guard, signal) {
  const { action } = step;
  if (action === "tap") {
    const x = Math.min(799, Math.floor(step.x * 0.8)),
      y = Math.min(1279, Math.floor(step.y * 1.28));
    const [left, top, w, h] = screen.viewport;
    if (x < left || x >= left + w || y < top || y >= top + h)
      throw Error("Outside viewport");
    const reply = await call("input.tap", [String(x), String(y)], guard);
    if (!reply.dispatched) throw Error("Tap not confirmed");
  } else if (action === "press" && step.text === "escape") {
    await call("web.keyboard", ["dismiss"], guard);
  } else {
    const initial = await call("web.read", [], { revision: guard.revision });
    if (
      initial.data.external_auth ||
      initial.tab !== screen.tab ||
      initial.document !== screen.document
    )
      throw Error("Changed document");
    const bound = { ...guard, revision: initial.revision };
    signal?.throwIfAborted();
    if (action === "scroll") await call("web.scroll", [String(step.dy)], bound);
    else {
      const field = initial.data.elements.find(
        (e) =>
          e.focused &&
          e.enabled &&
          !e.protected &&
          e.tag === "input" &&
          ["search", "text"].includes(e.type),
      );
      if (!field) throw Error("No text input");
      if (action === "type")
        await call("web.fill", [String(field.id), step.text], bound);
      else if (
        action === "press" &&
        step.text === "enter" &&
        field.type === "search"
      )
        await call("web.keyboard", ["key", "Return"], bound);
      else throw Error("Unsupported input");
    }
  }
  return { ok: true, status: "delivered", id: guard.id };
}

module.exports = { captureWeb, webInput, openWeb, publicURL, active };
