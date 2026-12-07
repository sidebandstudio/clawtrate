// The Claws, drawn from the app's own avatar spec (creatures.js, a copy of
// packages/core/src/avatar.ts made by `pnpm brand:creatures`), the way the app's
// Avatar.tsx draws them: each pose a data-s group of the spec's shapes, each moving
// part with the spec's motion inline. The page holds each Claw's resting pose
// (tools/brand/src/make-site-claws.ts writes it); this adds the poses it acts out.
// No pose here waits on a person or is blocked: a Shellfolk's shell pose is used only
// while it slides in, without the blocked colour.

(function (root) {
  const spec = root.ClawtrateCreatures;
  const POSES = ["idle", "thinking", "working", "done"];
  const SHELL = "shell";
  const WEAR = {
    beanie: "head",
    beret: "head",
    party: "head",
    crown: "head",
    headphones: "head",
    glasses: "face",
    shades: "face",
    bowtie: "neck",
  };
  const ORDER = Object.keys(WEAR);
  // How a Claw is named to a screen reader: "A Lantern wearing glasses. Press to swap accessories."
  const NOUNS = {
    beanie: "a beanie",
    beret: "a beret",
    party: "a party hat",
    crown: "a crown",
    headphones: "headphones",
    glasses: "glasses",
    shades: "shades",
    bowtie: "a bow tie",
  };
  const FAMILIES = { clawling: "Clawling", shellfolk: "Shellfolk", lantern: "Lantern" };

  // "clawling/dome/pair/even/green" and "beanie" to the spec's choice.
  function choiceOf(text, wear) {
    const [family, ...rest] = text.split("/");
    const color = rest.pop();
    const choice = { family, color };
    Object.keys(spec.AVATAR_PARTS[family]).forEach((part, i) => (choice[part] = rest[i]));
    if (wear) choice[WEAR[wear]] = wear;
    return choice;
  }

  const esc = (value) => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  function animation(name, delay) {
    const motion = spec.AVATAR_MOTIONS[name];
    return `av-${name} ${motion.duration}ms cubic-bezier(${motion.easing.join(", ")}) ${delay || 0}ms infinite`;
  }
  function shapeSvg(shape) {
    const style = [];
    if (shape.origin)
      style.push(
        "transform-box: view-box",
        `transform-origin: ${shape.origin[0]}px ${shape.origin[1]}px`,
      );
    if (shape.rotate) style.push(`rotate: ${shape.rotate}deg`);
    if (shape.motion) style.push(`animation: ${animation(shape.motion, shape.delay)}`);
    if (shape.still !== undefined) style.push(`--av-still: ${shape.still}deg`);
    const a = [];
    if (shape.still !== undefined) a.push('class="av-still"');
    if (style.length) a.push(`style="${esc(style.join("; "))}"`);
    if (shape.part) a.push(`data-part="${esc(shape.part)}"`);
    if (shape.fill) a.push(`fill="${esc(shape.fill)}"`);
    if (shape.stroke) a.push(`stroke="${esc(shape.stroke)}"`);
    if (shape.strokeWidth !== undefined) a.push(`stroke-width="${shape.strokeWidth}"`);
    if (shape.round) a.push('stroke-linecap="round" stroke-linejoin="round"');
    if (shape.opacity !== undefined) a.push(`opacity="${shape.opacity}"`);
    if (shape.dash) a.push(`pathLength="100" stroke-dasharray="${shape.dash[0]} ${shape.dash[1]}"`);
    if (shape.fixedStroke) a.push('vector-effect="non-scaling-stroke"');
    if (shape.transform) a.push(`transform="${esc(shape.transform)}"`);
    if (shape.clip) a.push(`clip-path="url(#claw-${shape.clip})"`);
    const open = (tag, extra) => `<${tag}${[...a, ...extra].map((x) => " " + x).join("")}`;
    switch (shape.kind) {
      case "path":
        return open("path", [`d="${esc(shape.d)}"`]) + " />";
      case "circle":
        return open("circle", [`cx="${shape.cx}"`, `cy="${shape.cy}"`, `r="${shape.r}"`]) + " />";
      case "ellipse":
        return (
          open("ellipse", [
            `cx="${shape.cx}"`,
            `cy="${shape.cy}"`,
            `rx="${shape.rx}"`,
            `ry="${shape.ry}"`,
          ]) + " />"
        );
      case "rect":
        return (
          open("rect", [
            `x="${shape.x}"`,
            `y="${shape.y}"`,
            `width="${shape.width}"`,
            `height="${shape.height}"`,
            ...(shape.rx !== undefined ? [`rx="${shape.rx}"`] : []),
          ]) + " />"
        );
      default: {
        const inner = shape.children.map(shapeSvg).join("");
        // What a Claw wears gets a group of its own inside, which the page can pop in
        // without touching the spec's placement.
        if (shape.part && shape.part.startsWith("wear-"))
          return open("g", []) + `><g class="wear">${inner}</g></g>`;
        return open("g", []) + ">" + inner + "</g>";
      }
    }
  }

  // One pose as a data-s group. "shell" is a Shellfolk tucked in its shell, drawn from
  // the spec's blocked pose in its own colours.
  function poseSvg(choice, pose, gaze, blink) {
    const state = pose === SHELL ? "blocked" : pose;
    const scene = spec.avatarScene(choice, state, { gaze, blink: blink || 0 });
    return `<g data-s="${pose}">${shapeSvg(scene.root)}</g>`;
  }

  function settings(art) {
    return {
      choice: choiceOf(art.dataset.choice, art.dataset.wear),
      gaze: (art.dataset.gaze || "0 0").split(" ").map(Number),
      blink: Number(art.dataset.blink || 0),
      poses: POSES.concat(
        art.dataset.choice.startsWith("shellfolk") && art.closest(".cast") ? [SHELL] : [],
      ),
    };
  }

  // Every pose a Claw acts out; `all` redraws the resting one too (after a change of wear).
  function draw(art, all) {
    const { choice, gaze, blink, poses } = settings(art);
    const have = new Set([...art.querySelectorAll(":scope > [data-s]")].map((g) => g.dataset.s));
    const missing = poses.filter((pose) => all || !have.has(pose));
    if (!missing.length) return;
    if (all) art.innerHTML = "";
    art.insertAdjacentHTML(
      "beforeend",
      missing.map((p) => poseSvg(choice, p, gaze, blink)).join(""),
    );
  }

  function label(art, pressable) {
    const family = FAMILIES[art.dataset.choice.split("/")[0]];
    const name = `A ${family} wearing ${NOUNS[art.dataset.wear]}.`;
    return pressable ? `${name} Press to swap accessories.` : name;
  }

  // The next accessory in the spec's own order, drawn in every pose.
  function swap(art) {
    art.dataset.wear = ORDER[(ORDER.indexOf(art.dataset.wear) + 1) % ORDER.length];
    draw(art, true);
    return art.querySelectorAll(".wear");
  }

  root.ClawDraw = { ORDER, WEAR, POSES, choiceOf, poseSvg, draw, label, swap };
  if (root.document && spec)
    root.document.querySelectorAll(".claw-art[data-choice]").forEach((art) => draw(art));
})(window);
