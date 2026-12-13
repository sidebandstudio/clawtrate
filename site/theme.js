// The theme switch, on both pages. Dark is the default; a choice of light is
// kept in localStorage, which each page's head reads before the first paint.

(function () {
  const root = document.documentElement;
  const isLight = () => root.dataset.theme === "light";
  const toggle = document.querySelector("[data-theme-toggle]");
  if (!toggle) return;
  function labelToggle() {
    toggle.setAttribute("aria-label", isLight() ? "Switch to dark" : "Switch to light");
  }
  toggle.addEventListener("click", () => {
    const next = isLight() ? "dark" : "light";
    if (next === "light") root.dataset.theme = "light";
    else delete root.dataset.theme;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // Without storage the choice lasts for this visit.
    }
    labelToggle();
  });
  labelToggle();
})();

// The same site navigation is reachable on a phone, even on the docs page.
(function () {
  const nav = document.querySelector(".bar-inner nav");
  if (!nav) return;
  const menu = document.createElement("button");
  menu.type = "button";
  menu.className = "theme menu";
  nav.id = "site-links";
  menu.setAttribute("aria-controls", nav.id);
  menu.setAttribute("aria-label", "Menu");
  menu.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h12M2 11h12"/></svg>';
  nav.before(menu);
  function show(open) {
    menu.setAttribute("aria-expanded", String(open));
    nav.toggleAttribute("data-open", open);
  }
  show(false);
  menu.addEventListener("click", () => show(!nav.hasAttribute("data-open")));
  document.addEventListener("click", (event) => {
    if (!menu.contains(event.target)) show(false);
  });
  document.addEventListener("focusin", (event) => {
    if (!nav.contains(event.target) && !menu.contains(event.target)) show(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && nav.hasAttribute("data-open")) {
      show(false);
      menu.focus();
    }
  });
})();
