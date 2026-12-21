(() => {
  "use strict";
  const root = document.documentElement;
  // A verified snapshot remains visible offline or when the public API is unavailable.
  const stars = document.querySelector("[data-gh-count]");
  if (stars && location.protocol === "https:" && location.hostname === "clawtrate.dev") {
    fetch("https://api.github.com/repos/sidebandstudio/clawtrate", {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/vnd.github+json" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const n = data?.stargazers_count;
        if (Number.isSafeInteger(n) && n >= 0) stars.textContent = n.toLocaleString("en-US");
      })
      .catch(() => {});
  }
  const one = (query, parent = document) => parent.querySelector(query);
  const all = (query, parent = document) => Array.from(parent.querySelectorAll(query));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const dark = () => root.dataset.theme !== "light";
  const mode = one("[data-mode]");
  const label = () =>
    mode?.setAttribute("aria-label", dark() ? "Switch to light" : "Switch to dark");
  label();
  mode?.addEventListener("click", () => {
    if (dark()) root.dataset.theme = "light";
    else delete root.dataset.theme;
    try {
      localStorage.setItem("theme", dark() ? "dark" : "light");
    } catch {}
    label();
  });
  const menu = one("[data-nav]");
  const links = one("#links");
  function menuOpen(show) {
    links?.classList.toggle("open", show);
    menu?.setAttribute("aria-expanded", String(show));
  }
  menu?.addEventListener("click", () => menuOpen(!links.classList.contains("open")));
  document.addEventListener("click", (e) => {
    if (!menu?.contains(e.target)) menuOpen(false);
  });
  document.addEventListener("focusin", (e) => {
    if (!menu?.contains(e.target) && !links?.contains(e.target)) menuOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && links?.classList.contains("open")) {
      menuOpen(false);
      menu.focus();
    }
    if (e.key === "Tab" && !e.shiftKey && e.target === menu && links?.classList.contains("open")) {
      e.preventDefault();
      one("a", links).focus();
    }
  });
  const groups = [];

  function showPanel(group, index, move, play) {
    const { tabs, panels } = group;
    tabs.forEach((t, i) => {
      const active = i === index;
      t.setAttribute("aria-selected", String(active));
      t.tabIndex = active ? 0 : -1;
      panels[i].hidden = !active;
      panels[i].classList.remove("appear");
    });
    if (play && !reduced.matches) panels[index].classList.add("appear");
    if (move) tabs[index].focus({ preventScroll: true });
  }
  all("[data-switch]").forEach((box) => {
    const list = one("[data-options]", box);
    const tabs = all(":scope > button", list);
    const panels = tabs.map((t) => document.getElementById(t.getAttribute("aria-controls")));
    const group = { tabs, panels, box };
    if (!tabs.length || !panels.every(Boolean)) return;
    list.setAttribute("role", "tablist");
    if (box.dataset.switch === "job" && matchMedia("(min-width:701px)").matches)
      list.setAttribute("aria-orientation", "vertical");
    tabs.forEach((t, i) => {
      t.setAttribute("role", "tab");
      panels[i].setAttribute("role", "tabpanel");
      panels[i].tabIndex = 0;
      t.addEventListener("click", () => {
        if (location.hash && panels.some((p) => p.id === location.hash.slice(1))) {
          try {
            history.replaceState(null, "", "#" + panels[i].id);
          } catch {}
        }
        showPanel(group, i, false, true);
      });
      t.addEventListener("keydown", (e) => {
        let next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
        if (list.getAttribute("aria-orientation") === "vertical") {
          if (e.key === "ArrowUp") next = i - 1;
          if (e.key === "ArrowDown") next = i + 1;
        }
        if (next === undefined) return;
        e.preventDefault();
        const target = (next + tabs.length) % tabs.length;
        tabs[target].click();
        tabs[target].focus({ preventScroll: true });
      });
    });
    showPanel(group, 0, false, false);
    box.classList.add("ready");
    groups.push(group);
  });
  matchMedia("(min-width:701px)").addEventListener("change", (e) => {
    const list = one(".job-examples .options");
    if (list) list.setAttribute("aria-orientation", e.matches ? "vertical" : "horizontal");
  });
  function enterHash() {
    const id = location.hash.slice(1);
    if (!id) return;
    const el = document.getElementById(id);
    if (el?.hasAttribute("data-moved")) {
      location.replace(el.href);
      return;
    }
    groups.forEach((group) => {
      const index = group.panels.findIndex((p) => p.id === id);
      if (index >= 0) {
        showPanel(group, index, false, false);
        requestAnimationFrame(() =>
          group.box.closest("section")?.scrollIntoView({ block: "start", behavior: "instant" }),
        );
      }
    });
    if (el?.matches("details")) el.open = true;
    if (el?.matches("[data-story]")) {
      el.closest("section").scrollIntoView({ block: "start", behavior: "instant" });
      if (!one(".work-result[open]")) one("[data-see]", el).click();
    }
  }
  window.addEventListener("hashchange", enterHash);
  all("[data-open-mac]").forEach((b) =>
    b.addEventListener("click", () => {
      const tab = one("#task-mac-tab");
      tab.click();
      tab.focus({ preventScroll: true });
      one("#demo").scrollIntoView({
        block: "start",
        behavior: reduced.matches ? "instant" : "smooth",
      });
    }),
  );
  all("[data-see]").forEach((link) => {
    const paper = document.getElementById(link.getAttribute("aria-controls"));
    if (!paper?.showModal) return;
    link.hidden = false;
    link.addEventListener("click", () => {
      if (paper.open) return;
      paper.showModal();
      paper.scrollTop = 0;
    });
    paper.addEventListener("close", () => {
      if (location.hash === "#" + paper.dataset.owner) {
        try {
          history.replaceState(null, "", "#claws");
        } catch {}
      }
      link.focus({ preventScroll: true });
    });
    one("[data-dismiss]", paper).addEventListener("click", () => paper.close());
    paper.addEventListener("click", (e) => {
      if (e.target === paper || e.target.closest("a")) paper.close();
    });
  });
  const desk = one("[data-work-photo]");
  const deskFiles = all(".department [data-see]:not([hidden])");
  if (desk && deskFiles.length === 3) {
    desk.dataset.opens = "";
    const fileAt = (e) => {
      const bounds = desk.getBoundingClientRect();
      const x = (e.clientX - bounds.left) / bounds.width;
      return deskFiles[x < 0.32 ? 0 : x < 0.69 ? 1 : 2];
    };
    desk.addEventListener("click", (e) => fileAt(e).click());
    desk.addEventListener("pointermove", (e) => {
      desk.dataset.worker = fileAt(e).dataset.see;
    });
    desk.addEventListener("pointerleave", () => {
      delete desk.dataset.worker;
    });
  }
  const bakery = one("[data-bakery]");
  if (bakery) {
    const counts = JSON.parse(bakery.dataset.bakery);
    const setCount = (n) => {
      if (!Object.hasOwn(counts, n)) return;
      const fields = counts[n];
      all("[data-field]", bakery).forEach((el) => {
        el.textContent = fields[el.dataset.field];
      });
      all("[data-count]", bakery).forEach((b) =>
        b.setAttribute("aria-pressed", String(Number(b.dataset.count) === n)),
      );
      one("#sample-result").textContent = n + " prepaid. " + fields.answer + " " + fields.reason;
      if (!reduced.matches)
        all(
          ".desk-tabs .choice:not([hidden]) .verdict, .desk-tabs .choice:not([hidden]) .post-text",
        ).forEach((el) => {
          el.getAnimations().forEach((a) => a.cancel());
          el.animate(
            [
              { opacity: 0.65, transform: "translateY(3px)" },
              { opacity: 1, transform: "none" },
            ],
            { duration: 150, easing: "ease-out" },
          );
        });
    };
    all("[data-count]", bakery).forEach((b) =>
      b.addEventListener("click", () => setCount(Number(b.dataset.count))),
    );
    // Following the same URL again leaves the current document and its selection in place.
    one('a[href="?held=18#demo"]')?.addEventListener("click", () => setCount(18));
    const requested = new URLSearchParams(location.search).get("held");
    if (requested !== null && Object.hasOwn(counts, requested)) setCount(Number(requested));
  }
  all("[data-copy]").forEach((button) => {
    let timer = 0,
      request = 0;
    const text = one("span", button) || button;
    const label = text.textContent;
    button.addEventListener("click", async () => {
      const code =
        one("code", button.parentElement) ||
        one("[data-draft]", button.closest(".written") || button);
      if (!code) return;
      const version = ++request;
      clearTimeout(timer);
      let result;
      try {
        await navigator.clipboard.writeText(code.innerText);
        result = "Copied";
      } catch {
        if (code.isContentEditable) code.focus({ preventScroll: true });
        window.getSelection()?.selectAllChildren(code);
        try {
          result = document.execCommand("copy") ? "Copied" : "Selected";
        } catch {
          result = "Selected";
        }
      }
      if (request !== version) return;
      if (result === "Copied" && code.isContentEditable) {
        window.getSelection()?.removeAllRanges();
        button.focus({ preventScroll: true });
      }
      text.textContent = result;
      timer = setTimeout(() => (text.textContent = label), 2000);
    });
  });
  const team = one("#team.makers");
  if (team && "IntersectionObserver" in window) {
    const viewport = one(".employer-window", team);
    const track = one(".employer-track", viewport);
    const original = one("ul", track);
    const copy = original.cloneNode(true);
    copy.setAttribute("aria-hidden", "true");
    copy.inert = true;
    all("img", copy).forEach((logo) => (logo.alt = ""));
    let inView = false;
    const update = () =>
      team.toggleAttribute("data-visible", inView && !document.hidden && !reduced.matches);
    const observer = new IntersectionObserver((entries) => {
      inView = entries[entries.length - 1].isIntersecting;
      update();
    });
    function setMotion() {
      if (reduced.matches) {
        observer.disconnect();
        team.removeAttribute("data-scroll");
        viewport.removeAttribute("tabindex");
        copy.remove();
        inView = false;
      } else {
        track.append(copy);
        team.setAttribute("data-scroll", "");
        viewport.tabIndex = 0;
        observer.observe(team);
      }
      update();
    }
    reduced.addEventListener("change", setMotion);
    document.addEventListener("visibilitychange", update);
    setMotion();
  }
  if ("IntersectionObserver" in window && !reduced.matches) {
    const obs = new IntersectionObserver(
      (list) =>
        list.forEach(({ target, isIntersecting }) => {
          if (!isIntersecting) return;
          target.classList.add("enter");
          obs.unobserve(target);
        }),
      { threshold: 0.08 },
    );
    all("[data-enter]").forEach((el) => obs.observe(el));
  }
  enterHash();
})();
