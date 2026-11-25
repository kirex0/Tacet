# Contributing to Tacet

Thanks for wanting to help. Tacet is early and changes quickly, so the most useful contributions right now are bug reports with clear steps, fixes with a test, and reports of how it behaves with agents and platforms it has not been run on.

## Before you start

- **Small fixes:** open a pull request directly.
- **New features or changes to the event or API contract:** open an issue first and describe what you want to do. This saves you building something that does not fit.
- **Security problems:** do not open a public issue. See [SECURITY.md](SECURITY.md).

## Setting up

You need Node.js 22.13 or later and git.

```bash
git clone https://github.com/kirex0/Tacet.git
cd Tacet
npm install
npm run build:gui
npm link          # optional: puts a `tacet` command on your PATH that runs this clone
```

A linked clone runs the TypeScript source through `tsx`, so changes take effect without a build.

## Checks

Run all three before you open a pull request. CI runs the same ones.

```bash
npm run typecheck    # gateway and GUI
npm test             # all tests; no real agent or login needed
npm run build        # the GUI and the compiled package
```

The tests use a scripted mock agent in `test/fixtures`, so they need no credentials. To try the whole thing by hand without a real agent:

```bash
tacet --conductor mock --worker mock
```

## What a good pull request looks like

- **One change.** A fix and an unrelated clean-up are two pull requests.
- **A test that fails without the change.** Tests live in `test/` and run with `node:test`. A new test file must be added to the `test` script in `package.json`.
- **Existing tests left as they are,** unless the behaviour they describe is what you are changing. Say so in the description if it is.
- **Line endings.** Tests that read files from the repo must accept both `\n` and `\r\n`; the project is developed on Windows.
- **No new runtime dependency** without a reason in the description. The installed package is kept small.

## Code conventions

- TypeScript, strict. No `any` in new code where a type can be written.
- Comments say why, not what.
- Text shown to people is plain and specific. An error names the thing that was wrong.
- Anything that comes from an agent, a file or a ticket is untrusted. In the GUI it is rendered as text or through the sanitised Markdown renderer, never as raw HTML.
- GUI colours come from the theme variables in `gui/src/styles.css`.

The layout of `src/` is described under [Development](docs/architecture.md#development) in the documentation.

## Commit messages

One line in the imperative that says what the change does, for example `Close an agent that fails right after it starts`. Add a body when the reason is not obvious from the diff.

## Licence

By contributing you agree that your contribution is licensed under the [MIT licence](LICENSE).
