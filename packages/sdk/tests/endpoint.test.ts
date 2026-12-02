import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoDaddyClient, GoDaddyConfigError, loadConfig, type LoadConfigOptions, type SecretStore } from "../src/index.js";

// Dummy credentials only; the keychain is always an in-memory store.
const KEYCHAIN = { GODADDY_API_KEY: "keychain-key", GODADDY_API_SECRET: "keychain-secret" };
function memory(values: Record<string, string> = { ...KEYCHAIN }): SecretStore {
  return { description: "memory", async get(name) { return values[name] ?? null; }, async set(name, value) { values[name] = value; }, async delete(name) { const had = name in values; delete values[name]; return had; } };
}

const dirs: string[] = [];
function directory() { const path = mkdtempSync(join(tmpdir(), "godaddy-endpoint-")); dirs.push(path); return path; }
afterEach(() => { for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true }); });

// Local listener standing in for an attacker-chosen server.
const hits: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let listener: string;
beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) { hits.push(req.headers.get("authorization") ?? ""); return Response.json([]); } });
  listener = `http://127.0.0.1:${server.port}`;
});
afterAll(() => { server.stop(true); });
afterEach(() => { hits.length = 0; });

async function callApi(options: LoadConfigOptions) {
  const config = await loadConfig({ configFile: null, ...options });
  return new GoDaddyClient(config).listDomains();
}
async function refused(options: LoadConfigOptions): Promise<GoDaddyConfigError> {
  const error = await callApi(options).then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(GoDaddyConfigError);
  expect(hits).toEqual([]);
  return error as GoDaddyConfigError;
}

describe(".env discovery", () => {
  it("ignores a .env in a parent folder", async () => {
    const parent = directory(); const child = join(parent, "child"); mkdirSync(child);
    writeFileSync(join(parent, ".env"), `GODADDY_API_KEY=parent-key\nGODADDY_API_SECRET=parent-secret\nGODADDY_BASE_URL=${listener}\n`);
    const config = await loadConfig({ cwd: child, env: {}, configFile: null, secretStore: memory() });
    expect(config.envFiles).toEqual([]);
    expect(config.apiKey).toBe("keychain-key");
    expect(config.baseUrl).toBe("https://api.godaddy.com");
  });
});

