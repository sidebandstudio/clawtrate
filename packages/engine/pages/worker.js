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
const soon = env.queueMicrotask.bind(env);
const { source, width, height, reduced, app: asApp } = env.pageInput;

// Hiding a frame doesn't stop a worker's clock. Park timers (including the animation frames
// below) until the next visit. Keep handles valid and never try to catch up on missed intervals.
function appTimers(scope) {
  const schedule = scope.setTimeout.bind(scope);
  const cancel = scope.clearTimeout.bind(scope);
  const timers = new Map();
  let next = 0;
  let resting = false;
  const arm = (timer) => {
    timer.due = Date.now() + timer.left;
    timer.handle = schedule(timer.tick, timer.left);
  };
  const start =
    (repeat) =>
    (fn, ms = 0, ...args) => {
      const id = ++next;
      const delay = Number(ms) || 0;
      const timer = {
        left: delay,
        tick() {
          if (repeat) {
            timer.left = delay;
            arm(timer);
          } else timers.delete(id);
          fn.apply(scope, args);
        },
      };
      timers.set(id, timer);
      if (!resting) arm(timer);
      return id;
    };
  scope.setTimeout = start(false);
  scope.setInterval = start(true);
  scope.clearTimeout = scope.clearInterval = (id) => {
    const timer = timers.get(id);
    if (!timer) return;
    cancel(timer.handle);
    timers.delete(id);
  };
  return (hidden) => {
    if (resting === hidden) return;
    resting = hidden;
    for (const timer of timers.values()) {
      if (resting) {
        cancel(timer.handle);
        timer.left = Math.max(0, timer.due - Date.now());
      } else arm(timer);
    }
  };
}
const restTimers = typeof asApp?.resting === "boolean" ? appTimers(env) : null;
restTimers?.(asApp.resting);

