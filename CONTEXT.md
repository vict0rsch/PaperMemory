# PaperMemory

PaperMemory is a browser extension that recognizes academic papers on publisher pages and stores their metadata. This glossary fixes the vocabulary for how a visited page becomes a stored paper, and for how local AI agents access stored papers.

## Language

### Ingestion pipeline

**Source**:
A supported publisher whose pages PaperMemory understands, implemented as a class in `src/shared/js/utils/sources/`.
_Avoid_: provider, site, publisher (when referring to the code object)

**Detect**:
Deciding that a visited URL belongs to a **Source** (`isSourceURL` / `isPaper`), which gates whether parsing runs at all.
_Avoid_: match, recognize, identify

**Parse**:
A **Source**'s `parse(url)` building a paper's metadata, typically by fetching the **Abstract URL**'s DOM or fetching a Bibtex citation file.
_Avoid_: scrape, extract, read

**Store**:
Persisting the parsed paper (`addOrUpdatePaper` with `store: true`); the final stage, after which the **Completion meta** is injected.
_Avoid_: save, commit, persist (informally)

### Page shapes & signals

**Abstract URL**:
A **Source** HTML page describing the paper (metadata, bibtex), as opposed to the PDF file.
_Avoid_: landing page, html page

**PDF URL**:
The direct link to a paper's PDF file.
_Avoid_: download link, file url

**Parsing order**:
The sequence in which a paper's two URLs are visited during the storage test — `abs;pdf` (abstract first) or `pdf;abs` (pdf first).
_Avoid_: direction, mode

**Completion meta**:
The `meta[name='pm-complete-secret-html']` element the content script injects once paper processing has finished (the `done` callback of `addOrUpdatePaper`), used by the test harness to detect success. It fires even when nothing is stored (`store: false`, e.g. arXiv with `checkNoAuto` or `checkPdfOnly`); in the storage test's default configuration, finished processing means the paper was stored.
_Avoid_: done flag, marker

### Extension surfaces

**Memory**:
The set of papers a user has stored in PaperMemory; always capitalized.
_Avoid_: library, collection (except **Library**, the agent-facing term below)

**popup Settings**:
The Settings panel inside the popup (opened with `p`), holding the quick toggles.
_Avoid_: Popup Menu, menu, gear menu

**options page**:
The extension's full settings page in its own tab (`options.html`).
_Avoid_: Advanced Options, Settings page

**full-page Memory**:
The **Memory** shown in its own tab as a table with a detail pane and bulk actions.
_Avoid_: fullMemory, Memory page

**Possible duplicate**:
Two papers of the **Memory** that may be one paper: the same DOI, the same arXiv id, or the same title (case, punctuation, accents and articles aside) with years at most 3 apart when both are known. The **full-page Memory** lists them as pairs (papers linked through one another as one pair fewer than there are papers, each against the paper they all go into), each to merge into the paper it keeps or to set aside as _Not duplicates_, which the **Memory** keeps so the pair is not proposed again.
_Avoid_: duplicate (it is not certain), copy, twin

**PaperMemory block**:
The compact block PaperMemory adds to arXiv paper pages, showing the paper's **Memory** status and actions.
_Avoid_: arXiv enhancements, display

**welcome tab**:
The tab opened on first install to introduce PaperMemory and pick **Sources**.
_Avoid_: welcome page, onboarding

### Credentials

