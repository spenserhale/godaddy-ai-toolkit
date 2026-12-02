# Changelog

## [0.3.0] - 2026-12-02

### Security

- A `.env` file can no longer send keychain or exported credentials to another server. `GODADDY_BASE_URL`, `GODADDY_ENV` and `GODADDY_CONFIG_FILE` read from `.env` now apply only when every credential in use comes from the same file. Otherwise the command stops with a config error (exit 3) before any request, naming the setting, file, and credential source (never the value).
- Standalone binaries are compiled with `--no-compile-autoload-bunfig` and `--no-compile-autoload-dotenv`, so Bun no longer loads `bunfig.toml` or `.env` from the working folder. They also run with `--no-env-file` in their exec arguments, so the resolver trusts their exported settings. Bun runtime variables such as `HTTPS_PROXY` must be exported for the binaries.
- The binaries workflow pins Bun 1.4.5 and checks the Linux x64 binary against a hostile `.env` and `bunfig.toml` before attaching it.

### Changed

- **Breaking:** a `.env` in a parent folder is no longer read; only `./.env` in the working folder is. Run from the folder that holds it, export the variables, or move the credentials to the keychain with `godaddy auth set godaddy`.
- Under Bun without `--no-env-file`, which copies dotenv files into the environment, a process value equal to the `./.env` value counts as coming from the file. An endpoint setting mentioned in any dotenv file Bun loads (`.env`, `.env.local`, `.env.<NODE_ENV>`) counts as coming from that file for the life of the process, so exported credentials and keychain credentials are refused for it. With `--no-env-file`, under Node and in the binaries, exported values keep their `env` label.
- Missing-credential errors now recommend the keychain first, then `./.env`, then exported variables. Precedence between sources is unchanged.

## [0.2.1] - 2026-11-10

### Changed

- Published the OS keychain credential integration from main after merging PR #1.
- Bumped SDK, CLI, MCP, command catalog, and lockfile workspace versions to 0.2.1.

### Notes

- Same credential behavior as 0.2.0; this release follows integration into main.

## [0.2.0] - 2026-11-09

### Added

- OS keychain credential storage through Bun.secrets, shared by SDK, CLI, and MCP server.
- `auth set`, `auth list`, `auth delete`, and `auth migrate` with hidden input, explicit stdin, dry runs, and redacted output.
- Async `loadConfig()`, nearest `.env` and user-config discovery, source metadata, and `GODADDY_KEYCHAIN=0` for headless environments.
- Redacted `config show` and read-only MCP `get_config_status` diagnostics.
- Configuration and security guides, including MCP setup without an `env` block.

### Changed

- CLI and MCP resolve credentials per call. Precedence: explicit SDK overrides, process env, nearest `.env`, keychain, user config, defaults.
- Source launchers disable Bun's automatic dotenv loading so migration and source tracking distinguish file credentials from inherited env.
- All package, CLI, and MCP versions are 0.2.0. Synchronous `resolveConfig()` remains supported.

### Notes

- Keychain requires Bun 1.3+; Linux needs a running Secret Service daemon. Node SDK callers skip automatic lookup.
- Migration leaves plaintext files untouched; remove copied entries manually. `.env` keeps overriding keychain until removed.
- Run CLI from source with Bun; compiled/bundled route resolution remains unsupported.

## [0.1.1] - 2026-10-21

- Added standalone CLI upgrade support.
