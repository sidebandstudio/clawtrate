// The Claws' band: eight Claws from the app's avatar spec, a cast that performs as
// the visitor scrolls. They arrive one after another, each the way its family moves
// (a Clawling scuttles in sideways, a Shellfolk slides in tucked in its shell and comes
// out, a Lantern drifts down), then each puts on one of the app's eight accessories, then
// a wave runs down the line. Scrolling back plays it back. Fast scrolling makes them
// scramble. At rest two or three act out the spec's poses on their own clocks, their
// eyes follow the pointer and the nearest one notices it. A press plays a Claw's
// moment and swaps what it wears for the next accessory.
//
// The arrival is a scroll-driven animation where the browser has view timelines;
// elsewhere one requestAnimationFrame loop sets the same animations' time from the
// scroll position. The accessories and the wave are moments the scroll sets off as it
// passes their points, so a Claw never rests halfway through one. The loop, the timers and the pointer listener run only
// while the band is on screen, the page is visible and motion is allowed. Under
// reduced motion every Claw stands in place, dressed, in a still pose; a press still
// swaps what it wears.

(function () {
  const stage = document.querySelector("[data-cast]");
  const draw = window.ClawDraw;
  if (!stage || !draw) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const hover = window.matchMedia("(any-hover: hover) and (any-pointer: fine)");
  const NEAR = 160; // px from a Claw's middle that counts as near
  const OUT = "cubic-bezier(0.2, 0.7, 0.2, 1)";
  const SPRING = "cubic-bezier(0.3, 1.5, 0.5, 1)";
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const random = (from, to) => from + Math.random() * (to - from);
  // Where each part happens, as a share of the band's scroll (see measure()).
  const ARRIVE = (i) => [0.1 + 0.04 * i, 0.3 + 0.04 * i];
  const DRESS = (i) => 0.5 + 0.045 * i;
  // Crossing this point sends a wave down the line, left to right going down the page and
  // right to left coming back.
  const WAVE = 0.86;
  // What each family does, by the spec's poses: on the way in, and at rest.
  const TRAVEL = { clawling: "working", shellfolk: "shell", lantern: "thinking" };
  const HABITS = {
    clawling: ["thinking", "working", "working", "done"],
    shellfolk: ["thinking", "working", "done"],
    lantern: ["thinking", "thinking", "working", "done"],
  };

  const claws = [...stage.querySelectorAll(".pc")].map((li, i) => {
    const art = li.querySelector(".claw-art");
    return {
      i,
      li,
      art,
      button: li.querySelector(".pc-press"),
      go: li.querySelector(".pc-go"),
      hop: li.querySelector(".pc-hop"),
      family: li.dataset.family,
      gaze: art.dataset.gaze.split(" ").map(Number),
      arrive: null,
      wave: null,
      waveTimer: 0,
      travel: false,
      waving: false,
      dressed: true,
      habit: null,
      habitEnds: 0,
      beat: 0,
      scramble: 0,
      notice: null,
      squash: null,
      pops: [],
    };
  });

  // The pose a Claw shows: a press first, then what scrolling asks, then its habit.
  function pose(claw) {
    let state = "idle";
    if (claw.beat) state = "done";
    else if (claw.travel) state = TRAVEL[claw.family];
    else if (claw.scramble) state = "working";
    else if (claw.waving) state = "done";
    else if (claw.habit) state = claw.habit;
    if (claw.art.dataset.state !== state) claw.art.dataset.state = state;
  }

  // An accessory lands with a pop, or lifts off when scrolling goes back past it.
  function dress(claw, on, animate) {
    if (claw.dressed === on) return;
    claw.dressed = on;
    claw.pops.forEach((pop) => pop.cancel());
    claw.pops = [];
    const wear = claw.art.querySelectorAll(".wear");
    if (!animate) {
      claw.art.toggleAttribute("data-bare", !on);
      return;
    }
    if (on) {
      claw.art.removeAttribute("data-bare");
      claw.pops = [...wear].map((el) =>
        el.animate(
          [
            { opacity: 0, translate: "0 -7px", scale: "0.3" },
            { opacity: 1, translate: "0 0", scale: "1.18", offset: 0.6 },
            { opacity: 1, translate: "0 0", scale: "1" },
          ],
          { duration: 520, easing: OUT },
        ),
      );
      celebrate(claw, 1300);
    } else {
      claw.pops = [...wear].map((el) =>
        el.animate([{ opacity: 1 }, { opacity: 0, translate: "0 -5px", scale: "0.4" }], {
          duration: 220,
          easing: OUT,
          fill: "forwards",
        }),
      );
      const pops = claw.pops;
      pops[0]?.finished.then(
        () => {
          // Only if nothing has dressed it again since.
          if (claw.pops !== pops) return;
          claw.art.setAttribute("data-bare", "");
          pops.forEach((pop) => pop.cancel());
          claw.pops = [];
        },
        () => {},
      );
    }
  }

  function celebrate(claw, ms) {
    clearTimeout(claw.beat);
    claw.beat = setTimeout(() => {
      claw.beat = 0;
      pose(claw);
    }, ms);
    pose(claw);
  }

  // A press: the Claw's moment and the next accessory, popped on.
  claws.forEach((claw) => {
    const { button, art } = claw;
    button.disabled = false;
    button.setAttribute("aria-label", draw.label(art, true));
    button.addEventListener("click", () => {
      const wear = draw.swap(art);
      button.setAttribute("aria-label", draw.label(art, true));
      claw.dressed = true;
      art.removeAttribute("data-bare");
      claw.pops.forEach((pop) => pop.cancel());
      claw.pops = [];
      if (!running) return;
      claw.pops = [...wear].map((el) =>
        el.animate(
          [
            { opacity: 0, translate: "0 -7px", scale: "0.3" },
            { opacity: 1, translate: "0 0", scale: "1.18", offset: 0.6 },
            { opacity: 1, translate: "0 0", scale: "1" },
          ],
          { duration: 520, easing: OUT },
        ),
      );
      celebrate(claw, 1700);
    });
  });

  // The band's scroll: 0 when the Claws' row comes up at the bottom of the window (the
  // start of the view timeline's cover range), 1 a
  // little before the page can scroll no further, so the whole show plays on any window.
  let span = 1;
  let from = 0;
  function measure() {
    const box = stage.getBoundingClientRect();
    const top = box.top + window.scrollY;
    const end = document.documentElement.scrollHeight - window.innerHeight;
    from = top - window.innerHeight;
    span = Math.max(240, Math.min(window.innerHeight * 0.9, end - from - 24));
  }

  // Where each Claw comes in from: Clawlings and Shellfolk from the nearer side of the
  // window, Lanterns from above.
  function arrival(claw) {
    const box = claw.li.getBoundingClientRect();
    const left = box.left + box.width / 2 < window.innerWidth / 2;
    const side = left ? -(box.right + 24) : window.innerWidth - box.left + 24;
    if (claw.family === "lantern")
      return [
        { transform: "translateY(-150%) rotate(16deg)", opacity: 0, easing: "ease-out" },
        { opacity: 1, offset: 0.25 },
        { transform: "translateY(-38%) rotate(-9deg)", offset: 0.55, easing: "ease-in-out" },
        { transform: "translateY(-8%) rotate(4deg)", offset: 0.82, easing: "ease-in-out" },
        { transform: "none", opacity: 1 },
      ];
    if (claw.family === "shellfolk")
      return [
        { transform: `translateX(${side}px) rotate(${left ? 8 : -8}deg)`, opacity: 0, easing: OUT },
        { opacity: 1, offset: 0.2 },
        { transform: `translateX(${left ? 6 : -6}%)`, offset: 0.8, easing: "ease-in-out" },
        { transform: "none", opacity: 1 },
      ];
    return [
      { transform: `translateX(${side}px)`, opacity: 0, easing: "cubic-bezier(0.3, 0.6, 0.3, 1)" },
      { opacity: 1, offset: 0.2 },
      { transform: "none", opacity: 1 },
    ];
  }
  const WAVE_FRAMES = [
    { transform: "none", easing: "cubic-bezier(0.3, 0, 0.3, 1)" },
    {
      transform: "translateY(-26%) rotate(-5deg)",
      offset: 0.45,
      easing: "cubic-bezier(0.5, 0, 0.7, 1)",
    },
    { transform: "translateY(2%)", offset: 0.8 },
    { transform: "none" },
  ];

  let timeline = null;
  function build() {
    measure();
    claws.forEach((claw) => {
      claw.arrive?.cancel();
    });
    // A scroll-driven timeline where there is one: the browser moves the Claws itself.
    timeline = "ViewTimeline" in window ? new window.ViewTimeline({ subject: stage }) : null;
    const range = ([a, b]) =>
      timeline
        ? {
            timeline,
            rangeStart: { rangeName: "cover", offset: CSS.px(a * span) },
            rangeEnd: { rangeName: "cover", offset: CSS.px(b * span) },
          }
        : {};
    claws.forEach((claw) => {
      const options = { duration: 1000, fill: "both" };
      claw.arrive = claw.go.animate(arrival(claw), { ...options, ...range(ARRIVE(claw.i)) });
      if (!timeline) claw.arrive.pause();
    });
    last = -1;
    tick(true);
  }
  function unbuild() {
    claws.forEach((claw) => {
      claw.arrive?.cancel();
      claw.arrive = null;
    });
  }

  // The one loop: scroll position, speed and the pointer, read once per frame.
  let running = false;
  let frame = 0;
  let last = -1;
  let lastP = null;
  let lastY = 0;
  let lastT = 0;
  let pointer = null;
  let nearest = null;
  // The pointer, the scroll or the layout moved since the eyes were last aimed.
  let aim = false;
  function tick(force) {
    const y = window.scrollY;
    const now = performance.now();
    if (force === true || y !== last) {
      aim = true;
      const p = (y - from) / span;
      // A band left as drawn (see update()) has no arrival to set.
      if (claws[0].arrive)
        claws.forEach((claw) => {
          const [a0, a1] = ARRIVE(claw.i);
          const a = clamp((p - a0) / (a1 - a0));
          if (!timeline) claw.arrive.currentTime = a * 1000;
          // A Shellfolk comes out of its shell a little before it stops.
          claw.travel = a > 0 && a < (claw.family === "shellfolk" ? 0.86 : 0.97);
          dress(claw, p >= DRESS(claw.i), force !== true);
          pose(claw);
        });
      // Fast scrolling: they scramble, one after another down the line.
      const speed = Math.abs(y - lastY) / Math.max(1, now - lastT);
      if (speed > 3.2 && force !== true)
        claws.forEach((claw) => {
          if (claw.travel || claw.scramble) return;
          claw.scramble = setTimeout(() => {
            claw.scramble = setTimeout(() => {
              claw.scramble = 0;
              pose(claw);
            }, 900);
            pose(claw);
            claw.squash = claw.art.animate([{ scale: "1.08 0.9" }, { scale: "1" }], {
              duration: 320,
              easing: SPRING,
            });
          }, claw.i * 45);
        });
      if (force !== true && lastP !== null && lastP < WAVE !== p < WAVE) wave(p >= WAVE);
      lastP = p;
      last = y;
    }
    lastY = y;
    lastT = now;
    if (pointer && aim) {
      aim = false;
      look();
    }
    if (running) frame = requestAnimationFrame(tick);
  }

  // The wave: each Claw hops and celebrates in turn.
  function wave(down) {
    claws.forEach((claw) => {
      const at = (down ? claw.i : claws.length - 1 - claw.i) * 75;
      claw.wave?.cancel();
      claw.wave = claw.hop.animate(WAVE_FRAMES, { duration: 720, delay: at });
      clearTimeout(claw.waveTimer);
      claw.waveTimer = setTimeout(() => {
        claw.waving = true;
        pose(claw);
        claw.waveTimer = setTimeout(() => {
          claw.waving = false;
          pose(claw);
        }, 1000);
      }, at);
    });
  }

  function look() {
    const boxes = claws.map((claw) => claw.li.getBoundingClientRect());
    let best = null;
    let bestDistance = NEAR;
    claws.forEach((claw, i) => {
      const box = boxes[i];
      const dx = pointer.x - (box.left + box.width / 2);
      const dy = pointer.y - (box.top + box.height * 0.3);
      const distance = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, distance / 90) * 1.15;
      const x = (dx / distance) * reach - claw.gaze[0];
      const y = (dy / distance) * reach * 0.8 - claw.gaze[1];
      claw.art.style.setProperty("--look-x", `${x.toFixed(2)}px`);
      claw.art.style.setProperty("--look-y", `${y.toFixed(2)}px`);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = claw;
      }
    });
    if (best === nearest) return;
    nearest = best;
    // Noticed: a small hop, on its own property so it adds to the wave.
    if (best && !best.travel) {
      best.notice?.cancel();
      best.notice = best.hop.animate(
        [
          { translate: "0 0", easing: OUT },
          { translate: "0 -12%", offset: 0.35, easing: "ease-in" },
          { translate: "0 0", offset: 0.62, easing: OUT },
          { translate: "0 -3%", offset: 0.8, easing: "ease-in" },
          { translate: "0 0" },
        ],
        { duration: 540 },
      );
    }
  }
  function onPointer(event) {
    pointer = { x: event.clientX, y: event.clientY };
    aim = true;
  }

  // At rest: every so often one Claw takes up one of its family's poses for a few
  // seconds, so two or three are always doing something different.
  let conductor = 0;
  function conduct() {
    const now = performance.now();
    claws.forEach((claw) => {
      if (claw.habit && now > claw.habitEnds) {
        claw.habit = null;
        pose(claw);
      }
    });
    const free = claws.filter((claw) => !claw.habit && !claw.travel && !claw.beat);
    const busy = claws.length - free.length;
    if (free.length && (busy < 2 || (busy < 3 && Math.random() < 0.45))) {
      const claw = free[Math.floor(Math.random() * free.length)];
      const habits = HABITS[claw.family];
      claw.habit = habits[Math.floor(Math.random() * habits.length)];
      claw.habitEnds = now + (claw.habit === "done" ? 1600 : random(1800, 3600));
      pose(claw);
    }
    conductor = setTimeout(conduct, random(500, 1100));
  }

  let listening = "";
  function start() {
    if (running) return;
    running = true;
    stage.removeAttribute("data-paused");
    lastY = window.scrollY;
    lastT = performance.now();
    listening = hover.matches ? "pointermove" : "pointerdown";
    window.addEventListener(listening, onPointer, { passive: true });
    frame = requestAnimationFrame(tick);
    conductor = setTimeout(conduct, 400);
  }
  // Every stop leaves nothing waiting: no frame, timer or listener.
  function stop() {
    running = false;
    stage.setAttribute("data-paused", "");
    cancelAnimationFrame(frame);
    clearTimeout(conductor);
    frame = conductor = 0;
    if (listening) window.removeEventListener(listening, onPointer);
    listening = "";
    pointer = nearest = null;
    claws.forEach((claw) => {
      clearTimeout(claw.beat);
      clearTimeout(claw.scramble);
      clearTimeout(claw.waveTimer);
      claw.wave?.cancel();
      claw.beat = claw.scramble = claw.waveTimer = 0;
      claw.waving = false;
      claw.habit = null;
      claw.notice?.cancel();
      claw.squash?.cancel();
      // An accessory still popping on or off lands where it was going.
      claw.pops.forEach((pop) => pop.finish());
      claw.art.style.removeProperty("--look-x");
      claw.art.style.removeProperty("--look-y");
      pose(claw);
    });
  }
  // Reduced motion: everyone in place, dressed and still.
  function rest() {
    stop();
    unbuild();
    claws.forEach((claw) => {
      claw.travel = claw.waving = false;
      dress(claw, true, false);
      pose(claw);
    });
  }

  // A band the visitor is looking at is never reset: one that is on screen when this
  // script arrives, or when motion is turned back on, stays as drawn, in place and
  // dressed. Its show is set up once it is off screen, for the next time it is reached.
  let visible = false;
  function update() {
    if (still.matches) return rest();
    if (visible && !document.hidden) return start();
    stop();
    if (!visible && !claws[0].arrive) build();
  }
  document.addEventListener("visibilitychange", update);
  still.addEventListener("change", update);
  hover.addEventListener("change", () => {
    if (!running) return;
    stop();
    update();
  });
  let resize = 0;
  window.addEventListener(
    "resize",
    () => {
      clearTimeout(resize);
      resize = setTimeout(() => {
        if (still.matches) return;
        if (claws[0].arrive) build();
        else {
          measure();
          aim = true;
        }
      }, 150);
    },
    { passive: true },
  );

  // Without IntersectionObserver the band stays as it is drawn: in place and dressed.
  if (!("IntersectionObserver" in window)) return rest();
  if (!still.matches) {
    const box = stage.getBoundingClientRect();
    // Until the band is reached, the Claws wait off stage and undressed.
    if (box.bottom <= 0 || box.top >= window.innerHeight) build();
    else measure();
    stop();
  } else rest();
  new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting;
    update();
  }).observe(stage);
})();
