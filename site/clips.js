// The home page's clips: the launch film and the six tiles. Each shows its poster until it
// plays. A clip loads and plays only while it is on screen enough to watch and the page
// is visible. A clip the visitor paused keeps its frame while any of it is on screen.
// Each lets go of its file once it is off screen or the page is hidden, and picks up
// where it was when it plays again.
//
// The button in its corner follows real playback: it says "Pause" only while the clip
// plays or is starting. The visitor's own choice is kept apart from the system's motion
// setting. Under reduced motion clips wait on their posters until pressed, and turning
// reduced motion on puts the posters back, but never restarts a clip the visitor paused.
// A play the browser refuses leaves the poster and a working play button. A cancelled
// start is not a refusal. A file that cannot load keeps its poster and turns the button
// into a mark that says so. Without IntersectionObserver nothing plays by itself; every
// button still starts its clip.

(function () {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const watch = "IntersectionObserver" in window;
  // Whether the clips are being watched yet (see the end).
  let watching = false;
  let observer = null;
  const clips = [];

  function clip({ fig, url, video, holder, button, big, names, onState }) {
    const c = {
      fig,
      video,
      choice: null, // the visitor's own: "play" or "pause"
      refused: false,
      broken: false,
      shown: !watch,
      seen: !watch,
      inView: false,
      dwell: 0,
      playing: false,
      pending: false,
      time: 0,
    };
    const want = () => (c.choice ? c.choice === "play" : watch && !still.matches && !c.refused);

    function attach() {
      if (!c.video) {
        const img = holder.querySelector("img");
        const v = document.createElement("video");
        v.width = img.width;
        v.height = img.height;
        v.setAttribute("aria-hidden", "true");
        holder.insertBefore(v, button);
        c.video = v;
        listen(v);
      }
      const v = c.video;
      if (v.getAttribute("src")) return;
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      v.preload = "auto";
      v.src = url;
      if (c.time)
        v.addEventListener("loadedmetadata", () => (v.currentTime = c.time), { once: true });
    }
    // Lets go of the file: the poster shows again, and nothing more is fetched.
    function release() {
      const v = c.video;
      if (!v || !v.getAttribute("src")) return;
      c.time = v.currentTime || c.time;
      v.pause();
      v.removeAttribute("src");
      v.load();
      delete v.dataset.ready;
      if (!video) {
        v.remove();
        c.video = null;
      }
    }
    function listen(v) {
      v.addEventListener("playing", () => {
        c.playing = true;
        v.dataset.ready = "";
        render();
      });
      v.addEventListener("pause", () => {
        c.playing = false;
        render();
      });
      v.addEventListener("emptied", () => {
        c.playing = false;
        render();
      });
      v.addEventListener("error", () => {
        // Only a real file's failure; letting go of the file is not one.
        if (!v.getAttribute("src")) return;
        c.broken = true;
        sync();
      });
    }
    function start() {
      c.pending = true;
      c.video.play().then(
        () => {
          c.pending = false;
          render();
        },
        (error) => {
          c.pending = false;
          // A start cut short by a pause or a new source is not a refusal.
          if (error && error.name === "AbortError") return render();
          if (c.broken) return;
          c.refused = true;
          if (c.choice === "play") c.choice = null;
          sync();
        },
      );
    }
    function sync() {
      if (c.broken) {
        release();
        return render();
      }
      const run = want() && c.seen && !document.hidden;
      if (run) {
        attach();
        if (c.video.paused && !c.pending) start();
      } else {
        if (c.video && !c.video.paused) c.video.pause();
        // Keep the frame the visitor paused on; otherwise back to the poster.
        if (!c.shown || document.hidden || c.choice !== "pause") release();
      }
      render();
    }
    function render() {
      const focused = document.activeElement;
      const on = c.playing || (c.pending && want());
      if (c.broken) {
        button.dataset.state = "broken";
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("aria-label", names.broken);
        button.title = names.broken;
        button.hidden = false;
      } else {
        button.dataset.state = on ? "playing" : "paused";
        button.setAttribute("aria-label", on ? names.pause : names.play);
      }
      if (big) {
        // The film: a large play button on its poster until it has played or is starting.
        big.hidden = c.broken || on || want() || Boolean(c.time) || c.choice === "pause";
        button.hidden = !big.hidden;
        if (focused === button && button.hidden) big.focus();
        if (focused === big && big.hidden) button.focus();
      }
      onState?.(c.playing);
    }

    function press() {
      if (c.broken) return;
      c.refused = false;
      c.choice = c.playing || (c.pending && want()) ? "pause" : "play";
      // A press counts as shown and seen until the clips are watched, so it works early
      // and without IntersectionObserver too.
      if (c.choice === "play") c.shown = c.seen = c.seen || !watching;
      // A clip the visitor starts before the clips are watched is watched from now, so it
      // still stops and lets go of its file when it leaves the screen.
      if (!watching && observer) observer.observe(fig);
      sync();
    }
    button.hidden = false;
    button.addEventListener("click", press);
    big?.addEventListener("click", () => {
      press();
      button.focus();
    });
    if (video) listen(video);
    Object.assign(c, { sync, reset: () => c.choice === "play" && (c.choice = null) });
    clips.push(c);
    render();
    return c;
  }

  // The film: the video is in the page, with its own controls, for when this script
  // does not run.
  const film = document.querySelector("[data-film]");
  if (film) {
    const video = film.querySelector("video");
    const source = video.querySelector("source");
    const url = source.getAttribute("src");
    source.remove();
    video.controls = false;
    video.removeAttribute("src");
    const toggle = film.querySelector("[data-film-toggle]");
    clip({
      fig: film,
      url,
      video,
      holder: video.parentElement,
      button: toggle,
      big: film.querySelector("[data-film-play]"),
      names: {
        pause: toggle.dataset.pause,
        play: toggle.dataset.play,
        broken: toggle.dataset.broken,
      },
      onState: (playing) => {
        if (film.dataset.state !== "ended") film.dataset.state = playing ? "playing" : "idle";
      },
    });
    // The Clawling on the ledge cheers each time the film comes round.
    let last = 0;
    let cheer = 0;
    video.addEventListener("timeupdate", () => {
      if (video.currentTime + 1 < last && !video.paused) {
        film.dataset.state = "ended";
        clearTimeout(cheer);
        cheer = setTimeout(() => {
          film.dataset.state = video.paused ? "idle" : "playing";
        }, 1800);
      }
      last = video.currentTime;
    });
  }

  // The tiles, and the setup clip.
  const tiles = document.querySelector("[data-tiles]");
  document.querySelectorAll("[data-loop][data-video]").forEach((fig) => {
    const holder = fig.querySelector(".tile-media");
    // The setup clip has no tile title; its section's heading names it.
    const title = (
      fig.querySelector(".tile-title") || fig.closest("section").querySelector("h2")
    ).textContent.trim();
    const words = tiles.dataset;
    clip({
      fig,
      url: fig.dataset.video,
      video: null,
      holder,
      button: holder.querySelector(".loop-toggle"),
      names: {
        pause: words.pause.replace("{title}", title),
        play: words.play.replace("{title}", title),
        broken: words.broken.replace("{title}", title),
      },
    });
  });

  // On screen enough to play: a moment in view with the page showing. Time while the page is
  // hidden does not count, so the wait starts over when it shows again.
  const arm = (c) => {
    clearTimeout(c.dwell);
    if (c.inView && !c.seen && !document.hidden)
      c.dwell = setTimeout(() => {
        c.seen = true;
        c.sync();
      }, 220);
  };

  // Shown is any of the clip in the window; on screen enough to play is a third of the clip
  // in view for a moment.
  if (watch) {
    const find = (target) => clips.find((c) => c.fig === target);
    const seen = new IntersectionObserver(
      (entries) =>
        entries.forEach((entry) => {
          const c = find(entry.target);
          c.shown = entry.isIntersecting;
          c.inView = c.shown && entry.intersectionRatio >= 0.33;
          // A clip passed over by a quick scroll, such as a jump to a section, is not
          // watched: it starts only once it has stayed in view a moment.
          arm(c);
          if (!c.inView) {
            c.seen = false;
            c.sync();
          }
        }),
      { threshold: [0, 0.33, 0.66] },
    );
    observer = seen;
    // Watching starts once the page is parsed and its later scripts have run, when the
    // browser has moved to a linked section; the buttons work before that.
    const begin = () => {
      watching = true;
      clips.forEach((c) => seen.observe(c.fig));
    };
    if (document.readyState === "complete") begin();
    else document.addEventListener("DOMContentLoaded", begin, { once: true });
  }
  document.addEventListener("visibilitychange", () =>
    clips.forEach((c) => {
      arm(c);
      c.sync();
    }),
  );
  still.addEventListener("change", () =>
    clips.forEach((c) => {
      // The setting wins over a play the visitor chose before it; a pause stays theirs.
      if (still.matches) c.reset();
      c.sync();
    }),
  );
})();
