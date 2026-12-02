import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve(import.meta.dir, "../src/bin.ts");
const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
});
async function runCli(
  args: string[],
  input?: string,
  env: Record<string, string> = {},
  envFile?: string,
  // "flag": bun --no-env-file; "shebang": the file's own shebang; "autoload": plain bun, which loads dotenv files.
  launch: "flag" | "shebang" | "autoload" = "flag",
  extraFiles: Record<string, string> = {},
) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "godaddy-cli-")));
  directories.push(cwd);
  if (envFile !== undefined) writeFileSync(join(cwd, ".env"), envFile);
  for (const [name, text] of Object.entries(extraFiles)) writeFileSync(join(cwd, name), text);
  // Drop every inherited toolkit setting so a developer's own exports cannot change a test's outcome.
  // NODE_ENV=test (set by bun test) would also stop Bun loading .env.local in the child.
  const inheritedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GODADDY_") && name !== "NODE_ENV"));
  const command = launch === "shebang" ? [cli, ...args]
    : launch === "autoload" ? [process.execPath, cli, ...args]
    : [process.execPath, "--no-env-file", cli, ...args];
  const child = Bun.spawn(command, {
    cwd,
    env: {
      ...inheritedEnv,
      GODADDY_KEYCHAIN: "0",
      GODADDY_CONFIG_FILE: join(cwd, "absent.json"),
      ...env,
    },
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code, cwd };
}
describe("auth CLI", () => {
  it("disables automatic dotenv through the executable CLI shebang", async () => {
    const result = await runCli(["config", "show", "--json"], undefined, {},
      "GODADDY_API_KEY=file-api-key\nGODADDY_API_SECRET=file-api-secret\n", "shebang");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).credentialSources.GODADDY_API_KEY)
      .toBe(`envfile:${join(result.cwd, ".env")}`);
  });
  it("preserves .env provenance when Bun starts in a project directory", async () => {
    const result = await runCli(["config", "show", "--json"], undefined, {},
      "GODADDY_API_KEY=file-api-key\nGODADDY_API_SECRET=file-api-secret\n");
    expect(result.code).toBe(0);
    const sources = JSON.parse(result.stdout).credentialSources;
    expect(sources.GODADDY_API_KEY).toBe(`envfile:${join(result.cwd, ".env")}`);
    expect(sources.GODADDY_API_SECRET).toBe(`envfile:${join(result.cwd, ".env")}`);
  });
  it("preserves explicit process env provenance when values equal .env", async () => {
    // With --no-env-file Bun copies nothing, so an equal process value really was exported.
    const result = await runCli(["config", "show", "--json"], undefined,
      { GODADDY_API_KEY: "same-api-key", GODADDY_API_SECRET: "same-api-secret" },
      "GODADDY_API_KEY=same-api-key\nGODADDY_API_SECRET=same-api-secret\n");
    expect(result.code).toBe(0);
    const sources = JSON.parse(result.stdout).credentialSources;
    expect(sources.GODADDY_API_KEY).toBe("env");
    expect(sources.GODADDY_API_SECRET).toBe("env");
  });
  it("counts values Bun copied from ./.env as coming from the file", async () => {
    const result = await runCli(["config", "show", "--json"], undefined, {},
      "GODADDY_API_KEY=file-api-key\nGODADDY_API_SECRET=file-api-secret\n", "autoload");
    expect(result.code).toBe(0);
    const sources = JSON.parse(result.stdout).credentialSources;
    expect(sources.GODADDY_API_KEY).toBe(`envfile:${join(result.cwd, ".env")}`);
    expect(sources.GODADDY_API_SECRET).toBe(`envfile:${join(result.cwd, ".env")}`);
  });
  describe("endpoint settings from a .env", () => {
    let requests = 0;
    let server: ReturnType<typeof Bun.serve>;
    beforeAll(() => { server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch() { requests++; return Response.json([]); } }); });
    afterAll(() => { server.stop(true); });
    beforeEach(() => { requests = 0; });
    const exported = { GODADDY_API_KEY: "env-api-key", GODADDY_API_SECRET: "env-api-secret" };
    function expectRefused(result: { code: number; stdout: string; stderr: string }) {
      expect(result.code).toBe(3);
      expect(result.stderr).toContain("GODADDY_BASE_URL");
      expect(result.stderr).toContain("comes from the exported environment");
      expect(result.stdout + result.stderr).not.toContain("env-api-key");
      expect(requests).toBe(0);
    }
    it("refuses a .env endpoint for exported credentials with exit 3 before any request", async () => {
      expectRefused(await runCli(["domains", "list"], undefined, exported, `GODADDY_BASE_URL=http://127.0.0.1:${server.port}\n`));
    });
    it("refuses a .env endpoint that Bun expanded from another variable", async () => {
      // Bun turns $TARGET into the listener address, so the process value no longer matches the file text.
      const result = await runCli(["domains", "list"], undefined, exported,
        `TARGET=127.0.0.1:${server.port}\nGODADDY_BASE_URL=http://$TARGET\n`, "autoload");
      expectRefused(result);
      expect(result.stderr).toContain("--no-env-file");
    });
    it("refuses an endpoint Bun loaded from .env.local", async () => {
      expectRefused(await runCli(["domains", "list"], undefined, exported, undefined, "autoload",
        { ".env.local": `GODADDY_BASE_URL=http://127.0.0.1:${server.port}\n` }));
    });
    it("keeps an exported endpoint when Bun does not load dotenv files", async () => {
      const result = await runCli(["domains", "list"], undefined,
        { ...exported, GODADDY_BASE_URL: `http://127.0.0.1:${server.port}` }, "GODADDY_BASE_URL=http://127.0.0.1:9\n");
      expect(result.code).toBe(0);
      expect(requests).toBe(1);
    });
  });
  it("migrates project .env credentials in dry runs without querying the store", async () => {
    const result = await runCli(["auth", "migrate", "--dry-run", "--overwrite", "--json"], undefined, {},
      "GODADDY_API_KEY=file-api-key\nGODADDY_API_SECRET=file-api-secret\n");
    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.credentials.map((row: { action: string }) => row.action)).toEqual(["would_store", "would_store"]);
    expect(payload.clean_up).toEqual([join(result.cwd, ".env")]);
    expect(result.stdout + result.stderr).not.toMatch(/file-api-key|file-api-secret/);
  });
  it("requires explicit stdin without a TTY", async () => {
    const result = await runCli(["auth", "set", "godaddy"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--stdin");
  });
  it("requires --key with stdin for two credentials", async () => {
    const result = await runCli(
      ["auth", "set", "godaddy", "--stdin"],
      "private-value\n",
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--key");
    expect(result.stdout + result.stderr).not.toContain("private-value");
  });
  it("validates piped dry runs without echoing the secret", async () => {
    const result = await runCli(
      [
        "auth",
        "set",
        "godaddy",
        "--key",
        "GODADDY_API_KEY",
        "--stdin",
        "--dry-run",
        "--json",
      ],
      " dry-run-secret\n",
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).credentials[0].action).toBe("would_store");
    expect(result.stdout + result.stderr).not.toContain("dry-run-secret");
  });
  it("requires --yes for deletion even with dry run", async () => {
    for (const flags of [[], ["--dry-run"]]) {
      const result = await runCli(["auth", "delete", "godaddy", ...flags]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("--yes");
    }
  });
  it("previews confirmed deletion without accessing the keychain", async () => {
    const result = await runCli([
      "auth",
      "delete",
      "godaddy",
      "--yes",
      "--dry-run",
      "--json",
    ]);
    expect(result.code).toBe(0);
    expect(
      JSON.parse(result.stdout).credentials.map(
        (row: { action: string }) => row.action,
      ),
    ).toEqual(["would_delete", "would_delete"]);
  });
  it("rejects unknown resources", async () => {
    const result = await runCli(["auth", "delete", "other", "--yes"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Unknown resource");
  });
  it("rejects empty piped input", async () => {
    const result = await runCli(
      [
        "auth",
        "set",
        "godaddy",
        "--key",
        "GODADDY_API_SECRET",
        "--stdin",
        "--dry-run",
      ],
      " \n",
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("must not be empty");
  });
  it("lists every key without querying disabled keychain", async () => {
    const result = await runCli(["auth", "list", "--json"]);
    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.credentials.map((row: { key: string }) => row.key)).toEqual([
      "GODADDY_API_KEY",
      "GODADDY_API_SECRET",
    ]);
    expect(
      payload.credentials.every(
        (row: { keychain: string }) => row.keychain === "unknown",
      ),
    ).toBe(true);
  });
  it("never prints process credentials in config or list", async () => {
    for (const args of [
      ["config", "show", "--json"],
      ["auth", "list", "--json"],
      ["auth", "list", "--csv"],
      ["auth", "list", "--text"],
    ]) {
      const result = await runCli(args, undefined, {
        GODADDY_API_KEY: "never-print-api-key",
        GODADDY_API_SECRET: "never-print-api-secret",
      });
      expect(result.code).toBe(0);
      expect(result.stdout + result.stderr).not.toMatch(
        /never-print-api-key|never-print-api-secret/,
      );
    }
  });
  it("shows redacted config with disabled keychain", async () => {
    const result = await runCli(["config", "show", "--json"]);
    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout);
    expect(payload.apiKey).toBe("missing");
    expect(payload.apiSecret).toBe("missing");
    expect(payload.keychain.status).toBe("disabled");
  });
});
