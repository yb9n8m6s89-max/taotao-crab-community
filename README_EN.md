<p align="center"><img src="docs/screenshots/logo.png" width="100" alt="Taotao Crab"></p>

# Taotao Crab

[中文](README.md) · [Privacy](PRIVACY.md) · [Contributing](CONTRIBUTING.md) · [Changes](CHANGELOG.md)

An independent Electron workspace for macOS. Ask several assistants the same question, read answers as they arrive and have a chair summarize the discussion. This community build is in beta.

## Try a book swap with a ¥200 budget

Four participants plan the event, estimate costs, check the venue and chair the discussion. Independent replies can run concurrently. Provider quotas, worker limits and tasks that change the same workspace can cause queuing.

<p align="center"><img src="docs/screenshots/group-demo.gif" width="330" alt="Four simulated participants respond before the chair summarizes"></p>

[Workspace](docs/screenshots/parallel.png) · [Summary](docs/screenshots/complete.png)

The screenshots show the desktop UI with scripted local replies. Playback timing is adjusted. No live model benchmark is implied.

## Run from source

Use an Apple Silicon Mac with Node.js 24 or 26, npm and Xcode Command Line Tools. Run these commands at the repository root. Dependency and Electron downloads need network access.

```sh
npm ci --ignore-scripts
npm --prefix remote/server ci --omit=dev --ignore-scripts
npm run demo
```

The demo cleans up its temporary chat and saves frames in `dist/demo/`. For an interactive session run `npm start`, select a disposable workspace and configure an authorized CLI or provider in the collaboration panel. Create a group, pick participants and a chair, then start with a read-only discussion. Multiple assistants may incur separate charges.

The desktop routes requests through the Electron main process to local tools and model services. Optional features include [prompt templates](docs/专家和技能库.md), [MCP tools](docs/国产模型MCP清单.md), speech and a [phone client](remote/web/README.md) using a [self-hosted relay](remote/server/README.md). Extra speech models and wake-word runtimes are separate.

## Test and build

```sh
npm test
npm run test:sandbox
npm run dist
node scripts/check-community.cjs --bundle
(cd dist && shasum -a 256 -c SHA256SUMS.txt)
```

The first command checks project metadata, UI text, assets, selected core tests and loopback relay behavior. Use a graphical Mac session for the desktop suite and local build. The DMG in `dist/` is ad-hoc signed for local evaluation and has no Apple notarization.

The default profile is `~/Library/Application Support/TaotaoCrab-Community/`. Third-party tools may share system user settings. Read [privacy and permissions](PRIVACY.md) before using real data. See the [FAQ](FAQ.md) or [security reporting guide](SECURITY.md) for help.

## License

[AGPL-3.0-only](LICENSE). See [NOTICE](NOTICE) for third-party components. Product names identify integrations. This independent project claims no vendor endorsement. Clearly identify modified versions.
