// The spec files whose pictures a pull request asks for (.github/workflows/pictures.yml): the
// spec files it changed, and for each text record it added or changed, the spec files that take
// that shot. Reads the pull request's files from standard input, one a line as GitHub's status
// (added, modified, renamed...), a tab and the path; prints spec files, one a line. A shot's name
// is mostly built at run time (`${scene}-dark-${size.name}.png`), so its owner is found from the
// spec's source: the spec whose own name template matches it with the most fixed letters, or else
// the spec that names its longest leading part. The workflow lists, after the run, every changed
// record that got no picture.
import { existsSync, readdirSync, readFileSync } from "node:fs";

// A run stopped at its 40 minutes keeps no picture, and 101 spec files' 4,494 tests (#2289, where
// every Copy changed) got to 2,873. Past LIMIT spec files it takes only the spec files the pull
// request changed and those taking a shot whose record it added, the first LIMIT of them if there
// are more. What it leaves out is said on standard error, for the summary.
const LIMIT = 40;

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

const fresh = new Set();
const all = new Set();
for (const line of readFileSync(0, "utf8").split("\n").filter(Boolean)) {
  const [status, path] = line.split("\t");
  const found = [];
  if (/^visual\/[^/]+\.visual\.spec\.ts$/.test(path) && existsSync(path)) found.push(path);
  const record = path.match(/^visual\/baselines\/[^/]+\/(.+)\.aria\.yml$/);
  if (record) found.push(...owners(record[1]));
  for (const spec of found) {
    all.add(spec);
    if (status === "added" || !record) fresh.add(spec);
  }
}
let chosen = [...all].sort();
if (all.size > LIMIT) {
  chosen = [...fresh].sort().slice(0, LIMIT);
  console.error(
    `${all.size} spec files take a changed shot, more than one run can finish: pictures of the ` +
      `${chosen.length} changed or with a new scene${fresh.size > LIMIT ? ` (of ${fresh.size})` : ""}. ` +
      "Run Pictures by hand for the others, naming their spec files.",
  );
}
for (const spec of chosen) console.log(spec);
