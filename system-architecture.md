# PaperMemory — System Architecture

> Source of truth for the repository's architecture. Read this before broad
> grepping. Keep it current when components, boundaries, data flow, key
> abstractions, or integrations change (see `.claude/rules/keep-system-architecture-up-to-date.md`).
>
> **This doc covers how the system works** — mental model, data flow,
> abstractions, design rationale, invariants. For how to set up, build, and
> contribute (commands, conventions, step-by-step how-tos, tests, release), see
> [`contributing.md`](contributing.md).

## Overview

**PaperMemory** is a cross-browser (Chrome/Brave/Edge + Firefox) WebExtension that
acts as an automated, minimalist reference manager for research papers. As the user
browses, it silently detects when a tab is a known paper page (arXiv, OpenReview,
NeurIPS, Nature, IEEE, and ~30 other academic sources), parses the paper's metadata,
and records it in a local library ("the Memory"). On top of recording, it enriches
papers: it discovers code repositories, matches preprints to their published
versions across several bibliographic databases, generates BibTeX and Markdown
links, rewrites PDF tab titles to human-readable names, and can sync the whole
library to a private GitHub Gist.

The system is a **client-side-only** application: there is no backend owned by the
project. All persistence is in `chrome.storage.local`; all enrichment happens by
calling third-party public APIs directly from the extension. The "server" role is
played entirely by the **background** (a service worker in the Chrome MV3 build, a
background page in the Firefox MV2 build), which writes the Memory and brokers
cross-origin fetches and privileged browser APIs on behalf of UI surfaces and
content scripts.

The target reader of this document is an engineer who needs to reason about how a
URL becomes a stored, enriched paper — and how to add a new paper source or UI
surface without breaking the (deliberately load-order-sensitive) module graph.

## System Architecture

