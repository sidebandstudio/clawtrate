// The files that stay behind and the ones that come over, side by side: a change to the check has
// to hold for both. A file that is in doubt stays behind and is named, so the person can copy it.
import { describe, expect, it } from "vitest";
import { keyKindOf } from "../src/key-files/index.ts";
import { databaseOf, madeUp, madeUpHex, zipOf } from "./key-files-made-up.ts";

type File = [what: string, path: string, content: string | Buffer];

const json = (value: unknown) => JSON.stringify(value, null, 2);
const key = madeUp(40);
const hex = madeUpHex(32);
const id = [8, 4, 4, 4, 12].map((length, at) => madeUpHex(length, at + 2)).join("-");
const password = "Tr0ub4dor&3x";
const long = "k7#Vq2!mZx9@Lp4$Wn8&aB";

const botToken = `${Buffer.from("123456789012345678").toString("base64")}.${madeUp(6)}.${madeUp(38)}`;

const telegram = `1234567890:AA${madeUp(33)}`;

const SESSION = `
  CREATE TABLE version (version INTEGER PRIMARY KEY);
  CREATE TABLE sessions (dc_id INTEGER PRIMARY KEY, server_address TEXT, port INTEGER, auth_key BLOB);
  CREATE TABLE entities (id INTEGER PRIMARY KEY, hash INTEGER NOT NULL, username TEXT, name TEXT);
  CREATE TABLE sent_files (md5_digest BLOB, file_size INTEGER, type INTEGER, id INTEGER);
  CREATE TABLE update_state (id INTEGER PRIMARY KEY, pts INTEGER, date INTEGER, seq INTEGER);
`;
const ACCOUNTS = "CREATE TABLE accounts (id INTEGER, access_token TEXT);";
const NOTES = "CREATE TABLE notes (id INTEGER, body TEXT);";

/** The start of a real picture: its size, its colours and its first bytes. */
const picture = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex",
);

const cell = (fields: object) => json({ cells: [{ cell_type: "code", ...fields }], nbformat: 4 });

