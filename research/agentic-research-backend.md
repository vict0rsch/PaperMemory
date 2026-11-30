# PaperMemory as an agentic research backend: merged research

Date: 2026-11-30. Merges three independent reports on "How can we turn PaperMemory (PM) into an agentic research backend, and should we?": **F** (Fable), **A** (Argon, Gemini 4 Argon), **X** (Astra, GPT-6 Astra Pro). It builds on `research/agentic-integrations.md` (#357) and does not revisit transports. The conflicts in §6 and every code reference the verdict depends on were re-checked against the code and primary pages on 2026-11-30.

Markers: **[V]** verified against the code (file:line) or a primary page someone fetched. **[S]** secondary source only, meaning a search-result summary, a directory listing or the prior research doc. **[I]** inference or design judgment. Provenance: **(all)**, **(F)**, **(A)**, **(X)**, and **(merge)** for something verified or corrected during this merge.

Evidence hygiene: A and X had a web *search* tool but no page-fetch tool. Their web citations are therefore downgraded to [S] unless F or this merge fetched the page. During the merge, the Paperpile, Undermind, OpenAlex, scite, Edison Kosmos and GitHub Gist pages were fetched, and they are [V] (merge).

---

## Executive summary

- **Verdict (all): go, with a narrow scope.** PM should become the user's **personal research memory and citation ground truth**. Agents reach it through the local MCP server, and it sits *beside* global corpus services. It should not become a corpus, a full-text RAG store, a general agent memory or an autonomous-science platform. [I]
- **Where the reports draw the boundary differently:**
  - **F** stops at reading signals plus a vetted bibliography and a review inbox. It says not to build full text or embeddings: hand DOIs and arXiv ids to corpus services instead.
  - **A** adds abstracts, a `localPdfPath` so local agents can read PDFs themselves, and a read-only cache that works while the browser is closed.
  - **X** goes furthest. It wants bounded, **source-linked research observations** (who claimed what, about which version, with which passage), plus *optional* local full-text indexing in a companion process, gated by a user pilot.
  - **Merged position:** do F's scope now and A's cheap additions next. Treat X's observations and full text as a conditional second stage that only goes ahead if a pilot shows demand (§5).
- **PM's real differentiator (all):** passive capture of the papers the user opens on 31 academic Sources, with visit counts and dates. It also has per-repository Projects whose key the model cannot forge, and provenance plus a review state for agent additions. No checked competitor combines these. [V for the mechanisms, I for "no competitor"]
- **Agents cannot see that differentiator today (all).** `paperSummary` returns no `count`, `lastOpenDate`, `favorite`, `doi` or BibTeX `key` (`src/shared/js/utils/agentOps.js:293-314`). Search is an unranked substring AND-match over six fields, sorted by `lastOpenDate` (`agentOps.js:324-339`). [V]
- **PM holds metadata, not content (all).** It stores no abstract, full text, embeddings or citation graph (`src/shared/js/utils/data.js:778-955`), and migration `m10000` strips abstracts from BibTeX (`data.js:230-236`). [V]
- **"Opened" is not "read" (X, verified in merge).** An agent's add of a paper already in the Library counts a visit (`CONTEXT.md:128`; `src/shared/js/utils/memoryQueue.js:311-314`). So agent activity already inflates the signal PM would sell as human attention. [V]
- **The landscape filled in during 2026 (all).** Ai2 Asta, OpenAlex, alphaXiv, Elicit, scite, Consensus, Undermind and Lacuna ship agent access to a global corpus. Zotero (local, through community MCP servers), Readwise, alphaXiv and Paperpile (limited beta) ship agent access to a personal library. "Research agents have no persistent library" is no longer a true market thesis (X). [V/S, §2]
- **Three blockers come before new features (F, X):**
  - The agent tools are macOS-only (`agent/src/install.mjs:15-18`) and not on npm.
  - Read access covers the whole Memory for every paired client (`Readme.md:78`).
  - Cloud agents cannot reach PM.

  [V]
- **One privacy correction (X, verified in merge):** the sync "private Gist" is a *secret* Gist (`public: false`, `src/shared/js/utils/sync.js:133`). GitHub says anyone who has the URL can read it. Richer research memory should not go into the existing sync by default. [V]

---

## 1. What "agentic research backend" means here

The reports converge on four kinds of memory a research agent might need (X, adopted by the merge). PM's role in each is:

| Kind | Example | PM today | Merged recommendation |
|---|---|---|---|
| Bibliographic records | "Which papers are in this project, with clean BibTeX?" | Yes | Own it |
| Human context and judgments | "What did the user open often, star, annotate?" | Stored, not exposed; notes are one free-text string | Own it; expose it; separate human from agent text |
| Source evidence | "Which passage supports this claim?" | No | Conditional (X), via links to readers, not a PM PDF pipeline |
| Execution state | Agent plans, intermediate thoughts, run artifacts | No | Leave to the harness (Letta, LangGraph, files) |

---

## 2. Landscape (late 2026)

### 2.1 Merged comparison table

| System | What it gives agents | Local / hosted | Personal / global | Gap relevant to PM | Evidence |
|---|---|---|---|---|---|
| **PaperMemory today** | 15 MCP tools: `list_libraries`, `connect`, `get_project`, `set_project`, `search_papers`, `get_paper`, `list_tags`, `add_paper`, `attach_paper`, `list_project_papers`, `export_bibtex`, `add_tags`, `append_note`, `flag_for_deletion`, `delete_paper` | Local (extension + native host + stdio MCP) | Personal | No abstract or text; reading signals not exposed; macOS only; browser must run | [V] `agent/src/serve.mjs:505-617` (merge: F said 14 tools, A said 13) |
| **Zotero + community MCP** (`54yyyu/zotero-mcp`, `cookjohn/zotero-mcp`) | Keyword, full-text and semantic search; PDF text and pages; annotations; notes; collections; BibTeX; add/edit/delete; optional scite and retraction data. Writes through Zotero 10's authorized local API | Local desktop app + local server | Personal and group | Capture is deliberate (connector click), so there is no passive trail; no per-paper agent provenance or review queue found. Local API reads are unauthenticated | [V] (F: zotero-mcp README); Zotero local API [S] |
| **Paperpile** | REST API, CLI, agent plugin, remote MCP; find/save papers, full-text search, notes, folders, labels | Hosted | Personal + discovery | Limited public beta (published 2026-10-13, updated 2026-11-12); account required | [V] (merge) https://paperpile.com/h/agent-plugins-mcp-beta/ |
| **Readwise / Reader** | Hybrid full-text and vector search over highlights and documents; create/update/delete; tags; reading stats | Hosted | Personal (general reading) | No paper model: venue, BibTeX, preprint vs published | [V] (F) https://readwise.io/mcp |
| **Mendeley** | Community MCP over the cloud API: library, catalog, annotations, BibTeX | Local bridge to hosted API | Personal + catalog | Community, not official | [S] |
| **alphaXiv** | 25 tools: discovery, paper text or AI report, page-level PDF QA, GitHub code reading, library folders ("Want to read", "Reading", "Completed"), notes | Hosted (OAuth or API key) | Both | arXiv-centred; does not see reading outside alphaXiv; AI reports must not be mistaken for source text (X) | [V] (F) https://alphaxiv.org/docs/mcp |
| **Ai2 Asta / Semantic Scholar** | Paper and citation lookup, relevance search, snippet search over full text | Hosted (API key) | Global | No personal layer | [V] (F) https://allenai.org/asta/resources/mcp |
| **OpenAlex** | Official hosted MCP: work search (keyword and semantic), reference resolution, citations, author analysis | Hosted | Global | No personal library; does not fetch PDFs (X) | [V] (merge) https://help.openalex.org/access/connector/; tool counts and corpus size [S] |
| **Elicit** | Search over papers and trials; Reports API; systematic-review API; sessions, artifacts, collections | Hosted, paid plans | Global + workspace | A workflow product, not a reference memory | [V] (F) Elicit API/MCP blog; v2 details [S] (X) |
| **Consensus** | Hosted MCP, claim-level search, Threads, collections | Hosted | Global + collections | — | [S] (docs page blocked by a bot check during merge) |
| **scite** | Hosted MCP (`api.scite.ai/mcp`): Smart Citations (supporting / contrasting), collections | Hosted | Global + collections | Citation stance is not proof of a claim (X) | [V] (merge) https://docs.scite.ai/mcp/overview |
| **Undermind** | Hosted MCP: deep search, paper reading, persistent workspaces | Hosted (OAuth) | Global + workspace | — | [V] (merge) https://www.undermind.ai/mcp. F found nothing in its own searches; resolved |
| **Lacuna (Tiptree)** | Read-only ML/AI knowledge graph: papers (full text view), directions, authors, benchmarks | Hosted | Global, ML/AI only | No personal layer, no citation graph | [V] (F, from the server's own MCP instructions) |
| **arXiv / multi-source OSS MCPs** (`blazickjp/arxiv-mcp-server`, `openags/paper-search-mcp`) | arXiv source/LaTeX reading, federated search | Local | Global + local cache | No reading history or curation | [S] (A) |
| **PaperQA2 (FutureHouse)** | Local folder of PDFs → full-text index + embeddings → cited answers; answers persisted under `PQA_HOME` | Local code, hosted models by default | A folder, not a curated library | No capture, tags, notes or reading history. A natural *consumer* of PM's PDF paths | [V] (F) PaperQA README |
| **AI-scientist systems** (Sakana AI Scientist v2 and Agentic Scientist, Agent Laboratory, Google AI co-scientist, Edison Kosmos) | Literature through Semantic Scholar/OpenAlex/arXiv; run-scoped memory; Edison Kosmos uses structured world models fed by many agent trajectories | Mixed; Edison Kosmos is a hosted platform | Run- or goal-scoped | Do not read the human's ongoing library. PM could seed ideation, not host world models (X) | AI Scientist v2 [V] (F); Kosmos [V] (merge) https://edisonscientific.com/news/announcing-kosmos; others [S] |
| **Agent memory layers** (Mem0, Letta, Zep/Graphiti, LangGraph stores, Basic Memory) | Untyped facts, state blocks, temporal graphs, checkpoints | Mixed | Agent/user memory | No paper entity, bibliographic identity or human curation | [S] (all) |

### 2.2 What the landscape implies

1. **Global corpus access is a commodity (all).** An agent that wants "papers about X" will never need PM for it. [V/S]
2. **Persistent personal research state also exists elsewhere (X).** Elicit, Undermind, Consensus and alphaXiv keep workspaces; Zotero and Paperpile expose libraries. PM's claim is narrower: the user's *cross-tool* history and judgments, owned locally, outliving any one agent vendor. Demand for that specifically is unknown. [V/I]
3. **Citations are where agents fail measurably (F).** One 2026 study reports 3 to 13% hallucinated citation URLs across models and deep-research agents (arXiv 2604.03173). Definitions differ between studies. [S]
4. **The cheapest competitor is not a product (X).** A coding agent with `references.bib`, Markdown notes and downloaded PDFs is a portable baseline. PM must beat it on automatic capture, identity reconciliation and safe human review, not on tool count. [I]

---

## 3. PM's strengths and weaknesses (code-checked)

### 3.1 Strengths

| Strength | Evidence | What it buys agents |
|---|---|---|
| Passive capture on 31 academic Sources plus a website fallback | `src/shared/js/utils/sources/index.js`; content script `src/content_scripts/content_script.js:570-600` (X) | Papers the user encountered but never filed; no clipping |
| Visit trail | `count`, `addDate`, `lastOpenDate`, `favorite`, `favoriteDate` in `validatePaper` (`data.js:778-955`; `count` at 845, `lastOpenDate` at 884) | A familiarity prior no corpus has, with the caveats in 3.2 |
| Preprint → publication matching | Google Scholar, Semantic Scholar, CrossRef, DBLP, OpenAlex (`src/shared/js/utils/preprintMatching.js:566-606`) | Exported BibTeX cites the published venue, a common failure of LLM bibliographies |
| Duplicate detection | Same DOI, arXiv id, or normalised title within 3 years (`src/shared/js/utils/duplicates.js`; `CONTEXT.md`) | Basis for a reliable "already in the library?" check |
| Projects the model cannot forge | Project key = HMAC of the folder path under a per-install salt, computed in the MCP server (`agent/src/serve.mjs:196-214`) | Per-repo bibliographies; prompt-injected agents cannot claim another project |
| Provenance and review | Forced `review` tag, required `reason`, `provenance` released on user review (`agentOps.js:475`; `CONTEXT.md:145-182`) | Agent additions stay distinguishable and reversible until the human accepts them |
| Bounded, authenticated operations | Pairing; reads authenticated too; 30 mutations/min, 20,000-char notes, 900,000-byte export (`agentOps.js:11-13`); 1 MiB frames (`agent/host/host.mjs:11`, `src/background/agentAccess.js:55`) | Safer than Zotero's unauthenticated local reads |
| Error sanitization | Remote page and exception text never reaches the model, only fixed error codes (A: `agentIngest.js` `addFailure`, `serve.mjs` `errorText`) | One prompt-injection channel closed |
| Local-first, cross-browser | `chrome.storage.local` with `unlimitedStorage` (`wxt.config.js:103`); Chrome MV3 and Firefox MV2 | No account, nothing to host. Not "no external traffic": enrichment and sync call third parties, and agents forward results to their model provider (X) |

### 3.2 Weaknesses

| Weakness | Evidence | Consequence |
|---|---|---|
| Reading signals hidden from agents | `paperSummary` (`agentOps.js:293-314`); `get_paper` adds only BibTeX and note (`src/background/agentAccess.js:356-361`) | The differentiator is invisible |
| No abstract, text, embeddings, citation graph | `validatePaper` (`data.js:778-955`); `m10000` (`data.js:230-236`); no PDF parsing or vector code in `src/` or `agent/src/` (F, X) | PM answers "what is in my library", never "what does it say" |
| Shallow search | Substring AND-match over title, author, note, tags, id, venue; sorted by `lastOpenDate` (`agentOps.js:324-339`); popup filters (`t:`, `y:`) not supported over MCP (A) | Topic queries miss papers with different wording |
| Visit ≠ read, and agents inflate it | Agent attach counts a visit (`memoryQueue.js:311-314`; `CONTEXT.md:128`) | Agents must treat `count` as a weak prior, and agent use degrades it |
| Free-text notes mix authors | `append_note` concatenates into one string (`agentOps.js:251`); user notes, `Added by <client>`, `[to-delete]` all share it (A, X) | No clean place for attributed agent claims |
| Whole-library reads | "the agents you allow can read your whole Memory" (`Readme.md:78`) | Exposing reading history widens what any paired client learns |
| macOS only, browser-bound | `agent/src/install.mjs:15-18`; host dies with the browser (`research/spike-findings.md`) | Most users and all cloud agents excluded |
| Projects are per machine | Salted HMAC of the local path | A project bibliography does not follow the user across machines or worktrees |
| Whole-object writes and sync | Every queued mutation persists the `papers` map; Gist sync pushes and pulls whole snapshots, last writer wins (`memoryQueue.js`; `sync.js`) | Bulky per-paper data slows every write and every sync |

### 3.3 Documentation drift found while merging

- `system-architecture.md:19` still says PM "discovers code repositories". The options page says "PaperMemory no longer looks code up automatically" (`src/entrypoints/options/index.html:511-516`). The brief given to the three models repeated the stale claim (X). [V]
- `research/agentic-integrations.md` recommends WebSocket first; ADR 0002 and the implementation chose native messaging, and ADR 0002 is still `status: proposed` (X). [V]

Neither is fixed here. This document is research only.

---

## 4. Fit

### 4.1 Jobs PM is uniquely good at (all agree unless marked)

1. **Seen-before filter.** A discovery agent finds 80 candidates elsewhere, asks PM in one batch call which the user has and how familiar they are, and reports only what is new. Needs a batch lookup and exposed signals. [I]
2. **Citation ground truth.** A writing agent cites only keys that resolve in the project's PM bibliography and gets published-venue BibTeX. Anything else goes through `add_paper` into the review queue. Mostly works today. [V/I]
3. **Reviewed inbox.** Agents leave "papers you should look at, and why". The human decides. The mechanism exists. [V]
4. **Project continuity across agents.** Claude Code, Codex and Cursor sessions share one project bibliography on the same machine. [V]
5. **Bridge from browser to repository (A).** A paper read in the browser, with its code link if the user added one, is immediately available to local coding agents. [V]
6. **Reusable, attributed observations (X, conditional).** "Why was this paper accepted or rejected for this project?" works only after step 7 in §5. [I]

### 4.2 Leave to others

| Job | Leave it to |
|---|---|
| Topic discovery, citation graphs | Asta/Semantic Scholar, OpenAlex, alphaXiv, Lacuna |
| Full-text QA, claim extraction | alphaXiv, Asta snippets, PaperQA2, Zotero MCP |
| Systematic reviews, evidence grading | Elicit (personal browsing is selection-biased, X) |
| Autonomous-science world models, experiment state | Edison Kosmos, Sakana and similar systems |
| General conversational memory | The harness, Letta, Mem0, LangGraph, project files |
| Team or cloud-always-on libraries | Zotero groups, Paperpile, hosted services |

---

## 5. What it would take: merged roadmap

Effort and risk are estimates [I]. "Conflict" names a clash with PM's constraints: client-side only, no PM backend, extension storage.

### Must (narrow scope; no storage-format or sync change)

| # | Step | Effort | Risk | Conflict | Support |
|---|---|---|---|---|---|
| 1 | **Ship what exists.** Publish `papermemory-mcp` to npm, settle ADR 0002, add Linux and Windows host registration and IPC | Medium–high (Windows) | Medium | None | F, A, X |
| 2 | **Scoped read grants before richer reads.** Per paired client: project papers only vs whole Memory; reading signals on/off; notes on/off. Enforced in the extension's operations, not in tool descriptions | Medium | Low | None | F, X |
| 3 | **Expose the reading trail and identity.** Add `count`, `lastOpenDate`, `favorite`, `doi`, `key`, `source` to the summary. **Going forward, record the origin of each visit (human browsing vs agent) and count them separately.** Do not backfill origin for old visits | Low–medium | Low (privacy handled by step 2) | None | F, A, X (origin split from X) |
| 4 | **Filters, ranking, batch reads.** Structured filters (tags, year, favorite, reviewed, origin, sort). Field-weighted lexical ranking in pure JS. A batch `get_papers`, and a batch "do I have these?" lookup by DOI, arXiv id, URL or title that reuses the duplicate rules | Low–medium | Low | None | F, A, X |
| 5 | **Citation tools.** `export_bibtex` for any id list or tag. A check tool: which cite keys in a draft resolve, which are preprints with a known published version, which are unknown. Expose `findPublished` (`preprintMatching.js:601-606`) as an on-demand upgrade, and `findDuplicates` as a check | Low–medium | Low | None | F, A |
| 6 | **Rewrite the agent skill around these jobs**: seen-before filter, cite only from the library, leave for review | Low | Low | None | F |

### Should (after a short user pilot, X's "investment gate")

Before steps 7 and later, run X's pilot. Pick three jobs on consented or synthetic libraries: recall a vaguely remembered paper, resume another agent's project, and write a short answer with supported citations. Compare current PM MCP, Zotero MCP, and plain files with BibTeX. Stop the expansion if the gain is small. [I]

| # | Step | Effort | Risk | Conflict | Support |
|---|---|---|---|---|---|
| 7 | **Attributed agent observations.** A small per-paper list (author kind and client, date, project hash, kind such as summary or relevance, text, optional source locator), kept apart from the user's `note`, with the same provenance and release rules | Medium | Medium (memory poisoning across agents) | Mild: larger `papers` object in sync | F (annotations), X (observations, with locators) |
| 8 | **Abstracts, stored outside `papers`.** Capture during parsing where the page already has it. Keep it in a separate local key that is not synced, and refetch lazily | Medium (incremental per Source) | Medium (publisher text is attacker-controllable) | Mild: reverses `m10000`'s intent (§6.1) | F, A |
| 9 | **`localPdfPath` in `get_paper`**, behind a grant from step 2. Local agents or PaperQA2 read the file themselves; PM ships no parser | Low–medium | Medium (paths reveal local layout) | None | A; X agrees on "reuse existing readers" |
| 10 | **Cloud-agent path through the Gist.** Document the sync file as a read contract and add an inbox for proposals. Only after the user is told the Gist is secret, not private, and only for non-sensitive fields | Low (read), medium (inbox) | Medium–high | Requires Gist sync on | F, A; X warns a Gist is not a safe queue |

### Won't (or only with an explicit constraint decision)

| # | Step | Why not | Support |
|---|---|---|---|
| 11 | Full text and embeddings inside the extension | Megabytes per paper in a whole-object store, 1 MiB frames, Firefox has no offscreen document, store-review weight | all |
| 12 | A stateful index in the companion process | Possible later (X: one optional local index per Library, SQLite + FTS). It breaks ADR 0002's "the host only forwards" rule unless it is a separate sidecar, so it needs its own ADR and only goes ahead if the pilot shows demand | X (conditional), F and A against for now |
| 13 | Read-only mirror in `~/.papermemory/cache/` for browser-off reads | See §6.2 | A for, X cautious, merge against for now |
| 14 | Hosted endpoint, OAuth relay, team tenancy | Direct conflict with "no backend" | all |
| 15 | Citation graph or relations store | Duplicates Semantic Scholar/OpenAlex | F, A |

### Security criteria for every step (all)

- Treat titles, abstracts, notes, PDF text and *other agents' output* as untrusted data. Return user-written and agent-written text in separate, labelled fields.
- Test persistent injection: plant an observation in one session and check that it cannot widen grants, approve itself, delete protected papers or export the Library in another session (X).
- Keep writes add-and-append: no overwrite of user fields, deletion only of an agent's own unreviewed additions, forced `review` tag, rate limits.
- No new credentials. Agents never see the Gist token through PM.

---

## 6. Conflicts and how they were resolved

### 6.1 Storing abstracts

F asked why `m10000` removed abstracts before re-adding them. A and X treat abstracts as a plain must-have. Checked: commit `1e6134a2` (2023-12-06, "⚰️ (data): Remove abstracts") deletes the `abstract` field from stored BibTeX in the same migration that fixes ACM keys. The commit records no reason. **Resolution:** abstracts stay a *should*. Store them outside `papers` and outside sync, so BibTeX exports and Gist size are unaffected whatever the original reason was. Ask the maintainer to confirm. [V commit, I resolution] (merge)

### 6.2 A read-only cache in `~/.papermemory` (A)

ADR 0002 says "The Native host only forwards... never inspects" requests (`docs/adr/0002-native-messaging-hub-for-agent-access.md:271-276`). A cache written by the host breaks that. A cache written by the MCP server puts a second copy of the whole Memory on disk outside the extension's grants, and keeps it after revocation. X asks that any offline cache label its revision and handle revocation. **Resolution:** against for now. Revisit only with an ADR that defines scope (granted fields only), revocation (delete on unpair) and freshness. [V ADR, I resolution] (merge)

### 6.3 `localPdfPath` and full text

A wants PDF paths exposed. F says not to build full text at all. X allows optional local full text through a companion. Checked: `findLocalFile` uses `chrome.downloads.search` (`src/shared/js/utils/files.js:14`), so the path is known only inside the extension, and only for PDFs downloaded to `PaperMemoryStore/`. **Resolution:** exposing a path is cheap and fits all three positions, because PM ships no parser and only returns a pointer. Gate it behind a grant (step 9). A PM-owned text index stays *won't* until the pilot. [V code, I resolution] (merge)

### 6.4 Gist privacy

X says secret Gists are readable by anyone with the URL. Checked: `sync.js:133` creates the Gist with `public: false`. GitHub's docs say "Secret gists aren't private. If you send the URL of a secret gist to a friend, they'll be able to see it." **Resolution:** X is right. Docs that call it a "private Gist" overstate it, and observations, abstracts and reading history should not go into sync by default. [V] (merge)

### 6.5 Does agent Attach inflate `count`?

X says yes, F asked. Checked: `CONTEXT.md:128` says an agent's add of a stored paper "counts a visit". `memoryQueue.js:311-314` applies `visit(base)` when `op.visit` is set, and the ingest path sets `visit: true` (`src/shared/js/utils/paper.js:437-500`). **Resolution:** yes. Step 3 records visit origin from now on. Legacy counts stay mixed and are labelled that way. [V] (merge)

### 6.6 Smaller corrections

- **Tool count.** F said 14 tools and A said 13. There are 15 (§2.1). [V] (merge)
- **Line numbers.** A placed `paperSummary` at `agentOps.js:247` and `searchPapers` at `:273`. They are at 293 and 324. A also cited `MAX_MESSAGE_BYTES` at `agentAccess.js:28`; it is at 55. [V] (merge)
- **Kosmos.** A's `github.com/jimmc414/Kosmos` is a third-party "implementation and adaptation to be driven by Claude Code", based on the Kosmos paper (arXiv 2511.02824). It is not Edison's system. Edison's Kosmos is a hosted platform built on structured world models. A's claims about `.literature_cache` pickles and Neo4j describe the third-party repository only and are dropped. [V] (merge, `gh api repos/jimmc414/Kosmos`; edisonscientific.com)
- **Undermind and Paperpile.** F could not find either. Both have MCP pages, fetched during the merge (§2.1). [V] (merge)
- **Code discovery.** The brief's "discovers code repositories" is stale (§3.3). [V] (X, merge)
- **Storage quota.** `unlimitedStorage` is granted (`wxt.config.js:103`), so the binding limits are write amplification, 1 MiB frames and sync size, not Chrome's 10 MB quota (X). [V]

---

## 7. Open questions for the maintainer

1. **Expose reading signals at all?** It is the core of the narrow scope and a privacy decision. Should exposure be on by default?
2. **Why did `m10000` remove abstracts?** Export cleanliness, storage or sync size? This decides how step 8 is built.
3. **Demand.** Do PM users want more than the shipped add/tag/search? Would you run the step-7 pilot, and with whom?
4. **Platform priority.** macOS local agents only, or Linux/Windows and cloud agents first? This orders steps 1 and 10.
5. **Observations or links only?** Should PM own attributed agent observations (step 7), or only link to Zotero and project files (cheaper, X)?
6. **Project portability.** Should a project follow the user across machines and worktrees? Today the per-machine key is deliberate.
7. **Real library sizes.** Paper counts and Gist sizes for heavy users. They are unknown and decide whether steps 7 and 8 are safe for sync.
8. **Documentation drift.** Fix `system-architecture.md:19` (code discovery) and the "private Gist" wording in a separate task?

---

## Sources (accessed 2026-11-30)

### Code and repository (all [V])

- `src/shared/js/utils/agentOps.js:11-13, 251, 293-314, 324-339, 475`
- `src/shared/js/utils/data.js:230-236, 778-955` (845 `count`, 884 `lastOpenDate`); commit `1e6134a2`
- `src/shared/js/utils/memoryQueue.js:276-314`
- `src/shared/js/utils/paper.js:389-500`
- `src/shared/js/utils/preprintMatching.js:566-606`
- `src/shared/js/utils/duplicates.js`
- `src/shared/js/utils/files.js:14`
- `src/shared/js/utils/sync.js:72-84, 133`
- `src/shared/js/utils/sources/index.js`
- `src/background/agentAccess.js:55, 356-361`
- `src/content_scripts/content_script.js:570-600`
- `src/entrypoints/options/index.html:511-516`
- `agent/src/serve.mjs:196-214, 460, 505-617`
- `agent/src/install.mjs:15-18`
- `agent/host/host.mjs:11`
- `wxt.config.js:103`
- `Readme.md:78`
- `CONTEXT.md:124-182`
- `system-architecture.md:19`
- `docs/adr/0002-native-messaging-hub-for-agent-access.md:271-276`
- `research/agentic-integrations.md`, `research/spike-findings.md`

### Web, fetched (by F, or during the merge) [V]

- alphaXiv MCP: https://alphaxiv.org/docs/mcp (F)
- Zotero MCP README: https://raw.githubusercontent.com/54yyyu/zotero-mcp/main/README.md (F)
- Ai2 Asta: https://allenai.org/asta/resources/mcp (F)
- Elicit API and MCP: https://elicit.com/blog/the-elicit-api-and-mcp-powering-autonomous-research-engines (F)
- Readwise MCP: https://readwise.io/mcp (F)
- PaperQA2: https://raw.githubusercontent.com/Future-House/paper-qa/main/README.md (F)
- AI Scientist v2: https://raw.githubusercontent.com/SakanaAI/AI-Scientist-v2/main/README.md (F)
- Paperpile beta: https://paperpile.com/h/agent-plugins-mcp-beta/ (merge)
- Undermind MCP: https://www.undermind.ai/mcp (merge)
- OpenAlex connector: https://help.openalex.org/access/connector/ (merge)
- scite MCP: https://docs.scite.ai/mcp/overview (merge)
- Edison Kosmos: https://edisonscientific.com/news/announcing-kosmos (merge)
- GitHub secret Gists: https://docs.github.com/en/get-started/writing-on-github/editing-and-sharing-content-with-gists/creating-gists (merge)
- `jimmc414/Kosmos` repository description via the GitHub API (merge)

### Web, secondary only [S]

- Consensus: https://docs.consensus.app/core-features/mcp (blocked by a bot check during merge)
- Mendeley MCP: https://pypi.org/project/mendeley-mcp/
- Semantic Scholar API: https://www.semanticscholar.org/product/api
- Elicit API v2 details: https://docs.elicit.com/
- Undermind reference: https://www.undermind.ai/mcp/reference
- Sakana Agentic Scientist: https://pub.sakana.ai/agentic-scientist/
- Google AI co-scientist: https://research.google/blog/accelerating-scientific-breakthroughs-with-an-ai-co-scientist/
- Agent Laboratory: https://github.com/SamuelSchmidgall/AgentLaboratory
- OpenScholar: https://allenai.org/blog/openscilm
- Anthropic multi-agent research: https://www.anthropic.com/research/multi-agent-research-system
- OpenAI MCP guide: https://developers.openai.com/api/docs/mcp
- Letta, Mem0, Graphiti, LangGraph docs (as cited by X)
- Anthropic containment: https://www.anthropic.com/research/how-we-contain-claude
- arXiv MCP servers and the hyperresearch.ai guide (as cited by A)
- Citation hallucination: https://arxiv.org/abs/2604.03173
- Zotero local API: as recorded in `research/agentic-integrations.md` §2
