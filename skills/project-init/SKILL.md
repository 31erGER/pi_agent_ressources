---
name: project-init
description: "Set up a new software development project once, minimally: standard folders, Go backend, React or Svelte frontend for webapps, and a placeholder for native apps (stack undecided). Use when the user asks to create, start, scaffold, or initialize a new project. Never re-run on an existing project."
---

# Skill: Project Init (once per project)

Create the skeleton of a **new** project. Nothing more. No features, no
dependencies installed, no database, no Docker, no CI — those are later
decisions, made in a plan, not here.

## Hard rules

- **Once per project.** If the target already contains a project marker
  (`go.mod`, `package.json`, `.pi/PLAN.md`, or a non-empty `backend/` or
  `frontend/`), STOP. Tell the user it already looks initialized and do
  nothing. Never overwrite or "repair" an existing layout.
- **Never run `git init`** (or any other git command). Git is the user's
  explicit decision, requested in their own message.
- **Never install dependencies** (`npm install`, `go get`, `pnpm install`,
  …) and never run formatters or builds that write files. Write the stubs,
  then stop. The user installs/runs next.
- **Never in `$HOME`, `/`, or a system directory.** If the project path
  would be one of those, stop and ask for a real project directory.
- **Ask first, in one batch** (below). Do not scaffold on guesses for the
  project type or frontend flavor — everything else has a default.

## Phase 1 — Ask (one batch, then stop until answered)

1. **Project name + directory** (e.g. `~/projects/shop`). Default: none.
2. **Type:** `webapp` (default) | `api-only` | `cli` | `native`.
3. **Frontend flavor** — only if `webapp`: `react` (default) | `svelte`.
   React = Vite + TypeScript. Svelte = SvelteKit. Do not offer more.
4. **Go module path** — only if a backend is included. Default: the
   project name alone (e.g. `shop`). Ask only if the user wants a
   `github.com/<user>/<name>` style path.

If the user says "use defaults", use: webapp + React + name as module path.

## Phase 2 — Layout

Common to every type:

```
<root>/
  README.md          # name, one line on what it is, how to run (placeholders marked TODO)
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

## Phase 3 — Files

Write exactly the files from Phase 2. Keep every stub under ~20 lines.
Mark anything unknown with `TODO:` instead of inventing it (description,
run commands, env vars).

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
.PHONY: run-backend run-frontend test
run-backend: ## cd backend && go run ./cmd/server
run-frontend: ## cd frontend && npm run dev   (or: pnpm dev)
test:         ## cd backend && go test ./... ; cd frontend && npm test
```

Drop `run-frontend`/`frontend` test parts for api-only/cli/native.

## Phase 4 — Verify, then hand over

1. `ls -R <root> | head -60` — tree matches Phase 2 for the chosen type.
2. `go vet ./...` inside `backend/` **only if** `go` is installed; do not
   fix anything found here beyond the stub itself. Skip frontend checks —
   dependencies are not installed.
3. Report: the tree, what was deliberately **not** done (git, installs,
   DB, Docker, CI), and the next commands for the user:

   ```bash
   cd <root>/backend && go run ./cmd/server
   cd <root>/frontend && npm install && npm run dev   # webapp only
   ```

Do not start a plan, do not write `.pi/PLAN.md`, do not create features.
If the user wants the first feature next, hand off to the `plan` skill.

## Deliberately out of scope (ask, don't add silently)

These are the usual once-per-project additions — offer them, don't
create them by default:

- `.pi/PROJECT_MAP.md` + first `PLAN.md` (plan skill does this on demand)
- `.env.example`
- `LICENSE`, CI workflow, `docker-compose.yml`, DB migrations, auth