// Eight notes, one for each of the app's Claws. The band follows the audio
// clock so it stays in time across buffering, pause and resume.
(function () {
  const stage = document.querySelector("[data-cast]");
  const draw = window.ClawDraw;
  if (!stage || !draw) return;
  const audio = stage.querySelector("audio");
  const play = stage.querySelector(".perform");
  const pause = stage.querySelector(".still");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const keys = [...stage.querySelectorAll(".pc-press")];
  const notes = [349.23, 392, 440, 523.25, 587.33, 698.46, 783.99, 880];
  let sound;
  let visible = !("IntersectionObserver" in window);
  let frozen = false;
  let clock;
  let pointerFrame;
  let lastBeat = -1;
  let solo = 0;

  function note(index) {
    if (!window.AudioContext) return;
    sound ??= new AudioContext();
    if (sound.state === "suspended") sound.resume();
    const t = sound.currentTime;
    // Short attack, a soft fundamental and a faster-decaying overtone.
    for (const harmonic of [1, 2]) {
      const voice = sound.createOscillator();
      const envelope = sound.createGain();
      voice.frequency.value = notes[index] * harmonic;
      envelope.gain.setValueAtTime(0, t);
      envelope.gain.linearRampToValueAtTime(harmonic === 1 ? 0.14 : 0.032, t + 0.012);
      envelope.gain.exponentialRampToValueAtTime(0.0001, t + 0.98 / harmonic);
      voice.connect(envelope).connect(sound.destination);
      voice.start(t);
      voice.stop(t + 1);
    }
  }
  function label(key, index) {
    key.setAttribute(
      "aria-label",
      draw.label(key.querySelector("svg")) +
        " Play note " +
        (index + 1) +
        " and change accessories.",
    );
  }
  const timers = new Map();
  function strike(index, pose = "done", delay = 500) {
    const key = keys[index];
    const art = key.querySelector("svg");
    clearTimeout(timers.get(key));
    art.dataset.state = pose;
    key.dataset.lit = "";
    timers.set(
      key,
      setTimeout(() => {
        delete key.dataset.lit;
        art.dataset.state = "idle";
        timers.delete(key);
      }, delay),
    );
  }
  keys.forEach((key, index) => {
    key.disabled = false;
    key.setAttribute("aria-keyshortcuts", String(index + 1));
    label(key, index);
    const pad = document.createElement("span");
    pad.className = "pad";
    pad.setAttribute("aria-hidden", "true");
    const digit = document.createElement("kbd");
    digit.textContent = index + 1;
    pad.append(digit);
    key.append(pad);
    key.addEventListener("click", () => {
      draw.swap(key.querySelector("svg"));
      label(key, index);
      strike(index);
      note(index);
    });
  });
  document.addEventListener("keydown", (event) => {
    if (
      !visible ||
      document.hidden ||
      event.defaultPrevented ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !/^[1-8]$/.test(event.key)
    )
      return;
    if (
      event.target.isContentEditable ||
      event.target.closest("input, select, textarea, dialog") ||
      document.querySelector("dialog[open]")
    )
      return;
    keys[Number(event.key) - 1].click();
  });

  function canMove() {
    return visible && !document.hidden && !reduce.matches && !frozen;
  }
  function conduct() {
    if (!canMove()) return;
    if (audio.paused) {
      // Trade little improvised solos while waiting for a press.
      const index = [3, 5, 1, 6, 2, 0, 7, 4][solo % 8];
      if (!timers.has(keys[index])) strike(index, ["working", "thinking", "done"][solo % 3], 850);
      solo++;
      clock = setTimeout(conduct, 1170);
    } else {
      const eighth = 60 / 96 / 2;
      const beat = Math.floor(audio.currentTime / eighth);
      if (beat !== lastBeat) {
        lastBeat = beat;
        const index = [0, 3, 1, 2, 5, 4, 6, 7, 3, 0, 4, 1, 2, 6, 7, 5][beat % 16];
        strike(index, beat % 2 ? "working" : "done", 450);
        if (beat % 4 === 0) strike((index + 4) % 8, "done", 450);
      }
      clock = setTimeout(conduct, Math.max(40, ((beat + 1) * eighth - audio.currentTime) * 1000));
    }
  }
  function sync() {
    if (!visible || document.hidden) audio.pause();
    clearTimeout(clock);
    cancelAnimationFrame(pointerFrame);
    play.toggleAttribute("data-playing", !audio.paused);
    play.lastElementChild.textContent = audio.paused ? "Play the band" : "Pause the band";
    pause.hidden = reduce.matches;
    pause.textContent = frozen ? "Resume motion" : "Pause motion";
    stage.toggleAttribute("data-paused", !canMove());
    stage.toggleAttribute("data-music", !audio.paused);
    if (canMove()) conduct();
  }
  play.addEventListener("click", async () => {
    if (!audio.paused) return audio.pause();
    try {
      await audio.play();
    } catch (error) {
      if (error.name !== "AbortError") play.lastElementChild.textContent = "Retry playback";
    }
  });
  pause.addEventListener("click", () => {
    frozen = !frozen;
    sync();
  });
  audio.addEventListener("play", sync);
  audio.addEventListener("pause", sync);
  document.addEventListener("visibilitychange", sync);
  reduce.addEventListener("change", sync);
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    }).observe(stage);
  }
  stage.addEventListener("pointermove", ({ clientX, clientY }) => {
    if (!canMove()) return;
    cancelAnimationFrame(pointerFrame);
    pointerFrame = requestAnimationFrame(() => {
      const positions = keys.map((key) => key.getBoundingClientRect());
      positions.forEach((rect, index) => {
        const dx = clientX - rect.left - rect.width / 2;
        const dy = clientY - rect.top - rect.width * 0.36;
        const length = Math.max(70, Math.hypot(dx, dy));
        keys[index].style.setProperty("--look-x", (dx / length) * 1.1 + "px");
        keys[index].style.setProperty("--look-y", (dy / length) * 0.85 + "px");
      });
    });
  });
  document.querySelector(".band-hint").hidden = stage.querySelector(".band-mix").hidden = false;
  sync();
})();
