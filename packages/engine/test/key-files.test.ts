import { describe, expect, it } from "vitest";
import { keyKindByName, keyKindOf } from "../src/key-files/index.ts";
import { AGENT_TABLES } from "../../import/test/openclaw-tables.ts";
import { databaseOf, keyBlock, madeUp, tarGzOf, zipOf } from "./key-files-made-up.ts";

const kind = (path: string, content: string | Buffer) =>
  keyKindOf(path.split("/"), Buffer.from(content));
const json = (value: unknown) => JSON.stringify(value, null, 2);
const secret = madeUp(40);

describe("a key file, by its name", () => {
  it.each([
    // Settings and lists of sign-ins.
    ".env .env.local .env.txt env env.txt prod.env .npmrc .netrc .pypirc auth.json kubeconfig",
    "credentials credentials.json credentials.json.txt credentials_backup.json sub/credentials/any.txt",
    "google-credentials.json aws_credentials creds.json client_secret.json",
    "client_secret_123.apps.googleusercontent.com.json oauth.json oauth_creds.json cookies.txt",
    "cookies.json storage_state.json logins.json key4.db",
    // Passwords and tokens.
    "token token.txt token.json token.json.txt tokens.json google_token.json token.pickle token.yaml",
    "access_token.txt api_key.txt apikey apiKey.json secret.txt secrets.json secrets.yaml passwords.txt",
    "passwords.xlsx recovery-codes.txt",
    // Keys and keystores.
    "id_rsa id_ed25519 id_ed25519.txt id_ed25519_work deploy_key server.pem server.KEY cert.pfx",
    "putty.ppk keys.kdbx app.keystore app.jks key.asc.gpg vpn.ovpn signing.p8",
    // OpenClaw's and Hermes's own, and what a copy adds to a name.
    "backup/openclaw.json openclaw.json.bak backup/auth-profiles.json backup/openclaw-agent.sqlite",
    "auth-profiles-old.json auth.json.2026 AUTH.JSON~ token-copy.json gateway-connections.json",
  ])("#2112: is known in any letters and with another ending: %s", async (names) => {
    for (const name of names.split(" ")) {
      expect(keyKindByName(name.split("/")), name).toBeDefined();
      expect(keyKindByName(name.toUpperCase().split("/")), name.toUpperCase()).toBeDefined();
      expect(await kind(name, "anything"), name).toBe(keyKindByName(name.split("/")));
    }
  });

  it.each([
    ["a very long gap", `token${" ".repeat(100_000)}list`, "secret"],
    ["very many marks of a copy", `id_rsa${"~".repeat(300_000)}`, "private-key"],
    ["very many dots and a line break", `notes${".".repeat(200_000)}\n`, undefined],
  ])("#9524: is known at once in a name with %s", (_, name, kind) => {
    expect(keyKindByName([name])).toBe(kind);
  });

  it("#2112: is every file in a folder for sign-ins, whatever the file is", async () => {
    const folders = "secrets credentials creds passwords secret credential password .ssh .aws";
    const files =
      "README.md rotate.sh refresh.ts step1.png policy.pdf page.html list.csv app.yaml any";
    for (const folder of folders.split(" "))
      for (const file of files.split(" "))
        for (const path of [`${folder}/${file}`, `docs/${folder.toUpperCase()}/new/${file}`]) {
          expect(keyKindByName(path.split("/")), path).toBe("sign-ins");
          expect(await kind(path, "Ask Sam.\n"), path).toBe("sign-ins");
        }
    expect(await kind("home.zip", zipOf({ "secrets/README.md": "Ask Sam.\n" }))).toBe("sign-ins");
    // A name that only has such a word in it, and a file beside such a folder.
    for (const path of ["client-secrets/README.md", "about-passwords/a.md", "docs/secrets.md"])
      expect(await kind(path, "Ask Sam.\n"), path).toBeUndefined();
  });

  it("#2112: says which kind it is", () => {
    expect(keyKindByName(["id_rsa"])).toBe("private-key");
    expect(keyKindByName(["prod.env"])).toBe("sign-ins");
    expect(keyKindByName(["api_key.txt"])).toBe("secret");
  });

  it("#2112: is not a program, a page or a list that is about one", () => {
    const names =
      "SKILL.md get_token.py token-refresh.ts oauth.md password-policy.md tokenizer.json " +
      "token-limits.json max_tokens.txt design-tokens.json keyboard.json monkey.txt envelope.txt " +
      "environment.md secretary.txt .env.example credentials.example.json config.json run.sh";
    for (const name of names.split(" ")) expect(keyKindByName([name]), name).toBeUndefined();
  });
});

