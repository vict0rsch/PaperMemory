---
status: proposed
---

# Convergent sync of the Memory, on storage the user brings (Cloudflare R2 first)

Sync today pushes and pulls the whole **Memory** to a secret GitHub Gist, a pull replaces the
local **Memory**, and the only merge (first sync only) adds visit counts, concatenates notes and
appends tag lists, so repeating it inflates them. We want sync to hold up with more data, more
frequent writes and more **Sync writers**, and the **Visit** trail to be trustworthy enough to
expose to agents. We decided that every **Sync writer** merges with one convergent merge, that
the remote copy is one gzipped file in an S3-compatible bucket the user brings (Cloudflare R2
is the only one supported at first), and that Gist sync is phased out over two releases.
Governing principle: **the user is the authority, and nothing the user kept is silently
lost**; when that competes with a tidier merge, the user wins. Decided in two
`/grill-with-docs` sessions (2026-11-30 → 2026-12-11, then 2026-12-14 → 2026-12-15 after a Fable
and a Codex review of the first version), from `research/agentic-research-backend.md`;
`research/backend.md` is the implementation plan.

## Decisions

1. **Writers.** Only PaperMemory installations write the remote copy, one **Sync writer** per
   **Library**. Agents on one **Library** never conflict in sync: the memory queue serializes
   their operations. Cloud agents never write the remote **Memory**; if they ever propose
   papers, it is through a separate inbox that a **Sync writer** pulls into the review queue.
2. **Guarantee.** Merging is commutative and idempotent, and all **Sync writers** end with the
   same **Memory** once they have synced. It is not associative: a change older than a
   deletion, made on a **Sync writer** the deleter had not heard from, may be dropped (e.g. a
   visit made before the user deleted the paper elsewhere). Strict associativity would require
   keeping the full data of every deleted paper forever; not worth it.
3. **Visits.** Counters per **Sync writer** and per **Visit origin** (human, agent); a merge
   keeps each counter's maximum; the visit count is their sum. Counts from before this
   release go to an unknown-origin bucket, never backfilled. `lastOpenDate` merges as the
   latest, `addDate` as the earliest. The writer id is a short random id kept per browser
   profile, never part of the **Memory** itself.
4. **The user beats Automated writes.** Single-value fields (title, venue, year, note,
   favourite, code link, BibTeX, …) carry their last edit time; the latest time wins. A user
   edit is stamped `max(now, previous + 1)`. An **Automated write** (an agent's note line or
   **Deletion flag**, the venue, year or BibTeX PaperMemory fills in) is stamped
   `previous + 1`: it wins only if nobody edited the field since it read it, so it never
   overrides a user edit it had not seen. Automated writes stamp only fields whose stored
   value changes. Fields without an edit time count as edited at 0. Ties: absent loses to
   empty, empty to a value; two values compare by code units. Clocks are trusted otherwise.
5. **Tags and Project memberships.** One add time and one remove time per element; present
   when add > remove. A user add or remove is stamped `max(now, other + 1)`; an Automated one
   `max(add, remove) + 1`. Entries are never removed. Tags and memberships that exist when
   this release migrates the **Memory** stay present.
6. **Deletions.** A **Deletion record** keeps, per deleted id, the latest time the user
   deleted it and the latest time an agent did; it is never removed, even when the paper
   comes back. Only something the user does later (opening or editing the paper) brings back
   a paper the user deleted; an **Automated write** never does. Any later change, or the paper
   being **Reviewed** on any **Sync writer**, brings back a paper an agent deleted.
7. **Who a deletion counts as.** A deletion counts as the user's when the user allowed it: an
   agent deleting a paper already **Reviewed**, or a **Project addition** its client is
   allowed to delete. Only an agent's deletion of its unreviewed **Own addition** counts as
   the agent's. A paper one **Sync writer** stored without **Provenance** (the user saved it)
   is **Reviewed** once merged with an agent's copy, and is no **Project addition**; released
   **Provenance** is never restored. Human and agent docs say so, and that an agent's view may
   lag.
