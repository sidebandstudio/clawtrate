// The only script permitted in the opaque display frame. It is hashed by the build.
// Never insert markup from the worker. Only draw known elements and inert attributes.
(() => {
  if (window.parent === window) return;
  const html = new Set(
    "a abbr address article aside b bdi bdo blockquote br button canvas caption cite code col colgroup data dd details div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i img input kbd label legend li main mark meter nav ol optgroup option output p picture pre progress q rp rt ruby s samp section select small span strong style sub summary sup table tbody td textarea tfoot th thead time tr u ul wbr".split(
      " ",
    ),
  );
  const svg = new Set(
    "svg g path rect circle line ellipse polyline polygon text tspan title desc defs linearGradient radialGradient stop clipPath mask pattern filter feGaussianBlur feColorMatrix feOffset feMerge feMergeNode".split(
      " ",
    ),
  );
  const svgNames = new Map(Array.from(svg, (name) => [name.toLowerCase(), name]));
  const attrs = new Set(
    "id class style role title lang dir tabindex hidden disabled checked selected placeholder value min max step rows cols rowspan colspan scope for multiple required readonly open width height alt draggable spellcheck inputmode autocomplete d x y x1 x2 y1 y2 cx cy dx dy r rx ry fx fy fill stroke opacity transform viewBox preserveAspectRatio points pathLength offset filter mask clip-path clipPathUnits gradientUnits gradientTransform stdDeviation in in2 result values vector-effect text-anchor dominant-baseline".split(
      " ",
    ),
  );
  const tell = (data) => parent.postMessage({ clawtratePage: true, ...data }, "*");
  const body = document.body;
  const sheet = document.createElement("style");
  document.head.append(sheet);
  let worker = null;
  let timeout;
  // Suspended windows can miss minutes of wall time between two ticks.
  // Count unanswered messages instead of treating a wake as a hung page.
  let unanswered = 0;
  let ready = false;
  let url;
  let serial = 0;
  let total = 0;
  let logs = 0;
  let errors = 0;
  let painted;
  const identity = new WeakMap();
  let nodes = new Map();
  const stop = (reason) => {
    clearInterval(timeout);
    worker?.terminate();
    worker = null;
    if (url) URL.revokeObjectURL(url);
    if (reason) tell({ error: String(reason).slice(0, 320) });
  };
  function update(node, values, tag) {
    const keep = new Map();
    for (const [name, value] of values) {
      if (typeof value !== "string" || typeof name !== "string") continue;
      if (
        name === "name" &&
        tag === "input" &&
        values.some(([key, kind]) => key === "type" && kind === "radio")
      )
        keep.set(name, value);
      if (
        name === "type" &&
        tag === "input" &&
        /^(button|checkbox|color|date|number|radio|range|search|text)$/i.test(value)
      )
        keep.set(name, value);
      if (
        name === "src" &&
        tag === "img" &&
        /^data:image\/(png|jpe?g|webp|gif|avif|svg\+xml)[;,]/i.test(value)
      )
        keep.set(name, value);
      if (attrs.has(name) || /^(aria|data|stroke|fill|font|stop)-[\w-]+$/.test(name))
        keep.set(name, value);
    }
    if (tag === "button") keep.set("type", "button");
    if (tag === "input" || tag === "form") keep.set("autocomplete", "off");
    for (const attr of Array.from(node.attributes))
      if (!keep.has(attr.name)) node.removeAttribute(attr.name);
    for (const [name, value] of keep)
      if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }
  function draw(json) {
    const [styles, root] = JSON.parse(json);
    if (typeof styles !== "string" || root?.[1] !== "body") throw Error();
    const next = new Map();
    let count = 0;
    function visit(item, depth, inSvg) {
      if (++count > 5000 || depth > 64) throw Error();
      if (typeof item === "string") return document.createTextNode(item);
      const [id, rawTag, values, children, fields] = item;
      const tag = inSvg ? svgNames.get(rawTag.toLowerCase()) : rawTag;
      if (!Number.isSafeInteger(id) || next.has(id)) throw Error();
      const vector = inSvg || tag === "svg";
      if (depth > 0 && !(vector ? svg : html).has(tag)) return null;
      const old = nodes.get(id);
      const el =
        depth === 0
          ? body
          : old?.localName === tag
            ? old
            : vector
              ? document.createElementNS("http://www.w3.org/2000/svg", tag)
              : document.createElement(tag);
      next.set(id, el);
      identity.set(el, id);
      update(el, values, tag);
      let position = el.firstChild;
      for (const child of children) {
        if (typeof child === "string" && position?.nodeType === 3) {
          if (position.data !== child) position.data = child;
          position = position.nextSibling;
          continue;
        }
        const node = visit(child, depth + 1, vector);
        if (!node) continue;
        if (node !== position) el.insertBefore(node, position);
        else position = position.nextSibling;
      }
      while (position) {
        const following = position.nextSibling;
        el.removeChild(position);
        position = following;
      }
      if (fields && (tag === "input" || tag === "select" || tag === "textarea")) {
        if (typeof fields[0] === "string" && el.value !== fields[0]) el.value = fields[0];
        if (tag === "input" && /^(checkbox|radio)$/.test(el.type)) el.checked = !!fields[1];
      }
      return el;
    }
    if (sheet.textContent !== styles) sheet.textContent = styles;
    visit(root, 0, false);
    nodes = next;
    cancelAnimationFrame(painted);
    painted = requestAnimationFrame(measure);
  }
  let lastHeight = 0;
  let sentBoxes = "";
  let lastWide = false;
  let resizes = 0;
  const measure = () => {
    if (!worker || !nodes.size) return;
    const rect = body.getBoundingClientRect();
    const full = Math.ceil(rect.bottom + parseFloat(getComputedStyle(body).marginBottom || "0"));
    // The frame is made as tall as its page, so it scrolls only past the limit. A scrollbar
    // that takes room would narrow the page and change the height being measured.
    document.documentElement.style.overflowY = full > 16000 ? "auto" : "";
    const height = Math.min(16000, Math.max(80, full));
    const wide = document.documentElement.scrollWidth > innerWidth + 1;
    if (height !== lastHeight || lastWide !== wide || !ready) {
      if (++resizes > 45) return stop("Avoid viewport-relative or animated page heights.");
      lastWide = wide;
      lastHeight = height;
      ready = true;
      tell({ height, wide });
    }
    // Every element's box, so the page can ask where anything is. Sent only when one moved.
    const boxes = [];
    for (const [id, node] of nodes) {
      if (boxes.length >= 1500) break;
      const at = node.getBoundingClientRect();
      boxes.push([id, ...[at.x, at.y, at.width, at.height].map((n) => Math.round(n * 10) / 10)]);
    }
    const next = JSON.stringify(boxes);
    if (next !== sentBoxes) {
      sentBoxes = next;
      worker.postMessage({ boxes });
    }
  };
  new ResizeObserver(measure).observe(body);
  window.addEventListener("resize", () => {
    worker?.postMessage({ width: innerWidth, height: innerHeight });
    measure();
  });
  document.addEventListener("submit", (event) => event.preventDefault());
  for (const type of [
    "click",
    "dblclick",
    "input",
    "change",
    "keydown",
    "keyup",
    "submit",
    "mousedown",
    "mouseup",
    "mousemove",
    "pointerdown",
    "pointerup",
    "pointermove",
    "pointercancel",
    "mouseover",
    "mouseout",
    "focusin",
    "focusout",
  ]) {
    document.addEventListener(
      type,
      (event) => {
        if (event.key === "Escape") {
          tell({ escape: true });
          return;
        }
        const target = event.target;
        const id = identity.get(target);
        if (!id || !worker) return;
        const props = {};
        for (const key of [
          "key",
          "code",
          "altKey",
          "ctrlKey",
          "shiftKey",
          "metaKey",
          "button",
          "buttons",
          "clientX",
          "clientY",
          "offsetX",
          "offsetY",
          "pointerId",
          "pointerType",
        ])
          if (key in event) props[key] = event[key];
        worker.postMessage({
          type,
          id,
          props,
          ...(/^(input|select|textarea)$/.test(target.localName)
            ? { value: target.value, checked: target.checked }
            : {}),
        });
      },
      true,
    );
  }
  function start(data) {
    // A previously sent HTML file can be a fragment with no document shell.
    const source = /<html[\s>]/i.test(data.source)
      ? data.source
      : "<html><body>" + data.source + "</body></html>";
    const template = document.createElement("template");
    template.innerHTML = source;
    const scripts = Array.from(template.content.querySelectorAll("script")).filter(
      (node) => !node.type || /^(text|application)\/javascript$/i.test(node.type),
    );
    const input = {
      source,
      width: innerWidth,
      height: innerHeight,
      dark: data.dark,
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
    };
    if (
      template.content.querySelector('script[src],script[type="module"],link[rel="stylesheet"]')
    ) {
      tell({
        log: "External stylesheets, scripts and modules are disabled. Inline your CSS and use classic scripts.",
        level: "error",
      });
    }
    const code = [
      "globalThis.pageInput=" + JSON.stringify(input) + ";",
      data.runtime,
      ...scripts.map((node) => node.textContent),
      "pageMounted();",
      data.check || "",
    ].join("\n;\n");
    url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    worker = new Worker(url);
    worker.onerror = (event) => stop(event.message || "The page stopped.");
    worker.onmessage = ({ data: msg }) => {
      if (!worker || !msg) return;
      if (++total > 1500) return stop("Too many updates.");
      if (msg.pong) {
        unanswered = 0;
        return;
      }
      if (msg.failure) return stop(msg.failure);
      // Errors have their own allowance, so a talkative page cannot crowd one out.
      if (typeof msg.log === "string" && (msg.level === "error" ? errors++ : logs++) < 20)
        tell({ log: msg.log.slice(0, 500), level: msg.level === "error" ? "error" : "log" });
      if (msg.focus) nodes.get(msg.focus)?.focus({ preventScroll: true });
      if (msg.bitmap instanceof ImageBitmap) {
        const canvas = nodes.get(msg.id);
        if (canvas instanceof HTMLCanvasElement)
          canvas.getContext("bitmaprenderer").transferFromImageBitmap(msg.bitmap);
        else msg.bitmap.close();
      }
      if (typeof msg.tree === "string") {
        try {
          if (msg.tree.length > 1500000) throw Error();
          if (msg.tree !== serial) {
            draw(msg.tree);
            serial = msg.tree;
          }
        } catch {
          stop("The page could not be drawn.");
        }
      }
    };
    timeout = setInterval(() => {
      total = 0;
      resizes = 0;
      if (++unanswered > 5) stop("This page stopped responding.");
      else worker?.postMessage({ ping: true });
    }, 1000);
  }
  let started = false;
  window.addEventListener("message", (event) => {
    if (event.source !== parent || !event.data?.openPage) return;
    const data = event.data;
    if (data.stop) {
      stop();
      return;
    }
    for (const [key, value] of Object.entries(data.theme || {}))
      if (/^--[a-z-]+$/.test(key)) document.documentElement.style.setProperty(key, value);
    document.documentElement.style.colorScheme = data.dark ? "dark" : "light";
    if (started) {
      worker?.postMessage({ dark: data.dark });
      return;
    }
    started = true;
    try {
      start(data);
    } catch {
      stop("This browser could not start the page.");
    }
  });
  window.addEventListener("pagehide", () => stop());
  tell({ listening: true });
})();
