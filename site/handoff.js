// A three-part, local demonstration. No project or service is connected.
(function () {
  const stage = document.querySelector(".handoff");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const play = stage.querySelector(".play-handoff");
  const chapters = [...stage.querySelectorAll("[data-chapter]")];
  const thread = stage.querySelector(".thread");
  const open = stage.querySelector(".open-thread");
  const diff = stage.querySelector(".diff-switch");
  const patch = stage.querySelector("#thread-patch");
  let visible = false;
  let automatic = !reduced.matches && "IntersectionObserver" in window;
  let step = automatic ? 1 : 3;
  let timer;

  function showPatch(active) {
    patch.hidden = !active;
    stage.querySelector(".thread-work").hidden = active;
    diff.setAttribute("aria-expanded", String(active));
    diff.textContent = active ? "View thread" : "View diff";
  }

  function update() {
    clearTimeout(timer);
    stage.dataset.step = step;
    const playing = automatic && visible && !document.hidden;
    stage.toggleAttribute("data-playing", playing);
    play.setAttribute(
      "aria-label",
      playing ? "Pause handoff" : step === 3 ? "Replay handoff" : "Play handoff",
    );
    chapters.forEach((item, index) =>
      item.setAttribute("aria-pressed", String(index + 1 === step)),
    );
    if (playing) {
      timer = setTimeout(
        () => {
          step++;
          if (step === 3) automatic = false;
          update();
        },
        step === 1 ? 2800 : 4200,
      );
    }
  }

  chapters.forEach((item, index) =>
    item.addEventListener("click", () => {
      automatic = false;
      step = index + 1;
      showPatch(false);
      update();
    }),
  );
  play.addEventListener("click", () => {
    if (step === 3) step = 1;
    automatic = !automatic;
    showPatch(false);
    update();
  });
  open.addEventListener("click", () => {
    if (step === 1) step = 2;
    showPatch(false);
    update();
    thread.focus({ preventScroll: true });
    thread.scrollIntoView({ block: "nearest" });
  });
  diff.addEventListener("click", () => {
    if (step === 1) step = 2;
    automatic = false;
    showPatch(patch.hidden);
    update();
  });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting && entry.intersectionRatio >= 0.28;
        update();
      },
      { threshold: [0, 0.28] },
    ).observe(stage);
  } else visible = true;
  document.addEventListener("visibilitychange", update);
  reduced.addEventListener("change", () => {
    automatic = false;
    step = 3;
    update();
  });
  update();
  open.hidden = diff.hidden = stage.querySelector(".transport").hidden = false;
})();
