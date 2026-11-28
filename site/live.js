// The home page's life: the name's entrance, the looping clips, and the Claws that watch.
// The page reads fully without it: the name shows whole, and each clip is its poster.

(function () {
  const root = document.documentElement;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const hover = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
  const EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)";

  // The name's entrance, once on load and again when the logo is pressed. Clawtrate is
  // OpenClaw plus orchestrate, and the downbeat shows it: the logo (a claw holding a
  // baton) gives a conductor's downbeat, the name's letters come up from behind their
  // baseline left to right, the slogan rises under it, and a second beat lights "Claw"
  // then "trate" in both lines. The moving letters are copies laid over the real text at
  // the real text's places, so nothing moves the layout, and every copy goes when it ends.
  // Transform, opacity and clip-path only.
  const name = document.querySelector("[data-name]");
  let show = null;
  function intro(first, late) {
    if (!name) return;
    if (first) {
      root.classList.remove("intro");
      // Too late (the font still loading) or no motion: the name as it is.
      if (still.matches || late || performance.now() > 1400) return;
    }
    end();
    try {
      show = downbeat();
    } catch {
      end();
    }
  }
  // Cancels whatever is running and leaves the finished name.
  function end() {
    if (!show) return;
    const current = show;
    show = null;
    current.animations.forEach((animation) => animation.cancel());
    current.layer.remove();
    name.classList.remove("intro-plain");
    current.hidden.forEach((el) => el.style.removeProperty("opacity"));
  }

  const word = name && name.querySelector(".name-word");
  const logo = name && name.querySelector(".name-logo");
  const slogan = name && name.querySelector(".slogan");
  const frags = name ? [...name.querySelectorAll(".frag")] : [];

  // Each character of an element's text, with its box relative to the heading.
  function glyphs(el) {
    const base = name.getBoundingClientRect();
    const range = document.createRange();
    const out = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const box = range.getBoundingClientRect();
        out.push({
          char: node.data[i],
          node,
          x: box.left - base.left,
          y: box.top - base.top,
          w: box.width,
          h: box.height,
        });
      }
    }
    return out;
  }
  // Where an element's baseline sits, relative to the heading.
  function baseline(el) {
    const probe = document.createElement("span");
    probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
    el.append(probe);
    const y = probe.getBoundingClientRect().top - name.getBoundingClientRect().top;
    probe.remove();
    return y;
  }
  function letter(parent, g, style, lit) {
    const span = document.createElement("span");
    span.textContent = g.char;
    span.className = lit ? "g lit" : "g";
    span.style.cssText = `${style};line-height:${g.h}px;transform:translate(${g.x}px, ${g.y}px)`;
    parent.append(span);
    return span;
  }
  const fontOf = (el) => {
    const css = getComputedStyle(el);
    return `font-size:${css.fontSize};font-weight:${css.fontWeight}`;
  };
  function begin(hidden) {
    const layer = document.createElement("span");
    layer.className = "intro-layer";
    layer.setAttribute("aria-hidden", "true");
    name.append(layer);
    hidden.forEach((el) => (el.style.opacity = "0"));
    return { layer, hidden, animations: [] };
  }
  function finish(current) {
    // The last animation's end hands back to the real text.
    const total = Math.max(
      ...current.animations.map((a) => (a.effect ? a.effect.getComputedTiming().endTime : 0)),
    );
    const done = setTimeout(() => show === current && end(), total + 40);
    current.animations.push({ cancel: () => clearTimeout(done) });
    return current;
  }

  function downbeat() {
    const current = begin([word, slogan]);
    const { layer, animations } = current;
    const play = (el, frames, options) => animations.push(el.animate(frames, options));
    const letters = glyphs(word);
    const font = fontOf(word);
    const floor = baseline(word);
    // The name's letters rise from behind one line, the baseline: a row clipped there.
    const row = document.createElement("span");
    row.style.cssText = `clip-path:inset(-50% -20% calc(100% - ${floor + 2}px) -20%)`;
    layer.append(row);
    const plain = letters.map((g) => letter(row, g, font));
    const lit = letters.map((g) => letter(layer, g, font, true));
    // The downbeat: the tile rocks back, then comes down on the beat.
    play(
      logo,
      [
        { transform: "none", easing: "cubic-bezier(0.3, 0, 0.4, 1)" },
        {
          transform: "rotate(-11deg) translateY(-7%)",
          offset: 0.4,
          easing: "cubic-bezier(0.6, 0, 1, 0.8)",
        },
        {
          transform: "rotate(4deg) translateY(2%)",
          offset: 0.62,
          easing: "cubic-bezier(0.2, 0.7, 0.3, 1)",
        },
        { transform: "none" },
      ],
      { duration: 640 },
    );
    const BEAT = 220;
    plain.forEach((span, i) => {
      const at = span.style.transform;
      play(span, [{ transform: `${at} translateY(105%)` }, { transform: at }], {
        duration: 520,
        delay: BEAT + i * 40,
        easing: "cubic-bezier(0.25, 1.3, 0.5, 1)",
        fill: "backwards",
      });
    });
    // Measured where it rests, before it moves.
    const sloganGlyphs = glyphs(slogan);
    const sloganFont = fontOf(slogan);
    // The slogan rises in under it, its halves still plain.
    name.classList.add("intro-plain");
    play(
      slogan,
      [
        { opacity: 0, transform: "translateY(0.45em)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 460, delay: 520, easing: EASE, fill: "backwards" },
    );
    slogan.style.removeProperty("opacity");
    // The second beat: a nod of the logo, then the accent sweeps through "Claw" in the
    // slogan while C-l-a-w in the name lift and light up, then the same for "trate".
    play(
      logo,
      [
        { transform: "none" },
        { transform: "rotate(-5deg)", offset: 0.4, easing: "ease-in" },
        { transform: "rotate(1.5deg)", offset: 0.7 },
        { transform: "none" },
      ],
      { duration: 380, delay: 860, easing: EASE },
    );
    [
      [frags[0], [0, 4], 900],
      [frags[1], [4, 9], 1110],
    ].forEach(([frag, [from, to], at]) => {
      const fragGlyphs = sloganGlyphs.filter((g) => frag.contains(g.node));
      const sweep = document.createElement("span");
      layer.append(sweep);
      fragGlyphs.forEach((g) => letter(sweep, g, sloganFont, true));
      const left = fragGlyphs[0].x;
      const right = fragGlyphs[fragGlyphs.length - 1].x + fragGlyphs[fragGlyphs.length - 1].w;
      const box = name.getBoundingClientRect().width;
      play(
        sweep,
        [
          { clipPath: `inset(-20% ${box - left}px -20% ${left}px)` },
          { clipPath: `inset(-20% ${box - right - 2}px -20% ${left}px)` },
        ],
        { duration: 300, delay: at, easing: "cubic-bezier(0.5, 0, 0.3, 1)", fill: "both" },
      );
      play(frag, [{ transform: "scaleX(0)" }, { transform: "none" }], {
        pseudoElement: "::before",
        duration: 360,
        delay: at,
        easing: EASE,
        fill: "both",
      });
      for (let i = from; i < to; i++) {
        const delay = at + (i - from) * 30;
        const lift = [
          { translate: "0 0" },
          { translate: "0 -0.07em", offset: 0.4 },
          { translate: "0 0" },
        ];
        play(plain[i], lift, { duration: 420, delay, easing: "ease-in-out" });
        play(lit[i], lift, { duration: 420, delay, easing: "ease-in-out" });
        play(lit[i], [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }], {
          duration: 460,
          delay,
          easing: "ease-out",
          fill: "both",
        });
      }
    });
    // The real halves take their colour back as the sweeps end.
    const back = setTimeout(() => name.classList.remove("intro-plain"), 1420);
    animations.push({ cancel: () => clearTimeout(back) });
    return finish(current);
  }

  if (name) {
    // The name's own font, not every font on the page: some browsers hold fonts.ready
    // until the whole page has loaded.
    const css = getComputedStyle(word);
    const fonts = document.fonts
      ? document.fonts.load(`${css.fontWeight} ${css.fontSize} ${css.fontFamily}`)
      : Promise.resolve();
    Promise.race([
      fonts.then(
        () => false,
        () => false,
      ),
      new Promise((done) => setTimeout(() => done(true), 700)),
    ]).then((late) => intro(true, late));
    // Pressing the logo, a button, plays it again. Under reduced motion there is nothing to
    // play, so the button is off.
    const replay = name.querySelector("[data-replay]");
    replay.disabled = still.matches;
    // A replay waits for the name's font too: measured before it, the letters would land
    // out of place once it arrived.
    const again = () => !still.matches && intro(false);
    replay.addEventListener("click", () => fonts.then(again, again));
    // Motion turned off mid-entrance: it stops, and the name is whole.
    still.addEventListener("change", () => {
      replay.disabled = still.matches;
      if (still.matches) end();
    });
  }

  const tiles = document.querySelector("[data-tiles]");

  // On a phone the tiles are a row to swipe; then the row itself takes focus, so a keyboard
  // can scroll it too.
  if (tiles && "ResizeObserver" in window) {
    new ResizeObserver(() => {
      if (tiles.scrollWidth > tiles.clientWidth + 1) {
        tiles.tabIndex = 0;
        tiles.setAttribute("role", "group");
        tiles.setAttribute("aria-labelledby", "tour-title");
      } else {
        tiles.removeAttribute("tabindex");
        tiles.removeAttribute("role");
        tiles.removeAttribute("aria-labelledby");
      }
    }).observe(tiles);
  }

  // The Claws that watch: the one on the film's ledge, the one peeking over a tile and the
  // two beside headings. Their eyes follow the pointer while they are on screen and motion
  // is allowed; otherwise no frame is asked for, and off screen they hold still.
  const watchers = [...document.querySelectorAll(".peek, .claw-perch, .claw-side")].map((el) => {
    const art = el.querySelector(".claw-art");
    let gaze = art.dataset.gaze;
    if (!gaze) {
      const pupil = art.querySelector('[data-s~="idle"] [data-part="pupil"]');
      gaze = pupil ? `${pupil.getAttribute("cx")} ${pupil.getAttribute("cy")}` : "0 0";
    }
    return { el, art, gaze: gaze.split(" ").map(Number), seen: false };
  });
  if ("IntersectionObserver" in window) {
    const sight = new IntersectionObserver((entries) =>
      entries.forEach((entry) => {
        const w = watchers.find((each) => each.el === entry.target);
        w.seen = entry.isIntersecting;
        if (w.seen) w.el.removeAttribute("data-offscreen");
        else w.el.setAttribute("data-offscreen", "");
      }),
    );
    watchers.forEach((w) => sight.observe(w.el));
  }
  let pointer = null;
  let frame = 0;
  function look() {
    frame = 0;
    if (!pointer || still.matches) return;
    // Read every position first, then write.
    const boxes = watchers.map((w) => (w.seen ? w.art.getBoundingClientRect() : null));
    watchers.forEach((w, i) => {
      const art = boxes[i];
      if (!art) return;
      // The eyes sit in the drawing's upper third. The pupils move from where the drawing
      // rests them toward the pointer, in grid units.
      const dx = pointer.x - (art.left + art.width / 2);
      const dy = pointer.y - (art.top + art.width * 0.3);
      const distance = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, distance / 90) * 1.15;
      const x = (dx / distance) * reach - w.gaze[0];
      const y = (dy / distance) * reach * 0.8 - w.gaze[1];
      w.art.style.setProperty("--look-x", `${x.toFixed(2)}px`);
      w.art.style.setProperty("--look-y", `${y.toFixed(2)}px`);
    });
  }
  function onPointer(event) {
    pointer = { x: event.clientX, y: event.clientY };
    if (!frame && !still.matches && watchers.some((w) => w.seen))
      frame = requestAnimationFrame(look);
  }
  window.addEventListener(hover.matches ? "pointermove" : "pointerdown", onPointer, {
    passive: true,
  });

  // The peeking Claw comes up when a tile is hovered or focused, and hops when it is its own
  // tile. It is only a picture: nothing to press, and hidden from screen readers.
  const peek = document.querySelector("[data-peek]");
  if (peek && tiles) {
    const art = peek.querySelector(".claw-art");
    const home = peek.closest(".tile");
    let over = null;
    // Its other poses are drawn by claw-draw.js, which may arrive after this script.
    const settle = () => {
      art.dataset.state = over === home && art.querySelector('[data-s~="done"]') ? "done" : "idle";
    };
    const set = (tile) => {
      over = tile;
      if (tile) peek.setAttribute("data-up", "");
      else peek.removeAttribute("data-up");
      settle();
    };
    tiles.addEventListener("pointerover", (event) => set(event.target.closest(".tile")));
    tiles.addEventListener("pointerleave", () => set(null));
    tiles.addEventListener("focusin", (event) => set(event.target.closest(".tile")));
    tiles.addEventListener("focusout", (event) => {
      if (!tiles.contains(event.relatedTarget)) set(null);
    });
  }
})();
