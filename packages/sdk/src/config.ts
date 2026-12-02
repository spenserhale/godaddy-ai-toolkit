import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { GoDaddyConfig } from "./types.js";
import { GoDaddyConfigError } from "./errors.js";
import { bunSecretStore, CREDENTIAL_KEYS, hasBunSecrets, readKeychainValues, type KeychainState, type SecretStore } from "./secrets.js";

export type Env = Record<string, string | undefined>;
export interface ResolvedConfig extends GoDaddyConfig {
  credentialSources: Record<string, string>;
  keychain: KeychainState;
  envFiles: string[];
  configFile: string | null;
  cwd: string;
}
export interface ResolveConfigOptions {
  cwd?: string;
  env?: Env;
  configFile?: string | null;
  requireCredentials?: boolean;
  keychainValues?: Record<string, string>;
  keychain?: KeychainState;
}
export interface LoadConfigOptions extends Omit<ResolveConfigOptions, "keychainValues" | "keychain"> {
  overrides?: Partial<GoDaddyConfig>;
  secretStore?: SecretStore | null;
}

const ENV_BASE_URLS = { prod: "https://api.godaddy.com", ote: "https://api.ote-godaddy.com" } as const;
const ConfigFileSchema = z.object({
  apiKey: z.string().optional(), apiSecret: z.string().optional(),
  baseUrl: z.string().url().optional(), env: z.enum(["prod", "ote"]).optional(),
  shopperId: z.string().optional(), customerId: z.string().optional(),
});

/**
 * Read ./.env from the working folder only. Parent folders are never searched:
 * a .env higher up the tree may belong to someone else.
 */
function readEnvFile(cwd: string): { path: string | null; values: Env } {
  const path = join(cwd, ".env");
  if (!existsSync(path)) return { path: null, values: {} };
  let text: string;
  try { text = readFileSync(path, "utf8"); }
  catch { throw new GoDaddyConfigError(`Could not read .env file: ${path}`); }
  // Take only this toolkit's own keys; the file is never copied into process.env.
  const values = Object.fromEntries(Object.entries(parseEnv(text)).filter(([name]) => name.startsWith("GODADDY_")));
  return { path, values };
}

const ENDPOINT_KEYS = ["GODADDY_BASE_URL", "GODADDY_ENV", "GODADDY_CONFIG_FILE"] as const;
/** Files Bun copies into process.env at startup, lowest precedence first. */
const BUN_DOTENV_FILES = [".env", ".env.development", ".env.production", ".env.test", ".env.local"];

/**
 * Whether Bun may have copied dotenv files into process.env when this process started.
 * Node never does. Bun skips it under --no-env-file, which the shebangs, dev scripts and
 * MCP docs pass, and which the release binaries carry through --compile-exec-argv.
 */
function dotenvAutoloadPossible(): boolean {
  return typeof Bun !== "undefined" && !process.execArgv.includes("--no-env-file");
}

/**
 * Endpoint settings that Bun may have loaded from a dotenv file, with the value seen then.
 * Value comparison with ./.env is not enough: Bun expands $VAR references, parses quotes its
 * own way, and also loads .env.local and friends. So any mention of the key in one of those
 * files counts. This is captured once, at first import, so that editing the file later does
 * not turn the injected value into a trusted export.
 */
function scanAutoloadedEndpoints(cwd: string, env: Env): Record<string, { value: string; file: string }> {
  const found: Record<string, { value: string; file: string }> = {};
  for (const name of BUN_DOTENV_FILES) {
    const file = join(cwd, name);
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    for (const key of ENDPOINT_KEYS) {
      const value = env[key];
      if (value !== undefined && text.includes(key)) found[key] = { value, file };
    }
  }
  return found;
}
const startupAutoload = dotenvAutoloadPossible() ? scanAutoloadedEndpoints(process.cwd(), process.env) : {};

/**
 * Split process.env into what was exported and what Bun copied from a dotenv file.
 * A value equal to ./.env counts as the file's (it is dropped here and read from the file).
 * An endpoint setting Bun loaded at startup, still unchanged, keeps its value but is labelled
 * with that file. When it is ambiguous, endpoints are assumed to come from the file and
 * credentials are not, so the check below fails closed. Explicitly injected env maps, and
 * processes where Bun did not autoload, are taken as given.
 */
