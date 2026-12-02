import { buildCommand } from "@stricli/core";

const CATALOG = {
  name: "godaddy",
  version: "0.2.1",
  description: "Agent-native CLI for the GoDaddy API",
  env: ["GODADDY_API_KEY", "GODADDY_API_SECRET", "GODADDY_ENV(prod|ote)", "GODADDY_BASE_URL?", "GODADDY_SHOPPER_ID?", "GODADDY_CUSTOMER_ID?", "GODADDY_KEYCHAIN?", "GODADDY_CONFIG_FILE?"],
  exitCodes: { network: 1, validation: 2, config: 3, notFound: 4, auth: 5, rateLimit: 6, dryRun: 0 },
  groups: {
    auth: ["set", "list", "delete", "migrate"],
    config: ["show"],
    domains: ["list","get","available","suggest","tlds","agreements","purchase","renew","update-contacts","cancel"],
    transfers: ["in","status","validate","accept-in","cancel-in","retry-in","out","accept-out","reject-out"],
    dns: ["get","add","replace","replace-type","delete"],
    certificates: ["create","get","list","actions","download","cancel"],
    orders: ["list","get"],
  },
  topLevel: ["agent-context", "upgrade"],
  notes: ["Credentials: prefer the OS keychain via godaddy auth set godaddy; ./.env in the working folder and exported env also work. Resolution: process env > ./.env (parent folders are not read) > OS keychain > user config. GODADDY_BASE_URL/GODADDY_ENV/GODADDY_CONFIG_FILE from .env apply only to credentials in the same file, else exit 3. Set GODADDY_KEYCHAIN=0 to disable lookup.", "`godaddy upgrade` self-updates the standalone binary install (see scripts/install.sh); it errors when running from source via `bun run`."],
} as const;

export const agentContextCommand = buildCommand({
  docs: { brief: "Print machine-readable command catalog (JSON)" },
  parameters: { flags: {} },
  async func(this: void) { console.log(JSON.stringify(CATALOG, null, 2)); },
});
