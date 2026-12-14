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
const nodeId = (node) => {
  if (!ids.has(node)) ids.set(node, ++serial);
  return ids.get(node);
};

function paint() {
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
env.addEventListener("unhandledrejection", (e) =>
  send({ failure: String(e.reason).slice(0, 320) }),
);
env.addEventListener("message", ({ data }) => {
  if (data.ping) {
    send({ pong: true });
    return;
  }
  if (data.boxes) {
    frames = new Map(data.boxes);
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
  const node = nodes.get(data.id);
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
  const event = Object.assign(
    new Event(data.type, { bubbles: true, cancelable: true }),
    data.props,
  );
  node.dispatchEvent(event);
  if (!event.cancelBubble)
    env.dispatchEvent(Object.assign(new HostEvent(data.type, { cancelable: true }), data.props));
  // Mouse movement can be frequent even on a static page. Mutations already
  // schedule a paint. A control edit may change a property without a mutation.
  if (data.value !== undefined || data.type === "click") invalidate();
});
env.pageMounted = () => {
  document.dispatchEvent(new Event("DOMContentLoaded"));
  env.dispatchEvent(new HostEvent("load"));
  invalidate();
};
invalidate();
