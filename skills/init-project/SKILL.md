---
name: init-project
description: "Set up a new software development project once, minimally: standard folders, Go backend, React or Svelte frontend for webapps, and a placeholder for native apps (stack undecided). Use when the user asks to create, start, scaffold, or initialize a new project. Never re-run on an existing project."
---

# Skill: Init Project (once per project)

Create the skeleton of a **new** project. Nothing more. No features, no
dependencies installed, no database, no Docker, no CI — those are later
decisions, made in a plan, not here.

## Hard rules

- **Target = current directory.** The user creates the project folder
  first and runs pi inside it, so the project root is `pwd`. Do not
  create, switch to, or scaffold into a different directory. (Only if
  the user explicitly names another *existing* folder in the same
  message, use that one.)
- **Once per project.** If the target already contains a project marker
  (`go.mod`, `package.json`, `.pi/PLAN.md`, or a non-empty `backend/` or
  `frontend/`), STOP. Tell the user it already looks initialized and do
  nothing. Never overwrite or "repair" an existing layout. An empty
  folder, or one containing only `.git/` / `.pi/`, is fine.
- **Never run `git init`** (or any other git command). Git is the user's
  explicit decision, requested in their own message.
- **Never install dependencies** (`npm install`, `go get`, `pnpm install`,
  …) and never run formatters or builds that write files. Write the stubs,
  then stop. The user installs/runs next. Exception: *declaring* dev-only
  tooling (root `concurrently`, `air` via `backend/.air.toml`) is in
  scope for webapps — the skill writes the config, the user installs once.
- **Never in `$HOME`, `/`, or a system directory.** If `pwd` is one of
  those, stop and ask the user to `cd` into a real project folder first.
- **Ask first, in one batch** (below). Do not scaffold on guesses for the
  project type or frontend flavor — everything else has a default.

## Phase 1 — Check, then ask (one batch, then stop until answered)

0. **Root check first:** run `pwd` and `ls -a`. Confirm the root is not
   `$HOME` / a system directory and that no marker from "Hard rules"
   exists. If a marker exists, stop here — do not ask anything.

1. **Project name.** Default: the basename of `pwd` (e.g. `shop` from
   `~/projects/shop`). The directory itself is already chosen — do not
   ask for one. Confirm or override the name only.
2. **Type:** `webapp` (default) | `api-only` | `cli` | `native`.
3. **Frontend flavor** — only if `webapp`: `react` (default) | `svelte`.
   React = Vite + TypeScript. Svelte = SvelteKit. Do not offer more.
4. **Go module path** — only if a backend is included. Default: the
   project name alone (e.g. `shop`). Ask only if the user wants a
   `github.com/<user>/<name>` style path.
5. **Database** — only if a backend is included. Default: `none`.
   Options: `none` | `postgres` | `sqlite` | `TBD`. Only a real choice
   creates a `docker-compose.yml` (one DB service, nothing else) and a
   DB runner in the root `dev` script. `none`/`TBD` = no DB files at
   all; adding one later means adding the compose service + runner.

If the user says "use defaults", use: basename of `pwd` as name, webapp + React + name as module path.

## Phase 2 — Layout

`<root>` below means the current directory (`pwd`) — write all paths
relative to it, never absolute.

Common to every type:

```
<root>/  (= pwd)
  README.md          # name, one line on what it is, how to run (placeholders marked TODO)
  dev.md             # just a table of dev commands (see Phase 3) — no prose
  .gitignore         # Go + Node + OS/editor junk (see below)
  Makefile           # only the targets that exist (see below)
  docs/              # .gitkeep — notes go here later
    decisions/       # .gitkeep — ADRs, one file per decision (0001-....md),
                     #   first entry: stack/type choice; native stack TBD if native
    mockups/         # .gitkeep — UI sketches/screenshots before building;
                     #   webapp only, skip for api-only / cli
  scripts/           # .gitkeep — helper scripts go here later
  .pi/               # .gitkeep only — plan skill owns PLAN.md / LOG.md / PROJECT_MAP.md
```

Backend (all types except pure `native` without a backend):

```
backend/
  go.mod             # module <module-path>, go directive = installed toolchain version
  cmd/server/main.go # minimal: net/http, GET /health -> {"status":"ok"}, TODO marker
  internal/          # .gitkeep — packages go here, not loose files in cmd/
```

Frontend — only for `webapp`:

```
frontend/
  package.json       # react: react, react-dom, vite, typescript (+ @vitejs/plugin-react)
                     # svelte: @sveltejs/kit, svelte, typescript (+ vite via kit)
                     #   "dev": "vite" (react) / "vite dev" (svelte) — file
                     #   watching + HMR built in, no manual restart
  index.html         # react only (sveltekit: src/routes/+page.svelte instead)
  src/main.tsx       # react: mounts <App/>
  src/App.tsx        # react: "Hello, <name>" placeholder
  src/routes/+page.svelte  # svelte: same placeholder
  tsconfig.json      # minimal, strict
```

Native — only for `native`. **The stack is undecided (Flutter vs
React Native/Expo vs Tauri vs native Swift/Kotlin). Do not pick one.**

