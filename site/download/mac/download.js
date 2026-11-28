// The download page's script: which build leads, the Terminal command, the setup clip, the
// Lantern's moment on a download, "What's new" and the entrances. theme.js is the theme switch
// and claws.js the Claws. Without this script the page offers both builds evenly, shows both
// commands, keeps the clip as its poster and "What's new" closed.

(function () {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const lantern = document.getElementById("dl-lantern");
  // The Lantern's moment and bubbles, as a press on it plays them (claws.js).
  const cheer = () => {
    if (lantern && !lantern.disabled) lantern.click();
  };

  // The Lantern's rise plays once. When it ends, or when focus first comes to the Lantern, it is
  // over for good, so moving focus on never plays it again.
  const zone = document.querySelector(".dl-lantern-zone");
  if (zone) {
    const surfaced = () => zone.classList.add("dl-surfaced");
    zone.addEventListener("animationend", (event) => {
      if (event.target === zone) surfaced();
    });
    zone.addEventListener("focusin", surfaced);
  }

  // Which build leads: only when the browser itself reports this Mac's chip. Safari and Firefox
  // never do, so there both stay even, with the line that says how to find out. An answer that
  // comes after someone has started on the buttons changes nothing: a control in use never moves.
  const get = document.querySelector("[data-get]");
  const chip = document.querySelector("[data-chip]");
  let started = false;
  ["focusin", "pointerover", "pointerdown"].forEach((type) =>
    get.addEventListener(type, () => (started = true)),
  );
  const ua = navigator.userAgentData;
  if (ua && ua.platform === "macOS" && ua.getHighEntropyValues) {
    ua.getHighEntropyValues(["architecture"]).then(
      ({ architecture }) => {
        const lead = get.querySelector(`[data-arch="${architecture}"]`);
        const words = chip.dataset[architecture];
        if (!lead || !words || started) return;
        get.prepend(lead);
        get.querySelectorAll("[data-arch]").forEach((link) => {
          if (link === lead) return;
          link.classList.remove("btn", "btn-primary");
          link.classList.add("dl-other");
          link.querySelector("span").textContent = link.dataset.other;
        });
        get.dataset.lead = architecture;
        chip.textContent = words;
      },
      () => {},
    );
  }
  get.querySelectorAll("[data-arch]").forEach((link) => link.addEventListener("click", cheer));

  // Copy the install command. The label says what happened, then goes back.
  document.querySelectorAll("[data-copy]").forEach((button) => {
    let reset = 0;
    const restore = () => {
      clearTimeout(reset);
      reset = 0;
      button.textContent = "Copy";
    };
    button.addEventListener("click", async () => {
      const code = button.parentElement.querySelector("code");
      let said;
      try {
        await navigator.clipboard.writeText(code.textContent);
        said = "Copied";
        cheer();
      } catch {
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

  // Homebrew or curl: tabs over the two commands.
  document.querySelectorAll("[data-cmd]").forEach((box) => {
    const list = box.querySelector("[data-cmd-tabs]");
    const tabs = [...list.querySelectorAll("button")];
    const choose = (tool) => {
      tabs.forEach((tab) => {
        const on = tab.dataset.tool === tool;
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
      });
      box.querySelectorAll(".cmd-box").forEach((panel) => {
        panel.hidden = panel.dataset.tool !== tool;
      });
    };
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
    choose("brew");
  });

  // The setup clip shows its poster until it plays. It loads only while it is near the screen,
  // and plays, muted and looping, only while a third of it is on screen and the page is
  // visible. It lets go of its file when it leaves that area or the page is hidden, and picks up
  // where it was when it comes back. The visitor's own play or pause is kept apart from the
  // system's motion setting: under reduced motion the clip waits on its poster until pressed,
  // and turning reduced motion on puts the poster back but never restarts a clip the visitor
  // paused. A play the browser refuses leaves the poster and a working play button.
  const fig = document.querySelector("[data-clip]");
  if (fig) {
    const media = fig.querySelector(".tile-media");
    const img = media.querySelector("img");
    const button = media.querySelector(".loop-toggle");
    const title = document.getElementById("next-title").textContent.trim();
    const watch = "IntersectionObserver" in window;
    let choice = null; // the visitor's own: "play" or "pause"
    let refused = false;
    let near = !watch;
    let seen = !watch;
    let playing = false;
    let pending = false;
    let time = 0;
    let dwell = 0;
    let inView = false;
    let video = null;
    const want = () => (choice ? choice === "play" : watch && !still.matches && !refused);
    const render = () => {
      const on = playing || (pending && want());
      button.dataset.state = on ? "playing" : "paused";
      button.setAttribute(
        "aria-label",
        (on ? fig.dataset.pause : fig.dataset.play).replace("{title}", title),
      );
    };
    const attach = () => {
      if (video) return;
      const v = document.createElement("video");
      // The source's own size, as the poster's attributes give it.
      v.width = Number(img.getAttribute("width"));
      v.height = Number(img.getAttribute("height"));
      v.setAttribute("aria-hidden", "true");
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      v.preload = "auto";
      v.addEventListener("playing", () => {
        playing = true;
        v.dataset.ready = "";
        render();
      });
      ["pause", "emptied"].forEach((type) =>
        v.addEventListener(type, () => {
          playing = false;
          render();
        }),
      );
      if (time) v.addEventListener("loadedmetadata", () => (v.currentTime = time), { once: true });
      v.src = fig.dataset.video;
      media.insertBefore(v, button);
      video = v;
    };
    // Lets go of the file: the poster shows again, and nothing more is fetched.
    const release = () => {
      if (!video) return;
      const v = video;
      video = null;
      playing = false;
      time = v.currentTime || time;
      v.pause();
      v.removeAttribute("src");
      v.load();
      v.remove();
    };
    const start = () => {
      const v = video;
      pending = true;
      v.play().then(
        () => {
          pending = false;
          render();
        },
        (error) => {
          pending = false;
          // A start cut short by a pause or by letting go of the file is not a refusal.
          if (v !== video || (error && error.name === "AbortError")) return render();
          refused = true;
          if (choice === "play") choice = null;
          sync();
        },
      );
    };
    const sync = () => {
      const show = !document.hidden;
      const run = want() && seen && show;
      const load = want() && near && show;
      if (run || load) attach();
      if (run) {
        if (video.paused && !pending) start();
      } else if (video) {
        if (!video.paused) video.pause();
        // Keep the frame the visitor paused on while it is near and motion is allowed;
        // otherwise back to the poster.
        if (!load && !(near && show && choice === "pause" && !still.matches)) release();
      }
      render();
    };
    button.hidden = false;
    button.addEventListener("click", () => {
      refused = false;
      choice = playing || (pending && want()) ? "pause" : "play";
      // A press counts as near and seen: the visitor is looking at it.
      if (choice === "play") near = seen = true;
      sync();
    });
    // The setting wins over a play the visitor chose before it; a pause stays theirs.
    still.addEventListener("change", () => {
      if (still.matches && choice === "play") choice = null;
      sync();
    });
    // On screen enough to play: a moment in view with the page showing. Time while the page is
    // hidden does not count, so the wait starts over when it shows again.
    const arm = () => {
      clearTimeout(dwell);
      if (inView && !seen && !document.hidden)
        dwell = setTimeout(() => {
          seen = true;
          sync();
        }, 220);
    };
    document.addEventListener("visibilitychange", () => {
      arm();
      sync();
    });
    // Near enough to load is a margin around the window; on screen enough to play is a third of
    // the clip in view for a moment, so a clip passed over by a quick scroll does not start.
    if (watch) {
      new IntersectionObserver(
        (entries) => {
          near = entries[entries.length - 1].isIntersecting;
          sync();
        },
        { rootMargin: "240px" },
      ).observe(fig);
      new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          inView = entry.isIntersecting && entry.intersectionRatio >= 0.33;
          arm();
          if (!inView) {
            seen = false;
            sync();
          }
        },
        { threshold: [0, 0.33, 0.66] },
      ).observe(fig);
    }
    render();
  }

  // What's new: open from the start while its lists are short, so the newest changes show
  // without a click; a long list stays closed under its heading.
  const news = document.querySelector(".whats-new");
  if (news && news.querySelectorAll("li").length <= 12) news.open = true;

  // Entrances: the parts below the first screen rise in turn, once. A part that takes focus
  // first is shown at once (style.css) and stays.
  const parts = [...document.querySelectorAll(".dl-rise")];
  if (!("IntersectionObserver" in window)) {
    document.documentElement.classList.remove("dl-entrances");
    return;
  }
  document.addEventListener("focusin", (event) =>
    event.target.closest?.(".dl-rise")?.classList.add("in"),
  );
  // The first screen's snow and the Lantern's drift wait while it is out of view.
  const hero = document.querySelector(".dl-hero");
  new IntersectionObserver((entries) =>
    hero.classList.toggle("dl-away", !entries[entries.length - 1].isIntersecting),
  ).observe(hero);
  const watcher = new IntersectionObserver(
    (entries) => {
      entries
        .filter((entry) => entry.isIntersecting)
        .forEach((entry, index) => {
          entry.target.style.setProperty("--i", String(Math.min(index, 4)));
          entry.target.classList.add("in");
          watcher.unobserve(entry.target);
        });
    },
    { rootMargin: "0px 0px -4% 0px" },
  );
  parts.forEach((el) => watcher.observe(el));
})();
