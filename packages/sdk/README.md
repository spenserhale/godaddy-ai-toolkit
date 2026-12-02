# @godaddy-toolkit/sdk

Typed GoDaddy API client shared by CLI and MCP.

```ts
import { GoDaddyClient, loadConfig } from "@godaddy-toolkit/sdk";
const client = new GoDaddyClient(await loadConfig());
const domains = await client.listDomains();
```

`loadConfig()` resolves process env, `./.env` in `cwd` (parent folders are not read), OS keychain, user config, and defaults, in order. An endpoint setting (`GODADDY_BASE_URL`, `GODADDY_ENV`, `GODADDY_CONFIG_FILE`) from `.env` is accepted only when every resolved credential comes from that file; otherwise `GoDaddyConfigError` is thrown before any request. Explicit SDK overrides win. Only missing credentials are requested from Bun.secrets; unavailable stores are reported in `config.keychain`. Node callers skip automatic lookup.

`resolveConfig(overrides)` remains synchronous and never reads keychain. `SecretStore`, `bunSecretStore()`, and `readKeychainValues()` support injection and testing. `loadConfig({ secretStore: null })` disables lookup, as does `GODADDY_KEYCHAIN=0`.

Set credentials through CLI `auth set godaddy`; see [configuration](../../docs/guides/configuration.md) and [security](../../docs/guides/security.md).
