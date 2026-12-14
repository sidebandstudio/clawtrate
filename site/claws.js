// The Claws in the guide. A Claw rests in one state,
// reacts while the pointer or focus is in its zone, and plays a moment when
// pressed. A Claw that wears something swaps it for the next accessory on a
// press, and one marked data-wake comes up and plays its moment when its
// section scrolls in. Under reduced motion each state is a still pose. Without
// this script each Claw shows its resting pose as a disabled button.

(function () {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const draw = window.ClawDraw;
  const wakers = [];
  document.querySelectorAll("[data-claw]").forEach((claw) => {
    const art = claw.querySelector(".claw-art");
    const zone = claw.closest("[data-claw-zone]") || claw;
    const moment = claw.dataset.moment.split(" ").map((step) => {
      const [state, ms] = step.split(":");
      return { state, ms: Number(ms) };
    });
    const rest = art.dataset.state;
    let focused = false;
    let inside = false;
    let timer = 0;
    let playing = false;

    function settle() {
      if (!playing) art.dataset.state = inside || focused ? claw.dataset.react : rest;
    }
    function play(index) {
      if (index >= moment.length) {
        playing = false;
        settle();
        return;
      }
      art.dataset.state = moment[index].state;
      timer = setTimeout(() => play(index + 1), moment[index].ms);
    }

    zone.addEventListener("pointerenter", () => {
      inside = true;
      settle();
    });
    zone.addEventListener("pointerleave", () => {
      inside = false;
      settle();
    });
    zone.addEventListener("focusin", () => {
      focused = true;
      settle();
    });
    zone.addEventListener("focusout", (event) => {
      if (!zone.contains(event.relatedTarget)) {
        focused = false;
        settle();
      }
    });

    let pops = [];
    const dressed = draw && art.dataset.wear;
    function celebrate() {
      clearTimeout(timer);
      playing = true;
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
      timer = 0;
      playing = false;
      settle();
    });
    claw.setAttribute(
      "aria-label",
      dressed ? draw.label(art, true) : `${claw.getAttribute("aria-label")} Press to play.`,
    );
    claw.disabled = false;
  });

  // The Claws beside headings come up and play their moment once their section is in view.
  const wake = ({ claw, celebrate }) => {
    claw.setAttribute("data-woke", "");
    if (!still.matches && !document.hidden) setTimeout(celebrate, 380);
  };
  if (!("IntersectionObserver" in window)) {
    wakers.forEach((each) => each.claw.setAttribute("data-woke", ""));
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
})();