8. **Merged ids.** Merging **Possible duplicates** is the user's deletion of the merged-away
   paper plus an entry `merged-away id → kept id` with a merge time and an unmerge time, like
   a tag. While the entry is active, a visit, tag, **Project** add or **Attach** that reaches
   the merged id goes to the kept paper, on every **Sync writer**, agents' requests included;
   notes and fields are never folded. The kept paper keeps the merged-away paper's visit
   counters apart, so they are never counted twice. An edit made on a **Sync writer** that had
   not seen the merge brings the merged-away paper back as a **Possible duplicate**. When two
   **Sync writers** merged the same papers differently, the earliest merge wins (then the
   smaller id). A **Restore** of a copy taken before the merge undoes it. A preprint replaced
   by its published version is recorded the same way.
9. **Restore and first sync.** The first sync of a **Sync writer** always merges; there is no
   "use mine" or "use remote". A **Restore** is computed against the union of the local
   **Memory** and the latest remote copy: it records the user's **Deletion records** for every
   paper of either that the saved copy lacks, and user edits dated now only for what differs.
   Its dialog gives the exact numbers, computed again if either copy changed before the user
   confirms. A change made later on a **Sync writer** that had not seen the restore still
   syncs. Backups and migrations keep **Deletion records** and merged ids; a backup of an
   emptied **Memory** can be restored. A backup is still downloaded first.
