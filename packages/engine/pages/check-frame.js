// Runs beside display.js in the engine's own check of an app (tools/app-check.ts), and nowhere
// else: no one but the frame itself can look at what is drawn in it. It measures and never changes
// anything. Each finding is what is wrong, where, by how much, and what puts it right.
(() => {
  const TOUCH = 44;
  const CONTROLS =
    "button,input,select,textarea,summary,[role=button],[role=tab],[role=switch],[role=checkbox],[role=radio],[role=slider],[role=menuitem]";
  let changed = performance.now();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const words = (text) =>
    String(text ?? "")
      .replace(/\s+/g, " ")
      .trim();
  const short = (text) => (text.length > 40 ? text.slice(0, 40) + "..." : text);
  const round = (n) => Math.round(n * 10) / 10;

  // As its bot finds it in the source.
  const written = (el) => {
    const id = el.id ? "#" + el.id : "";
    const kind = el.localName === "input" ? `[type=${el.type}]` : "";
    const classes = Array.from(el.classList, (name) => "." + name).join("");
    const text = short(
      el.getAttribute("aria-label") || words(el.textContent) || el.placeholder || "",
    );
    return `<${el.localName}${kind}${id}${classes}>` + (text ? ` "${text}"` : "");
  };
  const isShown = (el) => {
    const { width, height } = el.getBoundingClientRect();
    return width > 0 && height > 0 && el.checkVisibility({ visibilityProperty: true });
  };
  const nameOf = (el) => {
    const by = (el.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => words(document.getElementById(id)?.textContent));
    const inside = Array.from(el.querySelectorAll("[aria-label],img[alt],svg title"), (each) =>
      words(each.getAttribute("aria-label") ?? each.alt ?? each.textContent),
    );
    const labels = Array.from(el.labels ?? [], (label) => words(label.textContent));
    const own = el.matches("input[type=button]")
      ? [words(el.value)]
      : /^(input|select|textarea)$/.test(el.localName)
        ? []
        : [words(el.textContent)];
    return [words(el.getAttribute("aria-label")), ...by, ...labels, ...own, ...inside, el.title]
      .filter(Boolean)
      .join(" ");
  };

  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  paint.canvas.width = paint.canvas.height = 1;
  const colors = new Map();
  /** Any CSS color as [red, green, blue, alpha]. */
  const rgba = (color) => {
    if (!colors.has(color)) {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
      colors.set(color, [r, g, b, a / 255]);
    }
    return colors.get(color);
  };
  const over = ([r, g, b, a], [x, y, z]) => [
    r * a + x * (1 - a),
    g * a + y * (1 - a),
    b * a + z * (1 - a),
  ];
  const light = (color) => {
    const [r, g, b] = color.map((n) =>
      n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  };
  const hex = (color) =>
    "#" + color.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("");
  /** The nearest color of the same hue that can be read on `back`. */
  const readable = (color, back, needed) => {
    const end = contrast([0, 0, 0], back) > contrast([255, 255, 255], back) ? 0 : 255;
    for (let part = 0.05; part < 1; part += 0.05) {
      const next = color.map((n) => n + (end - n) * part);
      if (contrast(next, back) >= needed + 0.1) return hex(next);
    }
    return hex([end, end, end]);
  };
  /** What is behind the element, or null when it isn't one plain color. */
  const behind = (el, canvas) => {
    const layers = [];
    for (let at = el; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.backgroundImage !== "none" || style.filter !== "none") return null;
      // An element drawn over others by its place can have anything behind it.
      if (at !== el && Number(style.opacity) < 1) return null;
      const color = rgba(style.backgroundColor);
      if (color[3] > 0) layers.push(color);
      if (color[3] === 1) break;
    }
    return layers.reduceRight((under, layer) => over(layer, under), canvas);
  };
  /** Whether something that isn't around the element is drawn under its middle. */
  const isOverOther = (el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return document
      .elementsFromPoint(x + width / 2, y + height / 2)
      .some((other) => !other.contains(el) && !el.contains(other));
  };

  function inspect({ touch, dark, canvas }) {
    const found = [];
    const say = (rule, what, fix) => found.push({ rule, what, fix });

    const wide = document.documentElement.scrollWidth;
    if (wide > innerWidth + 1) {
      const isCut = (el) => {
        for (let at = el.parentElement; at && at !== document.body; at = at.parentElement)
          if (getComputedStyle(at).overflowX !== "visible") return true;
        return false;
      };
      const past = Array.from(document.body.querySelectorAll("*")).filter(
        (el) => isShown(el) && el.getBoundingClientRect().right > innerWidth + 1 && !isCut(el),
      );
      const ends = past.filter((el) => !past.some((other) => other !== el && el.contains(other)));
      const at = ends[0]
        ? `${written(ends[0])} reaches ${Math.round(ends[0].getBoundingClientRect().right)} px`
        : `it is ${wide} px wide`;
      say(
        "wide",
        `The page scrolls sideways: ${at} of ${innerWidth}`,
        "let it wrap or shrink (flex-wrap, min-width: 0, minmax(0, 1fr)), or scroll in a box of its own",
      );
    }

    for (const el of document.querySelectorAll(CONTROLS)) {
      if (!isShown(el) || el.closest("[aria-hidden=true],[inert]")) continue;
      if (!nameOf(el))
        say(
          "name",
          `${written(el)} has no name`,
          /^(input|select|textarea)$/.test(el.localName)
            ? "put it in a <label> with its words, or give it aria-label; a placeholder is no name"
            : "give it words or aria-label",
        );
      const typed =
        /^(select|textarea)$/.test(el.localName) ||
        (el.localName === "input" && !/^(checkbox|radio|range|button|color)$/.test(el.type));
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (typed && size < 16)
        say(
          "zoom",
          `${written(el)} has ${round(size)} px text`,
          "an iPhone zooms the page when a field under 16 px is tapped: use font-size 16px",
        );
      if (!touch) continue;
      // A tap on its label is a tap on a checkbox.
      const boxes = [el, ...(typed ? [] : (el.labels ?? []))]
        .filter(isShown)
        .map((each) => each.getBoundingClientRect());
      const width =
        Math.max(...boxes.map((box) => box.right)) - Math.min(...boxes.map((box) => box.left));
      const height =
        Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top));
      if (Math.min(width, height) < TOUCH - 0.5)
        say(
          "touch",
          `${written(el)} is ${round(width)} by ${round(height)} px`,
          `make it at least ${TOUCH} by ${TOUCH}: min-height, min-width or padding`,
        );
    }

    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const pairs = new Set();
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      const el = text.parentElement;
      if (!text.data.trim() || !isShown(el)) continue;
      if (el.closest(":disabled,[aria-disabled=true],[aria-hidden=true],option,style,title,desc"))
        continue;
      const style = getComputedStyle(el);
      const drawn = el.namespaceURI.endsWith("svg") ? style.fill : style.color;
      if (!/^(rgb|hsl|color|lab|lch|oklab|oklch)/.test(drawn)) continue;
      const back = behind(el, canvas);
      if (!back || isOverOther(el)) continue;
      const [r, g, b, a] = rgba(drawn);
      const front = over([r, g, b, a * Number(style.opacity)], back);
      const px = parseFloat(style.fontSize);
      const needed = px >= 24 || (px >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
      const ratio = contrast(front, back);
      const pair = hex(front) + hex(back) + needed;
      if (ratio >= needed || pairs.has(pair)) continue;
      pairs.add(pair);
      say(
        "contrast",
        `${written(el)} is ${hex(front)} on ${hex(back)} in ${dark ? "dark" : "light"}, ${round(ratio)}:1`,
        `needs ${needed}:1, such as ${readable(front, back, needed)}`,
      );
    }
    return found;
  }

  new MutationObserver(() => (changed = performance.now())).observe(document.documentElement, {
    ...{ subtree: true, childList: true, attributes: true, characterData: true },
  });
  window.addEventListener("message", async ({ source, data }) => {
    if (source !== parent || !data?.inspectPage) return;
    const by = performance.now() + 1500;
    while (performance.now() - changed < 150 && performance.now() < by) await sleep(25);
    parent.postMessage({ inspected: inspect(data.inspectPage) }, "*");
  });
})();
