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
  // The check of a page's values (#3918): at most 1,000 keys and 32 KiB of UTF-8, keys and values
  // together, each entry exactly a key and a value of text. Anything else is null. It is written the
  // same in worker.js, display.js and packages/core/src/page-merge.ts, and
  // packages/ui/test/page-values.test.ts holds the three to one table of cases.
  // The worker holds no more than it allows, so what it sends passes; anything that doesn't is
  // passed on as nothing, never as an empty set.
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
  const MAX_APP_OPS = 50;
  // As many as the app itself takes from one press (`MOST_WRITES` in packages/core/src/app-session.ts).
  const MOST_WRITES = 200;
  const MAX_APP_WRITE_BYTES = 3 * 1024 * 1024;
  // What a page opened as an app asks of its records (#6634): each change rebuilt from the
  // fields its kind has, its values plain and short. Null is anything else. The host checks it all
  // again (packages/core/src/app-session.ts), and says which app it is.
  const appWriteOf = (write, refuse) => {
    const plain = (values) => {
      if (values === null || typeof values !== "object" || Array.isArray(values)) return null;
      const entries = Object.entries(values);
      const fits = ([key, value]) =>
        /^[a-z][a-zA-Z0-9]{0,39}$/.test(key) &&
        (value === null ||
          typeof value === "boolean" ||
          Number.isFinite(value) ||
          (typeof value === "string" && value.length <= 4000));
      if (entries.length > 40) return null;
      if (entries.every(fits)) return Object.fromEntries(entries);
      if (entries.some(([, v]) => typeof v === "string" && v.length > 4000)) refuse("long");
      return null;
    };
    const name = (value) => typeof value === "string" && value.length > 0 && value.length <= 64;
    if (!Array.isArray(write.ops) || write.ops.length < 1 || write.ops.length > MAX_APP_OPS)
      return null;
    const ops = [];
    for (const each of write.ops) {
      const { op, id, collection } = each ?? {};
      if (op === "add") {
        const values = plain(each.values);
        if (!values || !name(collection)) return null;
        ops.push({ op, collection, values });
      } else if (op === "update") {
        const set = plain(each.set);
        const seen = each.seen === undefined ? undefined : plain(each.seen);
        if (!set || seen === null || !name(id)) return null;
        if (collection !== undefined && !name(collection)) return null;
        const list = collection === undefined ? {} : { collection };
        ops.push({ op, id, set, ...list, ...(seen && { seen }) });
      } else if (op === "remove" && name(id)) {
        const { revision } = each;
        if (collection !== undefined && !name(collection)) return null;
        if (revision === undefined) ops.push({ op, id, ...(collection && { collection }) });
        else if (name(collection) && Number.isSafeInteger(revision) && revision > 0)
          ops.push({ op, id, collection, revision });
        else return null;
      } else return null;
    }
    if (new TextEncoder().encode(JSON.stringify(ops)).length > MAX_APP_WRITE_BYTES) {
      refuse("total");
      return null;
    }
    return { n: write.n, ops };
  };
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
  // Whether the host opened the page as an app, and what it has written since the last tick.
  let asApp = false;
  let synced = false;
  let idle;
  let editing = false;
  let pointerDown = false;

  // Blur can be the start of a click. Wait for the worker to handle that click and flush storage.
  function edit(type) {
    if (type === "pointerdown") pointerDown = true;
    if (type === "pointerup" || type === "pointercancel") pointerDown = false;
    if (!editing) tell({ editing: true });
    editing = true;
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (
        pointerDown ||
        (!editedFields.size &&
          document.activeElement?.matches(
            "textarea,select,input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=reset])",
          ))
      )
        return;
      worker?.postMessage({ idle });
    }, 100);
  }
  let writes = 0;
  // The host gives the page a place of one size, which it fills and scrolls in.
  let fills = false;
  let fillStyle;
  let resting = false;
  let errors = 0;
  let painted;
  const identity = new WeakMap();
  // A paint already on its way from the worker must not undo a newer keystroke.
  const edits = new WeakMap();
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
    // It stays one if the page shows its words later.
    if (tag === "input" && values.some(([key, kind]) => key === "type" && /^password$/i.test(kind)))
      passwords.add(node);
    if (tag === "button") keep.set("type", "button");
    if (tag === "input" || tag === "form") keep.set("autocomplete", "off");
    for (const attr of Array.from(node.attributes))
      if (!keep.has(attr.name)) node.removeAttribute(attr.name);
    for (const [name, value] of keep)
      if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }
  // Only the display sees browser edits. A worker's redraw can clear a field or remove it,
  // but cannot report an edit. Keep comparisons here.
  const originalFields = new WeakMap();
  let keepsValues = false;
  let wrote = false;
  const choice = 'select,input[type=checkbox],input[type=radio],[role="switch"]';
  // A page can clear an Add field itself. The person typing the same value is still an edit.
  const editedFields = new Map();
  const savingFields = new Map();
  function fieldState(field) {
    if (field.type === "checkbox" || field.type === "radio") return field.checked;
    if (field.localName === "select" && field.multiple)
      return Array.from(field.selectedOptions, (option) => option.index).join(",");
    if (/^(input|textarea|select)$/.test(field.localName)) return field.value;
    return field.getAttribute("aria-checked");
  }
  function fieldKey(field) {
    const kind = field.matches('[role="switch"]:not(input)') ? "switch" : field.type;
    return kind + ":" + fieldState(field);
  }
  function observeField(field) {
    if (!editedFields.has(field)) originalFields.set(field, fieldState(field));
  }
  function sameGroup(field, other) {
    return (
      field.type === "radio" &&
      field.name &&
      other?.type === "radio" &&
      field.name === other.name &&
      field.form === other.form
    );
  }
  function checkFields(saved, resetForm) {
    if (!editedFields.size) return;
    for (const [field, typed] of editedFields) {
      // A partial number such as "-" still shows in the field, but its value is empty.
      if (field.isConnected && field.type === "number" && field.validity.badInput) continue;
      const now = fieldState(field);
      if (
        field === saved ||
        sameGroup(field, saved) ||
        !field.isConnected ||
        (!keepsValues &&
          ((resetForm && field.form === resetForm) || (now === "" && typed !== ""))) ||
        (now === originalFields.get(field) && (!wrote || now !== typed || field.matches(choice)))
      ) {
        editedFields.delete(field);
        observeField(field);
      } else if (typed !== now) editedFields.set(field, undefined);
    }
    tellTyped();
    if (!editedFields.size) tell({ edited: false });
  }
  // What stands in those fields goes to the host too, never to the page. If the page has to start
  // over, the person can still copy it.
  let toldTyped = "[]";
  const passwords = new WeakSet();
  function labelOf(field) {
    const named = field.labels?.[0]?.cloneNode(true);
    for (const control of named?.querySelectorAll("input,select,textarea") ?? []) control.remove();
    return (
      field.getAttribute("aria-label") ||
      named?.textContent ||
      field.getAttribute("placeholder") ||
      ""
    )
      .trim()
      .slice(0, 80);
  }
  function covered(field) {
    const style =
      typeof getComputedStyle === "function" && getComputedStyle(field).webkitTextSecurity;
    if (style && style !== "none") passwords.add(field);
    return passwords.has(field);
  }
  // Remember a step after its controls leave, without holding on to their DOM.
  let copyLimit = 0;
  const wordsSeen = new Map();
  const marks = new WeakMap();
  const typedAt = new WeakMap();
  let serialForm = 0;
  let seenChars = 0;
  // A covered value may come back in another field. Remember it even after its label
  // goes, without keeping old passwords. A collision can only cover extra text.
  const coveredBefore = new Uint8Array(65536);
  function slotOf(words) {
    let slot = 0;
    for (let i = 0; i < words.length; i++) slot = (31 * slot + words.charCodeAt(i)) & 65535;
    return slot;
  }
  function forgetWords(words) {
    wordsSeen.delete(words);
    seenChars -= words.length;
  }
  function clearMark(field) {
    const mark = marks.get(field);
    if (mark) mark.gone = true;
    marks.delete(field);
  }
  function remember(field) {
    if (!copyLimit || !originalFields.has(field)) return;
    const number = field.type === "number" && Number.isFinite(field.valueAsNumber);
    const words = number ? String(field.valueAsNumber) : field.value?.trim();
    if (!words) return clearMark(field);
    if (!marks.has(field)) marks.set(field, {});
    const mark = marks.get(field);
    // Keep the current and previous value for an edit still on its way from the worker.
    if (words !== mark.current) {
      if (wordsSeen.get(mark.previous)?.mark === mark) forgetWords(mark.previous);
      mark.previous = mark.current;
      mark.current = words;
    }
    if (!wordsSeen.has(words)) seenChars += words.length;
    if (covered(field)) coveredBefore[slotOf(words)] = 1;
    wordsSeen.set(words, { label: labelOf(field), number, picked: field.matches(choice), mark });
    while (wordsSeen.size > 4000 || seenChars > copyLimit)
      forgetWords(wordsSeen.keys().next().value);
  }
  // Use only the submitted values, never a search box or another unfinished form.
  function entryOf(ops, field) {
    if (!copyLimit || !Array.isArray(ops)) return;
    const fields = [];
    let chars = 0;
    const sources = new Set();
    if (marks.has(field) && !field.matches(choice)) sources.add(marks.get(field));
    let input;
    for (const op of ops) {
      const values = op?.op === "add" ? op.values : op?.op === "update" ? op.set : null;
      if (!values || typeof values !== "object") continue;
      for (const value of Object.values(values)) {
        const words = Number.isFinite(value) ? String(value) : value;
        if (typeof words !== "string" || !words.trim()) continue;
        const known = wordsSeen.get(words.trim());
        if (typeof value === "number" && !known?.number) continue;
        if (known && !known.picked) sources.add(known.mark);
        if (field?.value && editedFields.has(field) && words.includes(field.value))
          input = typedAt.get(field);
        if ((chars += words.length) > copyLimit || fields.length >= 4000)
          return { fields: null, form: 0 };
        fields.push([
          known?.label ?? "",
          words,
          !!known?.picked,
          ...(!known || coveredBefore[slotOf(words.trim())] ? [true] : []),
        ]);
      }
    }
    if (!fields.length) return;
    // Only the same live controls, none cleared since, can replace a refused entry.
    const controls = [...sources];
    let group = controls[0]?.group;
    if (
      group?.count !== controls.length ||
      controls.some((mark) => mark.gone || mark.group !== group)
    ) {
      group = { count: controls.length, id: ++serialForm };
      for (const mark of controls) mark.group = group;
    }
    return { fields, form: group.id, input };
  }
  function tellTyped(limit = 200000) {
    const typed = [];
    let chars = 0;
    for (const field of editedFields.keys()) {
      const picks =
        !/^(input|textarea)$/.test(field.localName) || /^(checkbox|radio)$/.test(field.type);
      const state = fieldState(field);
      const words =
        field.localName === "select"
          ? Array.from(field.selectedOptions, (option) => option.textContent.trim()).join(", ")
          : picks
            ? state === true || state === "true"
              ? "On"
              : field.type === "radio"
                ? ""
                : "Off"
            : state;
      if (!field.isConnected || !words.trim()) continue;
      chars += words.length;
      typedAt.set(field, typed.length);
      typed.push([labelOf(field), words, picks, ...(covered(field) ? [true] : [])]);
    }
    const next = chars > limit ? null : typed;
    const now = JSON.stringify(next);
    if (now === toldTyped) return;
    toldTyped = now;
    tell({ typed: next });
  }
  function editField(event) {
    if (!event.isTrusted) return;
    const toggle = event.type === "click";
    const field = toggle ? event.target.closest?.('[role="switch"]:not(input)') : event.target;
    if (!originalFields.has(field)) return;
    if (field.type === "radio" && field.name)
      for (const other of body.querySelectorAll('input[type="radio"]'))
        if (sameGroup(field, other)) editedFields.set(other, undefined);
    remember(field);
    editedFields.set(field, fieldState(field));
    // A custom switch changes on the worker's next draw. Native fields have changed already.
    if (!toggle) checkFields();
    if (editedFields.has(field)) tell({ edited: true });
    tellTyped();
  }
  function draw(json) {
    const [styles, root] = JSON.parse(json);
    if (typeof styles !== "string" || root?.[1] !== "body") throw Error();
    const next = new Map();
    let count = 0;
    function visit(item, depth, inSvg) {
      if (++count > (asApp ? 250_000 : 5000) || depth > 64) throw Error();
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
      if (
        fields &&
        fields[2] === (edits.get(el) ?? 0) &&
        (tag === "input" || tag === "select" || tag === "textarea")
      ) {
        // A multiple select's options carry each choice. Its value is only the first.
        if (tag === "select" && el.multiple)
          for (const option of el.options) option.selected = option.hasAttribute("selected");
        else if (typeof fields[0] === "string" && el.value !== fields[0]) el.value = fields[0];
        if (tag === "input" && /^(checkbox|radio)$/.test(el.type)) el.checked = !!fields[1];
      }
      if (fields || el.getAttribute("role") === "switch") observeField(el);
      return el;
    }
    if (sheet.textContent !== styles) sheet.textContent = styles;
    // A pending write can follow a replacement only if the field was unique on both draws.
    // Count clean controls too. A clean row can have exactly the same text as the edited one.
    const previous = nodes;
    const counts = new Map();
    if (savingFields.size) {
      for (const field of nodes.values()) {
        if (!originalFields.has(field)) continue;
        const key = fieldKey(field);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    visit(root, 0, false);
    nodes = next;
    if (copyLimit) {
      for (const field of previous.values()) if (!field.isConnected) clearMark(field);
      for (const field of nodes.values()) remember(field);
    }
    // Redrawing a list can change both the position and the id of a field.
    const removed = new Map();
    for (const field of editedFields.keys()) {
      if (field.isConnected) continue;
      const key = fieldKey(field);
      const group = removed.get(key);
      const original = originalFields.get(field);
      if (!group) removed.set(key, { field, original, matches: [] });
      else if (group.original !== original) group.original = undefined;
    }
    if (removed.size) {
      for (const field of nodes.values()) {
        if (originalFields.has(field)) removed.get(fieldKey(field))?.matches.push(field);
      }
      const replacements = new Map();
      for (const [key, { field, original, matches }] of removed) {
        if (
          matches.length === 1 &&
          counts.get(key) === 1 &&
          !previous.has(identity.get(matches[0]))
        )
          replacements.set(field, matches[0]);
        // A control whose value changed under the same id can still be unfinished.
        // It never inherits the answer to a write for the old value.
        if (!matches.length && field.id) {
          const changed = document.getElementById(field.id);
          // A reused id must not take a different row's exact match.
          if (
            originalFields.has(changed) &&
            changed.type === field.type &&
            !removed.has(fieldKey(changed))
          )
            matches.push(changed);
        }
        // When the rows look alike, keep every possible match marked as edited.
        for (const match of matches) {
          if (editedFields.has(match)) continue;
          originalFields.set(match, original);
          editedFields.set(match, editedFields.get(field));
        }
      }
      for (const saved of savingFields.values()) {
        const replacement = replacements.get(saved.field);
        if (
          !replacement ||
          saved.edit !== edits.get(saved.field) ||
          saved.key !== fieldKey(replacement)
        )
          continue;
        saved.field = replacement;
        saved.edit = edits.get(replacement);
      }
    }
    checkFields();
    looked = false;
    rewatch();
    cancelAnimationFrame(painted);
    painted = requestAnimationFrame(measure);
  }
  // A worker can focus a node. Only a real click in a focused field starts following it.
  const editable = (field) =>
    field?.matches("input,textarea") &&
    !field.readOnly &&
    /^(text|search|number|textarea)$/.test(field.type);
  let activeField = null;
  const tellField = () => {
    if (!activeField) return;
    const field = document.activeElement;
    if (!document.hasFocus() || !editable(field)) {
      activeField = null;
      tell({ field: null });
      return;
    }
    const { top, bottom } = field.getBoundingClientRect();
    if (activeField[0] === top && activeField[1] === bottom) return;
    const tapped = activeField.length === 0;
    activeField = [top, bottom];
    tell({ field: activeField, tapped });
  };
  let lastHeight = 0;
  let sentBoxes = "";
  let lastWide = false;
  let lastControls = false;
  let resizes = 0;
  let moving;
  let wasMoving = false;
  const measure = () => {
    if (resting || !worker || !nodes.size) return;
    const rect = body.getBoundingClientRect();
    const full = Math.ceil(rect.bottom + parseFloat(getComputedStyle(body).marginBottom || "0"));
    // The frame is made as tall as its page, so it scrolls only past the limit. A scrollbar
    // that takes room would narrow the page and change the height being measured.
    document.documentElement.style.overflowY = fills || full > 16000 ? "auto" : "";
    const height = Math.min(16000, Math.max(80, full));
    const wide = document.documentElement.scrollWidth > innerWidth + 1;
    const controls = body.querySelector("button,input,select,textarea") !== null;
    if (
      (height !== lastHeight && !fills) ||
      lastWide !== wide ||
      lastControls !== controls ||
      !ready
    ) {
      if (++resizes > 45) return stop("Avoid viewport-relative or animated page heights.");
      lastWide = wide;
      lastHeight = height;
      ready = true;
      lastControls = controls;
      tell({ height, wide, controls });
    }
    tellField();
    // Every element's box, so the page can ask where anything is, whether it takes the pointer,
    // and the z-index of each layer it sits in. Sent only when one changed. Nodes come parent
    // first.
    const boxes = [];
    const layers = new Map();
    for (const [id, node] of nodes) {
      if (boxes.length >= 1500) break;
      const at = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const parent = node.parentElement;
      const z = parseInt(style.zIndex, 10);
      const stacked =
        Number.isFinite(z) &&
        (style.position !== "static" ||
          (parent && /flex|grid/.test(getComputedStyle(parent).display)));
      const layer = (layers.get(parent) ?? []).concat(stacked ? [z] : []);
      layers.set(node, layer);
      boxes.push([
        id,
        ...[at.x, at.y, at.width, at.height].map((n) => Math.round(n * 10) / 10),
        style.pointerEvents !== "none" && style.visibility === "visible",
        layer,
      ]);
    }
    const next = JSON.stringify(boxes);
    if (next !== sentBoxes) {
      sentBoxes = next;
      worker.postMessage({ boxes });
    }
    // CSS can move an element with no new draw. While anything animates, measure again
    // shortly, and once more after it stops.
    const animating = document.getAnimations().length > 0;
    if (animating || wasMoving) {
      clearTimeout(moving);
      moving = setTimeout(() => requestAnimationFrame(measure), 100);
    }
    wasMoving = animating;
    tellPins();
  };
  new ResizeObserver(measure).observe(body);
  window.addEventListener("resize", () => {
    // On iPhone the keyboard can cover the field before the frame resizes.
    const field = document.activeElement;
    if (
      fills &&
      field?.matches("input,textarea") &&
      field.getBoundingClientRect().bottom > innerHeight
    )
      field.scrollIntoView({ block: "center" });
    worker?.postMessage({ width: innerWidth, height: innerHeight });
    measure();
  });

  // The conversation keeps its place while a pointer is down in here, so the press comes up on what
  // it went down on (#5668). A finger is left out: one that rests may be about to scroll.
  let pressed = false;
  const tellPressed = (event) => {
    // A field here losing the focus is no window losing it.
    if (!event.isTrusted || (event.type === "blur" && event.target !== window)) return;
    const down = event.type === "pointerdown";
    if (down ? event.button !== 0 || event.pointerType === "touch" : !pressed) return;
    pressed = down;
    tell({ pressed });
  };
  for (const type of ["pointerdown", "pointerup", "pointercancel", "contextmenu", "blur"])
    window.addEventListener(type, tellPressed, true);

  // Marking an edit (#3866): while the host marks, the person's pointer and keys never reach the
  // page. The part under the pointer, and the part they press, are told to the host by where they
  // are drawn, their kind and their words; and so is where each part the host pins is drawn now.
  // A page that starts over, or draws a part anew, gives it another id. So a part is told with what
  // finds it again (#3902): this start of the page, its place, its own name, its words and how
  // many parts have them.
  let marking = false;
  let pins = [];
  let sentPins = "";
  const thisStart = String(Math.random());
  // The element each pin was found at in this start, the pins with none drawn, and whether the page
  // was looked through since it last drew. A look reads the words of many elements, so there is at
  // most one each half second.
  const found = new Map();
  const missing = new Set();
  let looked = false;
  let lookedAt = -Infinity;
  let looking;
  // The page has started: a part it hasn't drawn by now isn't only still to come.
  let settled = false;
  let hovered = null;
  const markSheet = document.createElement("style");
  document.head.append(markSheet);
  const boxOf = (el) => {
    const at = el.getBoundingClientRect();
    return [at.x, at.y, at.width, at.height].map((n) => Math.round(n * 10) / 10);
  };
  const PARTS = [
    [/^h[1-6]$/, "heading"],
    [/^(figure|img|svg|canvas|picture)$/, "figure"],
    [/^(tr|li)$/, "row"],
  ];
  const NEAR =
    /^(p|label|button|td|th|dt|dd|blockquote|figcaption|caption|summary|legend|section|article|div|span|b|strong)$/;
  const wordsOf = (el) =>
    (
      el.getAttribute("aria-label") ||
      el.innerText ||
      el.getAttribute("alt") ||
      el.textContent ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
  // An element's way down from the body: each step a kind of element and its number among those.
  function placeOf(el) {
    const steps = [];
    for (let at = el; at && at !== body; at = at.parentElement) {
      let n = 1;
      for (let one = at.previousElementSibling; one; one = one.previousElementSibling)
        if (one.localName === at.localName) n++;
      steps.unshift(at.localName + ":" + n);
    }
    return steps.join(" ");
  }
  function elementAt(place) {
    let at = body;
    for (const step of place.split(" ")) {
      const [tag, n] = step.split(":");
      at = Array.from(at.children).filter((el) => el.localName === tag)[n - 1];
      if (!at) return null;
    }
    return at;
  }
  /** Whether every number is the same and at least half of the other words: a state has changed. */
  function near(a, b) {
    const [one, other] = [a, b].map(
      (words) => new Set(words.toLowerCase().match(/(?<!\S)[^\s\d]+(?!\S)/g)),
    );
    const [here, there] = [a, b].map((words) => String(words.match(/\d+/g)));
    return (
      here === there &&
      Array.from(one).filter((word) => other.has(word)).length * 2 >= Math.max(one.size, other.size)
    );
  }
  const isDrawn = (el) => el.getClientRects().length > 0;
  // Cut, as an element's own name can be any length.
  const nameOf = (el) => el.id.slice(0, 200);
  const alikeTo = (tag) =>
    Array.from(nodes.values()).filter((el) => el !== body && el.localName === tag && isDrawn(el));
  // The part a pin was put on, or null: no pin is better than one on the wrong part. Among those of
  // its kind, it is the only one with its own name, unless its words are others now and another
  // part has them; a row's name can be its number in the list. Else it is the one with its words,
  // when as many have them as when it was picked, and in its place when those are several. When none
  // has them and the page started over, it is the one in its place whose words are near.
  // `words` gives an element's words.
  function find(pin, words) {
    const alike = alikeTo(pin.place.split(" ").at(-1).split(":")[0]);
    const same = pin.words ? alike.filter((el) => words(el) === pin.words) : [];
    const named = pin.name ? alike.filter((el) => nameOf(el) === pin.name) : [];
    if (named.length === 1 && (same.length === 0 || same.includes(named[0]))) return named[0];
    const there = elementAt(pin.place);
    if (same.length > 0) {
      if (same.length !== pin.same) return null;
      return same.length === 1 ? same[0] : same.includes(there) ? there : null;
    }
    const startedOver = settled && pin.start !== thisStart && !found.has(pin.key);
    return startedOver && alike.includes(there) && near(words(there), pin.words) ? there : null;
  }
  function partOf(target) {
    const path = [];
    for (
      let at = target instanceof Element ? target : null;
      at && at !== body;
      at = at.parentElement
    )
      if (identity.has(at)) path.push(at);
    if (path.length === 0) return null;
    let kind = "part";
    let el = path.find((node) => NEAR.test(node.localName)) ?? path[0];
    for (const [match, named] of PARTS) {
      const found = path.find((node) => match.test(node.localName));
      if (found) {
        kind = named;
        el = found;
        break;
      }
    }
    return { id: identity.get(el), kind, label: wordsOf(el), box: boxOf(el) };
  }
  function tellPins() {
    if ((!pins.length && !sentPins) || !nodes.size) return;
    const now = performance.now();
    const look = !looked && now - lookedAt >= 500;
    let sought = false;
    // Each element's words are read once in a look, however many pins it looks for.
    const read = new Map();
    const words = (el) => {
      if (!read.has(el)) read.set(el, wordsOf(el));
      return read.get(el);
    };
    let waits = false;
    const list = pins.flatMap((pin) => {
      const { key } = pin;
      let el = nodes.get(found.get(key) ?? (pin.start === thisStart ? pin.id : undefined));
      if (!el && look) {
        sought = true;
        el = find(pin, words);
        if (el) found.set(key, identity.get(el));
      }
      if (el && isDrawn(el)) {
        missing.delete(key);
        return [[key, ...boxOf(el)]];
      }
      // Not looked for since the page last drew: what was known of it stands until then.
      if (el || look || looked) missing.add(key);
      else waits = true;
      return [];
    });
    if (sought) {
      looked = true;
      lookedAt = now;
    }
    if (waits) {
      clearTimeout(looking);
      looking = setTimeout(tellPins, 500);
    }
    const lost = settled ? pins.map((pin) => pin.key).filter((key) => missing.has(key)) : [];
    const next = JSON.stringify([list, lost]);
    if (next === sentPins) return;
    sentPins = next;
    tell({ pinned: list, lost });
  }
  const lookAgain = () => {
    looked = false;
    lookedAt = -Infinity;
    tellPins();
  };
  for (const type of [
    "pointerdown",
    "pointerup",
    "mousedown",
    "mouseup",
    "click",
    "dblclick",
    "keydown",
    "keyup",
    "pointermove",
    "mousemove",
    "mouseover",
    "mouseout",
    "wheel",
    "submit",
  ])
    document.addEventListener(
      type,
      (event) => {
        if (!marking) return;
        event.stopImmediatePropagation();
        // The conversation still scrolls under a wheel.
        if (type === "wheel") return;
        if (!event.isTrusted) return;
        if (type === "keydown" && event.key === "Escape") {
          tell({ escape: true });
          return;
        }
        if (type !== "keydown" || event.key !== "Tab") event.preventDefault();
        if (type === "pointermove" || type === "mouseover") {
          const part = partOf(event.target);
          const box = part ? JSON.stringify(part.box) : null;
          if (box !== hovered) {
            hovered = box;
            tell({ hover: part ? part.box : null });
          }
        }
        if (type === "click") {
          const part = partOf(event.target);
          const el = part && nodes.get(part.id);
          if (el)
            tell({
              pointed: {
                ...part,
                at: {
                  start: thisStart,
                  place: placeOf(el),
                  name: nameOf(el),
                  words: part.label,
                  same: alikeTo(el.localName).filter((one) => wordsOf(one) === part.label).length,
                },
              },
            });
        }
      },
      { capture: true },
    );
  // The pointer leaving the page takes its outline away.
  document.addEventListener("pointerout", (event) => {
    if (!marking || event.relatedTarget !== null || hovered === null) return;
    hovered = null;
    tell({ hover: null });
  });
  function mark(on) {
    // Pins sent again while marking change nothing here: the outline the host shows stays known.
    if (on === marking) return;
    marking = on;
    hovered = null;
    markSheet.textContent = on ? "*{cursor:crosshair!important}" : "";
    if (!on) tell({ hover: null });
  }
  document.addEventListener("input", editField, true);
  document.addEventListener("click", editField, true);
  document.addEventListener(
    "reset",
    (event) =>
      queueMicrotask(() => {
        if (!event.defaultPrevented) checkFields(undefined, event.target);
      }),
    true,
  );
  document.addEventListener("submit", (event) => event.preventDefault());
  for (const type of [
    "click",
    "dblclick",
    "input",
    "change",
    "keydown",
    "keyup",
    "mousedown",
    "mouseup",
    "mousemove",
    "pointerdown",
    "pointerup",
    "pointermove",
    "pointercancel",
    "mouseover",
    "mouseout",
    "mouseenter",
    "mouseleave",
    "wheel",
    "scroll",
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
        if (!worker) return;
        if (
          asApp &&
          /^(focusin|focusout|pointerdown|pointerup|pointercancel|keydown|click|input|change)$/.test(
            type,
          )
        ) {
          if (type !== "focusin" && type !== "focusout") synced = false;
          edit(type);
          if (!fills && event.isTrusted) {
            if (type === "click" && target === document.activeElement && editable(target))
              activeField = [];
            // Next blurs the old field before focusing the new one.
            if (activeField && /^(click|focusin|focusout)$/.test(type))
              requestAnimationFrame(tellField);
          }
        }
        if (!id) return;
        const props = {};
        for (const key of [
          "key",
          "isComposing",
          "repeat",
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
          "deltaX",
          "deltaY",
          "deltaZ",
          "deltaMode",
        ])
          if (key in event) props[key] = event[key];
        // Safari ends composing before the Enter that accepts the word, and marks that key 229.
        if (event.keyCode === 229) props.isComposing = true;
        if (type === "input") {
          const edit = (edits.get(target) ?? 0) + 1;
          edits.set(target, edit);
          // Checking any other member in an older paint would uncheck the new selection.
          if (target.type === "radio" && target.name)
            for (const other of body.querySelectorAll('input[type="radio"]'))
              if (sameGroup(target, other)) edits.set(other, edit);
        }
        let toggle;
        if (type === "click" && event.isTrusted) {
          const native = target.localName === "input" && /^(checkbox|radio)$/.test(target.type);
          const field = native ? target : target.closest?.('[role="switch"]:not(input)');
          if (originalFields.has(field)) {
            // A native click is followed by input, which advances the edit. A switch has only click.
            const edit = (edits.get(field) ?? 0) + 1;
            if (!native) edits.set(field, edit);
            toggle = { field: identity.get(field), edit };
          }
        }
        worker.postMessage({
          type,
          id,
          props,
          ...(toggle && { toggle }),
          ...(/^(input|select|textarea)$/.test(target.localName)
            ? { value: target.value, checked: target.checked, edit: edits.get(target) }
            : {}),
          ...(target.localName === "select"
            ? { selected: Array.from(target.selectedOptions, (option) => option.index) }
            : {}),
          ...(type === "scroll" ? { scroll: [target.scrollTop, target.scrollLeft] } : {}),
        });
      },
      // The conversation scrolls under a wheel as it would over any page. A page cannot stop it.
      { capture: true, passive: true },
    );
  }
  // The page's observers, made here as the browser's own on the drawn elements. Each reports
  // only the elements of its own page.
  const watchers = new Map();
  const rect = (r) => [r.x, r.y, r.width, r.height];
  const size = (s) => [s.inlineSize, s.blockSize];
  function watch([n, kind, options]) {
    if (!Number.isSafeInteger(n) || watchers.has(n) || watchers.size >= 500) return;
    if (kind !== "intersection" && kind !== "resize") return;
    watchers.set(n, {
      kind,
      options: options ?? {},
      observer: null,
      ids: new Set(),
      seen: new WeakSet(),
    });
  }
  function report(n, entries) {
    const list = [];
    for (const entry of entries) {
      const id = identity.get(entry.target);
      if (!watchers.get(n)?.ids.has(id)) continue;
      list.push(
        entry instanceof IntersectionObserverEntry
          ? [
              id,
              entry.isIntersecting,
              entry.intersectionRatio,
              entry.time,
              rect(entry.boundingClientRect),
              rect(entry.intersectionRect),
              entry.rootBounds && rect(entry.rootBounds),
            ]
          : [
              id,
              rect(entry.contentRect),
              size(entry.borderBoxSize[0]),
              size(entry.contentBoxSize[0]),
            ],
      );
    }
    if (list.length) worker?.postMessage({ observed: [n, list] });
  }
  function rewatch() {
    for (const [n, watcher] of watchers) {
      if (!watcher.observer) {
        const { root, rootMargin, threshold } = watcher.options;
        if (root != null && !nodes.has(root)) continue;
        try {
          watcher.observer =
            watcher.kind === "resize"
              ? new ResizeObserver((entries) => report(n, entries))
              : new IntersectionObserver((entries) => report(n, entries), {
                  root: root == null ? null : nodes.get(root),
                  rootMargin: typeof rootMargin === "string" ? rootMargin : "0px",
                  threshold: Array.isArray(threshold) ? threshold.filter(Number.isFinite) : 0,
                });
        } catch {
          watchers.delete(n);
          continue;
        }
      }
      for (const id of watcher.ids) {
        const el = nodes.get(id);
        if (el && !watcher.seen.has(el)) {
          watcher.seen.add(el);
          watcher.observer.observe(el);
        }
      }
    }
  }
  function observe([n, id]) {
    const watcher = watchers.get(n);
    if (!watcher || !Number.isSafeInteger(id) || watcher.ids.size >= 2000) return;
    watcher.ids.add(id);
    rewatch();
  }
  function unobserve([n, id]) {
    const watcher = watchers.get(n);
    if (!watcher) return;
    if (id === undefined) {
      watcher.observer?.disconnect();
      watcher.ids.clear();
      watcher.seen = new WeakSet();
      return;
    }
    watcher.ids.delete(id);
    const el = nodes.get(id);
    if (el && watcher.seen.has(el)) {
      watcher.seen.delete(el);
      watcher.observer.unobserve(el);
    }
  }
  // The page's element.animate, run by the browser on the drawn element. Only CSS values cross,
  // and with reduced motion an animation ends where it starts, at once.
  const playing = new Map();
  const plain = (v) =>
    (typeof v === "string" && v.length <= 400) || Number.isFinite(v) || v === null;
  const keyframe = (values) =>
    Object.fromEntries(
      Object.entries(values && typeof values === "object" ? values : {})
        .filter(
          ([key, v]) =>
            /^[a-zA-Z]{1,40}$/.test(key) &&
            (plain(v) || (Array.isArray(v) && v.length <= 100 && v.every(plain))),
        )
        .slice(0, 40),
    );
  function timing(options) {
    const kept = {};
    for (const key of ["duration", "delay", "endDelay", "iterations", "iterationStart"])
      if (typeof options?.[key] === "number" && options[key] >= 0) kept[key] = options[key];
    for (const key of ["easing", "direction", "fill", "composite"])
      if (typeof options?.[key] === "string" && options[key].length <= 100)
        kept[key] = options[key];
    if (matchMedia("(prefers-reduced-motion: reduce)").matches)
      Object.assign(kept, { duration: 0, delay: 0, endDelay: 0 });
    return kept;
  }
  function animate([n, id, keyframes, options]) {
    if (!Number.isSafeInteger(n) || playing.has(n)) return;
    const ended = (how) => {
      playing.delete(n);
      worker?.postMessage({ animationEnd: [n, how] });
    };
    let animation;
    try {
      const el = nodes.get(id);
      if (!el || playing.size >= 500) throw Error();
      animation = el.animate(
        Array.isArray(keyframes) ? keyframes.slice(0, 100).map(keyframe) : keyframe(keyframes),
        timing(options),
      );
    } catch {
      ended("finish");
      return;
    }
    playing.set(n, animation);
    animation.onfinish = () => ended("finish");
    animation.oncancel = () => ended("cancel");
  }
  function command([n, how]) {
    const animation = playing.get(n);
    if (animation && /^(cancel|finish|pause|play|reverse)$/.test(how)) animation[how]();
  }
  // The page, and what a component draws it in, reach every edge of the place, however little
  // they have to show. A rule of the page's own wins. Its end scrolls clear of what a phone draws
  // over the foot of the place (`--inset-bottom`, from the host).
  function fill(on) {
    fills = on;
    fillStyle?.remove();
    if (!on) return;
    fillStyle = document.createElement("style");
    fillStyle.textContent =
      "html{padding-bottom:var(--inset-bottom,0)}:where(body,#root>:only-child,#root>style:first-child+:last-child){min-height:calc(100vh - var(--inset-bottom,0px))}";
    document.head.prepend(fillStyle);
  }
  function start(data) {
    asApp = typeof data.app === "object" && data.app !== null;
    // A page that writes on startup must not bounce between two devices on every refresh.
    synced = data.app?.synced === true;
    keepsValues = data.app?.keepsValues === true;
    copyLimit = data.app?.copyLimit ?? 0;
    fill(data.fills === true);
    resting = asApp && data.resting === true;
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
      kept: pageValuesOf(data.kept) ?? [],
      ...(asApp && { app: { connected: data.app.connected === true, resting: data.resting } }),
    };
    if (
      template.content.querySelector('script[src],script[type="module"],link[rel="stylesheet"]')
    ) {
      tell({
        log: "External stylesheets, scripts and modules are disabled. Inline your CSS and use classic scripts.",
        level: "error",
      });
    }
    // Each inline handler in the source becomes a function in the worker's script, which may
    // not make code from text. A handler is found on its element, its form and the document.
    const handlers = new Map();
    for (const el of new DOMParser().parseFromString(source, "text/html").querySelectorAll("*"))
      for (const { name, value } of el.attributes)
        if (/^on[a-z]+$/.test(name)) handlers.set(name + "\0" + value, value);
    const inline = Array.from(
      handlers,
      ([key, value]) =>
        JSON.stringify(key) +
        ":function(event){with(document)with(this.form||{})with(this){\n" +
        value +
        "\n}}",
    );
    const code = [
      "globalThis.pageInput=" + JSON.stringify(input) + ";",
      data.runtime,
      "pageHandlers({" + inline.join(",") + "});",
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
      if (asApp && data.check && msg.checkText) {
        const texts = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let checkText = "";
        for (let text = texts.nextNode(); text; text = texts.nextNode()) {
          const el = text.parentElement;
          if (
            el.closest(
              "input,textarea,select,script,style,[hidden],details:not([open]) > :not(summary:first-of-type)",
            ) ||
            el.matches("details:not([open])")
          )
            continue;
          if (getComputedStyle(el).visibility !== "visible") continue;
          range.selectNodeContents(text);
          let lines = Array.from(range.getClientRects());
          // Scrolling can reveal a line. Only a hard clip hides it from the check.
          for (let at = el; lines.length && at; at = at.parentElement) {
            const style = getComputedStyle(at);
            if (style.opacity === "0") {
              lines = [];
              break;
            }
            const x = /^(hidden|clip)$/.test(style.overflowX);
            const y = /^(hidden|clip)$/.test(style.overflowY);
            if (!x && !y) continue;
            const box = at.getBoundingClientRect();
            lines = lines.filter(
              (line) =>
                (!x || (line.right > box.left && line.left < box.right)) &&
                (!y || (line.bottom > box.top && line.top < box.bottom)),
            );
          }
          if (lines.length) checkText += text.data;
        }
        worker.postMessage({ checkText });
      }
      // Errors have their own allowance, so a talkative page cannot crowd one out.
      if (typeof msg.log === "string" && (msg.level === "error" ? errors++ : logs++) < 20)
        tell({ log: msg.log.slice(0, 500), level: msg.level === "error" ? "error" : "log" });
      if (msg.started) {
        tell({ started: true });
        settled = true;
        lookAgain();
      }
      if (editing && msg.idle === idle) {
        editing = false;
        tell({ editing: false });
      }
      if (msg.kept) {
        const kept = pageValuesOf(msg.kept);
        if (kept) {
          const full = msg.full === true;
          if (!full) wrote = keepsValues;
          if (!synced) tell({ kept, ...(full && { full }) });
          const field = nodes.get(msg.field);
          // shortcut: a page that writes something else as a choice changes loses that choice to a restart, ask the page itself once that happens to somebody
          if (!full && keepsValues && field?.matches(choice) && edits.get(field) === msg.edit)
            checkFields(field);
        }
      }
      if (asApp && Number.isSafeInteger(msg.appWrite?.n)) {
        const { n } = msg.appWrite;
        let cause = "invalid";
        const appWrite = appWriteOf(msg.appWrite, (reason) => {
          cause = reason;
        });
        const field = nodes.get(msg.field);
        const appEntry = entryOf(msg.appWrite.ops, field);
        if (appEntry?.fields && toldTyped === "null") tellTyped(copyLimit);
        const error =
          ++writes > MOST_WRITES
            ? "This app writes too often."
            : "An entry has only text up to 4000 characters, numbers, true, false and null.";
        if (appWrite && writes <= MOST_WRITES) {
          if (field && editedFields.has(field) && edits.get(field) === msg.edit)
            savingFields.set(n, { field, edit: msg.edit, key: fieldKey(field) });
          tell({ appWrite, ...(appEntry && { appEntry }) });
        } else {
          worker.postMessage({ appReply: { n, error } });
          if (appEntry) tell({ appRefusal: writes > MOST_WRITES ? "fast" : cause, appEntry });
        }
      }
      if (!resting && msg.focus) nodes.get(msg.focus)?.focus({ preventScroll: true });
      if (msg.blur) nodes.get(msg.blur)?.blur();
      if (!resting && asApp && fills && Number.isSafeInteger(msg.scrollIntoView)) {
        nodes.get(msg.scrollIntoView)?.scrollIntoView();
        measure();
      }
      if (Array.isArray(msg.scrollTo)) {
        const [id, top, left] = msg.scrollTo;
        const el = nodes.get(id);
        if (el && Number.isFinite(top) && Number.isFinite(left)) el.scrollTo(left, top);
      }
      if (Array.isArray(msg.watch)) watch(msg.watch);
      if (Array.isArray(msg.observe)) observe(msg.observe);
      if (Array.isArray(msg.unobserve)) unobserve(msg.unobserve);
      if (Array.isArray(msg.animate)) animate(msg.animate);
      if (Array.isArray(msg.animation)) command(msg.animation);
      if (msg.bitmap instanceof ImageBitmap) {
        const canvas = nodes.get(msg.id);
        if (canvas instanceof HTMLCanvasElement)
          canvas.getContext("bitmaprenderer").transferFromImageBitmap(msg.bitmap);
        else msg.bitmap.close();
      }
      if (typeof msg.tree === "string") {
        try {
          if (msg.tree.length > (asApp ? 20_000_000 : 1_500_000)) throw Error();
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
      writes = 0;
      resizes = 0;
      if (++unanswered > 5) stop("This page stopped responding.");
      else worker?.postMessage({ ping: true });
    }, 1000);
  }
  document.addEventListener("visibilitychange", () => {
    if (asApp && !document.hidden) worker?.postMessage({ ping: true });
  });
  let started = false;
  window.addEventListener("message", (event) => {
    if (event.source !== parent || !event.data?.openPage) return;
    const data = event.data;
    if (data.stop) {
      stop();
      return;
    }
    if (asApp && typeof data.resting === "boolean" && resting !== data.resting) {
      resting = data.resting;
      worker?.postMessage({ resting });
      if (!resting) requestAnimationFrame(measure);
    }
    // Moved between its chat and Apps. The height it told in the chat is told anew.
    if (asApp && typeof data.fills === "boolean" && fills !== data.fills) {
      fill(data.fills);
      lastHeight = 0;
      requestAnimationFrame(measure);
    }
    if (typeof data.mark === "boolean") mark(data.mark);
    if (Array.isArray(data.pins)) {
      pins = data.pins.slice(0, 50);
      lookAgain();
    }
    if (asApp && data.appReply) {
      const { n, ids } = data.appReply;
      const saved = savingFields.get(n);
      savingFields.delete(n);
      if (saved && Array.isArray(ids) && edits.get(saved.field) === saved.edit)
        checkFields(saved.field);
    }
    if (asApp)
      for (const key of ["appConnected", "appRecords", "appReply"])
        if (key in data) worker?.postMessage({ [key]: data[key] });
    // Marking and pins alone change nothing else.
    if (!data.theme && data.source === undefined) return;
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