const STAYS: File[] = [
  // Settings, by the names programs give their secrets.
  ["a mail password", "vars.txt", `SMTP_USER=sam\nSMTP_PASS=${password}\n`],
  ["a mail password in JSON", "config.json", json({ smtp: { user: "sam", pass: password } })],
  ["a database's password", "vars.txt", `PGHOST=db\nPGPASSWORD=${password}\n`],
  ["a password in one word", "app.ini", `[db]\ndbpassword = ${password}\n`],
  ["a service's key in hexadecimal", "vars.txt", `AZURE_OPENAI_KEY=${hex}\n`],
  ["a service's key in JSON", "config.json", json({ elevenlabs_key: hex })],
  ["a key behind its id", "vars.txt", `FAL_KEY=${id}:${hex}\n`],
  ["a connection's own key", "vars.txt", `TS_AUTHKEY=tskey-auth-${madeUp(12)}-${madeUp(32)}\n`],
  [
    "a connection string",
    "config.json",
    json({ storage: `DefaultEndpointsProtocol=https;AccountName=a;AccountKey=${madeUp(86)}==` }),
  ],
  ["a password as a number", "config.json", json({ user: "sam", password: 84_719_203 })],
  ["a list under a secret's name", "config.json", json({ tokens: { work: key } })],
  ["a filled-in example", ".env.example", `API_KEY=${key}\n`],
  // A file that is one key.
  ["a key on its own", "key.txt", `${hex}\n`],
  ["a service's key on its own", "elevenlabs-key.txt", `${madeUpHex(64)}\n`],
  ["a token on its own", "openai-key.txt", `${key}\n`],
  // Programs, commands and notes.
  ["a notebook's cell", "demo.ipynb", cell({ source: [`api_key = "${key}"\n`] })],
  ["a notebook's output", "demo.ipynb", cell({ outputs: [{ text: [`{'api_key': '${key}'}`] }] })],
  ["an option of a command", "mcp.json", json({ mcp: { args: ["-y", "x", "--api-key", key] } })],
  ["an option with its value", "mcp.json", json({ mcp: { args: [`--api-key=${key}`] } })],
  [
    "a command in JSON",
    "hooks.json",
    json({ command: `curl -H 'Authorization: Bearer ${key}' https://example.com` }),
  ],
  ["a header of its own", "say.sh", `curl https://example.com \\\n  -H "xi-api-key: ${key}"\n`],
  ["a header", "say.sh", `curl -H "Authorization: Bearer ${key}" https://example.com\n`],
  ["a header in a program", "a.py", `headers = {"Authorization": "Bearer ${key}"}\n`],
  ["a sign-in of curl", "say.sh", "curl -u sam:Tr0ub4dor3x https://example.com\n"],
  ["an address", "a.py", `URL = "https://example.com/v1?api_key=${key}"\n`],
  ["a variable before a command", "run.sh", `API_KEY=${key} node run.js\n`],
  ["a Dockerfile", "Dockerfile", `FROM node\nENV API_KEY=${key}\n`],
  ["a Dockerfile without a sign", "Dockerfile", `FROM node\nENV API_KEY ${key}\n`],
  ["a long password in a program", "send.py", `import os\n\n\nPASSWORD = "${long}"\n`],
  ["a Discord bot's token", "bot.js", `client.login("${botToken}");\n`],
  [
    "a Telegram bot's token in its address",
    "send.sh",
    `curl https://api.telegram.org/bot${telegram}/sendMessage\n`,
  ],
  [
    "the same for a file",
    "docs/get.md",
    `See https://api.telegram.org/file/bot${telegram}/photos/a.jpg\n`,
  ],
  ["a Notion token", "notes.md", `Use ntn_${madeUp(46)} for it.\n`],
  ["a Linear token", "ask.sh", `ask lin_api_${madeUp(40)}\n`],
  ["a call with a password in it", "config.py", 'PASSWORD = env("PASSWORD", "hunter22")\n'],
  ["a password with a bracket", "vars.txt", "HOST=db\nPASSWORD=Tr0ub4dor(3x\n"],
  ["a password that ends in brackets", "app.ini", "host=db\npassword=Welcome(1)\n"],
  ["the same in plain text", "vars.txt", "host=db\npassword=Welcome(1)\n"],
  ["the same in a list in Markdown", "vars.md", "host=db\npassword=Welcome(1)\n"],
  ["a sign behind its brackets", "vars.txt", "HOST=db\nPASSWORD=Summer(2024)!\n"],
  ["a word in its brackets", "vars.txt", "HOST=db\nPASSWORD=Horse(battery)9\n"],
  ["the same in YAML", "app.yaml", "host: db\npassword: Summer(2024)!\n"],
  ["the same under a name in YAML", "app.yaml", "db:\n  password: Kq(x7)Vb2\n"],
  ["the same in an INI file", "app.ini", "[db]\npassword = Winter(12)Rain9\n"],
  ["the same in properties", "app.properties", "db.password=Summer(2024)!\n"],
  ["the same in a list", "notes.txt", "host: db\npassword: Summer(2024)!\n"],
  ["what reads as a call in settings", "app.ini", '[db]\npassword = Horse("x")\n'],
  ["nothing in its brackets", "vars.txt", "HOST=db\nPASSWORD=Horse()24!\n"],
  ["a line of a guide", "SKILL.md", `# Brew\n\nAPI key: ${key}\n`],
  ["a marked line of a guide", "SKILL.md", `# Brew\n\n- **API key:** \`${key}\`\n`],
  ["a guide's table", "SKILL.md", `| Name | Value |\n|---|---|\n| API key | ${key} |\n`],
  // Databases, their tables in any order.
  ["a chat's database", "anon.session", databaseOf(SESSION)],
  ["a table of sign-ins first", "app.db", databaseOf(ACCOUNTS + NOTES)],
  ["a table of sign-ins last", "app.db", databaseOf(NOTES + ACCOUNTS)],
  // In doubt.
  ["a password among sign-ins", "secrets/db.txt", "hunter22\n"],
  ["settings among sign-ins", "credentials/app.yaml", "host: db\n"],
  ["a table among sign-ins", "passwords/list.csv", "site,user\n"],
  ["a page with a password among sign-ins", "creds/prod.md", "# Mail\n\npassword: hunter22\n"],
  ["the same with marks", "creds/prod.md", "# Mail\n\n- **Password:** `hunter22`\n"],
  ["a script with a password among sign-ins", "secrets/run.sh", "DB_PASSWORD=hunter22 ./run\n"],
  ["a named key among sign-ins", "secrets/notes.md", `Start it with BRAVE=${key}.\n`],
  ["a named key in a page", "secrets/a.html", `<p>API key: <code>${key}</code></p>\n`],
  ["the same in hexadecimal", "secrets/a.html", `<p>API key: <code>${hex}</code></p>\n`],
  ["a password in a page", "secrets/a.html", "<p>Password: <code>hunter22</code></p>\n"],
  ["a password in a command", "secrets/a.sh", "#!/bin/sh\nmysql --password=hunter22 db\n"],
  ["a key in a page of a site", "secrets/notes.html", `<p>The new one: <b>${key}</b></p>\n`],
  ["a page with a key among sign-ins", "credentials/notes.md", `The new one:\n\n\`${key}\`\n`],
  ["a list named for tokens", "theme/tokens.json", json({ color: { primary: "#aa00ff" } })],
  ["an archive nobody opens", "data.7z", Buffer.from("377abcaf271c0004", "hex")],
];

