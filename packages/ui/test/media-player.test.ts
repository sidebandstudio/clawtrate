import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { MediaPlayer } from "../src/work/MediaPlayer.tsx";

type Controls = {
  onEnded(): void;
  onLoadedMetadata(): void;
  onSeeking(): void;
  onSeeked(): void;
  onPlaying(): void;
  onError(): void;
  style?: { visibility?: string };
};
type Player = {
  root: {
    findByType(type: string): { props: Controls };
  };
  update(element: unknown): void;
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(): unknown }): Player;
  act(work: () => void): void;
};

it("#1623: closing a finished recording keeps the start and reopens with controls visible", () => {
  let at: number | null = null;
  const open = () => {
    const media = { currentTime: 0, ended: false };
    const element = createElement(MediaPlayer, {
      kind: "audio",
      name: "tone.wav",
      url: "data:audio/wav;base64,",
      onError: () => {},
      place: { at, onPlayed: (seconds) => (at = seconds) },
    });
    let player!: Player;
    act(() => {
      player = create(element, { createNodeMock: () => media });
    });
    return {
      media,
      controls: player.root.findByType("audio").props,
      close: () => act(() => player.unmount()),
    };
  };

  const first = open();
  first.media.currentTime = 1.5;
  first.media.ended = true;
  act(() => first.controls.onEnded());
  expect(at).toBe(0);
  first.close();
  expect(at).toBe(0);

  const replay = open();
  expect(replay.controls.style?.visibility).not.toBe("hidden");
  replay.media.currentTime = 0.6;
  replay.close();
  expect(at).toBe(0.6);
});

afterEach(() => {
  vi.useRealTimers();
});

function reopen(at: number) {
  vi.useFakeTimers();
  const keep = vi.fn<(seconds: number) => void>();
  const error = vi.fn();
  const element = (url: string, saved: number) =>
    createElement(MediaPlayer, {
      kind: "video",
      name: "clip.mp4",
      url,
      onError: error,
      place: { at: saved, onPlayed: keep },
    });
  let player!: Player;
  let media = { currentTime: 0, duration: 90, ended: false };
  act(() => {
    player = create(element("first", at), { createNodeMock: () => media });
  });
  return {
    keep,
    error,
    controls: () => player.root.findByType("video").props,
    media: () => media,
    next: (saved: number) =>
      act(() => {
        media = { currentTime: 0, duration: 90, ended: false };
        player.update(element("next", saved));
      }),
    wait: (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms);
      }),
    close: () => act(() => player.unmount()),
  };
}

it.each(["metadata", "seek completion"])(
  "#1623: without %s controls return and closing preserves the place for reopening",
  (missing) => {
    const first = reopen(25);
    if (missing === "seek completion") {
      act(() => first.controls().onLoadedMetadata());
      expect(first.media().currentTime).toBe(25);
      first.media().currentTime = 0;
    }
    first.wait(1_000);
    expect(first.controls().style?.visibility).toBe("hidden");
    first.wait(2_000);
    expect(first.controls().style?.visibility).not.toBe("hidden");
    act(() => {
      first.controls().onSeeking();
      first.controls().onSeeked();
    });
    first.close();
    expect(first.keep).not.toHaveBeenCalled();

    const again = reopen(first.keep.mock.lastCall?.[0] ?? 25);
    act(() => again.controls().onLoadedMetadata());
    expect(again.media().currentTime).toBe(25);
    act(() => again.controls().onSeeked());
    expect(again.controls().style?.visibility).not.toBe("hidden");
    expect(vi.getTimerCount()).toBe(0);
    again.close();
    expect(again.keep).toHaveBeenCalledWith(25);
  },
);

it.each(["onPlaying", "onSeeking"] as const)(
  "#1623: after a stall %s lets the new position replace the old one",
  (event) => {
    const player = reopen(25);
    player.wait(3_000);
    player.media().currentTime = 12;
    act(() => player.controls()[event]());
    act(() => player.controls().onLoadedMetadata());
    player.close();
    expect(player.keep).toHaveBeenCalledWith(12);
  },
);

it("#1623: changing recordings cancels the old wait and late events cannot seek or reveal the next recording", () => {
  const player = reopen(25);
  const old = player.controls();
  player.wait(2_000);
  player.next(40);
  act(() => {
    old.onLoadedMetadata();
    old.onSeeked();
    old.onError();
  });
  player.wait(1_000);
  expect(player.error).not.toHaveBeenCalled();
  expect(player.media().currentTime).toBe(0);
  expect(player.controls().style?.visibility).toBe("hidden");
  act(() => player.controls().onLoadedMetadata());
  expect(player.media().currentTime).toBe(40);
  player.close();
  expect(player.keep).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("#1623: reopening near the end shows the start as soon as the duration is known", () => {
  const player = reopen(89);
  expect(player.controls().style?.visibility).toBe("hidden");
  // With one second left, the player opens at zero. No seek event will follow.
  act(() => player.controls().onLoadedMetadata());
  expect(player.media().currentTime).toBe(0);
  expect(player.controls().style?.visibility).not.toBe("hidden");
  expect(vi.getTimerCount()).toBe(0);
  player.close();
  expect(player.keep).toHaveBeenCalledWith(0);
});

it("#1623: an error cancels the wait without saving the start", () => {
  const player = reopen(25);
  act(() => player.controls().onError());
  expect(player.error).toHaveBeenCalledOnce();
  expect(player.controls().style?.visibility).not.toBe("hidden");
  expect(vi.getTimerCount()).toBe(0);
  player.close();
  expect(player.keep).not.toHaveBeenCalled();
});