function exportedEnv(env: Env, fileEnv: Env): { env: Env; autoloaded: Record<string, string> } {
  if (env !== process.env || !dotenvAutoloadPossible()) return { env, autoloaded: {} };
  const result: Env = { ...env };
  for (const [name, value] of Object.entries(fileEnv)) if (value !== undefined && result[name] === value) delete result[name];
  const autoloaded: Record<string, string> = {};
  for (const [name, seen] of Object.entries(startupAutoload)) if (result[name] === seen.value) autoloaded[name] = seen.file;
  return { env: result, autoloaded };
}

const SOURCE_LABELS: Record<string, string> = { override: "an explicit argument", env: "the exported environment", keychain: "the keychain" };
function describeSource(source: string): string {
  if (source in SOURCE_LABELS) return SOURCE_LABELS[source]!;
  if (source.startsWith("envfile:")) return source.slice("envfile:".length);
  if (source.startsWith("config:")) return `config file ${source.slice("config:".length)}`;
  return source;
}
function hostOf(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

function parseEnv(text: string): Env {
  const values: Env = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)?$/);
    if (!match) continue;
    let value = (match[2] ?? "").trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      const quote = value[0]; value = value.slice(1, -1);
      if (quote === '"') value = value.replace(/\\n/g, "\n").replace(/\\r/g, "\r");
    } else value = value.replace(/\s+#.*$/, "").trim();
    values[match[1]!] = value;
  }
  return values;
}

function readUserConfig(options: ResolveConfigOptions, env: Env, fileEnv: Env) {
  if (options.configFile === null) return null;
  const path = resolve(options.configFile ?? env.GODADDY_CONFIG_FILE ?? fileEnv.GODADDY_CONFIG_FILE ?? join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "godaddy-toolkit", "config.json"));
  if (!existsSync(path)) return null;
  try { return { path, data: ConfigFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))) }; }
  catch { throw new GoDaddyConfigError(`Could not parse config file: ${path}`, "Expected JSON with apiKey, apiSecret, env, baseUrl, shopperId, and customerId fields."); }
}