**Credential**:
A secret the user gives PaperMemory so it can authenticate to an outside service on their behalf: the GitHub token for Gist sync, the R2 access key id and secret for sync, a Semantic Scholar or OpenAlex API key. It stays in this browser profile and is sent only to its own service: never part of the **Memory**, an export, a backup or the remote copy, never shown back in its field, and never readable by agents or the ingest document.
_Avoid_: secrets store, vault, token (except GitHub's own term)

### Agent access

**Agent access**:
The opt-in PaperMemory setting that lets local AI agents read and write a **Library**.
_Avoid_: API, integration, agent mode

**Library**:
The Memory of one PaperMemory installation in one browser profile, addressed by agents through its `libraryId` and a human-readable label.
_Avoid_: profile, store, database

**Pairing request**:
An **MCP server**'s ask, on an agent's first PaperMemory call, to become a **Paired client** of a **Library**. Other **Agent sessions** of a client with the same name join it, and the user's one answer goes to all of them. It waits in PaperMemory, with no time limit, until the user clicks **Allow** or **Deny** under **Agent access**, or no **Agent session** waits for it anymore; PaperMemory opens no tab for it.
_Avoid_: pairing prompt, pairing tab, authorization

**Native host**:
The small local program the browser launches for PaperMemory while **Agent access** is on; the single hub every agent connects through to reach one **Library**.
_Avoid_: daemon, relay, companion, server

**MCP server**:
The `papermemory-mcp` program an agent client launches to talk to **Libraries** through their **Native hosts**.
_Avoid_: plugin, bridge, connector

**Paired client**:
An agent client (e.g. Claude Code, Codex) that the user has allowed once to access a **Library**, until the user revokes it.
_Avoid_: app, connection, user

**Revoke record**:
What a **Library** keeps of a **Paired client** the user revoked (which client, its name and when, for the user's recent revokes), so that PaperMemory can say that it was revoked, and when, to that client's agent and to the user.
_Avoid_: blocklist, ban (a revoked client may ask again)

**Agent session**:
The lifetime of one **MCP server** process for one **Paired client**, identified by an opaque random id the **MCP server** creates and never shows the agent.
_Avoid_: conversation, run, connection

**Project folder**:
The folder an **MCP server** process works for: the first MCP root the agent client reports, else the server's working directory. It determines the **Project**; the agent cannot change it through tool arguments.
_Avoid_: repo, workspace, project root

**Project**:
The bibliography a **Paired client** keeps for one **Project folder** across **Agent sessions**. There is no Project when the **Project folder** is the home directory, the filesystem root, inside `/Applications` or a temporary directory, or after the agent opts out.
_Avoid_: repo, workspace, collection

**Project key**:
The secret identifier of a **Project**: an HMAC of its **Project folder** path under a per-install salt, held by the **MCP server** and never shown to the agent; PaperMemory stores only its hash, so Project membership is per machine.
_Avoid_: project id, project name

**Project label**:
The human-readable name of a **Project**, defaulting to its **Project folder**'s name; the only Project property an agent may change, typically from a `PaperMemory project: <name>` line in the folder's `CLAUDE.md` or `AGENTS.md`.
_Avoid_: project name (ambiguous with **Project key**), title

**Project tag**:
The `proj-<slug>` tag PaperMemory adds to every paper added to or attached to a **Project**, fixed at the Project's first add or attach and never renamed by PaperMemory; the `proj-` prefix is reserved, so agents cannot apply such tags themselves.
_Avoid_: project label, folder tag

**Attach**:
Adding an existing paper to a **Project** (its **Project tag** and membership) without making it an **Own addition** or a **Project addition**. An agent's add of a paper already in the **Library** is an Attach too, with its tags and the **Review tag**, and counts a visit; the paper keeps its id, metadata and note.
_Avoid_: add, link, import

**Provenance**:
The record stored on a paper an agent added: which **Paired client**, hashes of its **Agent session** and **Project key**, the **Project label**, when, and the agent's stated reason. Once the user has **Reviewed** the paper it is released: it keeps the client's name, the **Project label** and the hash of the **Project key**, when and why, with the time of the release, and drops the client id and the **Agent session**'s hash. The reason is also visible in the paper's note, as the line `Added by <client>: <reason>` appended when the add stored it.
_Avoid_: origin, source (a **Source** is a publisher), audit log

**Own addition**:
A paper the current **Paired client** added in the current **Project**, in any **Agent session** (or, without a Project, in the current **Agent session**); the only papers an agent may delete, unless the user lets its client delete **Project additions**. It stops being one once the user has **Reviewed** it, which releases its **Provenance**.
_Avoid_: agent paper, my paper

**Project addition**:
A paper an agent (any **Paired client**, in any **Agent session**) added in a **Project**, **Reviewed** or not. A **Paired client** the user lets, with its switch on the **options page** (off by default), may delete the Project additions of the **Project** it works in. An **Attach** never makes a paper one; a paper merged with another stored record of it, or **Reviewed** before its **Provenance** kept the hash of its **Project key**, is not one either.
_Avoid_: project paper (any paper of the Project, attached ones included), agent paper

**Reviewed**:
A paper an agent added that the user has edited (its note, tags, favourite or fields) or marked reviewed in the **full-page Memory**, which releases its **Provenance** for good. Opening the paper, its published version replacing the preprint, or accepting that version's venue does not review it.
_Avoid_: opened, seen, read

**Review tag**:
The `review` tag PaperMemory forces onto every paper an agent adds, marking it as not yet looked at by the user.
_Avoid_: inbox, unread, pending

**Deletion flag**:
The `to-delete` tag plus a reason appended to the note, which an agent applies instead of deleting a paper it may not delete: neither its **Own addition** nor a **Project addition** its client may delete.
_Avoid_: delete request, trash

### Sync

**Sync writer**:
One PaperMemory installation in one browser profile that pushes its **Memory** to the remote copy; the only kind of program that writes it.
_Avoid_: device, client (a **Paired client** is an agent), agent

**Visit**:
One opening of a paper counted by a **Sync writer**, with its **Visit origin**; a paper's visit count is the total over all **Sync writers**.
_Avoid_: read, view, open (as a count)

**Visit origin**:
Whether a **Visit** came from the user's browsing (human) or from an agent's **Attach** (agent); visits counted before origins existed have an unknown origin.
_Avoid_: source (a **Source** is a publisher), provenance

**Automated write**:
A change to a paper that the user did not make: an agent's note line, tag, **Project tag** or **Deletion flag**, and the venue, year or BibTeX that PaperMemory fills in by itself. It never overrides an edit the user made that it had not seen: the user always wins.
_Avoid_: system edit, background update

**Deletion record**:
What the **Memory** keeps of a deleted paper (its id, when it was deleted, and whether the user or an agent deleted it) so that no **Sync writer** brings it back. It is never removed. Only something the user does later (opening or editing the paper) brings back a paper the user deleted; an **Automated write** never does. Any later change brings back a paper an agent deleted, and an agent's deletion never removes a paper **Reviewed** on another **Sync writer**. A deletion counts as the user's when the user allowed it: an agent deleting a paper already **Reviewed**, or a **Project addition** its client may delete, deletes it for the user; only an agent's deletion of its unreviewed **Own addition** counts as the agent's.
_Avoid_: tombstone, trash, **Deletion flag** (a request to delete, not a deletion)

**Restore**:
Making the **Memory** match a saved copy (a file), recorded as the user's edits and **Deletion records** dated at the restore, so it reaches every **Sync writer**; it deletes every paper of the **Memory** or of the remote copy that the saved copy lacks. A change made later on a **Sync writer** that had not seen the restore still syncs. The first sync of a **Sync writer** is never a Restore: it always merges.
_Avoid_: import, rollback, replace

**Merged id**:
The id of a paper merged away as a **Possible duplicate**, which the kept paper lists from then on; merging is the user's deletion of the merged-away paper. On every **Sync writer**, a visit, a tag, a **Project** add or an **Attach** that reaches the merged id goes to the kept paper instead; its note and fields never do. An edit made on a **Sync writer** that had not seen the merge brings the merged-away paper back as a **Possible duplicate**. When two **Sync writers** merged the same papers differently, the earlier merge wins. A **Restore** of a copy taken before the merge undoes it.
_Avoid_: alias, redirect, old id

## Relationships

- A **Source** owns the logic to **Detect**, **Parse**, and convert between an **Abstract URL** and a **PDF URL** (`toAbs` / `toPDF`).
- **Detect** → **Parse** → **Store** is a strict pipeline: each stage only runs if the previous succeeded.
- Finished processing triggers exactly one **Completion meta**, and in the storage test's default configuration that means the paper was stored; its absence (a test timeout) means the pipeline stopped at **Detect**, **Parse**, or **Store** — not necessarily **Parse**.
- The storage test visits both **Abstract URL** and **PDF URL** in each **Parsing order**; an order-dependent failure implicates the **Abstract URL**↔**PDF URL** conversion.
- Each browser profile with **Agent access** on has exactly one **Library** and one **Native host**; one **MCP server** can reach several **Libraries** and must name one when more than one is connected.
- A paper an agent adds goes through the same **Detect** → **Parse** → **Store** pipeline as a visited page; the **Review tag**, **Project tag** and **Provenance** are applied inside **Store**, with its first write (**Provenance** only when that write creates the paper); a paper that write creates then gets `Added by <client>: <reason>` in its note.
- If the paper is already in the **Library** (same id, a URL resolving to it, or a fuzzy match by title), the add is an **Attach**: the agent's tags, the **Review tag** and the **Project tag** are added, the paper keeps its id, metadata and note, and no **Provenance** is written, so it never becomes an **Own addition**.
- An **Agent session** belongs to exactly one **Paired client**; revoking the client ends all its sessions.
- A revoked client's next call to that **Library** sends a new **Pairing request** at once (listing several connected **Libraries** only tells it); with a **Revoke record**, its agent is told that the user revoked it, and when.
- Only a **Paired client** learns anything about what a **Library** holds, its number of papers included.
- A **Project** is shared by every **Paired client** working in the same **Project folder** (same **Project tag**), but **Own additions** stay per client: another client in the same Project can only put a **Deletion flag**, unless the user lets that client delete the Project's **Project additions**.
- Each **Library** is exactly one **Sync writer**; however many **Agent sessions** use it, they reach the remote copy only through that **Sync writer**. Agents without a **Library** (cloud agents) never write the remote **Memory**.
- Merging a kept paper into another paper hands its **Merged ids** on; only a **Restore** undoes a merge.
- A paper **Reviewed** on any **Sync writer** is **Reviewed** on all of them after sync, whatever the times: released **Provenance** is never restored. A paper that one **Sync writer** stored without **Provenance** (the user saved it) is **Reviewed** once merged with an agent's copy of it, and is no **Project addition**.
- Merging a **Possible duplicate** keeps one paper with the tags, notes, **Projects** and visits of both; like any two stored papers merged into one, its **Provenance** is released and it is no **Project addition**: one of the two may be the user's.

## Example dialogue

> **Dev:** "The PMLR storage test times out — is `parse` broken?"
> **Maintainer:** "A timeout only tells you the **Completion meta** never appeared, i.e. processing never finished, so in the default configuration the paper wasn't **Store**d. It could have failed to **Detect** or **Parse**. Here it failed only in `pdf;abs` **Parsing order**, so `parse` derived a bad **Abstract URL** from the **PDF URL**."

> **Dev:** "Claude Code added a wrong paper yesterday. Can Codex delete it today?"
> **Maintainer:** "No. It is Claude Code's **Own addition** in that **Project**, so a new Claude Code session in the same **Project folder** may delete it, but Codex, even in the same folder, can only put a **Deletion flag** on it, unless the user lets Codex delete that Project's **Project additions**."

## Flagged ambiguities

- "secrets store" was used for where API keys live — resolved: there is no separate store; a **Credential** is a setting of this browser profile that PaperMemory never puts in the **Memory**, exports, backups or the Gist, and never shows to agents. A **Paired client**'s pairing secret is not a **Credential**: the user does not provide it, and PaperMemory keeps only its hash.
- "save" vs **Store** — resolved: user-facing copy (UI, store listing, papermemory.org) says a paper is "saved to your **Memory**"; **Store** is the developer term for the pipeline stage (code, tests, contributing docs).
- "parse or detect" was used as if interchangeable — resolved: **Detect**, **Parse**, and **Store** are distinct pipeline stages, and a storage-test timeout does not pinpoint which one failed.
- "library" and "Memory" were both used for the stored papers — resolved: use **Memory** in the UI, user docs and everywhere a person is addressed; use **Library** only for the agent-facing endpoint, one browser profile's Memory addressed through its `libraryId` (`list_libraries`, the MCP server, the Native host, agent docs and code).
- "session" was used both for an agent conversation and for an **MCP server** process — resolved: an **Agent session** is one **MCP server** process; continuity across sessions comes from the **Project**, not from session names.
- "delete its own additions" — resolved: papers the same **Paired client** added in the same **Project** (any session), or in the same **Agent session** when there is no Project, and that the user has not **Reviewed** since; anything else gets a **Deletion flag**, except the **Project additions** of its **Project** for a client the user lets delete them.
- "project" was used both for the folder identity and for its display name — resolved: the **Project key** identifies it and only the **MCP server** knows it; the **Project label** is the editable display name.
- "workspace", "repo" and "project root" were used for where an agent works — resolved: that is the **Project folder**; "repository" keeps its plain git meaning.
- "not reviewed yet" could mean "has the **Review tag**" — resolved: the **full-page Memory**'s _Not reviewed yet_ filter lists the papers an agent added whose **Provenance** is not released (not **Reviewed** yet), whatever their tags; the **Review tag** is a tag like any other, and removing it is an edit.
- "reviewed" was taken to include opening a paper — resolved: only an edit or _Mark as reviewed_ makes a paper **Reviewed**; a visit, or the paper's published version replacing its preprint, leaves it an **Own addition**.
- "concurrency (multiple agents)" in sync — resolved: agents on one **Library** never conflict in sync, since their writes go through one **Sync writer**; sync concurrency means several **Sync writers**.
- "the project's papers" could mean every paper with the **Project tag** — resolved: a client the user lets may delete only the **Project additions** of its **Project**; an **Attach** never makes a paper one, since any paper of the **Memory** can be attached: attaching then deleting would let an agent empty the Memory.
