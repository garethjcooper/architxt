# architxt

**Turn messy documents into queryable knowledge.**

architxt is a document processing pipeline and web UI that ingests documents — extracts structured content via an LLM-augmented pipeline (Docling, denoising, vision analysis, entity detection) — and produces clean, versioned, entity-tagged knowledge. Results can be reviewed, edited, and pushed to a [Hindsight](https://github.com/vectorize-io/hindsight/tree/main) memory bank for enterprise-scale semantic search, mental models, and cross-document reasoning.

📚 **Documentation:** [https://www.architxtlabs.com/](https://www.architxtlabs.com/)

**PDF is the preferred format.** DOCX, XLSX, and PPTX are also supported but have received minimal testing.

It is built on the idea of the [Temporal Mosaic](docs/concepts/architxt-temporal-mosaic.md): the "best known state" of a system is not a single document, but a composite of the freshest knowledge for each scope — regardless of when the document was written.

<p align="center">
  <img src="docs/designs/architxt-user-sml.gif" width="800" alt="architxt in action" />
</p>
<p align="center">
  <img src="docs/designs/architxt-v030-1.gif" width="800" alt="architxt in action" />
</p>
<p align="center">
  <img src="docs/designs/architxt-v030-2.gif" width="800" alt="architxt in action" />
</p>

---

## Table of Contents

- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Basic Workflows](#basic-workflows)
- [Updating](#updating)
- [Uninstallation](#uninstallation)
- [What Am I Looking At?](#what-am-i-looking-at)
- [Scripts Reference](#scripts-reference)
- [Configuration](#configuration)
- [Mental Model Templates](#mental-model-templates)
- [Prebuilt Research Dimensions](#prebuilt-research-dimensions)
- [Mental Model Return Type and Concatenation](#mental-model-return-type-and-concatenation)
- [The Daemons](#the-daemons)
- [Docling](#docling)
- [Database](#database)
- [API Documentation](#api-documentation)
- [Development Workflow](#development-workflow)
- [Troubleshooting](#troubleshooting)
- [Tech Stack](#tech-stack)
- [License](#license)

---

## Prerequisites

| Requirement | Minimum | Notes |
|---|---|---|
| **Node.js** | 22.0.0 | Required for native ESM, `fetch`, and `better-sqlite3` binary compatibility |
| **npm** | 10.0.0 | Bundled with Node.js 22+ |
| **git** | 2.30+ | For cloning and updates |
| **(Optional) Ollama** | Latest | For local LLM inference. Install from [ollama.com](https://ollama.com) |
| **(Optional) Docling** | Latest | Run `docling serve` for document parsing. See [Docling setup](#docling) |

**At least one LLM provider must be configured.** architxt supports four provider types out of the box:
- **Ollama Local** — self-hosted models via `http://localhost:11434`
- **Ollama Cloud** — managed Ollama endpoint with API key
- **OpenAI Compatible** — any OpenAI-style API (OpenAI, Azure, custom proxies)
- **Anthropic** — Claude models via Anthropic's API

Verify Node.js:
```bash
node --version   # Should print v22.x.x or higher
npm --version    # Should print 10.x.x or higher
```

If Node.js is too old, install via [nvm](https://github.com/nvm-sh/nvm):
```bash
nvm install 22
nvm use 22
```

---

## Installation

### Option 1: Docker Compose (recommended)

The fastest way to get a working architxt stack is Docker Compose. It can start architxt together with Docling (document parsing) and Hindsight (long-term memory) in a single command.

**Requirements:** Docker Engine ≥ 24 and Docker Compose ≥ 2.

```bash
git clone <repo-url> && cd architxt
cp server/.env.example server/.env
# Edit server/.env and add your LLM API keys

# Full stack: architxt + Docling + Hindsight
docker compose --profile hindsight up --build -d
```

After startup:

- architxt UI: http://localhost:3000
- Hindsight API: http://localhost:8888
- Hindsight Control Plane: http://localhost:9999

Other profiles:

| Profile | Command | What it starts |
|---|---|---|
| Core only | `docker compose up --build -d` | architxt + SQLite |
| + Docling | `docker compose --profile docling up --build -d` | architxt + SQLite + Docling |
| + Hindsight | `docker compose --profile hindsight up --build -d` | Full stack |

**Docling startup:** The `docling` service is built from the included `docling.Dockerfile`. On first start it downloads OCR/table models and warms up the pipeline, which can take **1–2 minutes** before the health check passes. Check the Docling logs with `docker compose --profile hindsight logs -f docling` and wait for `Application startup complete` before uploading documents.

**Overriding Docling settings:** `DOCLING_SERVE_MAX_SYNC_WAIT` defaults to 1200 seconds (20 minutes) inside compose. To change it, export the variable before running compose or create a `.env` file in the project root; `server/.env` is not used for compose variable interpolation.

### Option 2: Local development

Use this if you are changing architxt's code.

### 1. Clone the repository

```bash
git clone <repo-url> && cd architxt
```

### 2. Run setup

```bash
npm run setup
```

This one command handles everything:

| Step | What happens |
|---|---|---|
| Node version check | Exits with clear error if < 22 |
| `npm install` in `server/` | Backend dependencies (Express, SQLite, etc.) |
| `npm install` in `ui/` | Frontend dependencies (Next.js, React, Tailwind, etc.) |
| Create directories | `database/`, `documents/`, `logs/`, `tmp/` |
| Copy `.env` template | `server/.env.example` → `server/.env` **(only if missing)** |
| Build UI | Static export to `ui/dist/` |

**Important:** `setup` creates `server/.env` from the template, but the template contains placeholder API keys. You **must** edit `server/.env` before starting the server or it will fail on missing required values.

### 3. Configure environment

Edit `server/.env` and set at minimum:

```bash
# Required — at least one LLM provider must be configured
ARCHITXT_OLLAMA_LOCAL_URL=http://localhost:11434
ARCHITXT_OLLAMA_CLOUD_API_KEY=your-key-here   # or set OpenAI/Anthropic keys

# Verify these paths are sensible for your system
ARCHITXT_DB_PATH=./database/architxt.db
ARCHITXT_STORAGE_PATH=./documents
```

The backend uses **fail-fast config validation** — missing required variables cause immediate exit with a clear error message. There are no silent fallbacks.

### 4. Start the application

```bash
npm start
```

Open your browser to `http://localhost:3000`.

---

## Quick Start

If prerequisites are already met and you don't need the explanations:

### Docker Compose (recommended)

```bash
git clone <repo-url> && cd architxt
cp server/.env.example server/.env
# Edit server/.env — add your API keys
docker compose --profile hindsight up --build -d
# Open http://localhost:3000
```

### Local development

```bash
git clone <repo-url> && cd architxt
npm run setup       # installs deps, creates dirs, builds UI
# Edit server/.env — add your API keys
npm start           # starts backend + UI on http://localhost:3000
```

---

## Docker / Podman (Optional)

If you prefer a containerized deployment, a `Dockerfile` and `docker-compose.yml` are included.

### Quick Start with Docker

Three stack tiers are supported. Pick the one that matches what you want to run.

#### 1. architxt only (same as before)

```bash
docker compose up --build
```

This builds and starts just the architxt container. You must provide your own
Docling (`docling serve`) and Hindsight servers, or work without them.

#### 2. architxt + Docling

```bash
# Edit server/.env if needed, then:
docker compose --profile docling up --build
```

This also starts a Docling conversion container. architxt connects to it
automatically at `http://docling:5001`. No local `pip install docling` needed.

The Docling service is built from the included `docling.Dockerfile`, which pins
known-working versions of Docling and its dependencies. On first start it
downloads OCR/table models and warms up the pipeline; this can take **1–2 minutes**
before the health check passes. Check the logs with:

```bash
docker compose --profile docling logs -f docling
```

and wait for `Application startup complete` before uploading documents.

#### 3. architxt + Docling + Hindsight (full stack)

Set Hindsight credentials and the auto-registration URL in `server/.env`:

```bash
cp server/.env.example server/.env
# Edit server/.env and set:
#   HINDSIGHT_API_LLM_API_KEY=***
#   ARCHITXT_HINDSIGHT_DEFAULT_URL=http://hindsight:8888
#   ARCHITXT_HINDSIGHT_DEFAULT_BANK=architxt
```

`ARCHITXT_HINDSIGHT_DEFAULT_URL` tells architxt to create a default Hindsight
server entry automatically on first boot, so you don't have to add one manually
in the UI. `ARCHITXT_HINDSIGHT_DEFAULT_BANK` also creates a bank with that ID in
Hindsight on startup.

Then start the full stack:

```bash
docker compose --profile hindsight up --build
```

This uses Hindsight's **embedded pg0 database** inside the container, with a
named Docker volume for persistence.

After startup:

- architxt UI: http://localhost:3000
- Hindsight API: http://localhost:8888
- Hindsight Control Plane: http://localhost:9999

If you prefer to add the Hindsight server manually, leave
`ARCHITXT_HINDSIGHT_DEFAULT_URL` unset and use `http://hindsight:8888` in
Settings → Hindsight Servers.

### With Podman

```bash
podman compose --profile hindsight up --build

# If your Podman installation does not include compose:
podman-compose --profile hindsight up --build
```

### What the compose file does

- Builds the architxt image from the `Dockerfile`.
- Optionally adds a Docling service (`--profile docling`) using the official
  `docling-serve` container image.
- Optionally adds a Hindsight service (`--profile hindsight`) using the official
  `ghcr.io/vectorize-io/hindsight` image with the embedded `pg0` database.
- Exposes architxt on port `3000`, and Hindsight (when enabled) on ports
  `8888` (API) and `9999` (Control Plane UI).
- Creates named volumes for persistent data:
  - `architxt-database`
  - `architxt-documents`
  - `architxt-logs`
  - `architxt-tmp`
  - `hindsight-data`
- Runs database, documents, logs, and temp dirs inside `/app/server/...`.
- Sets a 30-second graceful shutdown window so background daemons stop cleanly.

### Updating the Docker deployment

Pull the latest code, then rebuild:

```bash
git pull origin main

# Rebuild the stack you are using, e.g.:
docker compose --profile hindsight up --build -d
```

Your data in the named volumes is preserved across rebuilds.

### Running without compose

```bash
# Build
docker build -t architxt .

# Run (example with host paths)
docker run -d \
  --name architxt \
  -p 3000:3000 \
  --env-file server/.env \
  -v architxt-database:/app/server/database \
  -v architxt-documents:/app/server/documents \
  -v architxt-logs:/app/server/logs \
  -v architxt-tmp:/app/server/tmp \
  architxt
```
- `podman compose` and `docker compose` are supported. `podman-compose` is a separate Python package if your distribution does not bundle the Docker-compatible plugin.

### Plain Podman fallback (no compose)

If you do not want to install a compose plugin, use plain `podman` commands:

```bash
# Build
podman build -t architxt:latest .

# Run with named volumes for persistence
podman run -d \
  --name architxt \
  -p 3000:3000 \
  -v architxt-database:/app/server/database \
  -v architxt-documents:/app/server/documents \
  -v architxt-logs:/app/server/logs \
  -v architxt-tmp:/app/server/tmp \
  --env-file server/.env \
  -e ARCHITXT_HOST=0.0.0.0 \
  architxt:latest

# Stop cleanly
podman stop --time=30 architxt
podman rm architxt
```

---

## Basic Workflows

The quickest way to understand architxt is to walk through a complete document lifecycle.

### 1. Upload a Document

- Open `http://localhost:3000` → **Documents** page
- Click **Upload** → drag/drop or select a document (PDF preferred; DOCX, XLSX, PPTX also accepted)
- The document appears in the list with status `uploaded`

### 2. Extract Content

The **Extract Daemon** (running in the background) automatically picks up `uploaded` documents:

```
Docling → Denoise → Vision → Entity Detection
```

- Watch the **status badge** on the document row — it transitions through `extracting` → `denoising` → `vision` → `entity_detecting` → `completed`
- The extracted structured content is now stored in the document

### 3. Review & Smart Edit

- Click a document → open the **detail view**
- Switch to the **Smart** tab to see the document broken into editable blocks (headings, text, images)
- Edit individual blocks inline, delete irrelevant sections, or restore from the change log
- Click **Save** to commit your edits

### 4. Run Entity Detection

- In the document detail view, click **Entity Detection**
- The system scans the document for known entity patterns (systems, services, capabilities) and highlights matches
- Review the detected entities and confirm or adjust the findings
- Entity tags are embedded in the document content for downstream recall

### 5. Push to Hindsight

- Go to **Hindsight** → **Sync** page
- Select a configured Hindsight server and bank
- Click **Diff** to see what's on architxt vs what's already on Hindsight
- Push documents and entity labels from architxt to Hindsight in one operation
- The poll daemon tracks operation status automatically; badges update from `pending` → `completed`

---

## Updating

When a new version is available (`git pull`, branch switch, or manual download):

### Standard update (preserves data)

```bash
# 1. Pull latest code
git pull origin main

# 2. Re-run setup to catch new dependencies
npm run setup

# 3. (Optional) Rebuild UI if frontend changed
npm run build

# 4. Start as normal
npm start
```

### If `git pull` reports divergent branches

Some installs (for example, a clean-slate release package or an unpacked archive) contain local-only commits such as README or version-bump changes that are not on the Forgejo `origin/main` history. In that case `git pull origin main` fails with a message like:

```
hint: You have divergent branches and need to specify how to reconcile them.
fatal: Need to specify how to reconcile divergent branches.
```

Your existing data (`server/database/`, `server/documents/`, `server/.env`, etc.) lives outside git and is **not** affected by the command below.

If you do not need to keep those local-only commits, discard them and align with the remote history:

```bash
git reset --hard origin/main
npm install
npm run setup
npm run build
npm start
```

Then compare `server/.env` with `server/.env.example` and add any new required variables before starting.

### What `npm run setup` does on an existing install

`setup` is **idempotent** — safe to run multiple times:

| Step | First run | Update run |
|---|---|---|
| Node check | Validates version | Validates version |
| `npm install` | Full install | Updates changed packages only |
| Create dirs | Creates missing dirs | Skips existing dirs |
| Copy `.env` | Creates from `.env.example` | **Skips** — never overwrites your `.env` |
| Build UI | Full build | Full build |

**`.env` is never overwritten.** If the update introduces new required environment variables, the backend will exit on startup with a message like `MISSING_VAR: ARCHITXT_NEW_SETTING`. Add the missing variable to `server/.env` (check `.env.example` for the template) and restart.

### Database migrations

Database schema updates are applied automatically on server startup. No manual migration step is required.

---

## Uninstallation

Three levels of removal are available, depending on how thorough you want to be.

### Level 1: `npm run clean` — Wipe Data, Keep Code

Deletes all runtime-generated files while preserving source code, configuration, and installed dependencies:

```bash
npm run clean
```

**Removes:**
- `database/` — SQLite DB and WAL files
- `documents/` — Uploaded files and conversions
- `logs/` — Application logs
- `tmp/` — Temporary processing files
- `ui/dist/` — Built static UI artifacts

**Keeps:**
- Source code, `.env`, `node_modules` (no reinstall needed)

**After running:**
```bash
npm run setup   # recreate empty DB + seed data
npm run build   # rebuild static UI
npm start       # back in business
```

### Level 2: `npm run purge` — Full Reset (Back to Fresh Clone)

Same as `clean`, plus removes dependencies. Returns the repo to a clean checkout state:

```bash
npm run purge
```

**Removes everything `clean` removes, plus:**
- `ui/.next/` — Next.js build cache
- `node_modules/` — All installed dependencies (root, `server/`, `ui/`)
- `package-lock.json` files

**Prompts before deleting:**
- `server/.env` — your local secrets and settings. Confirm with `y` to delete, or `N` to keep.

**After running:**
```bash
npm run setup   # reinstall everything + empty DB + seed data
```

### Level 3: Manual Uninstall

If you didn't customize any environment variables to external paths, just delete the project folder:

```bash
rm -rf /path/to/architxt
```

**External paths:** If you set `ARCHITXT_DB_PATH`, `ARCHITXT_LOG_DIR`, `ARCHITXT_STORAGE_PATH`, or `ARCHITXT_TEMP_DIR` to locations **outside** the repo, those files and directories remain after `rm -rf` and must be cleaned up manually. Check `server/.env` to see if any paths point outside the project directory.

---

## What Am I Looking At?

architxt is **two Node.js applications** that work together. They live in separate directories because they have different jobs and different lifecycles, but a root-level orchestrator hides that complexity from you.

### Directory Structure

```
architxt/
├── package.json            ← Root orchestrator (this is what you run)
├── README.md               ← You are here
├── scripts/
│   ├── setup.js            ← First-time environment setup
│   ├── build.js            ← Builds the UI for production
│   ├── start.js            ← Starts everything in production mode
│   ├── dev.js              ← Starts everything in development mode
│   ├── clean.js            ← Wipes runtime data, keeps code
│   └── purge.js            ← Full reset including dependencies
│
├── server/                 ← BACKEND (Express + SQLite + Daemons)
│   ├── package.json
│   ├── src/
│   │   ├── index.js        ← Main server (API routes, static UI serving)
│   │   ├── config.js       ← All configuration (env vars, LLM providers, prompts)
│   │   ├── routes/         ← REST API endpoints (/documents, /tags, /hindsight, ...)
│   │   ├── db/             ← SQLite schema, CRUD layer, connection
│   │   ├── services/       ← Pipeline stages, LLM clients, extraction logic
│   │   ├── daemons/        ← Background worker processes
│   │   │   ├── extract-daemon.js      ← Polls DB, runs document pipeline
│   │   │   └── hindsight-poll-daemon.js ← Syncs with Hindsight servers
│   │   └── swagger.js      ← OpenAPI/Swagger spec generator
│   └── .env.example        ← Template for local secrets/settings
│
├── ui/                     ← FRONTEND (Next.js + React + Tailwind)
│   ├── package.json
│   ├── next.config.ts      ← Static export config (output: 'export')
│   ├── app/                ← Next.js App Router pages
│   │   ├── page.tsx        ← Dashboard / landing
│   │   ├── views/          ← Saved graph views (entities panel, canvas, detail panel)
│   │   ├── workspace/      ← Per-entity workspace sessions and curated pages
│   │   ├── contextual-graph/manager/ ← Context Graph page (graph, patches, models, jobs)
│   │   ├── models/         ← Mental model management
│   │   ├── documents/      ← Document list, upload, review
│   │   ├── contexts/       ← Document grouping contexts
│   │   ├── tags/           ← Tag management
│   │   ├── metadata/       ← Metadata key-value management
│   │   ├── entities/       ← Entity (named-thing) management
│   │   ├── servers/        ← Hindsight server configuration
│   │   ├── hindsight/      ← Hindsight sync dashboard
│   │   ├── trace-profiles/ ← Trace processing profiles
│   │   ├── monitoring/     ← Daemon/API observability (+ MCP call trace child)
│   │   └── settings/       ← Application settings
│   ├── app/components/     ← App shell (left nav, server/bank selectors)
│   ├── components/         ← Reusable dialogs, panels, buttons
│   ├── lib/
│   │   └── api/client.ts   ← Typed HTTP client for all backend APIs
│   └── dist/               ← Static HTML output (created by `npm run build`)
│
└── test-assets/            ← Sample files for testing
```

### The Two Apps Explained

| Aspect | `server/` (Backend) | `ui/` (Frontend) |
|---|---|---|
| **Runtime** | Node.js 22+ (long-running process) | Next.js 16 (builds to static HTML) |
| **Port** | 3000 (HTTP server) | None (served by backend in production) |
| **Data** | SQLite file (`database/architxt.db`) | No data; all state in backend |
| **Daemons** | Forks extract + hindsight poll workers | N/A |
| **Role** | REST API, file storage, pipeline execution, database | Visual interface: tables, forms, dialogs |
| **Talks to** | SQLite, LLM APIs, Docling service, Hindsight servers | Backend via HTTP (`/api/*`) |

### How They Talk

In **development** (`npm run dev`):
- Backend runs on `http://localhost:3000`
- UI dev server runs on `http://localhost:3001`
- UI uses Next.js rewrites to proxy `/api/*` → `http://localhost:3000/api/v1/*`

In **production** (`npm start`):
- Only the backend runs (port 3000)
- Backend serves the pre-built UI as static files from `ui/dist/`
- API calls go directly to `/api/*` on the same server — no proxy needed
- This is why end users only need one URL: `http://localhost:3000`

---

## Scripts Reference

All scripts are run from the **project root** (the directory containing this `README.md`).

| Command | When to use | What happens |
|---|---|---|
| `npm run setup` | First time, or after `git pull` that adds new deps | Installs deps, creates dirs, copies `.env` (if missing), builds UI |
| `npm start` | Running the app "for real" | Builds UI if needed, starts backend on `:3000` |
| `npm run dev` | Active development / debugging | Backend on `:3000`, UI hot-reload on `:3001` |
| `npm run build` | Rebuild UI after changing frontend code | Runs `next build` in `ui/` → outputs `ui/dist/` |
| `npm run clean` | Wipe all data, keep code and deps | Deletes `database/`, `documents/`, `logs/`, `tmp/`, `ui/dist/` |
| `npm run purge` | Nuclear reset — back to fresh clone | Same as clean **plus** `node_modules/` and lockfiles. Prompts before deleting `.env` |
| `npm run lint` | Check code quality | Runs ESLint in both `server/` and `ui/` |

---

## Configuration

All settings are in `server/.env` (copied from `.env.example` during setup).

**Critical values to set before first use:**

| Variable | Purpose | Example |
|---|---|---|
| `ARCHITXT_PORT` | Backend HTTP port | `3000` |
| `ARCHITXT_DB_PATH` | SQLite database file | `./database/architxt.db` |
| `ARCHITXT_STORAGE_PATH` | Uploaded documents folder | `./documents` |
| `ARCHITXT_OLLAMA_LOCAL_URL` | Local Ollama instance | `http://localhost:11434` |
| `ARCHITXT_OLLAMA_CLOUD_API_KEY` | Ollama Cloud API key | `sk-...` |
| `ARCHITXT_OPENAI_API_KEY` | OpenAI API key (optional) | `sk-...` |
| `ARCHITXT_ANTHROPIC_API_KEY` | Anthropic API key (optional) | `sk-ant-...` |

**LLM Provider quick reference:**

| Provider | Required variable(s) | Where to get a key |
|---|---|---|
| Ollama Local | `ARCHITXT_OLLAMA_LOCAL_URL` | No key needed — runs on your machine |
| Ollama Cloud | `ARCHITXT_OLLAMA_CLOUD_API_KEY` | [ollama.com](https://ollama.com) |
| OpenAI Compatible | `ARCHITXT_OPENAI_API_KEY` | [platform.openai.com](https://platform.openai.com) |
| Anthropic | `ARCHITXT_ANTHROPIC_API_KEY` | [console.anthropic.com](https://console.anthropic.com) |

The backend loads these via `server/src/config.js`, which enforces fail-fast validation — missing required vars cause the server to exit immediately with a clear error.

---

## Mental Model Templates

Mental models are reusable LLM prompts that analyse a single entity from your architecture. They are stored under **Models** and are used heavily by the **Research** page.

### Template placeholders

A template can include placeholders that are expanded at runtime for the selected entity:

| Placeholder | Expands to |
|---|---|
| `{entity-id}` | The entity identifier, e.g. `COM-001` |
| `{entity-name}` | The human-readable entity name, e.g. `Billing Service` |
| `{entity-type}` | The entity type, e.g. `Company` or `Service` |

### Template dimensions

Each template has a **dimension** that groups related analyses together. The built-in dimensions are:

| Dimension | Purpose | Return format |
|---|---|---|
| `summary` | Describe the core role of the entity | Markdown narrative |
| `capability` | List the entity's architectural capabilities and responsibilities | Markdown narrative |
| `interface` | Report known interfaces/flows between this entity and other known entities | JSON graph |
| `interface-found` | Discover and report likely interfaces with unknown or inferred entities | JSON graph |

### Graph return format

Templates that return a graph must produce a single JSON object with this exact structure:

```json
{
  "nodes": [
    { "id": "entity-id", "name": "entity-name" }
  ],
  "edges": [
    {
      "from": "entity-id",
      "to": "entity-id",
      "type": "calls",
      "label": "short human-readable phrase (max 4 words)",
      "detail": "the full description of the edge context. Limit to 2 sentences",
      "evidence": ["fact-uuid-1"]
    }
  ]
}
```

- `id` and `edge.from`/`edge.to` must be valid entity identifiers.
- `type` must be from the allowed set for the dimension.
- `label` is the short text shown on the graph.
- `detail` is the full description shown in the inspector / detail view.
- `evidence` references the facts that justify the relationship.

For `interface-found`, use the `found:*` edge types and prefix discovered external entity ids with `found:`, e.g. `found:external-system-name`.

---

## Prebuilt Research Dimensions

The **Research** page can run a set of mental models in one go via **Prebuilt** queries. You pick one or more entities and one or more dimensions; architxt expands every matching template for every selected entity and merges the results.

### How it works

1. Select entities from your corpus.
2. Choose dimensions (e.g. `interface`, `capability`).
3. architxt finds templates whose dimension matches.
4. Each template is rendered per entity using `{entity-id}`, `{entity-name}`, and `{entity-type}`.
5. Results are merged into a single graph and narrative on the research canvas.

### Built-in dimensions

| Dimension | What you get |
|---|---|
| `summary` | A short summary of each entity |
| `capability` | The capabilities and responsibilities of each entity |
| `interface` | Known interfaces/flows between selected entities |
| `interface-found` | Discovered or inferred interfaces with external/unknown entities |

### Adding new dimensions

Dimensions are just string labels. Add new templates with any dimension value via the **Models** page; they will automatically appear in the Prebuilt dimension selector if at least one template exists for that dimension.

---

## Mental Model Return Type and Concatenation

Every mental model also declares a **return type** and a **concatenation mode**. These tell architxt how to combine results when the same template is applied to multiple entities.

### Return type

| Return type | Use when |
|---|---|
| `narrative` | The model returns Markdown text (a summary, table, or analysis). Multiple outputs are concatenated into one document. |
| `json` | The model returns a structured JSON graph. Multiple outputs are merged into a single graph with combined `nodes` and `edges`. |

### Concatenation mode

| Mode | Behaviour |
|---|---|
| `compile` | Narrative results are appended one after another. JSON graph results are merged into a single graph; duplicate nodes/edges are deduplicated. |
| `merge` | Results are merged more aggressively. For JSON graphs this means overlapping nodes are unified and edges across all outputs share one namespace. Use this when templates from different entities are expected to produce a connected graph. |

Choose `narrative` + `compile` for self-contained summaries and `json` + `merge` when you want a single connected graph across all selected entities.

---

## The Daemons

The backend forks two background processes on startup:

1. **Extract Daemon** (`src/daemons/extract-daemon.js`)
   - Polls the database every 5 seconds for documents with `status = 'uploaded'`
   - Runs them through the pipeline: Docling → Denoise → Vision → Entity Detection
   - Updates document status and extracted content in the database

2. **Hindsight Poll Daemon** (`src/daemons/hindsight-poll-daemon.js`)
   - Polls configured Hindsight servers for pending operations
   - Pushes/pulls documents and entity labels as configured

Both can be disabled via environment variables:
```bash
SPAWN_EXTRACT_DAEMON=false
SPAWN_HINDSIGHT_POLL_DAEMON=false
```

---

## Docling

The extract pipeline's first stage uses [Docling](https://github.com/DS4SD/docling) to parse PDFs, Word documents, and images into structured text. architxt expects Docling to be running as a **standalone server** via the `docling serve` command.

### Setup

```bash
# 1. Install Docling (requires Python 3.10–3.12)
pip install docling

# 2. Start the server (default port 5001)
docling serve
```

### Configure architxt

In `server/.env`, point to the Docling server:

```bash
DOCLING_SERVICE_URL=http://localhost:5001
```

### Force OCR

If your PDFs contain subsetted fonts without ToUnicode CMaps (causing `glyph` artifacts like `/g###/` tokens in extracted text), enable forced OCR:

```bash
ARCHITXT_DOCLING_FORCE_OCR=true
```

This is slower but eliminates text corruption for problematic PDFs.

---

## Database

architxt uses **SQLite** (via `better-sqlite3`) — zero setup, single file.

Key tables:
- `documents` — uploaded files, processing status, extracted content
- `contexts` — document groupings
- `tags` / `document_tags` — user-defined labels
- `metadata` / `document_metadata` — key-value pairs
- `entities` / `entity_types` — named-thing extraction targets
- `servers` / `pending_operations` — Hindsight sync state
- `processing_history` — audit log of pipeline stage runs

Database initialization happens automatically on first server start.

---

## API Documentation

Interactive Swagger UI is available at `http://localhost:3000/api-docs` when the server is running.

All endpoints are under `/api/v1/`:
- `/documents` — CRUD, upload, processing workflow, tags, metadata
- `/contexts` — Document grouping contexts
- `/tags` — Tag definitions
- `/metadata` — Metadata definitions
- `/entities` / `/entities/types` — Entity extraction config
- `/mentalmodels` — Mental model CRUD, derivation, Hindsight push/preview
- `/servers` — Hindsight server connections
- `/bank-settings` — Per-bank Hindsight settings
- `/directives` — Hindsight directives
- `/hindsight` — Sync operations (diff, push, pull, compare)
- `/contextual-graph` — Context Graph nodes/edges, sync jobs, export
- `/views` / `/view-groups` — Saved graph views and their groups
- `/trace-profiles` — Trace processing profiles
- `/monitoring` / `/mcp-trace` — Observability data
- `/research` — Research queries (recall, reflect, prebuilt)
- `/mcp` — MCP server endpoint for agent tool access
- `/config` — Runtime configuration discovery

---

## Development Workflow

```bash
# 1. Start everything in dev mode (two ports, hot reload)
npm run dev

# 2. Open UI at http://localhost:3001
#    Backend API visible at http://localhost:3000/api-docs

# 3. Make changes to UI code → browser refreshes automatically
#    Make changes to server code → restart manually (nodemon not installed)

# 4. When done, build for production
npm run build
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `npm run setup` fails with Node version error | Node < 22 | `nvm install 22 && nvm use 22` |
| `npm start` says UI not built | `ui/dist/` missing | Run `npm run build` |
| Port 3000 already in use | Another process | Change `ARCHITXT_PORT` in `server/.env` |
| Backend starts but UI is blank | `ui/dist/` incomplete or missing | Run `npm run build` again |
| API calls return 404 | Backend not running, or wrong port | Check `npm start` output; verify `ARCHITXT_PORT` |
| Daemons not running | `SPAWN_*_DAEMON=false` set | Remove those env vars or set to `true` |
| `ERR_DLOPEN_FAILED` from better-sqlite3 | Node version changed since `npm install` | Run `cd server && npm rebuild` |
| `npm run setup` warns about unsupported engine | Server wants Node 24 but root wants 22 | Safe to ignore; both work on Node 22+ |
| Backend exits with `MISSING_*` error | `.env` missing or incomplete | Edit `server/.env`; add missing variable from `.env.example` |

---

## Tech Stack

- **Runtime:** Node.js 22+ (ESM modules)
- **Backend:** Express 4, better-sqlite3, multer, winston, swagger-jsdoc
- **Frontend:** Next.js 16, React 19, TypeScript, Tailwind CSS 4, shadcn/ui
- **Database:** SQLite (better-sqlite3)
- **Document Processing:** Docling (Python service, optional external), LLM vision APIs

---

## License

Copyright 2026 Gareth Cooper

Licensed under the MIT License. See [LICENSE](./LICENSE) for full terms.
