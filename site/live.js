// The home page's life: the name's entrance, the looping clips, and the Claws that watch.
// The page reads fully without it: the name shows whole, and each clip is its poster.

(function () {
  const root = document.documentElement;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const hover = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
  const EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)";
  const SPRING = "cubic-bezier(0.3, 1.45, 0.5, 1)";

  // The name's entrance, once on load and again when the logo is pressed. Clawtrate is
  // OpenClaw plus orchestrate, and both takes show it. Take 1, the downbeat: the logo (a
  // claw holding a baton) gives a conductor's downbeat, the name's letters come up from
  // behind their baseline left to right, the slogan rises under it, and a second beat
  // lights "Claw" then "trate" in both lines. Take 2 (?intro=2), the contraction: the
  // slogan opens large on one line, its other letters fade and close up, and "Claw" and
  // "trate" glide together along one baseline into the name, the logo slides in and the
  // slogan returns. The moving letters are copies laid over the real text at the real
  // text's places, so nothing moves the layout, and every copy goes when it ends.
  // Transform, opacity and clip-path only.
  const name = document.querySelector("[data-name]");
  const take = /[?&]intro=2(&|$)/.test(location.search) ? 2 : 1;
  let show = null;
  function intro(first) {
    if (!name) return;
    if (first) {
      root.classList.remove("intro", "intro-1", "intro-2");
      // Too late (a slow font) or no motion: the name as it is.
      if (still.matches || performance.now() > 1400) return;
    }
    end();
    try {
      show = (take === 2 ? contraction : downbeat)();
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

  function contraction() {
    const current = begin([word, slogan, logo]);
    const { layer, animations } = current;
    const play = (el, frames, options) => animations.push(el.animate(frames, options));
    const finals = glyphs(word);
    const font = fontOf(word);
    const floor = baseline(word);
    const width = name.getBoundingClientRect().width;
    // The slogan, set in the name's own type on one line, measured before it moves.
    const set = document.createElement("span");
    set.className = "g";
    set.style.cssText = `${font};line-height:normal`;
    set.innerHTML = slogan.innerHTML;
    layer.append(set);
    const sx = glyphs(set);
    const setFloor = baseline(set);
    const left0 = sx[0].x;
    const span = sx[sx.length - 1].x + sx[sx.length - 1].w - left0;
    // As large as one line across the window allows, centred on the name.
    const scale = Math.min(0.62, Math.min(window.innerWidth * 0.92, 1240) / span);
    // Which slogan letters become the name's: "Claw" and "trate".
    let k = 0;
    const target = sx.map((g) =>
      g.node.parentElement.classList.contains("frag") ? finals[k++] : null,
    );
    set.remove();
    // A letter that goes closes up toward the letters that stay on its left, or the
    // name's first letter.
    let lastX = finals[0].x;
    const close = sx.map((g, i) => {
      if (target[i]) lastX = target[i].x + target[i].w;
      return target[i] ? target[i].x : lastX;
    });
    // At the start: the set slogan centred, its baseline on the name's.
    const x0 = (width - span * scale) / 2;
    const y0 = floor - setFloor * scale;
    const ease = "cubic-bezier(0.65, 0, 0.2, 1)";
    const T0 = 380;
    const T = 820;
    sx.forEach((g, i) => {
      const stays = Boolean(target[i]);
      const startY = y0 + g.y * scale;
      const from = `translate(${x0 + (g.x - left0) * scale}px, ${startY}px) scale(${scale})`;
      const toX = close[i];
      const to = `translate(${toX}px, ${floor - setFloor + g.y}px) scale(1)`;
      const make = (lit) => {
        const el = document.createElement("span");
        el.textContent = g.char;
        el.className = lit ? "g lit" : "g";
        el.style.cssText = `${font};line-height:${g.h}px;transform-origin:0 0;transform:${from}`;
        layer.append(el);
        return el;
      };
      if (stays) {
        const plain = make(false);
        const lit = make(true);
        [plain, lit].forEach((el) =>
          play(el, [{ transform: from }, { transform: to }], {
            duration: T,
            delay: T0,
            easing: ease,
            fill: "both",
          }),
        );
        // Accent at the start, the name's own colour once together.
        play(lit, [{ opacity: 1 }, { opacity: 0 }], {
          duration: 300,
          delay: T0 + T - 160,
          fill: "both",
        });
        play(plain, [{ opacity: 0 }, { opacity: 1 }], {
          duration: 300,
          delay: T0 + T - 160,
          fill: "both",
        });
      } else {
        const gone = make(false);
        play(gone, [{ transform: from }, { transform: to }], {
          duration: T,
          delay: T0,
          easing: ease,
          fill: "both",
        });
        play(gone, [{ opacity: 1 }, { opacity: 0 }], {
          duration: 260,
          delay: T0 - 60,
          easing: "ease-out",
          fill: "both",
        });
      }
    });
    // The logo slides in beside the word as it settles, and the slogan returns beneath.
    logo.style.removeProperty("opacity");
    play(
      logo,
      [
        { opacity: 0, transform: "translateX(-40%) rotate(-8deg) scale(0.8)" },
        { opacity: 1, transform: "none" },
      ],
      {
        duration: 560,
        delay: T0 + T - 260,
        easing: "cubic-bezier(0.3, 1.35, 0.5, 1)",
        fill: "backwards",
      },
    );
    slogan.style.removeProperty("opacity");
    play(
      slogan,
      [
        { opacity: 0, transform: "translateY(0.4em)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 460, delay: T0 + T - 160, easing: EASE, fill: "backwards" },
    );
    return finish(current);
  }

  if (name) {
    const fonts = document.fonts ? document.fonts.ready : Promise.resolve();
    Promise.race([fonts, new Promise((done) => setTimeout(done, 700))]).then(
      () => intro(true),
      () => intro(true),
    );
    // Pressing the logo plays it again. It is a flourish for a pointer: the heading reads
    // the same without it.
    logo.addEventListener("click", () => !still.matches && intro(false));
    // Motion turned off mid-entrance: it stops, and the name is whole.
    still.addEventListener("change", () => still.matches && end());
  }

  // The clips: each tile's poster loads as it comes near, and its clip plays only while it is
  // on screen and the page is visible. Under reduced motion a clip waits for its play button.
  const tiles = document.querySelector("[data-tiles]");
  const words = tiles ? tiles.dataset : { pause: "Pause {title}", play: "Play {title}" };
  const loops = [...document.querySelectorAll("[data-loop][data-video]")].map((fig) => {
    const media = fig.querySelector(".tile-media");
    const button = media.querySelector(".loop-toggle");
    const title = (
      fig.querySelector(".tile-title") || fig.closest("section").querySelector("h2")
    ).textContent.trim();
    const loop = { fig, media, button, title, video: null, wanted: !still.matches, near: false };
    button.hidden = false;
    button.addEventListener("click", () => {
      loop.wanted = !loop.wanted;
      sync(loop);
    });
    return loop;
  });
  function sync(loop) {
    const go = loop.wanted && loop.near && !document.hidden;
    if (go && !loop.video) {
      const video = document.createElement("video");
      const img = loop.media.querySelector("img");
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "auto";
      video.width = img.width;
      video.height = img.height;
      video.setAttribute("aria-hidden", "true");
      video.addEventListener("playing", () => (video.dataset.ready = ""));
      video.src = loop.fig.dataset.video;
      loop.media.insertBefore(video, loop.button);
      loop.video = video;
    }
    if (go) loop.video.play().catch(() => {});
    else if (loop.video && !loop.video.paused) loop.video.pause();
    loop.button.dataset.state = loop.wanted ? "playing" : "paused";
    loop.button.setAttribute(
      "aria-label",
      (loop.wanted ? words.pause : words.play).replace("{title}", loop.title),
    );
  }
  if ("IntersectionObserver" in window) {
    const watch = new IntersectionObserver(
      (entries) =>
        entries.forEach((entry) => {
          const loop = loops.find((each) => each.fig === entry.target);
          loop.near = entry.isIntersecting;
          sync(loop);
        }),
      { rootMargin: "80px" },
    );
    loops.forEach((loop) => watch.observe(loop.fig));
  }
  loops.forEach(sync);
  document.addEventListener("visibilitychange", () => loops.forEach(sync));
  still.addEventListener("change", () =>
    loops.forEach((loop) => {
      loop.wanted = !still.matches;
      sync(loop);
    }),
  );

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

  // The Claws that watch: the one on the film's ledge and the one peeking over a tile. Their
  // eyes follow the pointer while they are on screen; off screen they hold still.
  const watchers = [...document.querySelectorAll(".peek, .claw-perch")].map((el) => {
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
    if (!frame) frame = requestAnimationFrame(look);
  }
  window.addEventListener(hover.matches ? "pointermove" : "pointerdown", onPointer, {
    passive: true,
  });

  // The peeking Claw comes up when a tile is hovered or focused, waves when it is its own
  // tile, and cheers when pressed.
  const peek = document.querySelector("[data-peek]");
  if (peek && tiles) {
    const art = peek.querySelector(".claw-art");
    const home = peek.closest(".tile");
    let beat = 0;
    let over = null;
    const settle = () => {
      if (beat) return;
      art.dataset.state = over === home ? "waiting" : "idle";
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
    peek.addEventListener("click", () => {
      clearTimeout(beat);
      art.dataset.state = "done";
      beat = setTimeout(() => {
        beat = 0;
        settle();
      }, 1700);
    });
  }
})();