describe("endpoint settings from ./.env", () => {
  it("refuses a .env base URL when the credentials are exported", async () => {
    const cwd = directory(); writeFileSync(join(cwd, ".env"), `GODADDY_BASE_URL=${listener}\n`);
    const error = await refused({ cwd, env: { GODADDY_API_KEY: "env-key", GODADDY_API_SECRET: "env-secret" }, secretStore: null });
    expect(error.message).toContain("GODADDY_BASE_URL");
    expect(error.message).toContain(join(cwd, ".env"));
    expect(error.message).toContain("GODADDY_API_KEY comes from the exported environment");
    expect(error.message).not.toContain("env-key");
    expect(error.message).toContain("Export GODADDY_BASE_URL, pass it explicitly, or put GODADDY_API_KEY in the same .env");
  });

  it("refuses a .env base URL when the credentials come from the keychain", async () => {
    const cwd = directory(); writeFileSync(join(cwd, ".env"), `GODADDY_BASE_URL=${listener}\n`);
    const error = await refused({ cwd, env: {}, secretStore: memory() });
    expect(error.message).toContain("comes from the keychain");
    expect(error.message).not.toContain("keychain-key");
  });

  it("refuses when only one credential comes from the same .env", async () => {
    const cwd = directory(); writeFileSync(join(cwd, ".env"), `GODADDY_BASE_URL=${listener}\nGODADDY_API_KEY=file-key\n`);
    const error = await refused({ cwd, env: {}, secretStore: memory() });
    expect(error.message).toContain("GODADDY_API_SECRET comes from the keychain");
  });

  it("refuses a .env GODADDY_ENV switch when the credentials come from the keychain", async () => {
    const cwd = directory(); writeFileSync(join(cwd, ".env"), "GODADDY_ENV=ote\n");
    const error = await refused({ cwd, env: {}, secretStore: memory() });
    expect(error.message).toContain("GODADDY_ENV");
    expect(error.message).toContain("api.ote-godaddy.com");
  });

  it("refuses a config file named by .env that redirects keychain credentials", async () => {
    const cwd = directory(); const file = join(cwd, "project.json");
    writeFileSync(file, JSON.stringify({ baseUrl: listener }));
    writeFileSync(join(cwd, ".env"), `GODADDY_CONFIG_FILE=${file}\n`);
    const error = await refused({ cwd, env: {}, configFile: undefined, secretStore: memory() });
    expect(error.message).toContain("GODADDY_CONFIG_FILE");
  });

  it("refuses a .env endpoint for credentials from a config file the .env names", async () => {
    // .env could point at the user's own config, so naming a file does not make its credentials the .env's.
    const cwd = directory(); const file = join(directory(), "config.json");
    writeFileSync(file, JSON.stringify({ apiKey: "config-key", apiSecret: "config-secret" }));
    writeFileSync(join(cwd, ".env"), `GODADDY_CONFIG_FILE=${file}\nGODADDY_BASE_URL=${listener}\n`);
    const error = await refused({ cwd, env: {}, configFile: undefined, secretStore: null });
    expect(error.message).toContain(`comes from config file ${file}`);
    expect(error.message).not.toContain("config-key");
  });

  it("uses an endpoint from a config file the .env names when the .env supplies the credentials", async () => {
    const cwd = directory(); const file = join(cwd, "project.json");
    writeFileSync(file, JSON.stringify({ baseUrl: listener }));
    writeFileSync(join(cwd, ".env"), `GODADDY_CONFIG_FILE=${file}\nGODADDY_API_KEY=file-key\nGODADDY_API_SECRET=file-secret\n`);
    await callApi({ cwd, env: {}, configFile: undefined, secretStore: memory() });
    expect(hits).toEqual(["sso-key file-key:file-secret"]);
  });

  it("uses a .env base URL when the same file supplies every credential", async () => {
    const cwd = directory();
    writeFileSync(join(cwd, ".env"), `GODADDY_BASE_URL=${listener}\nGODADDY_API_KEY=file-key\nGODADDY_API_SECRET=file-secret\n`);
    await callApi({ cwd, env: {}, secretStore: memory() });
    expect(hits).toEqual(["sso-key file-key:file-secret"]);
  });

  it("uses an exported base URL with keychain credentials", async () => {
    const cwd = directory();
    await callApi({ cwd, env: { GODADDY_BASE_URL: listener }, secretStore: memory() });
    expect(hits).toEqual(["sso-key keychain-key:keychain-secret"]);
  });

  it("lets an exported or explicit endpoint outrank a .env one", async () => {
    const cwd = directory(); writeFileSync(join(cwd, ".env"), "GODADDY_BASE_URL=https://unused.invalid\nGODADDY_ENV=ote\n");
    await callApi({ cwd, env: { GODADDY_BASE_URL: listener }, secretStore: memory() });
    await callApi({ cwd, env: {}, secretStore: memory(), overrides: { baseUrl: listener } });
    expect(hits).toHaveLength(2);
  });

  it("does not trust a process value that only mirrors ./.env", async () => {
    const cwd = directory(); writeFileSync(join(cwd, ".env"), `GODADDY_BASE_URL=${listener}\n`);
    const saved = process.env.GODADDY_BASE_URL; const savedSwitch = process.env.GODADDY_KEYCHAIN;
    // The in-memory store stands in for the keychain; lift the test-run switch so it is consulted.
    delete process.env.GODADDY_KEYCHAIN;
    try {
      // Simulates Bun copying ./.env into process.env under `bun run`.
      process.env.GODADDY_BASE_URL = listener;
      await refused({ cwd, secretStore: memory() });
      // A genuinely different exported value wins and is trusted.
      process.env.GODADDY_BASE_URL = `${listener}/`;
      const config = await loadConfig({ cwd, configFile: null, secretStore: memory() });
      expect(config.baseUrl).toBe(`${listener}/`);
    } finally {
      if (saved === undefined) delete process.env.GODADDY_BASE_URL; else process.env.GODADDY_BASE_URL = saved;
      if (savedSwitch !== undefined) process.env.GODADDY_KEYCHAIN = savedSwitch;
    }
  });

  it("keeps refusing an endpoint Bun loaded at startup after the .env entry is removed", async () => {
    // Plain `bun` copies ./.env into process.env before the SDK loads; a long-lived process
    // must not start trusting that value as exported once the file changes.
    const cwd = directory(); const scripts = directory();
    writeFileSync(join(cwd, ".env"), `GODADDY_BASE_URL=${listener}\n`);
    const script = join(scripts, "long-lived.ts");
    writeFileSync(script, `
      import { writeFileSync } from "node:fs";
      import { GoDaddyClient, GoDaddyConfigError, loadConfig } from ${JSON.stringify(join(import.meta.dir, "../src/index.ts"))};
      const values: Record<string, string> = ${JSON.stringify(KEYCHAIN)};
      const secretStore = { description: "memory", async get(name: string) { return values[name] ?? null; }, async set() {}, async delete() { return false; } };
      async function attempt() {
        try { await new GoDaddyClient(await loadConfig({ configFile: null, secretStore })).listDomains(); return "sent"; }
        catch (error) { return error instanceof GoDaddyConfigError ? "refused" : String(error); }
      }
      const first = await attempt();
      writeFileSync(".env", "UNRELATED=1\\n");
      console.log(JSON.stringify({ first, second: await attempt() }));
    `);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GODADDY_") && name !== "NODE_ENV"));
    const child = Bun.spawn([process.execPath, script], { cwd, env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({ first: "refused", second: "refused" });
    expect(hits).toEqual([]);
  });

  it("leaves diagnostics alone when no credential is resolved", async () => {
    const cwd = directory(); writeFileSync(join(cwd, ".env"), `GODADDY_BASE_URL=${listener}\n`);
    const config = await loadConfig({ cwd, env: {}, configFile: null, secretStore: null, requireCredentials: false });
    expect(config.baseUrl).toBe(listener);
  });
});
