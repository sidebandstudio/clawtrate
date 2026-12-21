/**
 * While the controlled picture has focus, the native menu must leave F10 to it.
 * The picture can lose control without losing focus. Observe only that one attribute
 * while it is focused. This reports no keystrokes or details about the other computer.
 */
export function followComputerKeys(report: (active: boolean) => void): void {
  let listening = false;
  const observer = new MutationObserver(update);
  function update() {
    const picture = document.activeElement;
    const active = picture?.matches("img[data-computer-keys]") ?? false;
    if (active === listening) return;
    listening = active;
    observer.disconnect();
    if (active && picture) observer.observe(picture, { attributeFilter: ["data-computer-keys"] });
    report(active);
  }
  document.addEventListener("focusin", update, true);
  document.addEventListener("focusout", update, true);
  update();
}
