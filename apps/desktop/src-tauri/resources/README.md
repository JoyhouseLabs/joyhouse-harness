# Resources

This directory is bundled into the installer as `resources/**`.

At runtime, the application downloads everything it needs into the OS user-data
directory (the Tauri app-data dir for identifier
`io.github.hairyf.deepseek-harness-desktop`, e.g. `%APPDATA%/io.github.hairyf.deepseek-harness-desktop/` on Windows):

- `runtime/` — the bundled Node.js runtime (downloaded on first run)
- `dependencies/dsh/` — the packaged DeepSeek Harness distribution (downloaded from the
  `dsh-tauri-desk/deepseek-harness-pkg` release feed)
- `data/dsh/` — **legacy** `$DSH_HOME` location (pre-migration builds only; see below)
- `logs/` — application and `dsh` service logs
- `.store.dat` — desktop settings (port, auto-start, language, etc.)

No manual Node.js or pnpm installation is required.

## JoyHouse product resources

`joyhouse/product-manifest.json` and its referenced workbench tarball are generated
from the repository pins by `pnpm desktop:prepare`. The desktop installer ships
these files together: the manifest fixes the compatible DSH runtime and the
tarball digest, while the tarball supplies JoyHouse's Host, Client, and bundle
faces without resolving an unverified npm `latest` at runtime.

Manifest schema 2 additionally carries the JoyHouse model-gateway contract.
Release builds set both endpoints while staging the resources:

```bash
JOYHOUSE_CONTROL_PLANE_URL=https://account.example.com \
JOYHOUSE_GATEWAY_BASE_URL=https://gateway.example.com/v1 \
  pnpm desktop:prepare
```

The same environment variables override the manifest during development. Only
HTTPS endpoints are accepted outside loopback. If either value is missing, the
managed onboarding fails closed with a configuration-required state.

Checkout creation, entitlement polling, and credential provisioning run in the
Rust host. The pending checkout poll bearer is process-memory-only; the final
gateway token is written directly to the DSH credential service and is never
serialized into `.store.dat` or returned to the iframe. See
[`docs/gateway.md`](../../../../docs/gateway.md) for the wire contract.

## `$DSH_HOME` — shared with the official Node.js install

The user data directory (`$DSH_HOME`) used by the running `dsh` process follows
the **official dsh convention** (`${DSH_HOME:-$HOME/.dsh}`): the `DSH_HOME`
environment variable when set, otherwise `~/.dsh`
(`C:\Users\<you>\.dsh` on Windows). This way the desktop app and a
`npm i -g @deepseek-ai/dsh` install share the same profiles, sessions, settings
and credentials — no data switching needed.

On the first launch of a build that introduced this change, the app
**migrates** any existing legacy data from `%APPDATA%/.../data/dsh` into the
new `$DSH_HOME` (recursive merge, newer mtime wins; `node_modules` trees are
skipped — they are regenerated on boot). The legacy directory is removed after
a successful migration, and the one-shot migration is recorded in `.store.dat`
(`dsh_home_migrated`). Migration failures are non-fatal: legacy data stays in
place and the migration retries on the next launch.

## Preset plugins — `preset-plugins.json`

The compatibility-profile first-run wizard and the Settings preset list are
driven by `preset-plugins.json` (loaded at runtime by
`src-tauri/src/service/plugin/mod.rs` — **no Rust code change needed to add a
preset**). The managed `joyhouse` profile never opens this wizard
automatically: third-party downloads must not block product startup, but users
can still open the list explicitly from Settings. Plugins that compete with
JoyHouse's owned UI slots must not be added as presets. To propose a new preset
plugin, open a PR that adds one entry to the JSON array:

> **Note on "new preset" detection**: the file ships with the installer and is
> force-overwritten on every install, so the app records a fingerprint of its
> content into the user-data settings after the wizard ends (install or skip)
> and re-opens the wizard on the next compatible-profile launch when the content
> differs. The managed `joyhouse` profile remains unaffected. No extra action is
> needed when adding an entry.

```json
{
  "id": "npm-package-name",
  "spec": "npm-package-name | github:owner/repo",
  "name": "Display name",
  "description": "English description. · 中文描述",
  "repoUrl": "https://github.com/owner/repo",
  "recommended": true,
  "fix": false,
  "winOnly": false
}
```

| Field         | Required | Meaning                                                                 |
| ------------- | -------- | ----------------------------------------------------------------------- |
| `id`          | yes      | Unique front-end key; must be a legal npm dependency name               |
| `spec`        | yes      | Dependency form passed to `dsh plugin add` (npm name or `github:owner/repo`) |
| `name`        | yes      | Display name                                                            |
| `description` | yes      | Shown in the wizard; bilingual (`en. · 中文`) is encouraged             |
| `repoUrl`     | yes      | Repository page, opened via the "open repo" button                      |
| `recommended` | no       | Green "recommended" chip, checked by default (defaults to `false`)      |
| `fix`         | no       | Yellow "fix" chip, checked by default — reserved for Windows minimal-mode fixes (defaults to `false`) |
| `winOnly`     | no       | Only listed on Windows (defaults to `false`)                            |

`id` must be unique across the file. The plugin itself is **not** vendored into
this repository — it is installed on the user's machine from `spec` at setup
time, so the PR only needs to add the JSON entry.
