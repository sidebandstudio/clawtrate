import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it } from "vitest";
import { MediaPlayer } from "../src/work/MediaPlayer.tsx";

type Player = {
  root: {
    findByType(type: string): { props: { onEnded(): void; style?: { visibility?: string } } };
  };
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
