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

  // Which build leads: only when the browser itself reports this Mac's chip. Safari and Firefox
  // never do, so there both stay even, with the line that says how to find out.
  const get = document.querySelector("[data-get]");
  const chip = document.querySelector("[data-chip]");
  const ua = navigator.userAgentData;
  if (ua && ua.platform === "macOS" && ua.getHighEntropyValues) {
    ua.getHighEntropyValues(["architecture"]).then(
      ({ architecture }) => {
        const lead = get.querySelector(`[data-arch="${architecture}"]`);
        const words = chip.dataset[architecture];
        if (!lead || !words) return;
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

  // The setup clip plays, muted and looping, only while it is on screen and the page is visible.
  // It is fetched only then: a clip that leaves the screen before it has all arrived stops
  // downloading. Under reduced motion, or when the browser refuses to play it, it waits on its
  // poster with its play button showing.
  const fig = document.querySelector("[data-clip]");
  if (fig) {
    const media = fig.querySelector(".tile-media");
    const img = media.querySelector("img");
    const button = media.querySelector(".loop-toggle");
    const title = document.getElementById("next-title").textContent.trim();
    let wanted = !still.matches;
    let near = false;
    let video = null;
    const label = () => {
      button.dataset.state = wanted ? "playing" : "paused";
      button.setAttribute(
        "aria-label",
        (wanted ? fig.dataset.pause : fig.dataset.play).replace("{title}", title),
      );
    };
    const drop = () => {
      video.removeAttribute("src");
      video.load();
      video.remove();
      video = null;
    };
    const whole = () =>
      video.buffered.length > 0 &&
      video.buffered.end(video.buffered.length - 1) >= video.duration - 0.1;
    const sync = () => {
      const go = wanted && near && !document.hidden;
      if (go && !video) {
        video = document.createElement("video");
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = "auto";
        video.poster = img.currentSrc || img.src;
        video.width = img.width;
        video.height = img.height;
        video.setAttribute("aria-hidden", "true");
        video.addEventListener("playing", () => (video.dataset.ready = ""));
        video.src = fig.dataset.video;
        media.insertBefore(video, button);
      }
      if (go) {
        const playing = video;
        video.play().catch((error) => {
          // A pause or a drop interrupts a play on purpose; anything else is a refusal.
          if (error.name === "AbortError" || playing !== video) return;
          wanted = false;
          label();
        });
      } else if (video) {
        video.pause();
        if (!near && !whole()) drop();
      }
      label();
    };
    button.hidden = false;
    button.addEventListener("click", () => {
      wanted = !wanted;
      sync();
    });
    still.addEventListener("change", () => {
      wanted = !still.matches;
      sync();
    });
    document.addEventListener("visibilitychange", sync);
    if ("IntersectionObserver" in window)
      new IntersectionObserver(
        (entries) => {
          near = entries[entries.length - 1].isIntersecting;
          sync();
        },
        { rootMargin: "80px" },
      ).observe(fig);
    label();
  }

  // What's new: open from the start while its lists are short, so the newest changes show
  // without a click; a long list stays closed under its heading.
  const news = document.querySelector(".whats-new");
  if (news && news.querySelectorAll("li").length <= 12) news.open = true;

  // Entrances: the parts below the first screen rise in turn, once.
  const parts = [...document.querySelectorAll(".dl-rise")];
  if (!("IntersectionObserver" in window)) {
    document.documentElement.classList.remove("dl-entrances");
    return;
  }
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