describe("a key file, by what is in it", () => {
  it.each([
    "PRIVATE KEY",
    "ENCRYPTED PRIVATE KEY",
    "RSA PRIVATE KEY",
    "EC PRIVATE KEY",
    "DSA PRIVATE KEY",
    "OPENSSH PRIVATE KEY",
    "PGP PRIVATE KEY BLOCK",
  ])("#2112: has a block of %s, in lines or in one", async (name) => {
    const block = keyBlock(name);
    expect(await kind("notes.txt", block)).toBe("private-key");
    expect(await kind("notes.md", `# Setup\n\n${block}`)).toBe("private-key");
    expect(await kind("data.json", json({ text: block }))).toBe("private-key");
    expect(await kind("notes.txt", `KEY="${block.replaceAll("\n", "\\n")}"`)).toBe("private-key");
    expect(await kind("notes.txt", block.replaceAll("\n", "\r\n"))).toBe("private-key");
    expect(await kind("notes.txt", Buffer.from(`\uFEFF${block}`, "utf16le"))).toBe("private-key");
    expect(await kind("data.yaml", `cert: ${Buffer.from(block).toString("base64")}\n`)).toBe(
      "private-key",
    );
  });

  it("#2112: is a key of another form", async () => {
    const putty = [
      `PuTTY-User-Key-File-3: ssh-ed25519`,
      "Encryption: none",
      "Public-Lines: 1",
      madeUp(60),
      "Private-Lines: 1",
      madeUp(44, 2),
    ].join("\n");
    expect(await kind("mine.txt", putty)).toBe("private-key");
    expect(await kind("mine.txt", `AGE-SECRET-KEY-1${madeUp(58).toUpperCase()}\n`)).toBe(
      "private-key",
    );
    const wireguard = `[Interface]\nPrivateKey = ${madeUp(43)}=\nAddress = 192.0.2.1/32\n`;
    expect(await kind("wg0.conf", wireguard)).toBe("secret");
    for (const head of [
      "feedfeed00000002",
      "03d9a29a67fb4bb5",
      "3082025c02010002818100",
      "308204a3020103308204",
    ])
      expect(await kind("store.dat", Buffer.from(head + "00".repeat(200), "hex")), head).toBe(
        "private-key",
      );
  });

  it("#2112: is a program's store of sign-ins", async () => {
    const stores: Record<string, unknown> = {
      "a service account": {
        type: "service_account",
        project_id: "garden",
        private_key_id: madeUp(40, 3),
        private_key: keyBlock(),
      },
      "an OAuth client": { installed: { client_id: "garden.apps", client_secret: secret } },
      "a kept Google sign-in": { type: "authorized_user", refresh_token: `1//0${secret}` },
      "OpenClaw's settings": { gateway: { auth: { mode: "token", token: secret } } },
      "OpenClaw's providers": { models: { providers: { example: { apiKey: secret } } } },
      "OpenClaw's profiles": {
        version: 1,
        profiles: { "openai:default": { type: "api_key", provider: "openai", key: secret } },
      },
      "a chat's keys": { noiseKey: { private: { type: "Buffer", data: `${madeUp(43)}=` } } },
      "Codex's sign-in": { OPENAI_API_KEY: null, tokens: { access_token: secret } },
      "Claude Code's sign-in": { claudeAiOauth: { accessToken: secret, expiresAt: 1 } },
      "Docker's sign-ins": { auths: { "registry.example": { auth: madeUp(48) } } },
      "a browser's cookies": [
        { name: "sid", value: madeUp(24), domain: ".example.com", httpOnly: true, sameSite: "Lax" },
      ],
      "a browser's kept state": {
        cookies: [
          {
            name: "sid",
            value: madeUp(24),
            domain: "example.com",
            path: "/",
            expires: 1,
            httpOnly: true,
          },
        ],
        origins: [],
      },
    };
    for (const [what, store] of Object.entries(stores)) {
      expect(await kind("my-project-1a2b3c.json", json(store)), what).toBeDefined();
      expect(await kind("my-project-1a2b3c.json", JSON.stringify(store)), what).toBeDefined();
      expect(await kind("notes.txt", json(store)), what).toBeDefined();
    }
    const cookies = `# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tTRUE\t1893456000\tsid\t${madeUp(24)}\n`;
    expect(await kind("site.dat", cookies)).toBe("sign-ins");
    expect(await kind("hosts.txt", `machine example.com login sam password ${madeUp(12)}\n`)).toBe(
      "sign-ins",
    );
    expect(await kind("users.dat", `sam:$2y$10$${madeUp(53)}\n`)).toBe("sign-ins");
  });

  it("#2112: is a database with a table or a column for sign-ins", async () => {
    expect(await kind("copy.db", databaseOf(AGENT_TABLES))).toBe("sign-ins");
    expect(
      await kind("old.dat", databaseOf("CREATE TABLE moz_cookies (id INTEGER, value TEXT);")),
    ).toBe("sign-ins");
    expect(
      await kind("app.db", databaseOf("CREATE TABLE users (id INTEGER, access_token TEXT);")),
    ).toBe("sign-ins");
    expect(
      await kind(
        "shop.db",
        databaseOf("CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT);"),
      ),
    ).toBeUndefined();
  });

  it("#2112: is settings or a list with a secret in it", async () => {
    const files: Record<string, string> = {
      "config.json": json({ url: "https://example.com", db: { user: "sam", password: "hunter2" } }),
      "config.yaml": `server:\n  host: example.com\n  api_key: ${secret}\n`,
      "deploy.yaml": `env:\n  - name: API_TOKEN\n    value: ${secret}\n`,
      "app.yaml": `tokens:\n  work: ${secret}\n`,
      "list.yaml": `tokens:\n  - ${secret}\n`,
      "config.yaml.bak.1": "server:\n  password: S3cure-pass\n  host: example.com\n  port: 80\n",
      "settings.ini": "[mail]\nuser = sam\npassword = Tr0ub4dor&3\n",
      "settings.toml": `[api]\nsecret = "${secret}"\n`,
      "vars.txt": "HOST=example.com\nDB_PASSWORD=decoy-7f3a\n",
      "vars.sh": `export HOST=example.com\nexport API_KEY=decoy-7f3a\n`,
      "app.properties": "db.user=sam\ndb.password=S3cure-pass\n",
      "app.xml": `<app><user>sam</user><password>S3cure-pass</password></app>`,
      "app.plist": `<?xml version="1.0"?><dict><key>apiToken</key><string>${secret}</string></dict>`,
      "export.csv": `name,url,username,password\nShop,https://example.com,sam,S3cure-pass\n`,
      "db.conf": "url = postgres://sam:S3cure-pass@db.example.com/shop\n",
      "npm.txt": `//registry.example.com/:_authToken=${secret}\n`,
      "broken.json": `{ "user": "sam", "token": "${secret}", `,
      "commented.yaml": `# token: ${secret}\nhost: example.com\n`,
      "run.py": `import os\nAPI_KEY = "${secret}"\nprint("hi")\n`,
      "notes.md": `Use this one:\n\n    curl -H "Authorization: Bearer ${`ghp_`}${madeUp(36)}"\n`,
    };
    for (const [name, content] of Object.entries(files))
      expect(await kind(name, content), name).toBe("secret");
    // As Windows PowerShell writes a file, two bytes a letter.
    const wide = "\uFEFFHOST=example.com\r\nDB_PASSWORD=decoy-7f3a\r\n";
    expect(await kind("vars.txt", Buffer.from(wide, "utf16le"))).toBe("secret");
  });

  it("#2112: is packed with a key, or packed so that nobody can say", async () => {
    expect(await kind("home.zip", zipOf({ "home/.env": "A=1\n", "home/a.md": "Hi\n" }))).toBe(
      "sign-ins",
    );
    expect(await kind("site.zip", zipOf({ "a.txt": keyBlock() }))).toBe("private-key");
    expect(await kind("home.tar.gz", tarGzOf({ "home/openclaw.json": "{}" }))).toBe("sign-ins");
    const nested = zipOf({ "in.zip": zipOf({ "in/config.json": json({ password: "hunter2" }) }) });
    expect(await kind("all.zip", nested)).toBe("secret");
    const locked = zipOf({ "a.txt": "Hi\n" });
    locked.writeUInt16LE(1, locked.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 8);
    expect(await kind("locked.zip", locked)).toBe("unreadable");
    expect(await kind("cut.zip", zipOf({ "a.txt": "Hi\n" }).subarray(0, 40))).toBe("unreadable");
    expect(
      await kind("template.docx", zipOf({ "word/document.xml": "<w:t>Dear Sam</w:t>" })),
    ).toBeUndefined();
    expect(await kind("data.tar.gz", tarGzOf({ "data/a.csv": "a,b\n1,2\n" }))).toBeUndefined();
  });

  it("#2112: is known in a very large file", async () => {
    const rows = "row,1,2,3\n".repeat(300_000);
    expect(await kind("big.txt", `${rows}password=Tr0ub4dor&3\n`)).toBe("secret");
    expect(await kind("big.txt", rows)).toBeUndefined();
  });
});

