# Contributing

This is the public demo of [Termix](https://github.com/Termix-SSH/Termix), live at [demo.termix.site](https://demo.termix.site/). Connect to and manage your servers from web, desktop and phone.

## Prerequisites

- [Node.js](https://nodejs.org/en/download/) (built with v24)
- [NPM](https://docs.npmjs.com/downloading-and-installing-node-js-and-npm)
- [Git](https://git-scm.com/downloads)

## Installation

1. Clone the repository:
   ```sh
   git clone https://github.com/Termix-SSH/Demo
   ```
2. Install the dependencies:
   ```sh
   npm install
   ```

## Running the development server

```sh
npm run dev
```

This starts the Vite dev server. The demo runs entirely in the browser, so there is no
backend to start. Open `http://localhost:5173/` and sign in with any username and password.

## How it works

The demo runs the real Termix interface. Only the server is fake: a small backend inside
the page answers every request, WebSocket and event stream with made-up data.

There is no copy of Termix in this repo. The build reads it from a Termix checkout in `.core`:

- If a `Termix` folder sits next to this one, `.core` links to it. Set `CORE_DIR` to use another folder.
- Otherwise the build fetches the Git ref written in `core-ref` (a tag or a branch) from the Termix repo.
- Its dependencies are installed there on the first run, with install scripts off.

The code in this repo is `src/demo`: the fake backend (`backend/`), its data (`fixtures/`) and a tiny
`Demo` plugin with the login hint and the reset button.

## Moving to a new Termix

Change the ref in `core-ref`, or update your `Termix` checkout, then run `npm run dev` and open the
browser console. A request the fake backend does not answer yet is logged as
`[demo] unhandled ...`. Add a route for it under `src/demo/backend/routes`.

## Other commands

```sh
npm run build        # typecheck, then build to dist/
npm run typecheck    # tsc only
npm run lint         # eslint
npm run lint:fix     # eslint with --fix
npm run format       # prettier --write
npm run format:check # prettier --check
npm run preview      # serve the built dist/
npm run core         # set up .core and print its path
```

Commits are checked by commitlint and must follow
[Conventional Commits](https://www.conventionalcommits.org/), for example
`fix: stop the rail collapsing on mobile`. Staged files are formatted and linted
automatically on commit.

## Making a change

1. Fork the [repo](https://github.com/Termix-SSH/Demo).
2. Create a branch:
   ```sh
   git checkout -b feature/my-new-feature
   ```
3. Make your changes.
4. Commit your changes:
   ```sh
   git commit -m "feat: add my new feature"
   ```
5. Push to your fork:
   ```sh
   git push origin feature/my-new-feature
   ```
6. Open a pull request with a clear description.

## Tests and license

Every pull request and every push to the main or dev branch runs the type check, lint, format check, build and UI lint tests
(`npm run test:ui-lint`, needs `npx playwright install chromium` once). A new check in the UI lint comes with a test.

`npm run build && npm run test:walk` opens every screen of the built demo and fails on a request the fake server does not
answer or a console error. Run it after moving `core-ref` or when core gains a route.

By contributing you agree that your work is licensed under Apache 2.0 and that you have the right to give it, as
[GitHub's terms](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#6-contributions-under-repository-license)
say.

## Support

The demo runs Termix, so bugs and feature requests go in the [Termix repo](https://github.com/Termix-SSH/Termix/issues/new/choose). Add as much detail as you can, in English if possible. You can also ask in the [Discord](https://discord.gg/jVQGdvHDrf) server.
