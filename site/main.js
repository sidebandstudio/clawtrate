// The home page's script: the install commands, the film, the questions,
// and the entrances. theme.js is the theme switch; claws.js adds the Claws and the logo row;
// live.js the name's entrance, the clips and the Claws that watch.
// The page reads fully without either, in dark.
// Screens follow the theme through CSS, so the first paint is already right.

(function () {
  // Copy the install command. The label says what happened, then goes back.
  document.querySelectorAll("[data-copy]").forEach((button) => {
    let reset = 0;
    const restore = () => {
      clearTimeout(reset);
      reset = 0;
      button.textContent = "Copy";
    };
    button.addEventListener("click", async () => {
      let said;
      try {
        await navigator.clipboard.writeText(button.parentElement.querySelector("code").textContent);
        said = "Copied";
      } catch {
        const code = button.parentElement.querySelector("code");
        window.getSelection().selectAllChildren(code);
        said = "Selected";
      }
      if (document.hidden) return;
      clearTimeout(reset);
      button.textContent = said;
      reset = setTimeout(restore, 1800);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && reset) restore();
    });
  });

  // Homebrew or curl: tabs over the two commands, the same choice in every box.
  const switches = [...document.querySelectorAll("[data-cmd]")];
  function choose(tool) {
    switches.forEach((box) => {
      box.querySelectorAll("[data-cmd-tabs] button").forEach((tab) => {
        const on = tab.dataset.tool === tool;
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
      });
      box.querySelectorAll(".cmd-box").forEach((panel) => {
        panel.hidden = panel.dataset.tool !== tool;
      });
    });
  }
  switches.forEach((box) => {
    const list = box.querySelector("[data-cmd-tabs]");
    const tabs = [...list.querySelectorAll("button")];
    list.setAttribute("role", "tablist");
    list.setAttribute("aria-labelledby", box.previousElementSibling.id);
    tabs.forEach((tab, index) => {
      const panel = box.querySelector(`.cmd-box[data-tool="${tab.dataset.tool}"]`);
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", panel.id);
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", tab.id);
      tab.addEventListener("click", () => choose(tab.dataset.tool));
      tab.addEventListener("keydown", (event) => {
        const last = tabs.length - 1;
        const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        const next = tabs[(to + tabs.length) % tabs.length];
        choose(next.dataset.tool);
        next.focus();
      });
    });
  });
  choose("brew");

  // The film plays by itself, muted and looping, while it is on screen and the page is
  // visible, with a pause button in its corner. Under reduced motion, or when the browser
  // refuses to start it, it waits on its poster for a press. Without script the video keeps
  // its own controls.
  const film = document.querySelector("[data-film]");
  const video = film.querySelector("video");
  const play = film.querySelector("[data-film-play]");
  const toggle = film.querySelector("[data-film-toggle]");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  video.controls = false;
  let wanted = !still.matches;
  let onScreen = true;
  function label() {
    const on = wanted;
    toggle.dataset.state = on ? "playing" : "paused";
    toggle.setAttribute("aria-label", on ? toggle.dataset.pause : toggle.dataset.play);
  }
  function sync() {
    if (wanted && onScreen && !document.hidden) {
      video.preload = "auto";
      video.play().catch(() => {
        // Refused: back to the poster and its play button.
        wanted = false;
        play.hidden = video.currentTime > 0;
        toggle.hidden = !play.hidden;
        label();
      });
    } else if (!video.paused) video.pause();
    label();
  }
  play.hidden = wanted;
  toggle.hidden = !wanted;
  play.addEventListener("click", () => {
    wanted = true;
    play.hidden = true;
    toggle.hidden = false;
    toggle.focus();
    sync();
  });
  toggle.addEventListener("click", () => {
    wanted = !wanted;
    sync();
  });
  still.addEventListener("change", () => {
    if (still.matches && wanted) {
      wanted = false;
      sync();
    }
  });
  document.addEventListener("visibilitychange", sync);
  if ("IntersectionObserver" in window)
    new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1].isIntersecting;
      sync();
    }).observe(film);
  sync();
  // The Clawling on the ledge leans in while the film plays and cheers each time it comes round.
  let last = 0;
  let cheer = 0;
  video.addEventListener("play", () => (film.dataset.state = "playing"));
  video.addEventListener("pause", () => {
    clearTimeout(cheer);
    film.dataset.state = "idle";
  });
  video.addEventListener("timeupdate", () => {
    if (video.currentTime + 1 < last && !video.paused) {
      film.dataset.state = "ended";
      clearTimeout(cheer);
      cheer = setTimeout(() => {
        if (!video.paused) film.dataset.state = "playing";
      }, 1800);
    }
    last = video.currentTime;
  });

  // Questions: one open at a time, under its question. A second click closes it; the arrow
  // keys move between questions.
  const faq = document.querySelector("[data-faq]");
  const questions = [...faq.querySelectorAll(".faq-q h3")].map((heading) => {
    const button = document.createElement("button");
    button.type = "button";
    button.id = heading.id;
    button.textContent = heading.textContent;
    button.setAttribute("aria-controls", heading.nextElementSibling.id);
    heading.replaceWith(button);
    return button;
  });
  const answerOf = (button) => document.getElementById(button.getAttribute("aria-controls"));
  function open(button) {
    questions.forEach((each) => {
      const on = each === button;
      each.setAttribute("aria-expanded", String(on));
      answerOf(each).hidden = !on;
    });
  }
  questions.forEach((button, index) => {
    button.addEventListener("click", () => {
      if (button.getAttribute("aria-expanded") === "true") {
        button.setAttribute("aria-expanded", "false");
        answerOf(button).hidden = true;
      } else open(button);
    });
    button.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      questions[(index + step + questions.length) % questions.length].focus();
    });
  });

  open(questions[0]);
  faq.dataset.interactive = "";

  // Entrances: the parts that arrive together rise in turn, once.
  const parts = [...document.querySelectorAll(".rise")];
  if (!("IntersectionObserver" in window)) {
    parts.forEach((el) => el.classList.add("in"));
    return;
  }
  const watcher = new IntersectionObserver(
    (entries) => {
      entries
        .filter((entry) => entry.isIntersecting)
        .forEach((entry, index) => {
          entry.target.style.setProperty("--i", String(Math.min(index, 5)));
          entry.target.classList.add("in");
          watcher.unobserve(entry.target);
        });
    },
    { rootMargin: "0px 0px -2% 0px" },
  );
  parts.forEach((el) => watcher.observe(el));
})();
