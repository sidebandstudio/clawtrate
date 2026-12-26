import { homeName } from "./computer-title.ts";

/**
 * A chat's title where the app shows more than one computer: the bot's or the team's name over the
 * computer's. Until when the app's own bots work goes on a line of its own where one is too short.
 */
export function TitleHome({ name, home }: { name: string; home: string }) {
  const { name: computer, until } = homeName(home);
  return (
    <span className="title-pill-home">
      <bdi className="title-pill-name">{name}</bdi>
      <bdi className="title-pill-machine" data-until={until === undefined ? undefined : ""}>
        {until === undefined ? (
          computer
        ) : (
          <>
            {computer}, <span>{until}</span>
          </>
        )}
      </bdi>
    </span>
  );
}