describe("an ordinary file of a skill", () => {
  it("#2112: is no key file, whatever it is about", async () => {
    const files: Record<string, string> = {
      "SKILL.md":
        "---\nname: mail\ndescription: Sends mail with an API token\n---\n\nAsk for the token.\n",
      ".env.example": "API_KEY=\nDB_PASSWORD=your-password\nTOKEN=<token>\nMAX_TOKENS=4096\n",
      "env.sample": "SECRET=changeme\nHOST=localhost\n",
      "credentials.example.json": json({
        client_id: "YOUR_CLIENT_ID",
        client_secret: "YOUR_SECRET",
      }),
      "docs/setup.md": [
        "Your key looks like this:",
        `${DASHES}BEGIN PRIVATE KEY${DASHES}`,
        "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC...",
        `${DASHES}END PRIVATE KEY${DASHES}`,
        "A token starts with `ghp_` or `sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx`.",
        "export OPENAI_API_KEY=sk-...",
        "password: use a long one",
      ].join("\n"),
      "docs/short.md": keyBlock("PRIVATE KEY", madeUp(32)),
      "docs/auth.txt": "The token is sent in a header.\nAuthorization: Bearer <token>\n",
      "scripts/login.py": [
        "import os",
        'token = os.environ["API_TOKEN"]',
        'password = getpass("Password: ")',
        'secret_name = "projects/garden/secrets/mail"',
        'headers = {"Authorization": f"Bearer {token}"}',
        'TOKEN_URL = "https://example.com/oauth/token"',
      ].join("\n"),
      "scripts/token.ts": "export const token = process.env.API_TOKEN ?? readToken('mail');\n",
      "scripts/run.sh": '#!/bin/sh\ncurl -H "Authorization: Bearer $API_TOKEN" "$1"\n',
      "scripts/pem.js": `if (!text.startsWith("${DASHES}BEGIN PRIVATE KEY${DASHES}")) throw new Error("Not a key");\nconst body = text.split("\\n").slice(1, -2).join("");\n`,
      "tests/test_auth.py":
        'def test_login():\n    assert login(token="test-token-123", password="hunter2")\n',
      "tests/data/users.json": json([{ name: "Sam", token: "fake-token-1", password: "hunter22" }]),
      "config.json": json({ model: "gpt-5.5", max_tokens: 4096, tokenBudget: 100_000, retries: 3 }),
      "config.yaml":
        "token_env: API_TOKEN\npassword_file: /run/secrets/mail\nsecret: ${MAIL_SECRET}\n",
      "schema.json": json({
        properties: { token: { type: "string", description: "The API token to use" } },
        required: ["token"],
      }),
      "package.json": json({ dependencies: { cookie: "^0.7.1", jsonwebtoken: "9.0.2" } }),
      "tokens.css": ":root {\n  --color-token: #aa00ff;\n  --space-token: 16px;\n}\n",
      "design-tokens.json": json({ color: { primary: { value: "#aa00ff", type: "color" } } }),
      "words.csv": "word,meaning\nsecret,something kept\ntoken,a sign\n",
      "strings.json": json({ password: "Mot de passe", token_error: "Your token has expired." }),
      "lock.yaml": `cookie@0.7.1:\n  integrity: sha512-${madeUp(86)}==\n`,
      "sums.txt": `${"0123456789abcdef".repeat(4)}  data.csv\n`,
      "page.html": '<input type="password" name="password" placeholder="Password">\n',
      "deps.json": json({ dependencies: { "js-tokens": "^3.0.0 || ^4.0.0" } }),
      "ja.json": json({ token_message: "ここで '{0}' トークンに一致する 1 を予期していました。" }),
      "scripts/urls.ts": 'const urls = {\n  token: "https://oauth2.example.com/v2/token",\n};\n',
      "scripts/key.js":
        "function read(asn1) {\n  this.privateKey = asn1.result.privateKey;\n  return this;\n}\n",
      "workflow.yml": "env:\n  TOKEN: ${{ secrets.TOKEN }}\n",
      "empty.txt": "",
    };
    for (const [name, content] of Object.entries(files))
      expect(await kind(name, content), name).toBeUndefined();
    const picture = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64, 7)]);
    expect(await kind("assets/token.png", picture)).toBeUndefined();
  });
});

const DASHES = "-".repeat(5);
