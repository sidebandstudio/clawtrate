// The spec files whose pictures a pull request asks for (.github/workflows/pictures.yml): the
// spec files it changed, and for each text record it added or changed, the spec files that take
// that shot. Reads the pull request's paths from standard input, one a line; prints spec files,
// one a line. A shot's name is mostly built at run time (`${scene}-dark-${size.name}.png`), so
// its owner is found from the spec's source: the spec whose own name template matches it with
// the most fixed letters, or else the spec that names its longest leading part. The workflow
// lists, after the run, every changed record that got no picture.
import { existsSync, readdirSync, readFileSync } from "node:fs";

const specs = readdirSync("visual")
  .filter((file) => file.endsWith(".visual.spec.ts"))
  .map((file) => ({ path: `visual/${file}`, text: readFileSync(`visual/${file}`, "utf8") }));
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const templates = specs.flatMap(({ path, text }) =>
  [...text.matchAll(/[`"']([^`"'\n]*?)\.png[`"']/g)].map(([, template]) => {
    const fixed = template.split(/\$\{[^}]*\}/);
    return {
      path,
      letters: fixed.join("").replace(/[-/]/g, "").length,
      pattern: new RegExp(`^${fixed.map(escape).join(".+")}$`),
    };
  }),
);

/** At most five spec files: a name more of them could take is left to the summary. */
function owners(name) {
  const matches = templates.filter((each) => each.letters > 0 && each.pattern.test(name));
  const most = Math.max(0, ...matches.map((each) => each.letters));
  let found = matches.filter((each) => each.letters === most).map((each) => each.path);
  const parts = name.split("/").pop().split("-");
  for (let n = parts.length; n > 0 && found.length === 0; n--) {
    const lead = parts.slice(0, n).join("-");
    found = specs.filter(({ text }) => text.includes(lead)).map(({ path }) => path);
  }
  found = [...new Set(found)];
  return found.length <= 5 ? found : [];
}

const chosen = new Set();
for (const path of readFileSync(0, "utf8").split("\n").filter(Boolean)) {
  if (/^visual\/[^/]+\.visual\.spec\.ts$/.test(path) && existsSync(path)) chosen.add(path);
  const record = path.match(/^visual\/baselines\/[^/]+\/(.+)\.aria\.yml$/);
  if (record) for (const spec of owners(record[1])) chosen.add(spec);
}
for (const spec of [...chosen].sort()) console.log(spec);
