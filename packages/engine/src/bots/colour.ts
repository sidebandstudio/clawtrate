import { avatarFor, type AvatarColor } from "@clawtrate/core/avatar";
import { readBotPicture } from "./index.ts";

/** The colour a bot is drawn in on every screen; undefined for one with a picture of another kind. */
export function botColour(root: string, id: string): AvatarColor | undefined {
  let avatarUrl: string | null = null;
  try {
    const picture = readBotPicture(root, id);
    if (picture) {
      const type = picture.file.endsWith(".png") ? "image/png" : "image/other";
      avatarUrl = `data:${type};base64,${Buffer.from(picture.bytes).toString("base64")}`;
    }
  } catch {
    // The apps draw a bot whose picture can't be read as one with none.
  }
  const avatar = avatarFor({ id, avatarUrl });
  return avatar.kind === "creature" ? avatar.choice.color : undefined;
}
