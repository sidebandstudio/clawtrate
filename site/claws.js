// The Claws and the logo row, on both pages. A Claw rests in one state,
// reacts while the pointer or focus is in its zone, and plays a moment when
// pressed. A Claw that wears something swaps it for the next accessory on a
// press, and one marked data-wake comes up and plays its moment when its
// section scrolls in. Under reduced motion each state is a still pose. Without
// this script each Claw shows its resting pose as a disabled button, and the
// logos show at once.

(function () {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const draw = window.ClawDraw;
  const wakers = [];
  document.querySelectorAll("[data-claw]").forEach((claw) => {
    const art = claw.querySelector(".claw-art");
    const zone = claw.closest("[data-claw-zone]") || claw;
    // Other controls that wake this Claw too, such as the download button beside it.
    const cues = claw.id ? [...document.querySelectorAll(`[data-claw-cue="${claw.id}"]`)] : [];
    const moment = claw.dataset.moment.split(" ").map((step) => {
      const [state, ms] = step.split(":");
      return { state, ms: Number(ms) };
    });
    let rest = art.dataset.state;
    let near = 0;
    let timer = 0;
    let playing = false;

    function settle() {
      if (!playing) art.dataset.state = near > 0 ? claw.dataset.react : rest;
    }
    function play(index) {
      if (index >= moment.length) {
        playing = false;
        zone.removeAttribute("data-burst");
        settle();
        return;
      }
      art.dataset.state = moment[index].state;
      timer = setTimeout(() => play(index + 1), moment[index].ms);
    }

    for (const target of [zone, ...cues]) {
      let inside = false;
      let focused = false;
      const update = (pointer, focus) => {
        const was = inside || focused;
        inside = pointer;
        focused = focus;
        const is = inside || focused;
        if (is !== was) near += is ? 1 : -1;
        settle();
      };
      target.addEventListener("pointerenter", () => update(true, focused));
      target.addEventListener("pointerleave", () => update(false, focused));
      target.addEventListener("focusin", () => update(inside, true));
      target.addEventListener("focusout", (event) => {
        if (!target.contains(event.relatedTarget)) update(inside, false);
      });
    }

    let burst = 0;
    let pops = [];
    const dressed = draw && art.dataset.wear;
    function celebrate() {
      clearTimeout(timer);
      cancelAnimationFrame(burst);
      playing = true;
      // Restart the bubbles two frames later, even when pressed again mid-moment:
      // with one frame the browser can merge the removal and the re-add, and the
      // bubbles keep their old timeline.
      zone.removeAttribute("data-burst");
      burst = requestAnimationFrame(() => {
        burst = requestAnimationFrame(() => {
          burst = 0;
          zone.setAttribute("data-burst", "");
        });
      });
      play(0);
    }
    claw.addEventListener("click", () => {
      if (dressed) {
        const wear = draw.swap(art);
        claw.setAttribute("aria-label", draw.label(art, true));
        if (!still.matches)
          pops = [...wear].map((el) =>
            el.animate(
              [
                { opacity: 0, translate: "0 -7px", scale: "0.3" },
                { opacity: 1, translate: "0 0", scale: "1.18", offset: 0.6 },
                { opacity: 1, translate: "0 0", scale: "1" },
              ],
              { duration: 520, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
            ),
          );
      }
      celebrate();
    });
    // Motion turned off mid-swap: the accessory is simply on.
    still.addEventListener("change", () => {
      if (!still.matches) return;
      pops.forEach((pop) => pop.finish());
      pops = [];
    });
    if (claw.hasAttribute("data-wake")) {
      // It waits out of sight only if it is out of sight now: one already on screen
      // when this script arrives stays as drawn.
      const box = claw.getBoundingClientRect();
      if (box.bottom <= 0 || box.top >= window.innerHeight) claw.setAttribute("data-asleep", "");
      wakers.push({ claw, celebrate });
    }
    // A hidden page ends the moment where it is.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) return;
      clearTimeout(timer);
      cancelAnimationFrame(burst);
      timer = 0;
      playing = false;
      zone.removeAttribute("data-burst");
      settle();
    });
    claw.setAttribute(
      "aria-label",
      dressed ? draw.label(art, true) : `${claw.getAttribute("aria-label")} Press to play.`,
    );
    claw.disabled = false;

    // On the home page the Claw follows the film: it bobs along while the film
    // plays and celebrates each time it comes round.
    const film = claw.closest("[data-film]");
    if (film) {
      const poses = { idle: art.dataset.state, playing: "working", ended: "done" };
      const follow = () => {
        rest = poses[film.dataset.state] || poses.idle;
        settle();
      };
      new MutationObserver(follow).observe(film, {
        attributes: true,
        attributeFilter: ["data-state"],
      });
      // The film may have started before this script ran.
      follow();
    }
  });

  // The Claws beside headings come up and play their moment once their section is in view.
  const wake = ({ claw, celebrate }) => {
    claw.setAttribute("data-woke", "");
    if (!still.matches && !document.hidden) setTimeout(celebrate, 380);
  };
  // The logo row: the logos come in one after another, once.
  const rows = document.querySelectorAll("[data-reveal]");
  if (!("IntersectionObserver" in window)) {
    wakers.forEach((each) => each.claw.setAttribute("data-woke", ""));
    rows.forEach((row) => row.classList.add("in"));
    return;
  }
  const waking = new IntersectionObserver(
    (entries) =>
      entries
        .filter((entry) => entry.isIntersecting)
        .forEach((entry) => {
          wake(wakers.find((each) => each.claw === entry.target));
          waking.unobserve(entry.target);
        }),
    { rootMargin: "0px 0px -12% 0px" },
  );
  wakers.forEach((each) => waking.observe(each.claw));
  const watcher = new IntersectionObserver(
    (entries) => {
      entries
        .filter((entry) => entry.isIntersecting)
        .forEach((entry) => {
          entry.target.classList.add("in");
          watcher.unobserve(entry.target);
        });
    },
    { rootMargin: "0px 0px -8% 0px" },
  );
  rows.forEach((row) => watcher.observe(row));
})();