PaperMemory is built with **[WXT](https://wxt.dev/)** (`wxt.config.js`), which
compiles the `src/` tree into a Manifest V3 extension for Chrome and a Manifest V2 one for
Firefox. WXT's role is purely
build-time: it wires `src/entrypoints/*` into manifest-declared contexts (background
worker, content script, and five HTML pages), applies the `@pm` / `@pmu` path
aliases, and produces per-browser bundles. There is no runtime framework — the code
is plain ES modules.

```mermaid
graph TB
    subgraph Browser["Browser (per-tab + extension contexts)"]
        subgraph CS["Content Script — every page (&lt;all_urls&gt;)"]
            CScript["content_script.js<br/>detect paper page,<br/>inject feedback UI"]
        end
        subgraph UI["UI Surfaces (HTML pages)"]
            Popup["popup<br/>memory browser + actions"]
            FullMem["fullMemory<br/>full-tab library view"]
            Options["options<br/>preferences + import/export"]
            BibM["bibMatcher<br/>batch BibTeX enrichment"]
            Welcome["welcome<br/>first-run page"]
        end
        subgraph BG["Background Service Worker"]
            BGScript["background.js<br/>message router,<br/>privileged-API broker"]
        end
    end

    subgraph Local["Local machine (Agent access, optional)"]
        Agent["AI agent<br/>Claude Code, Codex, ..."]
        MCP["papermemory-mcp serve<br/>MCP server (stdio)"]
        Host["Native host<br/>hub, per-Library Unix socket"]
    end

    subgraph Shared["src/shared/js/utils — shared core (imported by every context)"]
        Paper["paper.js<br/>addOrUpdatePaper orchestrator"]
        State["state.js + config.js<br/>in-memory state, prefs"]
        Data["data.js<br/>storage, migration, validation"]
        Sources["sources/*<br/>plugin registry (BasePaperSource)"]
        Sync["sync.js<br/>GitHub Gist sync"]
        Preprint["preprintMatching.js<br/>CrossRef / DBLP / S2 / OpenAlex"]
        Urls["urls.js · parsers.js · files.js · functions.js"]
    end

    subgraph External["Third-party APIs (called directly)"]
        Arxiv[(DataCite /<br/>arXiv API)]
        OR[(OpenReview API)]
        Gist[(GitHub Gist)]
        Match[(CrossRef / DBLP /<br/>Semantic Scholar /<br/>OpenAlex)]
    end

    Agent -->|MCP stdio| MCP
    MCP -->|NDJSON on socket| Host
    Host <-->|native messaging port| AgentBG["agentAccess.js<br/>(in the background)"]
    AgentBG -->|add_paper job| Ingest["agent ingest<br/>offscreen doc (Chrome) /<br/>background page (Firefox)"]
    Ingest -->|addOrUpdatePaper + agent| Paper
    CScript -->|addOrUpdatePaper| Paper
    Popup --> Paper
    BibM --> Preprint
    FullMem -->|Find published versions| Preprint
    Paper --> Sources
    Paper --> Data
    Paper --> Preprint
    Paper --> State
    Paper -->|pushToRemote| Sync
    CScript -.->|chrome.runtime message| BGScript
    Popup -.->|chrome.runtime message| BGScript
    Popup -.->|popupOpened message| Welcome
    BGScript -->|onInstalled install: opens tab| Welcome
    BGScript -->|brokered fetch| Arxiv
    BGScript -->|brokered fetch| OR
    BGScript --> Match
    Sync --> Gist
    Data --> Storage[("chrome.storage.local")]
    State --> Storage
```

### Communication patterns

- **Shared-core imports.** The bulk of logic lives in `src/shared/js/utils/` and is
  imported directly into whichever context needs it (popup, content script, worker).
  There is one logical codebase executed in several JS realms; `state`/`config.js`
  is a per-realm singleton, **not** shared memory across contexts.
- **Message passing (`chrome.runtime`).** Used for four things: (1) the content
  script and popup ask the background worker to perform privileged or
  cross-origin operations they cannot do themselves; (2) the worker pushes
  commands (keyboard shortcuts, tab-URL changes) into content scripts; (3) the popup
  announces itself (`{ type: "popupOpened" }`, fire-and-forget, `lastError` read so no
  listener is fine) for the welcome page's shortcut test — the background ignores it; (4)
  the background tells open extension pages that the pairing requests changed
  (`agent-pairing-changed`: the options page and the popup ask for the list again,
  `agent-pairing-requests`; the options page also when the revoke records, `agentRevokes`,
  change), and asks an open options page to show Agent access when the
  pairing notification is clicked (`agent-pairing-show`, answered with its tab); pages act
  on these only from a sender without a tab, never a content script's. The router is
  the single `chrome.runtime.onMessage` listener in `background.js` (a `type`-keyed
  `if/else` chain). It rejects messages whose `sender.id !== chrome.runtime.id`.
- **Storage as the integration bus.** All contexts read the same
  `chrome.storage.local` `papers` object, but only the background writes it: pages and
  content scripts send it operations (`memoryOp`, `{ type: "memory" }`,
  [`memoryQueue.js`](src/shared/js/utils/memoryQueue.js)), which it applies one at a time
  to the Memory as stored now. `ignoreSources` follows the same pattern
  (`{ type: "ignoreSources" }`, `ignoreSources.js`). See _Concurrency_ below.

### Agent access (optional, off by default)

Lets local AI agents search the Library and add papers. Terms (Library, Project,
Provenance, Own addition...) are defined in [`CONTEXT.md`](CONTEXT.md); the decision
and its trade-offs in [ADR 0002](docs/adr/0002-native-messaging-hub-for-agent-access.md).
User docs: [`docs/agents.md`](docs/agents.md). The extension side is the only part
that can be woken by the browser, so the chain is:

Agent → **MCP server** (`papermemory-mcp serve`, stdio, one process per Agent session)
→ per-Library **Unix socket** (`~/.papermemory/sock/<libraryId>.sock`, NDJSON) →
**Native host** (launched by the browser, forwards only) → `runtime.connectNative`
port → `agentAccess.js` in the background → operation handlers.

- **`agent/` package** (`papermemory-mcp`, published to npm; excluded from the
  extension zip): `cli.mjs` (`install`, `uninstall`, `selfheal`, `libraries`,
  `serve`), `host/host.mjs` (native host hub), `src/serve.mjs` (MCP server, resolves
  the Project folder and derives the Project key; pairs on the first authenticated call
  or `connect`, `get_project` and `list_libraries` included (`list_libraries` only when
  exactly one Library is connected): the call answers `pairing-required`
  after ~2 s while the `pair` request stays open, with no time limit, until the user decides
  or the process exits with its stdin, and later calls wait for it; `get_project` checks the
  credential with an authenticated read, also without a Project; `list_libraries` checks
  each Library's credential with one (`list_tags`, in parallel, 3 s each) and reports its
  `access`: `paired`, with the `paperCount` that read gives, `not-paired`,
  `no-longer-recognised`, with why, or `unknown`; a credential the Library
  refuses (`unauthorized`) is deleted (only while its file still holds it, checked under a
  lock file next to it that saving a credential takes too, so that one another session saved
  meanwhile is kept) and the client pairs again at once, the call answering
  `pairing-required` that starts with why, worded from the answer's `why` code and
  `revokedAt` (never running the call again), or the Library's refusal; when the Library
  recommends newer agent tools, its first answer of `connect` or `get_project` that is not
  an error tells the agent so, once per process), `src/libraries.mjs` (socket
  discovery, version negotiation and comparison, requests), `src/install.mjs` + `browsers.mjs` +
  `agents.mjs` (the installer: local copy in `~/.papermemory/bin` with wrappers, native
  host manifests, agent registration, skill copy), `skills/<name>/SKILL.md` (the
  `papermemory` skill for everyday use and the `papermemory-setup` skill for setup and
  troubleshooting, both copied to `~/.agents/skills/` and `~/.claude/skills/`). macOS
  only.
- **`src/background/agentAccess.js`** (initialised from `background.js` with the
  injected `pushSyncPapers`, the message handler and `setPairingBadge`): connects the
  native port, answers `hello`, which any program on the socket may send, with its protocol
  range and the agent tools version it recommends (`RECOMMENDED_AGENT_TOOLS_VERSION`, raised
  only once that version is on npm) and nothing about the Memory (a paired client gets the
  paper count with `list_tags`), authorizes every op (per-client secret hash, rate limit,
  bounded queue; a refused client gets `unauthorized` with why: `revoked` and `revokedAt`
  from the revoke record a user's revoke writes, else `unknown`),
  runs one serialized mutation queue with per-job deadlines, handles pairing and the
  storage proxy, and re-connects from a 1-minute `alarms` alarm. Pairing requests wait in
  memory, with no time limit, until the user decides in the options page or no connection
  waits for them (up to 10 at once; a client name already waiting, compared once cleaned
  by `cleanClientName`, joins its request, up to 16 sessions, which the options page
  counts and lists by the folder each named in the `pair` request's `auth`, cleaned by
  `cleanFolderName`; an allowed request stays pending until its credential is stored); it
  never opens a tab for them: their number goes on the toolbar badge (cleared when a new
  worker starts), open pages are told when they change, and an OS notification names a new
  one, at most one every 30 s, when `notifications` is granted (its click, listened to
  from the worker's start, shows Agent access in the options page). Its changes to papers are
  `agent` operations of the Memory's queue (`memoryQueue.js`, see _Concurrency_).
- **`src/shared/js/utils/agentOps.js`**: pure operations (argument validation and
  bounds, client name cleaning, tag rules, search, Project papers, BibTeX export,
  Provenance, ownership: Own and Project additions, rate check), no `chrome.*`, unit-tested
  in `test/test-agent-ops.js`.
- **Ingest** (`src/background/agentIngest.js`): an agent-added paper runs the normal
  `addOrUpdatePaper` pipeline with its new `agent` parameter. Chrome's service worker
  has no `DOMParser`, so it runs in the **offscreen document**
  (`src/entrypoints/agentIngest/`, reason `DOM_PARSER`), which has only
  `chrome.runtime`: its Memory writes are queue operations sent to the background like
  a page's (`memoryOp`, `{ type: "memory" }`), and its `chrome.storage` is a **storage
  proxy** to the background (hidden keys, only `urlHashToId` writable, only while the
  document exists); since it lacks `getManifest` it reads the packaged `manifest.json`
  before `initState`. On Firefox (MV2 background page with a DOM) it runs directly
  in the background. A `url` that is a DOI (a doi.org URL, `doi:…` or a bare `10.…`:
  `urlToDoi` in `urls.js`) is first resolved to the page it is registered to
  (`resolveDoi`: the DOI Handle API, `doi.org/api/handles/<doi>?type=URL`, 5 s, http(s)
  only), which is then added as if the agent had given it; the paper keeps the DOI when
  its page gives none (`addOrUpdatePaper`'s `doi`). A DOI that cannot be resolved answers
  `unsupported-url` with the code `doi-unresolved`; one registered to a page no Source
  supports, `unsupported-url` with that `resolvedUrl`. An add that stores no paper answers
  why: `failed` with a `code` and a `message` PaperMemory writes (`addFailure`),
  from the Source's `sourceError` (its site's HTTP status), `parse-failed` (what else its
  parse threw: `makePaper`'s `rethrow`), `write-failed`, `deleted-meanwhile` or
  `internal`; never a page's or an error's own text. The MCP server likewise shows an
  error that is not PaperMemory's own (`OpError`) as `internal`.
- **Options page** ([`src/options/agentAccessUI.js`](src/options/agentAccessUI.js)):
  its "Agent access" section (between Sync and Keyboard shortcuts) holds the Agent
  access toggle (requests the optional `nativeMessaging` and `notifications` permissions
  in the click's gesture), connection status (under "Connected", "Update available" when
  the Native host's version is older than `RECOMMENDED_AGENT_TOOLS_VERSION`) and the
  **Paired clients** list with Revoke and, under each client, its switch that lets it delete
  the Project additions of the Projects it works in (`deleteProjectAdditions` in
  `agentClients`, off by default; turning it on asks to confirm a warning; the background
  writes it, taking it only from the options page in a tab, like a pairing decision).
  The pairing requests waiting for the user are listed, with Allow / Deny, when each asked,
  how many sessions wait for it and their folders, `Paired before, revoked on <date>` when
  a revoke record has that client's name, and what Deny does, in a card above
  the settings and in that section, whose side-nav item gets a red dot; the background
  accepts a decision only from the options page in a tab (any options tab), for a pending
  request, once. The popup shows a banner while one waits, which opens the options page on
  Agent access.

```mermaid
sequenceDiagram
    participant A as Agent
    participant M as MCP server
    participant H as Native host
    participant B as Background (agentAccess.js)
    participant I as Ingest (offscreen / background)
    participant Q as Memory queue (background)
    A->>M: tool call add_paper(url, reason)
    M->>H: NDJSON request + auth (clientId, secret, session, project key)
    H->>B: native message (id remapped per connection)
    B->>B: authorize, validate, enqueue
    B->>I: ingest job (url, tags, provenance, project hash)
    I->>Q: addOrUpdatePaper: merge / visit carrying the agent fields, then patch
    I-->>B: stored / already-present / failed (code)
    B->>Q: agent op: "Added by" line (new paper) and note, checked on the paper as stored
    B-->>H: result
    H-->>M: reply
    M-->>A: tool result
```

Agent writes are Memory operations followed by a Gist push (`pushSyncPapers`: uploads
run one at a time, those asked for meanwhile share the next one), so sync stays
last-writer-wins.

### Why the background worker brokers fetches

Several source parsers (`arxiv.js` via `fetch-arxiv-meta`, `openreview` via
`OpenReview*JSON`) and the pipeline's Google Scholar lookups
(`tryPreprintMatch`; its CrossRef and DBLP lookups run where the pipeline runs)
are routed through the worker even though `fetch` exists in content scripts. The worker
holds `host_permissions: ["*://*/*"]`, so it can issue cross-origin requests without being
subject to the visited page's CSP or CORS posture. Content scripts delegate via
`sendMessageToBackground({ type: ... })`. Extension pages are the exception: the
full-page Memory's Find published version(s) and BibMatcher (but for Google Scholar,
Semantic Scholar and OpenAlex) call the matching services from the page (`findPublished` and the `try*`
functions of `preprintMatching.js`), with the extension's host permissions and no visited
page's CSP.

Semantic Scholar is no such exception: every Semantic Scholar lookup (the pipeline, Find
published version(s), BibMatcher) goes through the worker (`try-semantic-scholar`,
[`background/semanticScholar.js`](src/background/semanticScholar.js)), which reads the
user's API key (a Credential), starts keyed requests at least 1 s apart, and blocks every
request for 60 s (or the `Retry-After`, at most 10 min) after a 429. On a 401 or 403 with
a key it retries without it, and marks the key rejected (`semanticScholarKeyRejected`
holds its SHA-256 fingerprint) only when that retry succeeds. The options page tests a key
before it is saved over a `PaperMemorySemanticScholarKeyCheck` port (a runtime message
would reach every extension page), which the worker accepts from that page only; a 2xx
check lifts the 429 block.

OpenAlex is no such exception either, the same way: every OpenAlex lookup goes through the
worker (`try-openalex`, [`background/openAlex.js`](src/background/openAlex.js)), which
sends the user's API key (a Credential) as an `Authorization: Bearer` header (never as
OpenAlex's `api_key` query parameter, so no URL carries it), does not space requests
(OpenAlex allows 10 per second without a key), and keeps its own 429 block (60 s, or the
`Retry-After`, at most 10 min). A 401 or 403 with a key is retried without it, and the key
marked rejected (`openAlexKeyRejected`) only when that retry succeeds. The options page
checks a key over a `PaperMemoryOpenAlexKeyCheck` port, against OpenAlex's free
`/rate-limit` endpoint, which answers only a valid key.

Every arXiv parse, and the PaperMemory block's PDF download for a paper not in the Memory,
asks the worker for the paper's title, authors and year (`fetch-arxiv-meta`,
[`background/arxivMeta.js`](src/background/arxivMeta.js)): from DataCite first (every
arXiv paper has the DOI `10.48550/arXiv.<id>`, registered around its announcement), else
from arXiv's API, whose terms allow one request every 3 s. Being the one place that asks
arXiv, the worker paces it for every caller: one request at a time, 3 s apart, and none
for a minute (or arXiv's `Retry-After`, at most 10 min) after a 429, answered `{status:
429}` at once meanwhile. Each request has a timeout. It answers `{title, authors, year}`,
or `{status}` (arXiv's HTTP status, 0 for no answer), from which the parse throws
`sourceError`. OpenReview's refusals (e.g. a 403 `ChallengeRequiredError`) are answered
with their HTTP status for the same reason.

## Core Concepts & Abstractions

### Paper sources — the plugin registry

The defining abstraction is the **paper source**: a class extending
`BasePaperSource` ([`sources/base.js`](src/shared/js/utils/sources/base.js)) that
knows how to recognise and parse one family of URLs. Sources are **stateless** —
the class is never instantiated; only static members are used, and papers stay
plain objects. Each source declares:

- `name` — internal key, matches `paper.source` and the `is.{name}` flag.
- `displayName`, `isPreprint`, and `patterns` (`"host/path"` strings, matched on
  the parsed URL's host or a subdomain and a path prefix, or `(url) => boolean`
  predicates that anchor on the host with `isOnHost` from `base.js`). Wrapper
  URLs (proxy or PDF-viewer URLs embedding an `http(s)://` paper URL in their
  path, in any query parameter of an extension page, or in the `url` / `qurl`
  parameter of an EZproxy `/login` page) are unwrapped with `unwrapUrl`
  (`sources/index.js`) at the entry points (`isPaper`, `parseIdFromUrl`,
  `makePaper`, `addOrUpdatePaper`) before matching, so patterns only ever see the
  paper URL.
- `matches(url)`, `urlToId(url, ctx)`, `parse(url, tab, ctx)`, plus URL
  transforms `toAbs` / `toPDF` and venue helpers. A parse whose site does not give the
  paper throws `sourceError(status, site?)` (`base.js`; `fetchDom` does so on an error
  status or no answer), which an agent's add reports by its HTTP status (Agent access).

All ~32 concrete sources are registered **once** in
[`sources/index.js`](src/shared/js/utils/sources/index.js)'s `ALL_SOURCES` array.
From that single list the module derives every lookup the rest of the code needs:
`getSource(name)`, `knownPaperPages` (consumed by `isPaper`), `sourceFromIs`,
`matchUrl`, `preprintSources`, and `SOURCE_DISPATCH_ORDER`. **Adding a source = create
the module + add one import/array entry.** Patterns must be mutually exclusive — this
is enforced by the "Source Pattern Mutual Exclusion" test in `test/test-meta.js`.
For the step-by-step procedure, see
[`contributing.md` → Adding a paper source](contributing.md#adding-a-paper-source).

`WebsiteSource` is special: it is the universal fallback for arbitrary pages and is
**excluded** from `DISPATCH_SOURCES`. It is invoked explicitly in `paper.js`
(`getSource("website")`) when the user manually parses a non-academic page, never via
pattern dispatch.

> **Load-order constraint (documented in `base.js`):** `functions.js` imports
> `getSource` from `sources/index.js`, which imports every concrete source — some of
> which import back from `functions.js`. This cycle is safe **only** because source
> modules consume `functions.js` bindings inside method bodies (runtime), never at
> module top level. Evaluating a `functions.js` export inside a static initialiser
> (e.g. `static patterns = [...]`) hits a Temporal Dead Zone and crashes the
> extension at load.

### The "is" map and source dispatch

[`isPaper(url)`](src/shared/js/utils/paper.js) returns an object `is` mapping every
source name → boolean (plus `localFile`, `stored`, `parsedWebsite`). This map is the
currency of dispatch: `sourceFromIs(is)` walks `DISPATCH_SOURCES` and returns the
first source whose flag is set, while `parseIdFromUrl` walks `SOURCE_DISPATCH_ORDER`
to resolve a stable id. Because patterns are mutually exclusive, dispatch order is
not semantically meaningful.

### Stable IDs and de-duplication

A paper's identity is its `id` (e.g. `Arxiv-2103.12345`, `Website_<hash>`). Two
fuzzy de-dup mechanisms keep the library clean:

- **`urlHashToId`** — `miniHash(url) → id`, a fast cache so a revisited URL
  resolves without re-parsing. `addOrUpdatePaper` also records the visited URL on
  capture when it does not already resolve to the stored id (e.g. sources whose
  URLs carry no id). Keys are the full normalised URL (`miniHash` lowercases and
  strips non-word characters; it is not a hash). It is this browser's only (not synced). A
  whole-Memory replace (a restore, a Gist pull, the first sync) forgets the entries the new
  Memory no longer matches (`forgetStaleUrls`, `data.js`: urls of papers it lacks, a stored
  paper's own abstract or PDF url mapped to another paper, e.g. by a merge the replace
  undid).
- **`titleHashToIds`** — `titleKey(title) → [ids]` (article-insensitive: "the", "a", "an" ignored), used by `findFuzzyPaperMatch` to
  detect that a freshly parsed paper is the same work as an existing one under a
  different source (e.g. an arXiv preprint and its NeurIPS published version).
  `preprintSources` is consulted so a non-preprint match is preferred as the
  canonical record.

Records that still end up twice are found afterwards: **possible duplicates**
([`duplicates.js`](src/shared/js/utils/duplicates.js) `findDuplicates`) are the stored
records with the same DOI (without its doi.org prefix, any case), arXiv id (from the id,
a PDF link on arxiv.org, www. or export., or an arXiv DOI) or non-empty `titleKey` with
years at most 3 apart when both are known, less the pairs the user set aside
(`__notDuplicates`). Records linked this way make a group, listed as a tree of k − 1 pairs
from the record it keeps by default (published, else preprint, else a website's page; then
most visited, first added), deepest first; a record set aside from one of a group's records
is left out of it. The full-page Memory merges them or sets them aside (_UI surfaces_).

## Data Models

### The `paper` object

The single domain entity. It is a plain object validated (and defaulted) by
[`validatePaper`](src/shared/js/utils/data.js) against a schema of expected keys:

| Field                              | Type          | Notes                                                 |
| ---------------------------------- | ------------- | ----------------------------------------------------- |
| `id`                               | string        | Unique PaperMemory id; primary key in `papers`        |
| `source`                           | string        | A registered source `name`                            |
| `title`, `author`, `year`, `venue` | string        | Core metadata (`author` is `and`-separated)           |
| `bibtex`, `key`, `doi`             | string        | Citation data; `key` is the BibTeX key                |
| `pdfLink`, `md`                    | string        | PDF URL and a pre-rendered Markdown link              |
| `codeLink`, `code`                 | string/object | Repo URL + legacy PapersWithCode payload (old papers) |
| `note`                             | string        | Free-text + auto-generated "Accepted @ …" venue notes |
| `tags`                             | string[]      | User + auto-tags (`autoTagPaper`)                     |
| `favorite`, `favoriteDate`         | bool/string   | Starring                                              |
| `count`, `addDate`, `lastOpenDate` | number/string | Visit tracking + sort keys                            |
| `extras`                           | object        | Optional per-source overflow                          |
| `provenance`                       | object        | Optional, Agent access: which client added the paper, why, when (hashes only, never the keys); released once the user reviews the paper (a page's `patch`, `addTags`, `removeTags`, `release` (Mark as reviewed) or a `merge` that is their edit; not a `visit`, the pipeline's `merge` and `patch` (`enrichment`), an agent's own writes or a `retag`): the client's name, reason, dates, Project label and `projectHash` (a Project addition) stay, with `releasedAt`, and the client id and session hash go (two stored records merged into one lose `projectHash` too). A page operation never writes it (a whole-Memory `replace` keeps the one in the data it brings) |
| `projectHashes`                    | string[]      | Optional, Agent access: hashes of the Projects the paper belongs to |

### Storage layout (`chrome.storage.local`)

The `papers` key holds an `{ id → paper }` map plus a `__dataVersion` sentinel and, once
the user set a pair of possible duplicates aside, `__notDuplicates` (`[[idA, idB], …]`, each
pair's ids sorted; written by the queue's `notDuplicates`, which drops the pairs of papers
gone). Being in `papers`, it goes with exports, automatic backups, a restore (checked by
`checkBackupStructure`) and Gist sync (the first sync's Merge both keeps both sides' pairs),
and a migration keeps it; every paper iteration skips `__` keys (`cleanPapers`,
`isPaperId`), agents' reads and ids included. Other top-level keys: `prefs`/menu checks, `autoTags`, `ignoreSources`,
`urlHashToId`, the Credentials (`syncPAT`, `semanticScholarKey`, `openAlexKey`; with `semanticScholarKeyRejected` and `openAlexKeyRejected`, the SHA-256 fingerprint of the key Semantic Scholar or OpenAlex refused), sync state, and automatic backups (`weeklyBackups`, keyed by date, and
`papersBackup`, keyed by `__dataVersion`, taken before a migration), which the options
page's "Automatic backups" block lists and downloads (`src/options/io.js`). Agent access adds `agentAccess`
(`{enabled}`), `agentLibrary` (`{libraryId}`), `agentClients` (paired clients: name,
secret hash, timestamps, and `deleteProjectAdditions`, the switch only the options page
sets), `agentProjects` (`{[projectHash]: {label, tag, createdAt}}`),
`agentRevokes` (revoke records: `[{clientId, clientName, revokedAt}]`, the user's last 50
revokes, oldest first) and `agentReopenOptions`; like every `agent*` key, the offscreen
document's storage proxy never reads them. The pure operations live in `agentOps.js`. `unlimitedStorage` is requested so
the library can grow without quota errors.

### Migration

[`migrateData`](src/shared/js/utils/data.js) runs on every `initState`. It compares
the stored `__dataVersion` against a hardcoded `latestDataVersion` and applies an
ordered chain of `if (currentVersion < N)` blocks that mutate papers in place
(backfilling defaults, renaming sources, fixing links), recording a per-paper
`migrationSummaries` audit trail. A backup is taken before migrating.

### In-memory state

`config.js` exports a per-realm `state` singleton (current papers, sorted lists,
tags, prefs, the title-rendering function, hash caches, UI flags). `state.js`
`initState` is the canonical hydrator: load papers → backup → migrate → load prefs &
caches → (UI contexts only) match local files, sort, build tag set. It is invoked in
the worker, popup, content script, and full-memory page.

## Component Deep-Dive

### `paper.js` — the parse/enrich/store orchestrator

**Location:** [`src/shared/js/utils/paper.js`](src/shared/js/utils/paper.js)
The heart of the system. `addOrUpdatePaper({url, is, prefs, tab, ...})` is the single
funnel through which papers enter the Memory. Its pipeline: resolve id
(`parseIdFromUrl`) → update-visit-or-`makePaper` → fuzzy-dedup merge
(`mergePapers`) → save through the
background queue (`memoryOp`: `visit` / `merge`) → `pushToRemote` → asynchronous preprint
matching (`tryPreprintMatch`) to backfill venue/bibtex → second save (`patch`). An optional `agent` parameter (`{tags, provenance, projectHash}`, Agent access) goes with the
first save's operation: the queue adds the agent's tags and Project membership to the paper
as stored, and Provenance only when that `merge` creates it; the `patch` writes publication
fields only. Its `merge` operations and the `patch` are marked `enrichment` (no `visit`
releases either): an agent's paper keeps its Provenance. A paper already stored (its id, a URL resolving to it, or a fuzzy match) is only
attached: a `visit` carrying the agent fields, with no merge, promotion, URL remapping or
`patch` (the queue attaches the same way when the agent's `merge` finds the paper stored
meanwhile). It also returns `isNew` (the save's answer) and `done` (after the last write,
also when processing fails).
Caller-supplied `contentScriptCallbacks`
(`update`/`preprints`/`done`/`feedback`) let the content script render progressive
feedback. `makePaper` dispatches to `src.parse()` and stamps `paper.source`.

### `sources/*` — source plugins

**Location:** [`src/shared/js/utils/sources/`](src/shared/js/utils/sources/)
~32 `BasePaperSource` subclasses + the `index.js` registry + `WebsiteSource`
fallback. See _Core Concepts_. Source-specific scraping helpers were factored out of
`functions.js` into per-source modules (recent refactor, commits `1b18d72`/`ebf02e1`).

### `background.js` — service worker

**Location:** [`src/background/background.js`](src/background/background.js)
(entrypoint wrapper at `src/entrypoints/background.js`). Hosts the message router,
brokered fetches (arXiv metadata, from DataCite or arXiv's paced API; OpenReview
notes/forums, Google Scholar, the preprint-matching APIs), the toolbar badge (`badge.js`: sync's states
`badgeOk/Wait/Error/Clear` shown over the number of pairing requests waiting,
`setPairingBadge`, which comes back once sync clears its state), keyboard-command handlers (`manualParsing`,
`downloadPdf`, `defaultAction`), the PDF-title rewriter (`chrome.tabs.onUpdated` +
`chrome.scripting.executeScript`), Gist push/pull, and the single writer queues: the Memory
(`runMemoryOp`, `memoryQueue.js`) and `ignoreSources` (`applyIgnoreSources`,
`ignoreSources.js`, patches from the sources pickers). On popup disconnect it pushes
sync. `runtime.onInstalled` (`openWelcomeOnInstall`, `src/background/welcome.js`) opens the
welcome page in a tab when `reason === "install"` only (never on an update of the extension or
the browser). It also hosts `initAgentAccess` (see _Agent access_).

### `content_script.js` — page integration

**Location:** [`src/content_scripts/content_script.js`](src/content_scripts/content_script.js)
Injected at `document_start` on `<all_urls>`. On load it runs `initSyncAndState`,
pings the worker (`hello`), then calls `isPaper(url)`; on a hit it invokes
`addOrUpdatePaper` and shows notices (bottom right: "Reading this paper…", "Saved to your
Memory" + Undo, copied, "Couldn’t save this paper" + Try again). Also listens for
worker-pushed commands and provides in-page actions (copy BibTeX/MD link, open
abstract/PDF/ar5iv/HuggingFace, etc., shared with the popup's `handlers.js`).
On arXiv abstract pages it adds one block at the end of arXiv's right column (status,
Add to Memory, PDF, Markdown link, BibTeX, venue, Code), never resizing arXiv's columns.
The block and the notices/tooltips each live in a **shadow root** styled by
`content_ui.css` (+ `public/tokens.css` scoped to the notices' root, which carries
`data-theme`), so page CSS and ours never mix; the block takes its colours from the page's
text colour, the notices follow `prefs.theme`. Bundled Inter is loaded from the extension
(`fonts/*.woff2`, web-accessible) as "PaperMemory Inter". Its writes (save, Undo, Add to
Memory, Try again) are Memory operations sent to the background (`memoryOp`); one run at a
time drives the block (callbacks of an older run are ignored). Whether the paper's PDF is
downloaded, and showing it in its folder, is asked of the background (`{type: "stored-pdf",
id, show?}` → `{found}`), which owns the `downloads` API. Its Download asks the background
too (`download-pdf-to-store`, `store` = PaperMemoryStore/ or the downloads folder), which
starts it and answers `{id, ok}` at once, remembers download id → tab id
(`storage.session` `pdfDownloadTabs`, in memory where there is no session storage), and on
`complete` / `interrupted` / erased (one top-level `downloads.onChanged` / `onErased`
listener) sends the tab `{message: "pdfDownloadDone", id, ok}` and forgets it; the row then
reads "Show in folder".
The manifest-injected `content_script.css` only styles the venue badge of ar5iv /
HuggingFace pages.

### UI surfaces — `popup`, `fullMemory`, `options`, `bibMatcher`, `welcome`

**Location:** `src/popup/`, `src/fullMemory/`, `src/options/`, `src/bibMatcher/`, `src/welcome/`
(thin `src/entrypoints/*/main.js` wrappers import the real logic + `debug.js`).

- **popup** ([`popup/js/popup.js`](src/popup/js/popup.js), `memory.js`, `handlers.js`,
  `templates.js`, `tagfield.js`) — primary surface: the Memory list (search with
  combinable `t:`/`c:`/`y:` filter pills, tag list, sort menu, in-row edit form), per-paper
  actions, the preferences menu, on-open parsing of the active tab, and a banner above
  both views while an agent waits for the user's OK (Agent access). `tagfield.js` is
  the tag input shared by the paper view and the row edit form (suggestions with counts,
  near-duplicate hint). HTML is
  assembled from `popup/html/**` fragments via a custom `<!--=include -->` Vite
  plugin (`htmlIncludePlugin` in `wxt.config.js`).
- **fullMemory** ([`fullMemory/fullMemory.js`](src/fullMemory/fullMemory.js)) — the Memory
  in a tab: tag sidebar, sortable table, detail pane (a drawer from 900 to 1200px), bulk
  select; below 900px the popup's rows. It reuses the popup's search, rows, edit form and
  handlers (`memory.js` renders its table through `setListRenderer`). Writes go through the
  background queue (bulk actions as one `batch`; bulk "Add tag" and "Remove tags" use the
  `addTags` and `removeTags` operations, which read the stored tags). The pane of a paper an
  agent added has an Agent section (client, Project label, reason, review status) whose
  "Mark as reviewed", like the bulk "Mark reviewed", is the `release` operation. With the
  sidebar's Unpublished filter (`isUnpublished`; `fullMemory.html#unpublished`, the options
  page's link), "Find published versions" checks the papers listed or selected, one after
  the other, and lists the proposals (Accept, Skip, Accept all in one `batch`); Stop ends
  it after the request in progress, and it stops when every service failed for 3 papers in
  a row. For one paper, the pane's "Find published version" (Apply). Both ask the services
  from the page, Semantic Scholar and OpenAlex through the worker (`findPublished`, `preprintMatching.js`: at most `FIND_TIMEOUT`, 30 s, per
  paper), share each paper's search and its status (kept in the page, `ui.busy` not held),
  and write the publication fields as an `enrichment` `patch`. `findPublished` gives each
  failed service's reason (limited requests: a 429; didn’t answer: no response or no time
  left; failed: another status), which the run's line counts per service for the papers
  not fully checked (with a link to the Semantic Scholar or OpenAlex API key row after a 429 there). The sidebar's Possible
  duplicates filter (`findDuplicates`, shown while there is a pair) lists above the table
  each pair with the record it keeps (⇄ keeps the other, a choice kept in the page), at
  most 100 drawn ("Showing 100 of N pairs"), not drawn again while neither they nor the
  Memory changed. Merge, after a confirmation, is the `mergeRecords` operation
  (`reconcileRecords` of the two stored records, the other's publication fields where the
  one kept has none, the other deleted; refused for a pair in `__notDuplicates`), after
  which the urls that led to the record merged away lead to the one kept (`urlHashToId`,
  this browser's only). Not duplicates is `notDuplicates`. Merge all saves a copy of the
  Memory first: through the downloads API after its warning, nothing merged unless the
  download is `complete` (`saveMemory`, `io.js`); without that API, downloaded before the
  warning, which names the file (`downloadMemory`). It then merges the pairs drawn in one
  `batch`, a record merged away by an earlier pair standing for the one it went into. Merge
  and Merge all keep only the pairs still listed with the same record kept once the
  question (and the copy) are done. Views follow
  `chrome.storage` changes (`onPapersChange`), held while an edit form, a dialog or a bulk
  action is in progress; no periodic reload. Sync status comes from `sync.js` as a
  `pm-sync-status` DOM event.
- **options** — preferences, custom PDF-title function, auto-tag rules, JSON/BibTeX
  import & export (the import from URLs also takes DOIs, resolved to their pages as for an
  agent's add), sync configuration. The sources picker (`ignoreSources`) is shared with the
  welcome page: `src/shared/js/sourcePicker.js` + `src/shared/html/source-picker.html`. Its
  changes are `{source: bool}` patches applied by the background, and every open picker
  re-renders on `ignoreSources` storage changes.
- **welcome** ([`welcome/welcome.js`](src/welcome/welcome.js)) — first-run page, opened by the
  background on install and from Settings > General > Welcome page: what gets recorded
  (static), a shortcut test (key caps from `chrome.commands.getAll()` `_execute_action`;
  waiting → "It works" on the popup's `popupOpened` message; "No shortcut set" when empty; Open
  browser shortcuts via `shortcuts.js` `openShortcutSettings`), the shared sources picker, and
  the theme switch (`[data-set-theme]`, wired by the top bar, writes `prefs.theme`). It
  writes nothing else.
- **bibMatcher** — a standalone tool: paste, choose or drop a `.bib` file; each preprint
  entry (any field mentioning `rxiv`: arXiv, bioRxiv, medRxiv, ChemRxiv) is looked up on
  DBLP → Semantic Scholar → Google Scholar → CrossRef → OpenAlex (`preprintMatching.js`,
  whose `isPreprintRecord` refuses a preprint's own record as its published version). Each
  proposed change is shown as a BibTeX diff to accept or reject; Copy / Download (Blob)
  replace only the accepted entries in the text as given (everything else, comments and
  `@string` included, byte for byte), after a warning dialog when some are not reviewed. It
  never writes the Memory or the prefs.
- **CrossRef contact email** — every CrossRef request (`tryCrossRef`, `fetchCrossRefDataForDoi`)
  carries `mailto=` from `crossrefMailto()` (`parsers.js`): the optional `crossrefEmail` setting
  (options page; an ordinary local-storage key, not a Credential), else the maintainer's address.

### `sync.js` — GitHub Gist synchronisation

**Location:** [`src/shared/js/utils/sync.js`](src/shared/js/utils/sync.js)
Optional cross-device sync via a private GitHub Gist using a user-supplied Personal
Access Token (`@octokit/request`). `getIdentifier` stamps writes with a per-device
`__syncId` so a device ignores its own echoes on pull: the background answers
`{ sameDevice: true }` and the page applies nothing (writing its Memory back would undo
what changed since it was read). `pushToRemote` is fired
after every storage write; pull/merge happens on init and popup connect.

### Supporting utilities

`data.js` (storage/migration/validation/prefs), `urls.js` (id resolution, and a DOI's
registered URL for adds without a tab),
`parsers.js` (DOM/JSON/BibTeX fetch helpers + DC meta-tag extraction),
`bibtexParser.js`, `files.js` (matching downloaded PDFs in `PaperMemoryStore/` via
the `downloads` API), `functions.js` (49 misc helpers incl. `miniHash`,
`sendMessageToBackground`), `miniquery.js` (a tiny jQuery-ish DOM helper).

## Key Workflow — automatic capture of a paper

1. User opens e.g. `https://arxiv.org/abs/2103.12345`.
2. WXT-injected **content script** runs `initSyncAndState`, pings the worker,
   computes `is = isPaper(url)`.
3. `is.arxiv` is true → `addOrUpdatePaper({url, is, prefs})`.
4. `parseIdFromUrl` → `ArxivSource.urlToId` → `Arxiv-2103.12345` (de-dup against
   `titleHashToIds` for an existing published version).
5. New id → `makePaper` → `ArxivSource.parse`, which asks the **worker** for the
   paper's title, authors and year (`fetch-arxiv-meta`: DataCite, else
   `export.arxiv.org/api/query`), and builds the `paper` and its BibTeX entry.
6. `initPaper` defaults fields, runs `autoTagPaper`, `validatePaper`.
7. The background saves it (`memoryOp`) → `pushToRemote`.
8. Async `tryPreprintMatch` queries CrossRef/DBLP/S2/OpenAlex to backfill the
   published venue/bibtex; a second save (`patch` operation) persists it.
9. Content-script callbacks show the "Saved to your Memory" notice (Undo = a `delete`
   operation) or, when parsing or the write failed, "Couldn’t save this paper" with Try
   again; the worker may rewrite the PDF tab title.

## Concurrency & Invariants

- **Concurrent writers.** Multiple tabs can parse or edit the same paper simultaneously.
  The Memory has one writer, the background: every change is an operation (`patch`,
  `visit`, `merge`, `retag`, `batch`, …) applied in one queue to the Memory as stored now
  (`runMemoryOp`), never a snapshot written back; a whole-Memory `replace` can be refused
  when `papersRevision` changed since it was prepared. Treat `state.papers` as a stale
  snapshot, never the source of truth at write time. `ignoreSources` is written the same
  way (`applyIgnoreSources`). `updateDuplicatedUrls` (not queued) re-reads
  `urlHashToId` before applying its change and writing the map back.
- **Agent writes** run one job at a time in `agentAccess.js`; before each job it re-checks
  that Agent access is on and the client still authorized. Each change to papers is one
  `agent` operation of the Memory's queue (background only: it carries a function), which
  checks the arguments, the note length and, for a deletion, ownership (an Own addition,
  or a Project addition for a client whose switch it reads then) on the papers as
  stored, in the same step that changes them, and refuses the change if the client was
  revoked or Agent access turned off since the job started. The `{ type: "memory" }`
  message route refuses `agent` operations and inline Memories, also inside a `batch`. An
  add's writes are the pipeline's `merge` / `visit` (carrying the agent fields) and `patch`;
  for a paper already stored, only that first write, which attaches it; then, for a paper
  the add created, an `agent` operation appends `Added by <client>: <reason>` to its note.
  A page's `patch`, `addTags`, `removeTags`, `release` (Mark as reviewed) or a `merge` that
  is the user's edit (the user reviewing a paper) releases the paper's Provenance
  (`releasedAt`, without the client id and session hash; `projectHash` stays, so it is
  still a Project addition); a `visit`, the pipeline's `merge` and
  `patch` (marked `enrichment`, as are the full-page Memory's Accept and Apply of a
  published version), the agent's own operations and `retag` keep it as it is. Two stored records of one
  paper merged into one (`reconcileRecords`: the pipeline's `merge` with `fromId`, the
  full-page Memory's `mergeRecords`) are released, without `projectHash`: one may be
  the user's; the record merged away's Deletion flag tag (`to-delete`) does not carry over
  (its reason stays in the note). `release`
  answers `changed: false`, and writes nothing, when there is nothing to release.
  The queue ignores `provenance` in a page's fields and papers, so no page operation sets or
  un-releases one (a whole-Memory `replace`, a restore from a backup file or a Gist pull or
  first sync, keeps the Provenance in the data it brings, which the user chose to load).
- **Pattern mutual exclusion** across sources is a hard invariant (test-enforced).
- **No top-level use of `functions.js` exports inside source modules** (TDZ — see
  the `base.js` constraint above).
- **`state` is per-realm.** Do not assume the popup's `state` reflects the content
  script's; reconcile through storage.

## Technical Stack

- **Build:** WXT 0.21 (Vite under the hood), Manifest V3 for Chrome and Manifest V2 for Firefox; a `build:manifestGenerated` hook renames `_execute_action` to `_execute_browser_action` for MV2.
- **Runtime libs:** `@octokit/request` (Gist).
- **Language:** plain ES modules (`"type": "module"`), JSDoc-typed, no TypeScript;
  `jsconfig.json` + `@pm`/`@pmu` path aliases.
- **Tooling:** Prettier; Mocha + jsdom + [cloakbrowser](https://github.com/CloakHQ/cloakbrowser)
  (source-level stealth Chromium, Puppeteer-core API) for the `test/test-*.js`
  suite (unit + headless-browser integration). `npm test` builds Chrome first
  (`pretest`) then runs Mocha. The cloakbrowser binary (~200MB) auto-downloads
  to `~/.cloakbrowser` on first use; CI caches it via `actions/cache`.
- **External APIs (no project backend):** arXiv, DataCite, OpenReview, GitHub Gist,
  CrossRef, DBLP, Semantic Scholar, OpenAlex, Google Scholar, the DOI Handle API (doi.org).
- **Permissions:** `activeTab`, `storage`, `unlimitedStorage`, `downloads`(+`.open`),
  `scripting`, `alarms`, `offscreen` (Chrome build only), optional `nativeMessaging` and
  `notifications` (requested together when Agent access is turned on; granted at install only in
  `WXT_PM_AGENT_TEST=1` test builds, set in the environment or a `.env` file, which
  `wxt zip` refuses; they also route the requests listed in the `agentTestNet` storage key to
  a test server, `src/entrypoints/background.js`), and `host_permissions: *://*/*`.
- **Docs site:** MkDocs Material (`mkdocs.yml`, `docs/`) published to papermemory.org. Site and Readme screenshots and web videos (walkthrough + feature loops) are generated from the real build with `node scripts/store-assets/build.mjs docs` (writes `docs/assets/`).

## Key Design Decisions

- **Stateless source classes over instances (Option A, per `base.js`).** Saved
  papers are plain objects (JSON in `chrome.storage`, runtime messages, and Gist
  sync), and the background (an MV3 service worker in Chrome) terminates frequently — so there is no long-lived
  "paper with methods" to hydrate, and prototype identity would be lost across
  every storage/message boundary anyway. Each source is therefore a stateless
  `BasePaperSource` subclass: dispatch is a name lookup in the registry followed by
  a static method call (`ArxivSource.parse`, …). That is one hash lookup per
  dispatch — the same cost order as the large `switch` statements it replaced —
  without the serialisation hazards of class instances.
- **Single registry array as the only edit point** for sources, with all lookups
  derived from it — minimises the surface area and footguns of adding a source.
- **Background worker as a fetch/permission broker** rather than a stateful server —
  keeps the architecture backend-free while sidestepping page CSP/CORS.
- **Storage-as-bus with a single background writer** (operations applied in one queue to
  the stored data) instead of a lock — concurrency control for an extension with no shared
  memory across realms.
- **Gist-based sync with device `__syncId` tagging** — zero project infrastructure,
  user owns their data and credentials.
- **Native messaging hub for local agents** instead of a listening port: the browser
  launches the native host, which holds one user-only Unix socket per Library, because
  nothing outside the browser can wake a sleeping service worker. Authorization,
  bounds and ownership are enforced at the extension's operation boundary, never in
  the host. See [ADR 0002](docs/adr/0002-native-messaging-hub-for-agent-access.md).
- **Two-phase enrichment** (fast parse + store, then async venue backfill) so
  the user gets immediate feedback while slow third-party lookups complete in the
  background.
