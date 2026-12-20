(() => {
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
