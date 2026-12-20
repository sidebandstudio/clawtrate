// Shared install commands and entrances on the site.

(function () {
  // Copy the command or sample prompt. The label says what happened, then goes back.
  document.querySelectorAll("[data-copy]").forEach((button) => {
    const label = button.textContent;
    let reset = 0;
    const restore = () => {
      clearTimeout(reset);
      reset = 0;
      button.textContent = label;
    };
    button.addEventListener("click", async () => {
      let said;
      try {
        const code = button.parentElement.querySelector("code");
        await navigator.clipboard.writeText(
          button.closest(".job-prompt") ? code.innerText : code.textContent,
        );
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