const COMES: File[] = [
  // Folders named for a tool, with notes and settings about it.
  ["a tool's recipe", "docker/Dockerfile", "FROM node:26\nRUN npm ci\nENV NODE_ENV production\n"],
  ["a tool's program", "docker/entrypoint.sh", '#!/bin/sh\nset -e\nexec node . "$@"\n'],
  ["a tool's settings", "docker/compose.yml", "services:\n  web:\n    image: node\n"],
  ["a cloud's notes", "references/aws/s3.md", "# S3\n\nUse `aws s3 cp`.\n"],
  ["another cloud's notes", "references/azure/storage.md", "# Storage\n"],
  ["a cluster's settings", "kube/deploy.yaml", "kind: Deployment\nmetadata:\n  name: app\n"],
  ["notes about a connection", "ssh/README.md", "# SSH\n\nRun `ssh-keygen -t ed25519`.\n"],
  [
    "a cluster's account",
    "k8s/serviceaccount.yaml",
    "apiVersion: v1\nkind: ServiceAccount\nmetadata:\n  name: app\n",
  ],
  // Folders named for sign-ins, with guides, scripts and pictures about them.
  ["a page among sign-ins", "credentials/README.md", "# How to\n\nAsk Sam for a password.\n"],
  [
    "a guide to sign-ins",
    "references/secrets/rotation.md",
    "# Rotation\n\nSecretArn: arn:aws:secretsmanager:eu-west-1:123456789012:secret:db-Ab3dEf\n" +
      "Password: `$DB_PASSWORD`\n\n    aws secretsmanager rotate-secret --secret-id prod/db\n",
  ],
  [
    "a script for sign-ins",
    "scripts/secrets/rotate.sh",
    '#!/bin/sh\nNEW_PASSWORD="$(openssl rand -base64 32)"\nexport TOKEN="$1"\n',
  ],
  [
    "a page of a site",
    "docs/credentials/setup.html",
    "<h1>Set up</h1>\n<p>Password: ask Sam</p>\n",
  ],
  [
    "a setting in a guide",
    "credentials/README.md",
    "# Credentials\n\nRun it with `NODE_USE_ENV_PROXY=1 node get.js`.\n",
  ],
  [
    "a command in a script",
    "secrets/dump.sh",
    '#!/bin/sh\nmysql --password="$DB_PASSWORD" --secret-id prod/db\n',
  ],
  ["a time in a guide", "secrets/aws.md", "# AWS\n\nSet `AWS_SESSION_DURATION=3600` first.\n"],
  ["a list in a guide", "creds/bot.md", "```\nTELEGRAM_ALLOWED_USERS=123456789\n```\n"],
  ["a setting in a script", "secrets/rotate.sh", "#!/bin/sh\nexport AWS_MAX_ATTEMPTS=5\n"],
  ["a sum in a guide", "secrets/get.md", `Its sum is ${madeUpHex(64)}.\n`],
  [
    "an address in a guide",
    "secrets/get.md",
    `See https://example.com/docs?page=${madeUp(24)} first.\n`,
  ],
  ["a picture for sign-ins", "docs/credentials/step1.png", picture],
  ["a font for sign-ins", "secrets/a.ttf", Buffer.from("00010000001001000004", "hex")],
  ["an icon for sign-ins", "secrets/a.ico", Buffer.from("00000100010010100000", "hex")],
  ["a film for sign-ins", "secrets/a.webm", Buffer.from("1a45dfa30100000000000023", "hex")],
  ["a sound for sign-ins", "secrets/a.mp3", Buffer.from("fffb90640000000000000000", "hex")],
  ["a document for sign-ins", "references/passwords/policy.pdf", "%PDF-1.7\n%âãÏÓ\n1 0 obj\n"],
  // Keys that open nothing.
  ["a key to a drawing", "SKILL.md", "Take the file key: `kL9xQm2TvB8nR4wYz1Pc` in the URL.\n"],
  ["a key of a cache", "graph.json", json({ cache_key: madeUpHex(64), nodes: [] })],
  ["a key with a sum", "graph.json", json({ key: `meta/${madeUpHex(64)}` })],
  ["a key against doing it twice", "request.json", json({ idempotency_key: id })],
  ["a key to a row", "schema.sql", "CREATE TABLE a (id INTEGER, PRIMARY KEY (id));\n"],
  ["sums of files", "keys/sums.json", json({ "model.bin": madeUpHex(64) })],
  // Programs that ask for a key.
  ["a call for a key", "config.py", 'API_KEY = env("API_KEY")\n'],
  ["a call that asks", "config.py", 'PASSWORD = getpass.getpass("Password: ")\n'],
  ["a call of settings", "config.py", 'HOST = "db"\nTOKEN = config.get("api_token")\n'],
  // Words that a secret's name shares with others.
  ["a model's marks", "special_tokens_map.json", json({ bos_token: "<s>", eos_token: "</s>" })],
  [
    "a model's settings",
    "tokenizer_config.json",
    json({ bos_token: "<|begin_of_text|>", tokenizer_class: "LlamaTokenizerFast" }),
  ],
  ["a program that counts", "token_count.py", "def count(text):\n    return len(text.split())\n"],
  ["a header as a guide shows it", "docs/api.md", "Authorization: Bearer eyJhbGciOi...\n"],
  ["a sign-in as a guide shows it", "docs/api.md", "curl -u user:password https://example.com\n"],
  ["an option as a guide shows it", "docs/run.md", "Run it with `--api-key YOUR_API_KEY`.\n"],
  ["a notebook that asks", "demo.ipynb", cell({ source: ['key = os.environ["API_KEY"]\n'] })],
  ["a server's settings", "mcp.json", json({ mcp: { args: ["-y", "x", "--api-key", "$KEY"] } })],
  ["an empty example", ".env.example", "API_KEY=\nSMTP_PASS=\nAZURE_OPENAI_KEY=<your key>\n"],
  // Databases and archives with nothing of the kind.
  ["a database", "shop.db", databaseOf(`${NOTES} CREATE TABLE shops (id INTEGER, city TEXT);`)],
  ["a letter", "letter.docx", zipOf({ "word/document.xml": "<w:t>Dear Sam</w:t>" })],
];

const kindOf = ([, path, content]: File) => keyKindOf(path.split("/"), Buffer.from(content));

describe("the files of a skill, both sides of the check", () => {
  it.each(STAYS)("#2112: %s stays behind: %s", async (...file) => {
    expect(await kindOf(file)).toBeDefined();
  });

  it.each(COMES)("#2112: %s comes over: %s", async (...file) => {
    expect(await kindOf(file)).toBeUndefined();
  });
});