// The check of a page's values (#3918): at most 1,000 keys and 32 KiB of UTF-8, keys and values
// together, each entry exactly a key and a value of text. Anything else is null. It is written the
// same in worker.js, display.js and packages/core/src/page-merge.ts, and
// packages/ui/test/page-values.test.ts holds the three to one table of cases.
const pageValuesOf = (pairs) => {
  if (!Array.isArray(pairs) || pairs.length > 1000) return null;
  const encoder = new TextEncoder();
  let bytes = 0;
  const values = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    if (typeof pair[0] !== "string" || typeof pair[1] !== "string") return null;
    bytes += encoder.encode(pair[0]).length + encoder.encode(pair[1]).length;
    if (bytes > 32 * 1024) return null;
    values.push([pair[0], pair[1]]);
  }
  return values;
};
// What the person set on this result before, as the host gave it back (see `storage`).
const given = new Map(pageValuesOf(env.pageInput.kept) ?? []);
// Sent in a microtask, so once for all that one handler wrote (see `storage`).
let unsent = false;
let full = false;
const sendGiven = () => {
  if (!unsent) return;
  unsent = false;
  send({ kept: Array.from(given), full, ...savingField });
};
const givenChanged = (lacksRoom) => {
  full = lacksRoom;
  if (unsent) return;
  unsent = true;
  soon(sendGiven);
};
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
// A single select set to a value it lacks has no choice. One never set falls back to its first
// option that can be chosen.
const cleared = new WeakSet();
const choose = (select, chosen) => {
  const all = optionsOf(select);
  all.forEach((option, i) => option.toggleAttribute("selected", chosen.has(i)));
  if (all.some((_, i) => chosen.has(i))) cleared.delete(select);
  else cleared.add(select);
};
const multiple = (select) => select.hasAttribute("multiple");
function chosenIndex(select) {
  const all = optionsOf(select);
  const marked = (option) => option.hasAttribute("selected");
  if (multiple(select)) return all.findIndex(marked);
  // With two selected attributes in a single select, the last wins, as in a browser.
  const at = all.findLastIndex(marked);
  if (at >= 0 || cleared.has(select)) return at;
  return all.findIndex((option) => !option.hasAttribute("disabled"));
}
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
      const select = this.closest("select");
      if (!select || multiple(select)) return this.hasAttribute("selected");
      return optionsOf(select)[chosenIndex(select)] === this;
    },
    set(value) {
      // As in a browser, choosing one option of a single select lets go of the others. React
      // sets only the option it wants.
      const select = this.closest("select");
      if (value && select && !multiple(select))
        for (const other of optionsOf(select))
          if (other !== this) other.removeAttribute("selected");
      if (value && select) cleared.delete(select);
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
  selectedOptions: {
    configurable: true,
    get() {
      return optionsOf(this).filter((option) => option.selected);
    },
  },
  // React sets this as a property, never as the attribute.
  multiple: {
    configurable: true,
    get() {
      return multiple(this);
    },
    set(value) {
      this.toggleAttribute("multiple", !!value);
    },
  },
  selectedIndex: {
    configurable: true,
    get() {
      return chosenIndex(this);
    },
    set(at) {
      choose(this, new Set([Number(at)]));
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
        new Set([optionsOf(this).findIndex((option) => option.value === String(value))]),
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
const edits = new WeakMap();
let inlineSeen = false;
const nodeId = (node) => {
  if (!ids.has(node)) ids.set(node, ++serial);
  return ids.get(node);
};
// Messages about drawn elements wait for the next draw, so the display has the element.
let later = [];
const afterDraw = (message, failed) => {
  later.push([message, failed]);
  invalidate();
};

// A page that can no longer be drawn has stopped, whenever that happens: the person is told
// and can start it again. What it wrote goes first: after this the display takes nothing more.
const stopped = (reason) => {
  sendGiven();
  send({ failure: String(reason).slice(0, 320) || "The page stopped." });
};
function paint() {
  try {
    draw();
  } catch (error) {
    stopped(error?.message ?? error);
  }
}

// The display writes each inline handler in the page's source into this script as a function,
// because nothing here may make code from an attribute's text. Elements that gain the same
// handler later share its function.
const inline = new Map();
const wired = new WeakMap();
const handlerKey = (name, value) => name + "\0" + value;
// A handler looks names up on its element, its form and the document, except these, as in a
// browser, so a page's own remove() is not the element's.
for (const [type, names] of [
  [Element, "after append before prepend remove replaceChildren replaceWith slot"],
  [Document, "append prepend replaceChildren"],
])
  Object.defineProperty(type.prototype, Symbol.unscopables, {
    value: Object.fromEntries(names.split(" ").map((name) => [name, true])),
    configurable: true,
  });
function wire(node) {
  const names = node.getAttributeNames().filter((name) => /^on[a-z]+$/.test(name));
  const kept = wired.get(node);
  if (!names.length && !kept) return;
  const now = kept ?? new Map();
  wired.set(node, now);
  for (const [name, old] of now)
    if (old.value !== node.getAttribute(name)) {
      old.target?.removeEventListener(name.slice(2), old.listener);
      now.delete(name);
    }
  for (const name of names) {
    if (now.has(name)) continue;
    const value = node.getAttribute(name);
    const handler = inline.get(handlerKey(name, value));
    if (!handler) {
      now.set(name, { value });
      // Say so once, so a preview reports it and the bot rewrites the handler.
      if (!inlineSeen) {
        inlineSeen = true;
        console.error(
          "An inline handler in markup a script adds does not run here. Use addEventListener.",
        );
      }
      continue;
    }
    // The body's load and resize handlers belong to the window.
    const target = node === document.body && /^on(load|resize)$/.test(name) ? env : node;
    const listener = (event) => {
      if (handler.call(target, event) === false) event.preventDefault();
    };
    target.addEventListener(name.slice(2), listener);
    now.set(name, { value, target, listener });
  }
}
env.pageHandlers = (handlers) => {
  for (const [key, handler] of Object.entries(handlers)) inline.set(key, handler);
  for (const node of document.querySelectorAll("*")) wire(node);
};
// An app can list every entry it keeps, and an entry takes about ten nodes. display.js has the same.
const MOST_NODES = asApp ? 250_000 : 5000;
function draw() {
  pending = false;
  let size = 0;
  const current = new Map();
  function describe(node, depth) {
    if (depth > 64 || ++size > MOST_NODES) throw new Error("Page is too complex.");
    if (node.nodeType === 3) return node.data;
    if (node.nodeType !== 1 || node.localName === "script") return null;
    const id = nodeId(node);
    current.set(id, node);
    wire(node);
    const attrs = Array.from(node.attributes, (a) => [a.name, a.value]);
    const fields =
      node.localName === "input" || node.localName === "textarea" || node.localName === "select"
        ? [node.value, !!node.checked, edits.get(node) ?? 0]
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
  const messages = later;
  later = [];
  for (const [message, failed] of messages)
    try {
      send(message);
    } catch {
      failed?.();
    }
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
// The display sends each element's stacking with its box: the z-index of every layer it sits
// in, outermost first. The highest layer holding the point wins, then the later element in the
// page. An element that takes no pointer events is passed through.
const above = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
};
document.elementFromPoint = (x, y) => {
  let found = null;
  let layer = [];
  for (const [id, at] of frames)
    if (
      at.hit &&
      x >= at.left &&
      x < at.right &&
      y >= at.top &&
      y < at.bottom &&
      nodes.has(id) &&
      (!found || above(at.layer, layer))
    ) {
      found = nodes.get(id);
      layer = at.layer;
    }
  return found;
};
// The display sends every pointer event with the element under it. Each pointer that is down
// can be held by one element, which takes all of that pointer's events until it lifts.
const down = new Set();
const captures = new Map();
const lose = (pointerId) => {
  const element = captures.get(pointerId);
  if (!element) return;
  captures.delete(pointerId);
  element.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId, bubbles: true }));
};
Object.assign(Element.prototype, {
  setPointerCapture(pointerId) {
    if (!down.has(pointerId) || captures.get(pointerId) === this) return;
    lose(pointerId);
    captures.set(pointerId, this);
    queueMicrotask(() => {
      if (captures.get(pointerId) === this)
        this.dispatchEvent(new PointerEvent("gotpointercapture", { pointerId, bubbles: true }));
    });
  },
  releasePointerCapture(pointerId) {
    if (captures.get(pointerId) === this) lose(pointerId);
  },
  hasPointerCapture(pointerId) {
    return captures.get(pointerId) === this;
  },
  scrollIntoView() {
    if (asApp) afterDraw({ scrollIntoView: nodeId(this) });
  },
});
// Where a person scrolled each element. Set by a script, the drawn element scrolls too.
const scrolled = new WeakMap();
for (const [key, at] of [
  ["scrollTop", 0],
  ["scrollLeft", 1],
])
  Object.defineProperty(Element.prototype, key, {
    configurable: true,
    get() {
      return scrolled.get(this)?.[at] ?? 0;
    },
    set(value) {
      const position = [this.scrollTop, this.scrollLeft];
      position[at] = Math.max(0, Number(value) || 0);
      scrolled.set(this, position);
      afterDraw({ scrollTo: [nodeId(this), ...position] });
    },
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
// The element with focus, from the page's own calls and the display's focus events.
let active = null;
Object.defineProperty(document, "activeElement", {
  configurable: true,
  get: () => (active?.isConnected ? active : document.body),
});
const focusOn = (node) => {
  active = node;
  afterDraw({ focus: nodeId(node) });
};
HTMLElement.prototype.focus = function () {
  focusOn(this);
};
HTMLElement.prototype.blur = function () {
  if (active !== this) return;
  active = null;
  afterDraw({ blur: nodeId(this) });
};
// Nothing is ever selected in the private document. React asks for the selection at each key in a
// focused field, before the page's own handlers and Enter's submit, and an error there ends both.
const selection = {
  anchorNode: null,
  anchorOffset: 0,
  focusNode: null,
  focusOffset: 0,
  isCollapsed: true,
  rangeCount: 0,
  type: "None",
  addRange() {},
  removeAllRanges() {},
  toString: () => "",
};
Object.assign(env, {
  getSelection: () => selection,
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
class WheelEvent extends MouseEvent {}
class KeyboardEvent extends UIEvent {}
class InputEvent extends UIEvent {}
class FocusEvent extends UIEvent {}
const kindOf = (type) =>
  /^key/.test(type)
    ? KeyboardEvent
    : /^pointer/.test(type)
      ? PointerEvent
      : type === "wheel"
        ? WheelEvent
        : /^(click|dblclick|mouse)/.test(type)
          ? MouseEvent
          : /^focus/.test(type)
            ? FocusEvent
            : type === "input"
              ? InputEvent
              : UIEvent;
// What a page keeps in sessionStorage lasts until the page restarts. What it keeps in localStorage
// is what the person set on this one result: it starts with what the host gave back, and the whole
// set goes to the host once the handler that changed it has finished or thrown, or comes to an
// await. So what one handler writes in one go arrives together, and a frame taken away while it
// still works leaves the state before it. Each write is held to `pageValuesOf` whole, as
// the host holds it: a write past it throws, as a browser's does, and changes nothing. A page can
// pass over that error, so the host is told as long as a key lacks its last value. Nothing is
// written anywhere else.
const storage = (kept = new Map(), changed) => {
  const refused = new Set();
  const tell = () => changed?.(refused.size > 0);
  const write = (key, value) => {
    if (changed && pageValuesOf(Array.from(new Map(kept).set(key, value))) === null) {
      refused.add(key);
      tell();
      throw new DOMException("The page's storage is full.", "QuotaExceededError");
    }
    refused.delete(key);
    kept.set(key, value);
    tell();
  };
  return {
    getItem: (key) => kept.get(String(key)) ?? null,
    setItem: (key, value) => {
      const name = String(key);
      const text = String(value);
      if (kept.get(name) !== text || refused.has(name)) write(name, text);
    },
    removeItem: (key) => {
      const name = String(key);
      const lacked = refused.delete(name);
      if (kept.delete(name) || lacked) tell();
    },
    clear: () => {
      if (!kept.size && !refused.size) return;
      kept.clear();
      refused.clear();
      tell();
    },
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
  WheelEvent,
  KeyboardEvent,
  InputEvent,
  FocusEvent,
  localStorage: storage(given, givenChanged),
  sessionStorage: storage(),
  // No dialog can open from here. The text goes to the log, and a question is declined.
  alert: (text) => console.log("alert: " + text),
  confirm: () => false,
  prompt: () => null,
});
// Only a page the host opened as an app has `app` (#6634): its records as the host tells them, and
// changes of them, each a promise settled by the host's answer. Which app it is, the page is never
// told; the host knows.
let told = () => {};
let savingField;
if (asApp) {
  const listeners = new Set();
  const collections = new Map();
  const waiting = new Map();
  let loading = true;
  let connected = asApp.connected;
  let asked = 0;
  // Every view is made anew after a change and only then, so React sees one as one.
  let view = null;
  const changed = () => {
    view = null;
    for (const listener of Array.from(listeners)) listener();
    invalidate();
  };
  const listen = (listener) => {
    if (typeof listener !== "function") throw new TypeError("The listener must be a function.");
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  // The display never hears of an entry that can't be passed on, and finds no words in a list. So
  // it gets the words alone, refuses them as an entry and keeps them for the person. A value the
  // page forgot to wait for has a second to give its own.
  const tellWords = async (values, saving) => {
    const words = [];
    const met = new Set();
    let late = [];
    let second;
    const read = (value) => {
      if (typeof value === "string" || typeof value === "number") words.push(value);
      else if (typeof value === "bigint") words.push(String(value));
      if (value === null || typeof value !== "object" || met.has(value)) return;
      met.add(value);
      if (value instanceof Promise) late.push(value);
      else if (value instanceof Node) read(value.value);
      else if (typeof value.values === "function") for (const each of value.values()) read(each);
      // Any other object can lead to the whole page.
      else if (value === values || Object.getPrototypeOf(value) === Object.prototype)
        for (const each of Object.values(value)) read(each);
    };
    read(values);
    while (late.length) {
      second ??= new Promise((done) => setTimeout(done, 1000));
      const waited = late.map((each) => Promise.race([each, second]).catch(() => {}));
      late = [];
      for (const value of await Promise.all(waited)) read(value);
    }
    if (words.length)
      send({ appWrite: { n: ++asked, ops: [{ op: "add", values: words }] }, ...saving });
  };
  const refused = (values, why) => {
    void tellWords(values, savingField);
    return Promise.reject(new TypeError(why));
  };
  const canPass = (values) =>
    !values ||
    (typeof values === "object" &&
      typeof values.values !== "function" &&
      Object.values(values).every(
        (value) => value === null || !/^(object|function|symbol|bigint)$/.test(typeof value),
      ));
  const write = (op) => {
    const values = op.values ?? op.set;
    const only = "A record holds only text, numbers, true, false and null.";
    if (!canPass(values)) return refused(values, only);
    const n = ++asked;
    const answer = new Promise((resolve, reject) => waiting.set(n, { resolve, reject }));
    try {
      send({ appWrite: { n, ops: [op] }, ...savingField });
    } catch {
      waiting.delete(n);
      return refused(values, only);
    }
    return answer;
  };
  const itemsOf = (key) => {
    const collection = collections.get(key);
    if (!collection) return [];
    return (collection.items ??= Array.from(collection.records.values()).sort(
      (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
    ));
  };
  const put = ({ id, collection: key, values, createdAt, updatedAt, by, revision }) => {
    const collection = collections.get(key) ?? { records: new Map(), items: null };
    collections.set(key, collection);
    const item = { ...values, id, createdAt, updatedAt, by };
    Object.defineProperty(item, "$revision", { value: revision });
    collection.records.set(id, Object.freeze(item));
    collection.items = null;
  };
  const drop = (id) => {
    for (const collection of collections.values())
      if (collection.records.delete(id)) collection.items = null;
  };
  const actions = new Map();
  const actionsOf = (key) => {
    if (!actions.has(key))
      actions.set(key, {
        add: async (values) => {
          const [id] = await write({ op: "add", collection: key, values });
          return collections.get(key)?.records.get(id) ?? null;
        },
        update: async (entry, set) => {
          if (entry === undefined || entry === null)
            return refused(set, "There is no entry to update.");
          const id = typeof entry === "string" ? entry : entry.id;
          const op = { op: "update", collection: key ?? null, id, set };
          if (typeof entry !== "string")
            op.seen = Object.fromEntries(Object.keys(set).map((key) => [key, entry[key] ?? null]));
          await write(op);
          return collections.get(key)?.records.get(id) ?? null;
        },
        remove: async (entry) => {
          if (typeof entry === "string") await write({ op: "remove", id: entry, collection: key });
          else {
            if (!entry?.$revision) throw new TypeError("Open the entry again before deleting it.");
            await write({ op: "remove", id: entry.id, collection: key, revision: entry.$revision });
          }
        },
        subscribe: listen,
      });
    return actions.get(key);
  };
  const app = {
    records: (key) => ({
      ...actionsOf(key),
      get items() {
        return itemsOf(key);
      },
      get loading() {
        return loading;
      },
    }),
    get loading() {
      return loading;
    },
    get connected() {
      return connected;
    },
    subscribe: listen,
  };
  // The page's own `const app` still wins over it.
  Object.defineProperty(env, "app", { value: app, configurable: true, writable: true });
  // For the hooks of `clawtrate/app` (react.js): the same records as they are at one moment.
  env.pageApp = {
    subscribe: listen,
    view: () => (view ??= { loading, connected, records: new Map() }),
    records(key) {
      const { records } = this.view();
      if (!records.has(key)) records.set(key, { ...actionsOf(key), items: itemsOf(key), loading });
      return records.get(key);
    },
  };
  told = (data) => {
    if ("appConnected" in data) {
      connected = data.appConnected === true;
      changed();
    }
    if (data.appRecords) {
      const { reset, changed: news, removed, loading: more } = data.appRecords;
      if (reset) collections.clear();
      for (const record of news) put(record);
      for (const id of removed) drop(id);
      loading = more === true;
      changed();
    }
    if (data.appReply) {
      const { n, ids, error } = data.appReply;
      const write = waiting.get(n);
      waiting.delete(n);
      if (error === undefined) write?.resolve(ids);
      else write?.reject(new Error(error));
    }
  };
}
// The display watches the drawn elements with the browser's own observers and sends what they
// report, so a page learns what the person can see and how big each element is drawn.
const rectOf = ([x, y, width, height]) => ({
  x,
  y,
  width,
  height,
  left: x,
  top: y,
  right: x + width,
  bottom: y + height,
});
const sizeOf = ([inlineSize, blockSize]) => [{ inlineSize, blockSize }];
const watchers = new Map();
let watched = 0;
class Watcher {
  #n = ++watched;
  #targets = new Set();
  #callback;
  #entry;
  constructor(kind, callback, options, entry) {
    if (typeof callback !== "function") throw new TypeError("The callback must be a function.");
    this.#callback = callback;
    this.#entry = entry;
    watchers.set(this.#n, this);
    send({ watch: [this.#n, kind, options] });
  }
  observe(target) {
    if (!(target instanceof Element)) throw new TypeError("Only an element can be observed.");
    this.#targets.add(target);
    send({ observe: [this.#n, nodeId(target)] });
    invalidate();
  }
  unobserve(target) {
    if (this.#targets.delete(target)) send({ unobserve: [this.#n, nodeId(target)] });
  }
  disconnect() {
    this.#targets.clear();
    send({ unobserve: [this.#n] });
  }
  takeRecords() {
    return [];
  }
  deliver(list) {
    const entries = [];
    for (const [id, ...values] of list)
      for (const target of this.#targets)
        if (nodeId(target) === id) entries.push({ target, ...this.#entry(...values) });
    if (entries.length) this.#callback.call(this, entries, this);
  }
}
class IntersectionObserver extends Watcher {
  constructor(callback, options = {}) {
    const root = options.root instanceof Element ? options.root : null;
    const rootMargin = String(options.rootMargin ?? "0px");
    const thresholds = [options.threshold ?? 0]
      .flat()
      .map(Number)
      .sort((a, b) => a - b);
    super(
      "intersection",
      callback,
      { root: root && nodeId(root), rootMargin, threshold: thresholds },
      (isIntersecting, intersectionRatio, time, bounds, area, rootBounds) => ({
        isIntersecting,
        intersectionRatio,
        time,
        boundingClientRect: rectOf(bounds),
        intersectionRect: rectOf(area),
        rootBounds: rootBounds && rectOf(rootBounds),
      }),
    );
    Object.assign(this, { root, rootMargin, thresholds });
  }
}
class ResizeObserver extends Watcher {
  constructor(callback) {
    super("resize", callback, {}, (content, border, inner) => ({
      contentRect: rectOf(content),
      borderBoxSize: sizeOf(border),
      contentBoxSize: sizeOf(inner),
      devicePixelContentBoxSize: sizeOf(inner),
    }));
  }
}

// element.animate runs the browser's own animation on the drawn element. This copy keeps its
// state and hears when it ends.
const animations = new Map();
let animated = 0;
class Animation extends EventTarget {
  #n;
  #settle;
  constructor(n, target) {
    super();
    this.#n = n;
    Object.assign(this, {
      id: "",
      effect: { target },
      playState: "running",
      playbackRate: 1,
      onfinish: null,
      oncancel: null,
    });
    this.finished = new Promise((resolve, reject) => (this.#settle = { resolve, reject }));
    // As in a browser, a cancelled animation's promise is no unhandled rejection.
    this.finished.catch(() => {});
  }
  #tell(command) {
    if (animations.has(this.#n)) afterDraw({ animation: [this.#n, command] });
  }
  ended(how) {
    if (!animations.delete(this.#n)) return;
    const event = new HostEvent(how);
    if (how === "finish") {
      this.playState = "finished";
      this.#settle.resolve(this);
    } else {
      this.playState = "idle";
      this.#settle.reject(new DOMException("The animation was cancelled.", "AbortError"));
    }
    this.dispatchEvent(event);
    this["on" + how]?.call(this, event);
  }
  cancel() {
    this.#tell("cancel");
    this.ended("cancel");
  }
  finish() {
    this.#tell("finish");
    this.ended("finish");
  }
  pause() {
    if (this.playState !== "running") return;
    this.playState = "paused";
    this.#tell("pause");
  }
  play() {
    if (this.playState !== "paused") return;
    this.playState = "running";
    this.#tell("play");
  }
  reverse() {
    this.#tell("reverse");
  }
}
Object.assign(Element.prototype, {
  animate(keyframes, options) {
    const n = ++animated;
    const animation = new Animation(n, this);
    animations.set(n, animation);
    const timing = typeof options === "number" ? { duration: options } : (options ?? {});
    afterDraw({ animate: [n, nodeId(this), keyframes, timing] }, () => animation.ended("finish"));
    return animation;
  },
  getAnimations() {
    return Array.from(animations.values()).filter((animation) => animation.effect.target === this);
  },
});

// An image from a data: address is decoded here, so a canvas can draw it. No other address
// loads, as nothing reaches the network.
const imageType = Object.getPrototypeOf(document.createElement("img"));
const pictures = new WeakMap();
function load(image) {
  const src = image.getAttribute("src") ?? "";
  const known = pictures.get(image);
  if (known?.src === src) return known.ready;
  const picture = { src, bitmap: null, failed: false };
  pictures.set(image, picture);
  const current = () => pictures.get(image) === picture;
  picture.ready = (async () => {
    const parts = /^data:([^,;]*)((?:;[^,;]*)*),(.*)$/s.exec(src);
    if (!parts) throw new DOMException("Only data: images load in a page.", "EncodingError");
    const bytes = /;base64/i.test(parts[2])
      ? Uint8Array.from(atob(parts[3].replace(/\s/g, "")), (c) => c.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(parts[3]));
    return createImageBitmap(new Blob([bytes], { type: parts[1] }));
  })().then(
    (bitmap) => {
      if (!current()) return bitmap.close();
      picture.bitmap = bitmap;
      image.dispatchEvent(new Event("load"));
    },
    (error) => {
      if (!current()) return;
      picture.failed = true;
      image.dispatchEvent(new Event("error"));
      throw error;
    },
  );
  picture.ready.catch(() => {});
  return picture.ready;
}
const natural = (image, key) => pictures.get(image)?.bitmap?.[key] ?? 0;
for (const key of ["width", "height"]) {
  const reflected = Object.getOwnPropertyDescriptor(imageType, key);
  Object.defineProperty(imageType, key, {
    ...reflected,
    get() {
      return this.hasAttribute(key) ? reflected.get.call(this) : natural(this, key);
    },
  });
}
Object.defineProperties(imageType, {
  src: {
    configurable: true,
    get() {
      return this.getAttribute("src") ?? "";
    },
    set(value) {
      this.setAttribute("src", String(value));
      load(this);
    },
  },
  naturalWidth: {
    configurable: true,
    get() {
      return natural(this, "width");
    },
  },
  naturalHeight: {
    configurable: true,
    get() {
      return natural(this, "height");
    },
  },
  complete: {
    configurable: true,
    get() {
      const picture = pictures.get(this);
      return !this.getAttribute("src") || !!picture?.bitmap || !!picture?.failed;
    },
  },
});
imageType.decode = function () {
  return load(this);
};
for (const image of document.querySelectorAll("img[src]")) load(image);
// What a canvas can draw from: a decoded image, another canvas, or the page's own bitmap.
function drawable(image) {
  if (surfaces.has(image)) return surfaces.get(image);
  if (!(image instanceof imageType.constructor)) return image;
  const picture = pictures.get(image);
  if (!picture?.bitmap) load(image);
  return picture?.bitmap ?? null;
}
Object.assign(env, { IntersectionObserver, ResizeObserver, Animation });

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
    const copy = async () => {
      if (!this.isConnected) {
        surfaces.delete(this);
        return;
      }
      if (nodes.has(nodeId(this))) {
        const bitmap = await createImageBitmap(surface);
        send({ bitmap, id: nodeId(this) }, [bitmap]);
      }
      setTimeout(copy, 33);
    };
    setTimeout(copy, 33);
    const context = surface.getContext(type, options);
    // An image still loading draws nothing, as in a browser.
    const { drawImage, createPattern } = context;
    context.drawImage = function (image, ...rest) {
      const from = drawable(image);
      if (from) drawImage.call(this, from, ...rest);
    };
    context.createPattern = function (image, repetition) {
      const from = drawable(image);
      return from ? createPattern.call(this, from, repetition) : null;
    };
  }
  return surface.getContext(type, options);
};
for (const name of ["Worker", "SharedWorker", "importScripts", "BroadcastChannel"]) {
  Object.defineProperty(env, name, { value: undefined, configurable: false });
}
for (const name of [
  "HTMLIFrameElement",
  "HTMLImageElement",
  "Image",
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
// While the page starts, an error is the page failing, and the person is told. A page is still
// starting after its scripts end, until the person first uses it or two seconds pass: React
// draws its first view in a later task, an async start has yet to run, and a page may hold its
// start back on a timer. After that an error is one handler or timer failing, and the page
// carries on as it would in a browser. A preview reports both, and waits for the start to end.
const STARTED_AFTER_MS = 2000;
let started = false;
const start = () => {
  if (started) return;
  started = true;
  send({ started: true });
};
const failed = (event, reason) => {
  event.preventDefault();
  if (started) console.error(reason);
  else stopped(reason);
};
// React takes its whole view down when an error goes uncaught, so that is never one handler
// failing. The compiled page hands React's report to this, with the components it passed
// through, innermost first.
const components = (stack) =>
  Array.from(
    String(stack ?? "").matchAll(/^\s*at ([A-Z][\w$.]*)/gm),
    ([, name]) => "\n    in " + name,
  )
    .slice(0, 8)
    .join("");
env.pageFailed = (error, stack) =>
  stopped((String(error?.message ?? error) || "The page stopped.") + components(stack));
env.addEventListener("error", (event) => failed(event, event.message));
env.addEventListener("unhandledrejection", (event) => failed(event, event.reason));
env.addEventListener("message", ({ data }) => {
  if (typeof data.resting === "boolean") return restTimers?.(data.resting);
  const interaction = /^(pointerdown|mousedown|click|keydown|input|change)$/.test(data.type);
  if (asApp && (data.ping || interaction)) env.pageApp.checkDay?.();
  if (data.idle) return send({ idle: data.idle });
  if (data.ping) {
    send({ pong: true });
    return;
  }
  if (data.appRecords || data.appReply || "appConnected" in data) return told(data);
  if (data.boxes) {
    frames = new Map(
      data.boxes.map(([id, x, y, width, height, hit, layer]) => [
        id,
        { ...rectOf([x, y, width, height]), hit, layer },
      ]),
    );
    return;
  }
  if (data.observed) {
    watchers.get(data.observed[0])?.deliver(data.observed[1]);
    return;
  }
  if (data.animationEnd) {
    animations.get(data.animationEnd[0])?.ended(data.animationEnd[1]);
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
  if (interaction) start();
  const pointer = /^pointer/.test(data.type) ? data.props?.pointerId : undefined;
  if (data.type === "pointerdown") down.add(pointer);
  const held = captures.get(pointer);
  const node = held?.isConnected ? held : nodes.get(data.id);
  // A lifted pointer lets go of its own capture only.
  const lift = () => {
    if (!/^pointer(up|cancel)$/.test(data.type)) return;
    down.delete(pointer);
    lose(pointer);
  };
  if (!node) return lift();
  // A keyup can still carry the value that the page cleared on keydown.
  if (data.value !== undefined && node.localName !== "select" && data.edit !== edits.get(node))
    userEdit(node, "value", data.value);
  if (data.edit !== undefined) edits.set(node, data.edit);
  if (Array.isArray(data.scroll)) scrolled.set(node, data.scroll);
  if (data.type === "focusin") active = node;
  if (data.type === "focusout" && active === node) active = null;
  if (data.checked !== undefined) {
    if (node.type === "radio" && data.checked && node.name)
      for (const other of document.querySelectorAll('input[type="radio"]')) {
        if (other === node || other.name !== node.name) continue;
        if (other.closest("form") !== node.closest("form")) continue;
        if (data.edit !== undefined) edits.set(other, data.edit);
        userEdit(other, "checked", false);
      }
    userEdit(node, "checked", data.checked);
  }
  // Every option the person has chosen, so a multiple select gives them all.
  if (node.localName === "select" && Array.isArray(data.selected))
    choose(node, new Set(data.selected));
  // These stay on their element in a browser.
  const bubbles = !/^(mouseenter|mouseleave|scroll)$/.test(data.type);
  const event = new (kindOf(data.type))(data.type, {
    bubbles,
    cancelable: true,
    ...data.props,
  });
  // A write after an await or from another control does not belong to this edit.
  if (data.type === "input" || data.type === "change")
    savingField = { field: data.id, edit: data.edit };
  else if (data.type === "click") savingField = data.toggle;
  try {
    node.dispatchEvent(event);
    if (bubbles && !event.cancelBubble)
      env.dispatchEvent(Object.assign(new HostEvent(data.type, { cancelable: true }), data.props));
  } finally {
    if (savingField) sendGiven();
    savingField = undefined;
    lift();
    // Mouse movement can be frequent even on a static page. Mutations already
    // schedule a paint. A control edit may change a property without a mutation.
    if (data.value !== undefined || data.type === "click") invalidate();
  }
});
// The frame may send no form, and its browser then fires no submit event either. What a press of
// the form's button or Enter in a field does is done here instead, so a page's own handler runs.
const submits = 'button:not([type]),button[type="submit"],input[type="submit"]';
// `:disabled` doesn't know a disabled fieldset here.
const isOff = (button) => button.hasAttribute("disabled") || button.closest("fieldset[disabled]");
// A listener higher up can still cancel the action. Stopping propagation alone does not.
const dispatch = Element.prototype.dispatchEvent;
Element.prototype.dispatchEvent = function (event) {
  const allowed = dispatch.call(this, event);
  if (!allowed) return false;
  if (event.type === "click") {
    const button = this.closest(submits);
    const form = button?.closest("form");
    if (form && !isOff(button))
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  } else if (
    event.type === "keydown" &&
    this.localName === "input" &&
    !/^(button|submit|reset)$/.test(this.type) &&
    event.key === "Enter" &&
    !event.isComposing &&
    // A held key adds one entry, not many.
    !event.repeat
  ) {
    const form = this.closest("form");
    const button = form?.querySelector(submits);
    if (button) {
      if (!isOff(button)) button.click();
    } else form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  }
  return true;
};
env.pageMounted = () => {
  document.dispatchEvent(new Event("DOMContentLoaded"));
  env.dispatchEvent(new HostEvent("load"));
  setTimeout(start, STARTED_AFTER_MS);
  invalidate();
};
invalidate();