10. **Versions.** The remote file carries a sync format number. The **Memory** carries its
    data version, which is the level of the latest migration (not the extension's version):
    a merge never raises it. A **Sync writer** that finds a newer sync format or data version
    in the remote copy neither merges nor pushes, and asks the user to update. A remote copy
    at an older data version is migrated in memory before merging. Migrations are
    deterministic: no clock, no randomness, no network.
11. **Backend: Cloudflare R2 first.** S3 API with the user's own credentials, signed with
    `aws4fetch` (region inferred from the endpoint). Every upload is conditional (`If-Match`
    the last version read, `If-None-Match: *` when there is none); a refused upload (`412` or
    `409`) pulls, merges and retries. Connecting tests that the storage refuses a wrong
    condition; storage that does not is refused, never written without a condition. The
    endpoint must use HTTPS. Only R2 is documented and tested; a GitHub issue collects
    requests for other S3-compatible storage, linked from the options page.
12. **Gist phased out over two releases.** Release N (this one) keeps Gist sync working as
    today beside R2 and destroys nothing; a popup banner and a What's new entry say Gist sync
    will stop and link the R2 setup guide. Connecting R2 on a browser that syncs with a Gist
    reads the Gist once, merges it, and stops Gist sync on that browser. The docs explain how
    to download a Gist by hand and import it. Release N+1 removes the Gist code (no pull, no
    push, the token cleared) but still shows the Gist's URL; PaperMemory never deletes a Gist.
13. **Layout and cadence.** One gzipped file (`papermemory/memory.json.gz`; tests:
    `tests-memory.json.gz`), with an encoding marker reserving client-side encryption. Nothing
    waits for the network: pages, the popup and agent answers use the local **Memory** at
    once. Pulls start at once when a page opens, when an agent request arrives, every 5
    minutes and before every push; a pull joins one already running and is skipped within
    30 s of the last. Pushes are batched: about 5 s after the last write, at most one every
    10 s. "Sync now" runs that same sync, then the page reloads from storage. Agent answers to
    a **Paired client** carry `syncedAt` (the last successful pull and merge), added when the
    answer is sent, queued changes included; `hello` and pairing never carry it. Splitting
    the file is deferred until measured.
14. **Credentials and privacy.** The access key id and secret are **Credentials**: never in
    the **Memory**, exports, backups, the ingest document, logs or agents' reach, never shown
    back in their field. The bucket holds the whole **Memory** in clear: notes, the visit
    trail, **Provenance**, ids of deleted and merged papers and names of removed tags; the
    privacy policy says so and recommends a bucket used for nothing else.
15. **Size watch.** Every push records the compressed size and paper count, shown in the
    options page's Sync section. Above 1 MB compressed, a dismissible popup banner (the
    pairing banner's mechanism, no badge) asks the user to report it through a pre-filled
    GitHub issue holding numbers only (sizes, paper count, versions, browser, provider kind;
    never the endpoint, which contains the account id). Dismissed, it returns after 50% more
    growth.
16. **Deferred.** Client-side encryption (its own grilling: passphrase on every browser,
    loss, rotation, cloud-agent reads); splitting the remote file; a cloud-agent read path;
    providers other than R2.

## Considered options

- **Keep Gist for good, beside R2.** Rejected: two backends double setup, tests and quirks
  (1 MB truncation, no conditional write), and a secret Gist is readable by anyone with its
  URL.
- **Drop Gist in one release.** Rejected: a browser holding papers only in the Gist would
  never pass them on, and browsers updated on different days would drift apart unnoticed.
- **Any S3-compatible storage at once, with unconditional writes as a fallback.** Rejected:
  an unconditional upload can overwrite a change another **Sync writer** acknowledged, lost
  for good if that writer never returns; B2 and AWS conditional writes and signing were not
  tested.
- **Latest edit wins for everyone.** Rejected: an agent's append, stamped after an offline
  note rewrite, would erase the user's text everywhere.
- **Strict associativity, by keeping deleted papers' data.** Rejected: the **Memory** would
  grow with every deletion for a guarantee no user sees; "identical once synced" is tested by
  simulating several **Sync writers** instead.
- **Folding a merged-away paper's later note and fields into the kept paper.** Rejected:
  the result depended on arrival order and could append a note twice; bringing it back as a
  **Possible duplicate** lets the user decide.
- **"Use mine" / "use remote" at the first sync.** Rejected: "use mine" could not delete what
  it showed, and "use remote" stamped every field as edited, overriding edits other **Sync
  writers** had not pushed. A **Restore** does it deliberately.
- **R2 with a union merge on `412`**, **a single visit count merged by maximum**, **per-paper
  version vectors**, **tags as one last-edit-wins field**, **a deletion always wins**, **a
  private GitHub repository**, **Google Drive / Dropbox via OAuth**, **one database key per
  paper**, **splitting the file now**: rejected in the first session, for the reasons in this
  ADR's history (git log) — non-idempotent merges, lost visits, machinery for rare conflicts,
  lost Project tags, deletions undoing reopened papers, commit churn, a PaperMemory backend
  dependency, bearer tokens on every request, sizes nobody has measured.

## Consequences

- Papers grow by per-writer counters, edit times and per-tag times; the **Memory** gains
  **Deletion records** and merged ids that never shrink. `count`, `tags` and `projectHashes`
  stay derived, so the UI, search, MCP and BibTeX do not change.
- Users need a Cloudflare account and an R2 bucket to sync; R2 may require a payment method
  on file (checked in the manual test).
- During release N, a browser still on Gist and one already on R2 do not see each other's
  new papers; the banner says so.
- A **Restore** deletes, on every **Sync writer**, papers added after the restored copy,
  except those changed later on a **Sync writer** that had not seen it.
- A clock far ahead lets that **Sync writer**'s edits win until others catch up.
- Exposing the reading trail to agents (research roadmap step 3) builds on decision 3 and
  comes after this release.

## Sources

Provider facts checked on 2026-12-11 and 2026-12-14 against primary docs: R2 S3 API
compatibility (conditional `If-Match` / `If-None-Match` on GET, HEAD and PUT; region `auto`),
tokens, pricing (developers.cloudflare.com/r2/…); `aws4fetch` 1.0.20 source (region guessed
from the host when none is given); AWS SigV4 credential scope and `PutObject`
(`409 ConditionalRequestConflict`); Backblaze S3 PutObject (no documented conditional
headers); WebExtension `host_permissions` (why no bucket CORS rule is needed).
