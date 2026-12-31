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

const swipeFields = ["x1", "y1", "x2", "y2", "duration_ms"];
const pixel = (n, size) => Math.min(size - 1, Math.floor((n * size) / 1000));

// Give the model the visible content bounds in the same units it sends.
// The keyboard and the browser toolbar can resize the viewport.
function swipeBounds(viewport) {
  if (!Array.isArray(viewport) || viewport.length !== 4) return;
  const [x, y, width, height] = viewport;
  const low = (p, size) => Math.ceil((p * 1000) / size);
  const high = (p, size) => (p >= size ? 1000 : low(p, size) - 1);
  return [
    low(x, 800),
    Math.max(55, low(y, 1280)),
    high(x + width, 800),
    Math.min(933, high(y + height, 1280)),
  ];
}

// The whole straight path must stay in the browser and outside system controls.
function swipePixels(step) {
  const { x1, y1, x2, y2, duration_ms } = step;
  if (
    ![x1, x2, y1, y2].every((n) => Number.isInteger(n) && n >= 0 && n <= 1000) ||
    [y1, y2].some((y) => y < 55 || y >= 934) ||
    !Number.isInteger(duration_ms) ||
    duration_ms < 100 ||
    duration_ms > 1200
  )
    return;
  const x = pixel(x1, 800),
    y = pixel(y1, 1280);
  const endX = pixel(x2, 800),
    endY = pixel(y2, 1280);
  if (Math.hypot(endX - x, endY - y) < 32) return;
  return [x, y, endX, endY, duration_ms];
}

function inside(viewport, x, y) {
  if (
    !Array.isArray(viewport) ||
    viewport.length !== 4 ||
    !viewport.every(Number.isInteger)
  )
    return false;
  const [left, top, width, height] = viewport;
  return x >= left && x < left + width && y >= top && y < top + height;
}

async function webInput(call, step, screen, guard, signal) {
  const { action } = step;
  if (action === "tap" || action === "swipe") {
    // A second DOM read would invalidate the captured display revision.
    const args =
      action === "swipe"
        ? swipePixels(step)
        : [pixel(step.x, 800), pixel(step.y, 1280)];
    if (
      !args ||
      !inside(screen.viewport, args[0], args[1]) ||
      (action === "swipe" && !inside(screen.viewport, args[2], args[3]))
    )
      return { ok: false, reason: "outside_viewport" };
    signal?.throwIfAborted();
    const reply = await call(
      action === "swipe" ? "input.swipe" : "input.tap",
      args.map(String),
      guard,
    );
    if (reply.dispatched !== true) throw Error("Touch not confirmed");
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
  return { ok: true, status: "delivered", id: guard.id };
}

module.exports = {
  captureWeb,
  webInput,
  openWeb,
  publicURL,
  active,
  pixel,
  swipeBounds,
  swipeFields,
  swipePixels,
};
