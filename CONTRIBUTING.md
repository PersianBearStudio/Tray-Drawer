# Contributing to Tray Drawer

**English** · [فارسی](CONTRIBUTING.fa.md)

Thanks for taking the time to improve Tray Drawer. This guide keeps changes
reviewable and the English and Persian documentation in sync.

## Before you start

- Search existing issues and pull requests before opening a new one.
- For a large behavioural change, open an issue first so the scope can be agreed
  before you spend time on it.
- Keep pull requests focused. Do not mix refactoring, formatting and behaviour
  changes in one patch unless they are inseparable.
- Do not include generated files, caches, screenshots without a real capture, or
  unrelated personal files.

## Development setup

You need:

- GNOME Shell **50.x** to exercise the real extension and the API-surface gate.
- `gjs`, `python3`, `node`, `eslint`, `glib-compile-schemas`, `zip` and `unzip`.
- A supported AppIndicator / StatusNotifierItem host for live testing
  (`ubuntu-appindicators@ubuntu.com` or
  `appindicatorsupport@rgcjonas.gmail.com`).

From the repository root:

```sh
./tests/run.sh          # model, drawer, extension and fuzz suites
./tools/check.sh        # every local check, including tests
./tools/check-api.sh    # GNOME Shell 50 API surface; exits 2 when unavailable
./tools/package.sh      # runtime-only ZIP and SHA256SUMS in dist/
```

`tools/check.sh` is the command CI runs. Run it before opening a pull request.
If GNOME Shell 50 is not installed, the API gate is skipped; that is expected on
other machines.

## Code guidelines

- Follow the existing style: four-space indentation, single quotes, semicolons,
  and the file-level comments that explain non-obvious Shell behaviour.
- Keep the extension inside the host contract documented in
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): `appindicator-*` status-area roles
  and `button.container`. Do not reach into host-private fields or import host
  modules.
- Identify icons by the host's role string or `uniqueId`, never by `instanceof`
  across extension module instances.
- Do not special-case application names or ids. Behaviour should be driven by the
  host's public contract and actor properties.
- Treat the actor tree as shared. Any code that moves or restores a container must
  be idempotent and safe when the host re-registers an icon.
- Preserve teardown order in `disable()`:
  `store.restoreAll()` → `drawer.destroy()` → `store.destroy()`.
  Destroying the drawer while host widgets are still inside it destroys those
  widgets.
- When you connect to a host object, disconnect it in `destroy()` and cover the
  path with a lifecycle test.
- Keep the scope strict: GNOME's indicators and other extensions' panel buttons
  must never enter the model.
- Add or update tests for every behaviour change. A bug fix should fail before
  the fix and pass after it.
- Do not add a dependency, build step or generated asset unless it is necessary
  and documented.

## Documentation

- English and Persian documents are equivalent. When you change user-facing
  behaviour, update both versions in the same pull request:
  - `README.md` and `README.fa.md`
  - `INSTALL.md` and `INSTALL.fa.md`
  - `CONTRIBUTING.md` and `CONTRIBUTING.fa.md`
  - `docs/ARCHITECTURE.md` and `docs/ARCHITECTURE.fa.md`
- Keep command blocks, file paths, version numbers and code identifiers identical
  in both languages.
- Keep the language-switch links near the top of both README files.
- Use the same vocabulary in both languages:

  | English | فارسی |
  | --- | --- |
  | drawer | کشو |
  | panel | پنل |
  | tray icon | آیکون سینی |
  | host | میزبان |
  | status indicator | نشانگر وضعیت |
  | move list | فهرست جابه‌جایی |
  | legacy XEmbed icon | آیکون قدیمی XEmbed |

- Add a `CHANGELOG.md` entry for every user-visible change. The changelog is kept
  in English.
- Do not invent screenshots, test results, compatibility claims or release
  artifacts. Document only what was verified.

## Commit and pull request process

1. Create a topic branch.
2. Make the smallest coherent change.
3. Run `./tools/check.sh`.
4. Update tests and both language versions of the affected documentation.
5. Open a pull request using the template. Include:
   - what changed and why;
   - the commands you ran and their results;
   - the GNOME Shell version, session type and tray host used for manual testing;
   - screenshots only if they are real captures of the change.
6. Keep the pull request description current if review leads to more commits.

## Reporting bugs

Use the bug report form in `.github/ISSUE_TEMPLATE/`. Include:

- GNOME Shell version (`gnome-shell --version`);
- session type (Wayland or X11);
- tray host UUID and version;
- Tray Drawer version from `metadata.json` or `gnome-extensions info`;
- steps to reproduce, expected behaviour and actual behaviour;
- relevant journal lines:
  ```sh
  journalctl --user -b -o cat /usr/bin/gnome-shell | grep -i 'tray drawer'
  ```
- whether logging out and back in changed the result (GNOME 50 caches extension
  modules).

Remove personal paths, application ids you do not want to publish, and any other
private data before posting logs.

## Translations

Persian documentation should read naturally, not as a word-for-word conversion.
Technical identifiers stay in Latin script. If a term is ambiguous, keep the
English term in parentheses on first use. Update the glossary table above when a
new recurring term appears, and keep both language versions structurally
parallel so a future contributor can diff them.
