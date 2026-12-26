(function () {
  // The big button gives the Intel version only where the browser is sure of an Intel chip: Safari
  // says "Intel" on every Mac and doesn't answer here. The two links trade addresses and words, not
  // places, so the keyboard's place stays.
  const ua = navigator.userAgentData;
  if (ua?.platform === "macOS" && ua.getHighEntropyValues) {
    ua.getHighEntropyValues(["architecture"]).then(
      ({ architecture }) => {
        if (architecture !== "x86") return;
        const [arm, intel] = document.querySelectorAll("[data-arch]");
        [arm.href, intel.href] = [intel.href, arm.href];
        [arm.dataset.arch, intel.dataset.arch] = [intel.dataset.arch, arm.dataset.arch];
        for (const each of document.querySelectorAll("[data-x86]"))
          each.textContent = each.dataset.x86;
      },
      () => {},
    );
  }
  const news = document.querySelector(".whats-new");
  if (news && news.querySelectorAll("li").length <= 12) news.open = true;
})();
