// The home page's life: the name's entrance, the looping clips, and the Claws that watch.
// The page reads fully without it: the name shows whole, and each clip is its poster.

(function () {
  const root = document.documentElement;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const hover = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
  const EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)";
  const SPRING = "cubic-bezier(0.3, 1.45, 0.5, 1)";

  // The name, once, on load: the slogan's Claw and trate light up, then each flies up from
  // the slogan into the name, and the logo lands beside them. Transform and opacity only.
  const name = document.querySelector("[data-name]");
  function intro() {
    if (!root.classList.contains("intro")) return;
    // Too late (a slow font): show the name as it is.
    if (still.matches || performance.now() > 1400) return root.classList.remove("intro");
    const frags = [name.querySelector(".frag-claw"), name.querySelector(".frag-trate")];
    try {
      frags.forEach((frag, i) => {
        frag.animate([{ transform: "scaleX(0)" }, { transform: "none" }], {
          pseudoElement: "::before",
          duration: 520,
          delay: 120 + i * 160,
          easing: EASE,
          fill: "backwards",
        });
      });
    } catch {
      // A browser that cannot animate the mark shows it at once.
    }
    // The word stays one text node. A hidden copy of each half flies from the slogan to
    // where that half of the word sits, and the copies give way to the word at the end.
    const word = name.querySelector(".name-word");
    const text = word.firstChild;
    const box = word.parentElement.getBoundingClientRect();
    const range = document.createRange();
    word.style.opacity = "0";
    const flights = frags.map((frag, i) => {
      range.setStart(text, i ? 4 : 0);
      range.setEnd(text, i ? 9 : 4);
      const a = range.getBoundingClientRect();
      const b = frag.getBoundingClientRect();
      const half = document.createElement("span");
      half.className = "name-half";
      half.setAttribute("aria-hidden", "true");
      half.textContent = range.toString();
      half.style.left = `${a.left - box.left}px`;
      half.style.top = `${a.top - box.top}px`;
      half.style.lineHeight = `${a.height}px`;
      half.style.transformOrigin = "0 0";
      word.parentElement.append(half);
      return half
        .animate(
          [
            {
              transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.height / a.height})`,
              opacity: 0,
            },
            { opacity: 1, offset: 0.3 },
            { transform: "none", opacity: 1 },
          ],
          { duration: 900, delay: 480 + i * 140, easing: EASE, fill: "backwards" },
        )
        .finished.then(() => half);
    });
    Promise.all(flights).then(
      (halves) => {
        word.style.removeProperty("opacity");
        halves.forEach((half) => half.remove());
      },
      () => word.style.removeProperty("opacity"),
    );
    name.querySelector(".name-logo").animate(
      [
        { transform: "scale(0.4) rotate(-14deg)", opacity: 0 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 640, delay: 1180, easing: SPRING, fill: "backwards" },
    );
    root.classList.remove("intro");
  }
  if (name) {
    const fonts = document.fonts ? document.fonts.ready : Promise.resolve();
    Promise.race([fonts, new Promise((done) => setTimeout(done, 700))]).then(intro, intro);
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
