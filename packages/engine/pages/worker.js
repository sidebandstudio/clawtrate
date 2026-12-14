// This runs only in a disposable, opaque-origin Worker. A page sees a private DOM.
// It never receives a real node, parent window, bridge or network permission.
import {
  parseHTML,
  Event,
  CustomEvent,
  Node,
  Element,
  HTMLElement,
  Document,
  DOMParser,
} from "linkedom/worker";

const env = globalThis;
const HostEvent = env.Event;
const send = env.postMessage.bind(env);
const { source, width, height, reduced } = env.pageInput;
let dark = env.pageInput.dark;
delete env.pageInput;
const { document, MutationObserver } = parseHTML(source);
const view = document.defaultView;
// React detects native input support once, then tracks script assignments on
// the instance. Browser edits go through the prototype setter underneath it.
document.oninput = null;
const input = Object.getPrototypeOf(document.createElement("input"));
const type = Object.getOwnPropertyDescriptor(input, "type");
Object.defineProperty(input, "type", {
  ...type,
  get() {
    return type.get.call(this) || "text";
  },
});
const checks = new WeakMap();
Object.defineProperty(input, "checked", {
  configurable: true,
  get() {
    return checks.get(this) ?? this.hasAttribute("checked");
  },
  set(value) {
    checks.set(this, !!value);
    invalidate();
  },
});
// linkedom keeps no selection for a select. An option's selected attribute is the one record
// of it here, so a script, React and the person's own choice agree.
const optionsOf = (select) => Array.from(select.querySelectorAll("option"));
const choose = (select, at) =>
  optionsOf(select).forEach((option, i) => option.toggleAttribute("selected", i === at));
Object.defineProperties(Object.getPrototypeOf(document.createElement("option")), {
  value: {
    configurable: true,
    get() {
      return this.getAttribute("value") ?? this.textContent.trim().replace(/\s+/g, " ");
    },
    set(value) {
      this.setAttribute("value", String(value));
    },
  },
  selected: {
    configurable: true,
    get() {
      return this.hasAttribute("selected");
    },
    set(value) {
      // As in a browser, choosing one option of a single select lets go of the others. React
      // sets only the option it wants.
      const select = this.closest("select");
      if (value && select && !select.hasAttribute("multiple"))
        for (const other of optionsOf(select))
          if (other !== this) other.removeAttribute("selected");
      this.toggleAttribute("selected", !!value);
    },
  },
});
Object.defineProperties(Object.getPrototypeOf(document.createElement("select")), {
  options: {
    configurable: true,
    get() {
      return optionsOf(this);
    },
  },
  selectedIndex: {
    configurable: true,
    get() {
      const all = optionsOf(this);
      const at = all.findIndex((option) => option.selected);
      return at < 0 && all.length ? 0 : at;
    },
    set(at) {
      choose(this, Number(at));
    },
  },
  value: {
    configurable: true,
    get() {
      return optionsOf(this)[this.selectedIndex]?.value ?? "";
    },
    set(value) {
      choose(
        this,
        optionsOf(this).findIndex((option) => option.value === String(value)),
      );
    },
  },
});
function userEdit(node, key, value) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), key)?.set;
  if (setter) setter.call(node, value);
  else node[key] = value;
}
let frames = new Map();
const ids = new WeakMap();
let serial = 0;
let nodes = new Map();
let pending = false;
let inlineSeen = false;
const nodeId = (node) => {
  if (!ids.has(node)) ids.set(node, ++serial);
  return ids.get(node);
};

// A page that can no longer be drawn has stopped, whenever that happens: the person is told
// and can start it again.
const stopped = (reason) => send({ failure: String(reason).slice(0, 320) });
function paint() {
  try {
    draw();
  } catch (error) {
    stopped(error?.message ?? error);
  }
}
function draw() {
  pending = false;
  let size = 0;
  const current = new Map();
  function describe(node, depth) {
    if (depth > 64 || ++size > 5000) throw new Error("Page is too complex.");
    if (node.nodeType === 3) return node.data;
    if (node.nodeType !== 1 || node.localName === "script") return null;
    const id = nodeId(node);
    current.set(id, node);
    const attrs = Array.from(node.attributes, (a) => [a.name, a.value]);
    // The policy that keeps a page's code in this worker also forbids making code from an
    // attribute's text. Say so once, so a preview reports it and the bot rewrites the handler.
    if (!inlineSeen && attrs.some(([name]) => /^on[a-z]+$/.test(name))) {
      inlineSeen = true;
      console.error("An inline handler such as onclick does not run here. Use addEventListener.");
    }
    const fields =
      node.localName === "input" || node.localName === "textarea" || node.localName === "select"
        ? [node.value, !!node.checked]
        : null;
    return [
      id,
      node.localName,
      attrs,
      Array.from(node.childNodes, (n) => describe(n, depth + 1)).filter((v) => v !== null),
      fields,
    ];
  }
  const body = describe(document.body, 0);
  const styles = Array.from(
    document.head.querySelectorAll("style"),
    (node) => node.textContent,
  ).join("\n");
  nodes = current;
  send({ tree: JSON.stringify([styles, body]) });
}
function invalidate() {
  if (!pending) {
    pending = true;
    setTimeout(paint, 16);
  }
}
const observer = new MutationObserver(invalidate);
observer.observe(document.documentElement, {
  subtree: true,
  attributes: true,
  childList: true,
  characterData: true,
});
const box = (el) =>
  frames.get(nodeId(el)) ?? {
    width: env.innerWidth,
    height: 0,
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: env.innerWidth,
    bottom: 0,
  };