```
app/
  README.md          # "Native stack TBD — decide before scaffolding.
                     #  Candidates: Flutter, React Native/Expo, Tauri, native."
```

Still scaffold `backend/` for native **only if** the user said it needs
one; otherwise skip it and note that in the root README.

Webapp dev orchestration — only for `webapp`. One command, live edit:

```
package.json         # root, dev orchestrator only (no app deps):
                     #   "dev": concurrently -> frontend dev + backend (air)
                     #   + "docker compose up db" only if a DB was chosen
                     #   devDependencies: concurrently (only)
docker-compose.yml   # only if a DB was chosen: that one DB service, nothing else
backend/.air.toml    # only for webapp: Go hot reload on .go file changes
```

Frontend changes go through Vite/SvelteKit HMR, backend changes are
rebuilt and restarted automatically by `air` — the user never restarts
anything by hand while `npm run dev` runs.

## Phase 3 — Files

**Create every directory from Phase 2, even the empty ones.** A folder
whose only content is a `.gitkeep` still counts as created — never skip
a directory because it has no real files yet. Run one `mkdir -p` with
all of them and add a `.gitkeep` to each empty one:

```bash
mkdir -p docs/decisions docs/mockups scripts .pi backend/internal
touch docs/.gitkeep docs/decisions/.gitkeep docs/mockups/.gitkeep \
      scripts/.gitkeep .pi/.gitkeep backend/internal/.gitkeep
```

(`docs/mockups` only for webapp; `backend/` paths only if a backend is
scaffolded. `docs/decisions` is unconditional — always create it.)

Write exactly the files from Phase 2. Keep every stub under ~20 lines.
Mark anything unknown with `TODO:` instead of inventing it (description,
run commands, env vars).

`dev.md` — root, every type. Nothing but a table, no prose. Include
only the rows that apply to the chosen type (drop npm/air rows for
api-only, cli, and native; drop the `air` row if no webapp):

```markdown
| Command | What it does |
|---|---|
| `npm install && cd frontend && npm install && cd ..` | One-time install (webapp only) |
| `go install github.com/air-verse/air@latest` | One-time: install `air` if missing (webapp only) |
| `npm run dev` | Start everything, live reload — frontend (HMR) + backend (`air`) + db (if any) |
| `cd backend && go run ./cmd/server` | Backend only, no reload |
| `make test` | Run all tests |
```

`.gitignore` (union, no extras):

```
# Go
/backend/bin/
/backend/*.test
*.exe
# Node
node_modules/
dist/
# OS / editor
.DS_Store
*.swp
.idea/
.vscode/
# Secrets / local
.env
.env.local
```

`Makefile` — only existing targets, quiet output:

```make
.PHONY: dev run-backend run-frontend test
dev:           ## npm run dev   (webapp only: frontend + backend + db, live reload)
run-backend:   ## cd backend && go run ./cmd/server
run-frontend:  ## cd frontend && npm run dev
test:          ## cd backend && go test ./... ; cd frontend && npm test
```

Drop `dev`/`run-frontend`/`frontend` test parts for api-only/cli/native.

Root `package.json` (`webapp` only) — the live-edit command:

```json
{
  "private": true,
  "scripts": {
    "dev": "concurrently -k -n web,api,db \"npm --prefix frontend run dev\" \"cd backend && air\" \"docker compose up db\""
  },
  "devDependencies": { "concurrently": "^9.0.0" }
}
```

Include the `docker compose up db` runner **only** if `docker-compose.yml`
has a DB service; otherwise use the two runners (`web,api`) and no `db`
label. `backend/.air.toml` (webapp only): minimal, `build.cmd =
"go build -o tmp/server ./cmd/server"`, `build.bin = "tmp/server"`,
watch `*.go` only.

## Phase 4 — Verify, then hand over

1. `ls -R . | head -60` and `find . -type d | sort` — tree matches
   Phase 2 for the chosen type. Explicitly confirm `docs/decisions/`
   exists (always) and `docs/mockups/` exists for webapps; if either is
   missing, create it now before continuing.
2. `go vet ./...` inside `backend/` **only if** `go` is installed; do not
   fix anything found here beyond the stub itself. Skip frontend checks —
   dependencies are not installed.
3. Report: the tree, what was deliberately **not** done (git, installs,
   CI), and the next commands for the user:

   ```bash
   # webapp: one-time installs, then a single live-edit command
   go install github.com/air-verse/air@latest   # only if air is missing
   npm install && cd frontend && npm install && cd ..
   npm run dev   # frontend (HMR) + backend (air) + db (if any), no restarts
   ```

   ```bash
   # api-only / cli / native
   cd backend && go run ./cmd/server
   ```

Do not start a plan, do not write `.pi/PLAN.md`, do not create features.
If the user wants the first feature next, hand off to the `plan` skill.

## Deliberately out of scope (ask, don't add silently)

These are the usual once-per-project additions — offer them, don't
create them by default:

- `.pi/PROJECT_MAP.md` + first `PLAN.md` (plan skill does this on demand)
- `.env.example`
- `LICENSE`, CI workflow, extra compose services beyond the single DB, DB migrations, auth