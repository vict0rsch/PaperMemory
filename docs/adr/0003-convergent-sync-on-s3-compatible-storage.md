---
status: proposed
---

# Convergent sync of the Memory, on S3-compatible storage the user brings

Sync today pushes and pulls the whole **Memory** to a secret GitHub Gist, a pull replaces the
local **Memory**, and the only merge (`mergePapers({syncMerge: true})`, first sync only) adds
visit counts, concatenates notes and appends tag lists, so repeating it inflates them. We want
sync to hold up with more data, more frequent writes and more **Sync writers**, and the
**Visit** trail to be trustworthy enough to expose to agents. We decided that every **Sync
writer** merges with one convergent merge (the same result whatever the order, grouping or
repetition of merges), that the remote copy is one gzipped file on S3-compatible storage the
user brings (Cloudflare R2 documented by default), and that Gist sync is removed. Decided in a
`/grill-with-docs` session (2026-11-30 → 2026-12-11), from `research/agentic-research-backend.md`
and `research/backend.md`, which this ADR supersedes where they disagree.

## Decisions

1. **Writers.** Only PaperMemory installations write the remote copy, one **Sync writer** per
   **Library**. Agents on one **Library** never conflict in sync: the memory queue already
   serializes their operations. Cloud agents never write the remote **Memory**; if they ever
   propose papers, it is through a separate inbox that a **Sync writer** pulls into the review
   queue.
2. **Visits.** Counters per **Sync writer** and per **Visit origin** (human, agent); a merge
   keeps each counter's maximum; the visit count is their sum. Pre-existing counts go to an
   unknown-origin bucket, never backfilled. `lastOpenDate` merges as the latest, `addDate` as
   the earliest. The writer id is the existing `__syncId`.
3. **Single-value fields** (title, venue, year, note, favorite, code link, BibTeX, …): each
   field carries its last edit time; the most recent edit wins, ties broken deterministically
   by comparing the values. Notes included: concurrent edits of one note between syncs keep the newer one.
   Enrichment counts as an edit. Fields without an edit time count as edited at 0. Device
   clocks are trusted.
4. **Tags and Project memberships** (`projectHashes`): one add time and one remove time per
   element; present when its last add is newer than its last remove. Removal entries are kept
   forever. The stored `tags` stays the array of present tags.
5. **Deletions.** A **Deletion record** (id, time, deleted by the user or an agent), kept
   forever. A paper changed after its deletion (edit, tag, visit) comes back.
6. **Review beats agents.** Released **Provenance** is never restored by a merge, and an
   agent's deletion never removes a paper **Reviewed** on another **Sync writer**, whatever
   the times. Human and agent docs must state this, and that an agent's view may lag.
7. **Merged ids.** A paper kept by a **Possible duplicate** merge lists the **Merged ids** of
   the papers merged into it, a list that only grows and passes on when the kept paper is
   itself merged away. A merged-away paper is never restored while a paper lists its id; its
   later tags, **Projects**, **Visits** (kept under its id inside the kept paper) and note
   (appended) go to the kept paper, its metadata never does. On every **Sync writer**, a visit,
   add or **Attach** of a merged id resolves to the kept paper.
8. **Restore.** Replacing the **Memory** (a file restore, the first sync's "use remote" or
   "use mine") becomes the user's edits and **Deletion records** dated now, so it reaches every
   **Sync writer**; the dialog says how many papers that deletes. "Merge both" is the default
   first sync. A pull always merges, never replaces. Backups are still downloaded first.
9. **Format versions.** The remote copy carries a sync format number, separate from
   `__dataVersion` (which is the extension's version, so it changes with every release and
   would block patch releases). A **Sync writer** whose code knows an older format than the
   remote copy neither merges nor pushes, and asks the user to update. A remote copy at an
   older `__dataVersion` is migrated in memory before merging. Migrations must be
   deterministic (no "now", no random ids): the same input gives byte-identical output on
   every **Sync writer**.
10. **Backend.** S3-compatible object storage with the user's own credentials, signed with
    `aws4fetch` (pinned 1.0.20, automatic retries off for writes): R2 documented by default,
    Backblaze B2 (lifecycle rule "keep only the last version" required) and AWS S3
    (compatible, not free long-term) as alternatives. Conditional requests (`If-Match`,
    `If-None-Match`) are used when honored but never needed for correctness: every **Sync
    writer** keeps its full state and merges only add, so an overwritten remote heals at that
    writer's next pull-merge-push. Change checks fall back to `HEAD` plus ETag comparison.