Element.prototype.getBoundingClientRect = function () {
  return box(this);
};
// The deepest element whose box holds the point, the later one in the page winning. How the
// page stacks its layers is not known here.
document.elementFromPoint = (x, y) => {
  let found = null;
  for (const [id, at] of frames)
    if (x >= at.left && x < at.right && y >= at.top && y < at.bottom)
      found = nodes.get(id) ?? found;
  return found;
};
// The display sends every pointer event with the element under it. A captured element takes
// them all until the pointer lifts.
let captured = null;
let pressed = false;
const capture = (element) => {
  if (pressed) captured = element;
};
Object.assign(Element.prototype, {
  setPointerCapture() {
    capture(this);
  },
  releasePointerCapture() {
    if (captured === this) captured = null;
  },
  hasPointerCapture() {
    return captured === this;
  },
  scrollIntoView() {},
});
for (const [key, field] of [
  ["clientWidth", "width"],
  ["clientHeight", "height"],
  ["offsetWidth", "width"],
  ["offsetHeight", "height"],
]) {
  Object.defineProperty(Element.prototype, key, {
    get() {
      return box(this)[field];
    },
    configurable: true,
  });
}
HTMLElement.prototype.focus = function () {
  send({ focus: nodeId(this) });
};
Object.assign(env, {
  document,
  Event,
  CustomEvent,
  Node,
  Element,
  HTMLElement,
  Document,
  DOMParser,
  MutationObserver,
  window: env,
  innerWidth: width,
  innerHeight: height,
  devicePixelRatio: 1,
  getComputedStyle: (node) => node.style,
  matchMedia: (query) => ({
    matches: /prefers-reduced-motion/.test(query) ? reduced : /dark/.test(query) && dark,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }),
  requestAnimationFrame: (fn) => setTimeout(() => fn(performance.now()), 16),
  cancelAnimationFrame: (id) => clearTimeout(id),
});
// Pages and their checks build events and ask what kind one is. linkedom has only Event.
class UIEvent extends Event {
  constructor(type, values = {}) {
    super(type, values);
    for (const [key, value] of Object.entries(values))
      if (!(key in this))
        Object.defineProperty(this, key, {
          value,
          writable: true,
          configurable: true,
          enumerable: true,
        });
  }
}
class MouseEvent extends UIEvent {}
class PointerEvent extends MouseEvent {}
class KeyboardEvent extends UIEvent {}
class InputEvent extends UIEvent {}
class FocusEvent extends UIEvent {}
const kindOf = (type) =>
  /^key/.test(type)
    ? KeyboardEvent
    : /^pointer/.test(type)
      ? PointerEvent
      : /^(click|dblclick|mouse)/.test(type)
        ? MouseEvent
        : /^focus/.test(type)
          ? FocusEvent
          : type === "input"
            ? InputEvent
            : UIEvent;
