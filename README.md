# Proofdesk

**Write PreTeXt textbooks in your browser, with a live preview, co-authors, and real builds, on your own GitHub repository.**

[**Try the demo**](https://proofdesk.duckdns.org/demo) (no sign-in, nothing to install) · [Self-host it](#self-hosting) · [Contribute](#contributing)

<p align="center">
  <img src="docs/images/demo.gif" alt="Typing in the editor while the preview updates: the article title changes, an equation renders as it is typed, and a proof expands" width="900">
</p>

The demo above is the real thing: the source on the left is a small PreTeXt article, and the preview on the right re-renders as you type, math included.

## What it does

- **Live preview as you type.** PreTeXt compiles to HTML in your browser, so there is no build to wait for while you write. It covers the common PreTeXt elements; a full server build covers the rest (see [Limitations](#limitations)).
- **Edit together.** Co-authors share one document in real time (Y.js), with cursors and presence.
- **Your repository stays yours.** Workspaces are backed by a GitHub repository; you commit and push from the editor.
- **Real builds.** "Build Preview" runs the actual PreTeXt build on the server, in a resource-limited Docker container, and streams the log back.
- **Review built in.** Comment on a line, mark each file as needs review, changes requested or approved, and see open threads at a glance.
- **Share and export.** Read-only preview links that need no login, a ZIP of the built site, and PDF export.
- **Plain-English build errors (optional).** When a build fails, an author can ask for an explanation of what went wrong and how to fix it. This is off unless the server has an Anthropic API key, and it sends the build log and a few lines of source to Anthropic when used (what is sent and how it is limited is described in the [API notes](docs/api-spec.md)).

<p align="center">
  <img src="docs/images/editor-proof.png" alt="The editor with a theorem's proof and an exercise's solution expanded in the live preview" width="900">
</p>

<p align="center">
  <img src="docs/images/review.png" alt="The Review tab with an inline comment on line 20, shown in the editor gutter and in the review dashboard" width="900">
</p>

## Try it

| | Needs | What you get |
|---|---|---|
| [**Demo**](https://proofdesk.duckdns.org/demo) | Nothing | The editor and live preview on a sample article. Your edits stay in your browser. |
| **Sign in with GitHub** | A GitHub account | Your own repository: full builds, committing and pushing, co-authors, share links, PDF export. |
| [**Self-host**](#self-hosting) | Docker | Your own copy, for a department or a course. |

The demo runs entirely in your browser, so it leaves out everything that needs a server: full builds, Git, real-time co-editing, share links and PDF export.

## Status

Proofdesk is young. It was started for the Vanderbilt Mathematics Department and is developed in the open with a small group of contributors. Expect rough edges, and tell us about them: [open an issue](https://github.com/harsharajkumar-273/Proofdesk/issues). The performance numbers below come from small controlled runs, not from production use.

---

## How it works

```mermaid
flowchart LR
    subgraph Browser
        Ed[Monaco editor] <-->|Y.js updates| WS
        Ed -->|XML| Py[Pyodide<br/>XML → HTML preview]
    end
    WS[Collab WebSocket<br/>session-authenticated] <--> API[Express API]
    Ed -->|Build Preview| API
    API --> Q[[BullMQ queue<br/>in-process fallback]]
    Q --> W[Docker build worker<br/>512 MB, 64 PIDs]
    W -->|build log| SSE[SSE stream]
    SSE --> Ed
```

- **Collaboration.** Each document is a Y.js `Y.Text` bound to Monaco. Edits travel as binary Y.js updates over a WebSocket. The server checks the session cookie and that the room belongs to that session's workspace before joining anyone to it.
- **Instant preview.** Pyodide runs a small Python transformer ([`wasmCompiler.ts`](frontend/src/utils/wasmCompiler.ts)) that walks the PreTeXt XML with `ElementTree` and emits HTML. No server round trip. It covers common PreTeXt elements, not the full PreTeXt toolchain.
- **Full builds.** "Build Preview" enqueues a job in BullMQ. If Redis is down, the backend falls back to an in-process queue instead of failing. Workers run the real PreTeXt build in a Docker container capped at `--memory 512m --pids-limit 64` and stream logs back over Server-Sent Events (`GET /build/logs/:sessionId`).
- **Accounts and workspaces.** GitHub sign-in, cookie sessions, git-backed workspaces, team sessions, and share links. Admin routes are gated by an allow-list (`PROOFDESK_ADMIN_LOGINS`).

More detail: [`ARCHITECTURE.md`](ARCHITECTURE.md), [`docs/system-design.md`](docs/system-design.md), [`docs/api-spec.md`](docs/api-spec.md).

---

## Benchmarks

The [Docker pipeline report](benchmarks/docker_pipeline/README.md) separates container builds, the backend API path, and browser previews, with committed raw results. Measurements were recorded against commit `0346b51e` in a 4-vCPU, 16-GB cloud sandbox; they do not establish current production latency. Each condition below has 50 runs.

| Path / condition | Median | p95 |
|---|---|---|
| First container build of a session | 15,364 ms | 15,883 ms |
| Repeated build, running container, unchanged content | 6,992 ms | 7,299 ms |
| Browser preview, warm | 383 ms | 505 ms |
| First browser preview, Pyodide pre-warmed | 611 ms | 1,075 ms |
| First browser preview, not pre-warmed | 2,474 ms | 2,942 ms |

Browser measurements served Pyodide locally and exclude its initial download. The browser renderer supports a subset of PreTeXt and does not produce the full publishable site.

**Correction to the earlier table:** the old 2,914 ms "Docker build" result measured a local-demo editor update dominated by debounce, not a Docker container build. The older five-run browser sample is retained in benchmark history; the table above uses the larger, explicitly scoped run.

The professor's before/after editing-to-publication workflow has not been measured. No author-efficiency percentage is claimed. The existing compile and WebSocket benchmark scripts are documented in [benchmarks/README.md](benchmarks/README.md); run conditions must be recorded when comparing results.

---

## Self-hosting

```bash
git clone https://github.com/harsharajkumar-273/Proofdesk.git
cd Proofdesk

# Optional: Redis for the BullMQ queue (the backend falls back to an in-process queue without it)
docker-compose up -d redis

npm install
cd backend && npm install && npx prisma db push --schema=prisma/schema.sqlite.prisma && cd ..
cd frontend && npm install && cd ..

npm run dev   # frontend on :3000, backend API on :4000
```

This runs the full app locally. `docker-compose.prod.yml` builds and runs the production stack (nginx, backend, Redis) for deployment. Deploy workflows for AWS EC2 and Oracle Cloud are in [`.github/workflows`](.github/workflows), with guides in [`docs/`](docs/).

```bash
npm test            # frontend + backend unit tests
npm run test:e2e    # Playwright end-to-end tests
```

---

## Limitations

- The in-browser preview handles a subset of PreTeXt. Anything it doesn't support needs a server build.
- The demo is browser-only: no full builds, Git, co-editing, share links or PDF export.
- Build containers have memory and process limits but no read-only root filesystem or non-root user yet.
- Reported benchmarks use a controlled cloud sandbox and limited content; they do not establish production performance or measured author productivity.

---

## Contributing

New contributors are welcome. Browse the [open issues](https://github.com/harsharajkumar-273/Proofdesk/issues) (the [`good first issue`](https://github.com/harsharajkumar-273/Proofdesk/labels/good%20first%20issue) and [`help wanted`](https://github.com/harsharajkumar-273/Proofdesk/labels/help%20wanted) labels mark the gentlest starting points), or ask in an issue if you are not sure where to begin. [`CONTRIBUTING.md`](CONTRIBUTING.md) covers setup, tests and the pull request process. A useful first step needs no code: try the demo and report anything that confuses you.

The images and GIF above are generated from the running app by [`scripts/capture-screenshots.mjs`](scripts/capture-screenshots.mjs), so they can be regenerated after the interface changes.

## Built with

[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Y.js](https://img.shields.io/badge/Y.js-CRDT-30BCED?style=flat-square)](https://yjs.dev)
[![BullMQ](https://img.shields.io/badge/BullMQ-Redis-DC382D?style=flat-square&logo=redis&logoColor=white)](https://bullmq.io)
[![Playwright](https://img.shields.io/badge/Playwright-E2E-2EAD33?style=flat-square&logo=playwright&logoColor=white)](https://playwright.dev)

Monaco editor, Pyodide, PreTeXt, Express, Prisma, Docker.

## Credits

Proofdesk was started by [@harsharajkumar-273](https://github.com/harsharajkumar-273) for the Vanderbilt Mathematics Department and has been developed in the open since, including during the ELUSOC 2026 open-source program. Contributors:

- [@SakethSumanBathini](https://github.com/SakethSumanBathini): security and authorization fixes (preview ownership, collab room authorization, comment scoping), Redis subscription retries, build-timeout container cleanup, session-cache indexing, and more
- [@rohitkumarnaidu](https://github.com/rohitkumarnaidu) (Bappadala Rohith Kumar Naidu): features from the issue tracker
- [@sanket1035](https://github.com/sanket1035): fixes and improvements

See the [merged pull requests](https://github.com/harsharajkumar-273/Proofdesk/pulls?q=is%3Apr+is%3Amerged) and [`CONTRIBUTING.md`](CONTRIBUTING.md) to get involved.

## License

Proofdesk's own code is licensed under the [MIT License](LICENSE). Copyright (c) 2026 The Proofdesk Authors.

Third-party material bundled in the repository keeps its own license and is **not** covered by that grant. In particular, `backend/assets/ila-toolchain/` is the Georgia Tech *Interactive Linear Algebra* build toolchain, whose license for parts of it still needs confirming with its authors. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
