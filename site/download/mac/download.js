(function () {
  // Recommend a build only if the browser reports the architecture.
  // Both links keep their positions, including during keyboard navigation.
  const get = document.querySelector("[data-get]");
  const chip = document.querySelector("[data-chip]");
  const ua = navigator.userAgentData;
  if (ua?.platform === "macOS" && ua.getHighEntropyValues) {
    ua.getHighEntropyValues(["architecture"]).then(
      ({ architecture }) => {
        if (architecture !== "arm" && architecture !== "x86") return;
        get.dataset.lead = architecture;
        chip.textContent = chip.dataset[architecture];
      },
      () => {},
    );
  }
  const news = document.querySelector(".whats-new");
  if (news && news.querySelectorAll("li").length <= 12) news.open = true;
})();