// What a page keeps in storage lasts until the page restarts. Nothing is written anywhere.
const storage = () => {
  const kept = new Map();
  return {
    getItem: (key) => kept.get(String(key)) ?? null,
    setItem: (key, value) => void kept.set(String(key), String(value)),
    removeItem: (key) => void kept.delete(String(key)),
    clear: () => kept.clear(),
    key: (at) => Array.from(kept.keys())[at] ?? null,
    get length() {
      return kept.size;
    },
  };
};
Object.assign(env, {
  UIEvent,
  MouseEvent,
  PointerEvent,
  KeyboardEvent,
  InputEvent,
  FocusEvent,
  localStorage: storage(),
  sessionStorage: storage(),
  // No dialog can open from here. The text goes to the log, and a question is declined.
  alert: (text) => console.log("alert: " + text),
  confirm: () => false,
  prompt: () => null,
});
// A bitmap crosses the worker boundary, never a drawing context or live canvas.
const surfaces = new WeakMap();
const canvasType = Object.getPrototypeOf(document.createElement("canvas"));
function sizeCanvas(el, key, fallback) {
  const value = Number(el.getAttribute(key));
  return value > 0 ? Math.min(2048, Math.floor(value)) : fallback;
}
for (const [key, fallback] of [
  ["width", 300],
  ["height", 150],
]) {
  Object.defineProperty(canvasType, key, {
    get() {
      return sizeCanvas(this, key, fallback);
    },
    set(value) {
      this.setAttribute(key, String(value));
      const surface = surfaces.get(this);
      if (surface) surface[key] = this[key];
    },
  });
}
canvasType.getContext = function (type, options) {
  if (type !== "2d" || typeof OffscreenCanvas === "undefined") return null;
  let surface = surfaces.get(this);
  if (!surface) {
    surface = new OffscreenCanvas(this.width, this.height);
    surfaces.set(this, surface);
    const draw = async () => {
      if (!this.isConnected) {
        surfaces.delete(this);
        return;
      }
      if (nodes.has(nodeId(this))) {
        const bitmap = await createImageBitmap(surface);
        send({ bitmap, id: nodeId(this) }, [bitmap]);
      }
      setTimeout(draw, 33);
    };
    setTimeout(draw, 33);
  }
  return surface.getContext(type, options);
};
for (const name of ["Worker", "SharedWorker", "importScripts", "BroadcastChannel"]) {
  Object.defineProperty(env, name, { value: undefined, configurable: false });
}
for (const name of [
  "HTMLIFrameElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "SVGElement",
  "Text",
]) {
  if (view[name]) env[name] = view[name];
}
// The worker has no privileged channel. Even an arbitrary worker message is
// validated by the display. Keep logs small for the agent's preview report.
for (const level of ["log", "warn", "error"]) {
  console[level] = (...args) =>
    send({
      log: args
        .map((x) => String(x))
        .join(" ")
        .slice(0, 500),
      level,
    });
}
// While the page starts, an error is the page failing, and the person is told. A page is
// still starting for a moment after its scripts end: React draws its first view in a later
// task, and an async start has yet to run. After that an error is one handler or timer
// failing, and the page carries on as it would in a browser. A preview reports both.
const STARTED_AFTER_MS = 300;
let started = false;
const failed = (event, reason) => {
  event.preventDefault();
  if (started) console.error(reason);
  else stopped(reason);
};
// React takes its whole view down when an error goes uncaught, so that is never one handler
// failing. The compiled page hands React's report to this.
env.pageFailed = stopped;
env.addEventListener("error", (event) => failed(event, event.message));
env.addEventListener("unhandledrejection", (event) => failed(event, event.reason));
env.addEventListener("message", ({ data }) => {
  if (data.ping) {
    send({ pong: true });
    return;
  }
  if (data.boxes) {
    frames = new Map(
      data.boxes.map(([id, x, y, width, height]) => [
        id,
        { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height },
      ]),
    );
    return;
  }
  if ("dark" in data) {
    dark = data.dark;
    return;
  }
  if (data.width) {
    if (data.width !== env.innerWidth || data.height !== env.innerHeight) {
      env.innerWidth = data.width;
      env.innerHeight = data.height;
      env.dispatchEvent(new HostEvent("resize"));
    }
    return;
  }
  const held = /^pointer/.test(data.type) && captured?.isConnected ? captured : null;
  const node = held ?? nodes.get(data.id);
  if (data.type === "pointerdown") pressed = true;
  if (/^pointer(up|cancel)$/.test(data.type)) {
    pressed = false;
    captured = null;
  }
  if (!node) return;
  if (data.value !== undefined && node.localName !== "select") userEdit(node, "value", data.value);
  if (data.checked !== undefined) {
    if (node.type === "radio" && data.checked && node.name)
      for (const other of document.querySelectorAll('input[type="radio"]')) {
        if (other !== node && other.name === node.name) userEdit(other, "checked", false);
      }
    userEdit(node, "checked", data.checked);
  }
  if (node.localName === "select" && data.value !== undefined) {
    for (const option of node.options) option.selected = option.value === data.value;
  }
  const event = new (kindOf(data.type))(data.type, {
    bubbles: true,
    cancelable: true,
    ...data.props,
  });
  try {
    node.dispatchEvent(event);
    if (!event.cancelBubble)
      env.dispatchEvent(Object.assign(new HostEvent(data.type, { cancelable: true }), data.props));
  } finally {
    // Mouse movement can be frequent even on a static page. Mutations already
    // schedule a paint. A control edit may change a property without a mutation.
    if (data.value !== undefined || data.type === "click") invalidate();
  }
});
env.pageMounted = () => {
  document.dispatchEvent(new Event("DOMContentLoaded"));
  env.dispatchEvent(new HostEvent("load"));
  setTimeout(() => {
    started = true;
  }, STARTED_AFTER_MS);
  invalidate();
};
invalidate();