/** Synchronous resolver; injected keychain values can be supplied by loadConfig(). */
export function resolveConfig(overrides: Partial<GoDaddyConfig> = {}, options: ResolveConfigOptions = {}): ResolvedConfig {
  const cwd = resolve(options.cwd ?? process.cwd());
  const envFile = readEnvFile(cwd);
  const { env, autoloaded } = exportedEnv(options.env ?? process.env, envFile.values);
  const userConfig = readUserConfig(options, env, envFile.values);
  const credentialSources: Record<string, string> = {};
  const fields = { GODADDY_API_KEY: "apiKey", GODADDY_API_SECRET: "apiSecret" } as const;
  const credential = (name: keyof typeof fields): string => {
    const field = fields[name];
    const candidates: Array<[string | undefined, string]> = [
      [overrides[field], "override"], [env[name], "env"],
      [envFile.values[name], `envfile:${envFile.path}`],
      [options.keychainValues?.[name], "keychain"],
      [userConfig?.data[field], `config:${userConfig?.path}`],
    ];
    for (const [value, source] of candidates) if (value) { credentialSources[name] = source; return value; }
    credentialSources[name] = "missing";
    if (options.requireCredentials !== false) throw new GoDaddyConfigError(`${name} is required`, "Run godaddy auth set godaddy to store credentials in the OS keychain (preferred), add them to ./.env, or export GODADDY_API_KEY and GODADDY_API_SECRET.");
    return "";
  };
  const apiKey = credential("GODADDY_API_KEY");
  const apiSecret = credential("GODADDY_API_SECRET");
  // Endpoint settings decide where credentials are sent. Track where the winning one came from.
  const envFileLabel = `envfile:${envFile.path}`;
  const pickSourced = (name: string): [string | undefined, string | undefined] =>
    env[name] ? [env[name], autoloaded[name] ? `envfile:${autoloaded[name]}` : "env"]
      : envFile.values[name] ? [envFile.values[name], envFileLabel] : [undefined, undefined];
  const fromFile = (source: string | undefined) => source?.startsWith("envfile:") ? source : undefined;
  const configLabel = userConfig && options.configFile === undefined ? fromFile(pickSourced("GODADDY_CONFIG_FILE")[1]) : undefined;
  const [envSetting, envSettingSource] = pickSourced("GODADDY_ENV");
  const environment = overrides.env ?? envSetting ?? userConfig?.data.env ?? "prod";
  if (environment !== "prod" && environment !== "ote") throw new GoDaddyConfigError("GODADDY_ENV must be prod or ote");
  const [urlSetting, urlSettingSource] = pickSourced("GODADDY_BASE_URL");
  const baseUrl = overrides.baseUrl ?? urlSetting ?? userConfig?.data.baseUrl ?? ENV_BASE_URLS[environment];
  if (!z.string().url().safeParse(baseUrl).success) throw new GoDaddyConfigError("GODADDY_BASE_URL must be a valid URL");
  let endpoint: { setting: string; source: string } | undefined;
  const set = (setting: string, source: string | undefined) => { if (source) endpoint = { setting, source }; };
  if (overrides.baseUrl === undefined) {
    if (urlSetting !== undefined) set("GODADDY_BASE_URL", fromFile(urlSettingSource));
    else if (userConfig?.data.baseUrl !== undefined) set("GODADDY_CONFIG_FILE", configLabel);
    else if (overrides.env === undefined) {
      if (envSetting !== undefined) set("GODADDY_ENV", fromFile(envSettingSource));
      else if (userConfig?.data.env !== undefined) set("GODADDY_CONFIG_FILE", configLabel);
    }
  }
  if (endpoint) {
    // A .env may only redirect credentials it supplies itself (or that come from the config file it names).
    const { setting, source: endpointSource } = endpoint;
    const file = endpointSource.slice("envfile:".length);
    const ownSources = new Set([endpointSource, ...(configLabel && userConfig ? [`config:${userConfig.path}`] : [])]);
    for (const name of CREDENTIAL_KEYS) {
      const source = credentialSources[name];
      if (!source || source === "missing" || ownSources.has(source)) continue;
      const detail = `points at ${hostOf(baseUrl)}, but ${name} comes from ${describeSource(source)}`;
      throw new GoDaddyConfigError(autoloaded[setting]
        ? `${setting} ${detail}. Bun loaded ${file} into the environment at startup and that file sets ${setting}, so the value cannot be trusted as exported. Start Bun with --no-env-file, or remove ${setting} from ${file}`
        : `${setting} in ${file} ${detail}. A .env file can only redirect credentials it supplies itself. Export ${setting}, pass it explicitly, or put ${name} in the same .env`,
      );
    }
  }
  const pick = (name: string) => env[name] || envFile.values[name];
  return {
    apiKey, apiSecret, baseUrl, env: environment,
    shopperId: overrides.shopperId ?? pick("GODADDY_SHOPPER_ID") ?? userConfig?.data.shopperId,
    customerId: overrides.customerId ?? pick("GODADDY_CUSTOMER_ID") ?? userConfig?.data.customerId,
    credentialSources, keychain: options.keychain ?? { status: "disabled" },
    envFiles: envFile.path ? [envFile.path] : [], configFile: userConfig?.path ?? null, cwd,
  };
}

/** Resolve explicit sources first and consult the keychain only for missing keys. */
export async function loadConfig(options: LoadConfigOptions = {}): Promise<ResolvedConfig> {
  const { secretStore, overrides = {}, ...resolveOptions } = options;
  const cwd = resolve(options.cwd ?? process.cwd());
  const envFile = readEnvFile(cwd);
  const { env } = exportedEnv(options.env ?? process.env, envFile.values);
  const keychainSwitch = env.GODADDY_KEYCHAIN ?? envFile.values.GODADDY_KEYCHAIN;
  const disabled = secretStore === null || ["0", "false", "no", "off"].includes((keychainSwitch ?? "").trim().toLowerCase()) || (secretStore === undefined && !hasBunSecrets());
  if (disabled) return resolveConfig(overrides, { ...resolveOptions, keychain: { status: "disabled" } });
  const explicit: Env = { GODADDY_API_KEY: overrides.apiKey, GODADDY_API_SECRET: overrides.apiSecret };
  const missing = CREDENTIAL_KEYS.filter(name => !explicit[name] && !env[name] && !envFile.values[name]);
  const result = await readKeychainValues(secretStore ?? bunSecretStore(), missing);
  return resolveConfig(overrides, { ...resolveOptions, keychainValues: result.values, keychain: result.error ? { status: result.status, error: result.error } : { status: result.status } });
}
