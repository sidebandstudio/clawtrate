// A bot's picture drawn again for its Clawtrate file, as the picture picker draws a creature
// (CreaturePicker.tsx): react-native-svg draws it out of sight and gives it as a PNG, at most 128
// pixels a side, so it is small and carries none of a photo's details.

import {
  choiceFromPicture,
  fromBase64,
  isDecodableSize,
  MAX_BOT_FILE_PICTURE_CHARS,
  pictureDimensions,
  pictureWithChoice,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import Svg, { Image as SvgImage } from "react-native-svg";
import { capturePicture } from "./CreaturePicker.tsx";

/** The sides a picture is drawn at, largest first, until it fits a bot's file. */
const SIDES_PX = [128, 96, 72, 56];

type Again = { id: number; url: string; done: (drawn: string | null) => void };

/** Whether a picture's header, read without decoding it, names a size that can be decoded. */
function decodable(url: string) {
  const [head = "", data = ""] = url.split(",", 2);
  const bytes = fromBase64(data);
  const size = bytes && pictureDimensions(/^data:([^;]+);/.exec(head)?.[1] ?? "", bytes);
  return !!size && isDecodableSize(size);
}

/**
 * `draw` gives a picture cropped to its middle, as a PNG; a creature keeps what it is made of, so
 * it can still be edited. It gives null for a picture whose header names a size too large to
 * decode, one that doesn't load, or one that fits a file at no size. `node` draws them, and has to
 * be on screen.
 */
export function usePictureAgain() {
  const [queue, setQueue] = useState<Again[]>([]);
  const ids = useRef(0);
  const draw = (url: string) =>
    new Promise<string | null>((resolve) => {
      if (!decodable(url)) return resolve(null);
      const again: Again = {
        id: (ids.current += 1),
        url,
        done: (drawn) => {
          setQueue((list) => list.filter((each) => each !== again));
          resolve(drawn);
        },
      };
      setQueue((list) => [...list, again]);
    });
  const first = queue[0];
  return { draw, node: first && <Drawing key={first.id} {...first} /> };
}

function Drawing({ url, done }: Again) {
  const [at, setAt] = useState(0);
  const svg = useRef<Svg>(null);
  const side = SIDES_PX[at]! / useWindowDimensions().scale;
  // A picture that doesn't decode never loads.
  useEffect(() => {
    const timer = setTimeout(() => done(null), 5000);
    return () => clearTimeout(timer);
  }, [at, done]);
  const capture = async () => {
    const png = `data:image/png;base64,${(await capturePicture(svg.current)).trim()}`;
    const choice = choiceFromPicture(url);
    const drawn = choice ? pictureWithChoice(png, choice) : png;
    if (drawn !== null && drawn.length <= MAX_BOT_FILE_PICTURE_CHARS) done(drawn);
    else if (at + 1 < SIDES_PX.length) setAt(at + 1);
    else done(null);
  };
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", opacity: 0 }}
    >
      <Svg key={at} ref={svg} width={side} height={side}>
        <SvgImage
          href={url}
          width={side}
          height={side}
          preserveAspectRatio="xMidYMid slice"
          onLoad={() => void capture().catch(() => done(null))}
        />
      </Svg>
    </View>
  );
}