11. **Gist removed.** The release with this merge removes Gist sync and clears the stored
    GitHub token. Each **Sync writer** moves by merging its local **Memory** into the new
    remote; no code reads the Gist. The user's Gist stays on GitHub; PaperMemory never deletes
    it.
12. **Layout and cadence.** One gzipped file (`papermemory/memory.json.gz`; tests:
    `tests-memory.json.gz`), with an encoding marker reserving client-side encryption. Pushes
    are batched: about 5 s after the last write, at most one every 10 s. Pulls happen before
    every push, every 5 minutes, when a page opens, and in the background (not awaited) when an
    agent request arrives more than 30 s after the last pull; every agent answer carries
    `syncedAt`. Splitting the file is deferred until measured.
13. **Size watch.** Every push records the compressed size and paper count, shown in the
    options page's Sync section. Above 1 MB compressed, a dismissible popup banner (the pairing
    banner's mechanism, no badge) asks the user to report it through a pre-filled GitHub issue
    holding numbers only (sizes, paper count, versions, browser, provider kind; never the
    endpoint, which contains the account id). Dismissed, it returns after 50% more growth.
14. **Deferred.** Client-side encryption (its own grilling: passphrase on every device, loss,
    rotation, cloud-agent reads); splitting the remote file; a cloud-agent read path (long-lived
    R2 tokens scope to a bucket only, so it would need its own bucket).

## Considered options

- **Keep Gist, unchanged, beside R2** (`backend.md`'s hard rule). Rejected: the new
  per-paper data travels in the **Memory** anyway, a Gist pull still replaces and loses local
  changes, a secret Gist is readable by anyone with its URL, and two backends double setup,
  tests and quirks (1 MB truncation, no conditional write).
- **R2 with a union merge on `412`** (`backend.md` D1). Rejected: the existing sync merge is
  not idempotent, so automatic merges on every conflict would multiply visit counts and stack
  note copies, the signal agents are meant to read.
- **A single visit count merged by maximum.** Rejected: loses visits made on two devices
  between syncs and cannot separate human from agent **Visits**.
- **Per-paper version vectors, or keeping both values on conflict.** Rejected: more machinery
  and UI for edits that are rare on personal devices; the newest edit is good enough.
- **Tags as one last-edit-wins field.** Rejected: you on one device and an agent on another
  would lose a **Project tag** or bring back a removed `review` tag.
- **A deletion always wins.** Rejected: reopening a paper on another device would be deleted
  at the next sync.
- **A restore that stays local and turns sync off.** Rejected: manual steps and drifting
  devices.
- **A private GitHub repository.** Low friction and natural for cloud agents, rejected for
  write churn: every push is a commit of the whole file (500 content-creating requests per
  hour; 1–5 GB recommended repository size).
- **Google Drive / Dropbox through OAuth.** Rejected: needs a PaperMemory-registered OAuth
  app and its verification, i.e. a PaperMemory backend dependency.
- **Upstash or a database with one key per paper** (`backend.md` D4). Rejected: bearer tokens
  on every request, and convergence is reached here without per-key storage.
- **Split the remote file now** (shards plus an index). Rejected until measured: an index,
  per-shard conditional writes and partial-write recovery for sizes nobody has measured.

## Consequences

- Paper records grow by per-writer counters, edit times and per-tag times; the **Memory**
  gains **Deletion records** that never shrink. `count` and `tags` stay derived so the UI,
  search, MCP and BibTeX do not change.
- Users without an S3-compatible bucket lose sync until they set one up; R2 may require a
  payment method on file (undocumented, to check in the manual test, as is R2 answering a
  conditional GET with `304`).
- A restore on one device deletes, on every device, papers added after the restored copy.
- Device clock skew can let an edit win for as long as the clock is ahead.
- Exposing the reading trail to agents (research roadmap step 3) builds on decision 2 and
  comes after this release; distribution and scoped read grants (steps 1 and 2) do not touch
  sync and can proceed in parallel.

## Sources

Provider facts checked on 2026-12-11 against primary docs: R2 conditional operations, CORS,
tokens, temporary credentials, pricing, consistency and the `aws4fetch` example
(developers.cloudflare.com/r2/…); AWS `PutObject`, `GetObject`, conditional writes, CORS,
free tier (docs.aws.amazon.com, aws.amazon.com/free); Backblaze S3 API, application keys,
CORS, lifecycle rules, transaction pricing (backblaze.com); GitHub contents API, fine-grained
token permissions, repository limits, REST best practices (docs.github.com).
