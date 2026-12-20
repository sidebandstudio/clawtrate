// Every scene reads as a figure without scripting. Selecting a tab exposes one
// at a time, and clips.js starts and stops the corresponding video on visibility.
(function () {
  function setupTabs(list, title) {
    const tabs = [...list.querySelectorAll("button")];
    const panel = (tab) => document.getElementById(tab.getAttribute("aria-controls"));
    function select(current) {
      for (const tab of tabs) {
        tab.setAttribute("aria-selected", String(tab === current));
        tab.tabIndex = tab === current ? 0 : -1;
        panel(tab).hidden = tab !== current;
      }
    }
    list.setAttribute("role", "tablist");
    list.setAttribute("aria-labelledby", title);
    tabs.forEach((tab, index) => {
      tab.setAttribute("role", "tab");
      panel(tab).setAttribute("role", "tabpanel");
      panel(tab).setAttribute("aria-labelledby", tab.id);
      panel(tab).tabIndex = 0;
      tab.addEventListener("click", () => select(tab));
      tab.addEventListener("keydown", (event) => {
        const position = {
          ArrowRight: index + 1,
          ArrowLeft: index - 1,
          ArrowDown: index + 1,
          ArrowUp: index - 1,
          Home: 0,
          End: tabs.length - 1,
        }[event.key];
        if (position === undefined) return;
        event.preventDefault();
        const next = tabs[(position + tabs.length) % tabs.length];
        select(next);
        next.focus();
      });
    });
    select(tabs[0]);
    list.hidden = false;
    return select;
  }

  setupTabs(document.querySelector(".job-choices"), "jobs-title");
  const selectTour = setupTabs(document.querySelector(".views"), "tour-title");
  for (const link of document.querySelectorAll("[data-show]")) {
    link.addEventListener("click", () => selectTour(document.getElementById(link.dataset.show)));
  }

  // Keep small type in the application screenshots readable on a phone.
  const viewer = document.querySelector(".viewer");
  if (viewer.showModal) {
    const stage = viewer.querySelector("div");
    const title = viewer.querySelector("strong");
    for (const image of document.querySelectorAll(".app-view .screen-dark")) {
      const frame = image.parentElement;
      const name = frame.closest("figure").querySelector(".tile-title").textContent;
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "enlarge";
      trigger.setAttribute("aria-label", "Enlarge " + name + " screenshot");
      trigger.setAttribute("aria-haspopup", "dialog");
      frame.append(trigger);
      trigger.append(...frame.querySelectorAll("img"));
      trigger.insertAdjacentHTML(
        "beforeend",
        '<svg aria-hidden="true" viewBox="0 0 20 20"><path d="M4 9V4h5m2 12h5v-5M4 4l5 5m7 7-5-5"/></svg>',
      );
      trigger.addEventListener("click", () => {
        const shot = trigger.querySelector(
          document.documentElement.dataset.theme === "light" ? ".screen-light" : ".screen-dark",
        );
        const full = new Image();
        full.src = shot.src;
        full.alt = shot.alt;
        stage.replaceChildren(full);
        title.textContent = name;
        viewer.showModal();
        stage.scrollTo(0, 0);
      });
    }
    viewer.querySelector("button").addEventListener("click", () => viewer.close());
    viewer.addEventListener("click", (event) => {
      if (event.target === viewer) viewer.close();
    });
  }

  const terminal = document.querySelector(".terminal");
  document.addEventListener("click", (event) => {
    if (!terminal.contains(event.target)) terminal.open = false;
  });
  document.addEventListener("focusin", (event) => {
    if (!terminal.contains(event.target)) terminal.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (terminal.open && event.key === "Escape") {
      terminal.open = false;
      terminal.querySelector("summary").focus();
    }
  });

  const audio = document.querySelector(".console audio");
  const listen = document.querySelector(".listen");
  listen.hidden = false;
  function playback() {
    listen.toggleAttribute("data-playing", !audio.paused);
    listen.lastElementChild.textContent = audio.paused ? "Play mix" : "Pause mix";
  }
  listen.addEventListener("click", async () => {
    if (!audio.paused) return audio.pause();
    try {
      await audio.play();
    } catch (error) {
      // Scrolling away can pause the mix before play() resolves.
      if (error.name === "AbortError") return playback();
      listen.lastElementChild.textContent = "Retry mix";
    }
  });
  audio.addEventListener("play", playback);
  audio.addEventListener("pause", playback);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) audio.pause();
  });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) audio.pause();
    }).observe(listen);
  }

  const form = document.querySelector("#waitlist form");
  const button = form.querySelector("button");
  const status = form.querySelector("[role=status]");
  const { tier, email } = form.elements;
  function label() {
    if (!button.disabled)
      button.textContent = tier.value === "enterprise" ? "Request a pilot" : "Join waitlist";
  }
  tier.addEventListener("change", label);
  label();
  for (const link of document.querySelectorAll("a[data-tier]")) {
    link.addEventListener("click", () => {
      if (button.disabled) return;
      tier.value = link.dataset.tier;
      status.textContent = "";
      label();
      // Let the browser navigate to the fragment before moving keyboard focus.
      requestAnimationFrame(() => email.focus({ preventScroll: true }));
    });
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const body = new URLSearchParams(new FormData(form));
    const plan = tier.selectedOptions[0].textContent;
    button.disabled = true;
    button.textContent = "Sending…";
    status.textContent = "";
    for (const control of form.elements) control.disabled = true;
    try {
      const response = await fetch(form.action, {
        method: "POST",
        body,
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        status.textContent =
          response.status === 429
            ? "Please wait a minute and try again."
            : response.status === 400
              ? "Check your email address and try again."
              : "We couldn’t send your request. Please try again in a moment.";
        return;
      }
      form.reset();
      status.textContent =
        "Thanks! We received your " + plan + " request. We’ll follow up by email.";
    } catch {
      status.textContent = "We couldn’t confirm delivery. Check your connection and try again.";
    } finally {
      for (const control of form.elements) control.disabled = false;
      label();
      status.focus({ preventScroll: true });
    }
  });
})();
