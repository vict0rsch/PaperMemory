# Convergent sync on S3-compatible storage: implementation plan

> Status: READY for handoff after the Fable review of this plan and of ADR 0003.
> Replaces the earlier R2-beside-Gist handoff that lived in this file (see git history).

## Executor contract

- Follow the PRs and steps top to bottom. Do only what each step says.
- If a file, symbol or anchor is missing, a Verify fails, or an assumption is false: STOP at
  that step and report. Do not improvise, substitute, or continue.
- Make no decision that is not written here, in ADR 0003 or in `CONTEXT.md`. Do not commit,
  push or open PRs unless the orchestrator tells you to.

## Goal

One release in which every **Sync writer** merges with the convergent merge of
`docs/adr/0003-convergent-sync-on-s3-compatible-storage.md`, syncs one gzipped file to an
S3-compatible bucket the user brings (R2 documented by default), and Gist sync is gone.
Built as five stacked PRs; nothing ships until PR 5 and the manual test pass.

## Assumptions & preconditions

- The maintainer has pushed local `agentic-integrations` (it is 28 commits ahead of
  `origin`), the head of PR #366. Check: `git rev-list --count origin/agentic-integrations..agentic-integrations` → `0`.
- Branch `agentic-backend` (research, ADR 0003, `CONTEXT.md`, this plan) is committed and
  opened as a PR whose base is `agentic-integrations`. The stack is:
  `agentic-integrations` (#366) ← `agentic-backend` ← `sync-1-model` ← `sync-2-ops` ←
  `sync-3-transport` ← `sync-4-ui` ← `sync-5-docs`. Each PR's base is the previous branch.
- `npm test` passes on `agentic-backend` before PR 1 starts.
- Data version = the extension version as an int (`getManifestDataVersion`, `data.js`):
  this release is **2.1.0 → 20100**.

## Out of scope (do NOT touch)

- Client-side encryption, splitting the remote file, cloud-agent read access, any inbox.
- Exposing reading signals to agents (research roadmap step 3) beyond `syncedAt`.
- `agent/` package code, except what Step 3.5 names. The `agent-access-development` skill
  applies to any change under Agent access.
- Never issue an HTTP `DELETE` to a bucket, in code, tests or docs.
- Never write a secret (access key id, secret access key, the old `syncPAT`) to logs,
  errors, fixtures or docs; log `[REDACTED]`.

## Context to read first

- `docs/adr/0003-convergent-sync-on-s3-compatible-storage.md` — every rule implemented here.
- `CONTEXT.md` § Sync and § Agent access — the terms to use in code comments and docs.
- `src/shared/js/utils/memoryQueue.js` — the single writer and its operations (`apply`).
- `src/shared/js/utils/data.js` — `migrateData`, `validatePaper`, `getManifestDataVersion`.
- `src/background/background.js` — `pullSyncPapers`, `pushSyncPapers`, `uploadMemory`, `initGist`.
- `src/shared/js/utils/sync.js`, `src/options/syncSettings.js`, `src/options/io.js` (restore).
- `src/background/agentAccess.js` — `answer`, `handleRequest`.
- `system-architecture.md` § sync and § background.

## Data shapes (the decisions; use these names exactly)

Per paper (all times are epoch milliseconds, numbers):

```js
visits:     { "<writerId>": { h: 3, a: 1 }, legacy: { u: 12 } }  // h human, a agent, u unknown
edited:     { note: 1733040000000, favorite: 1733040000000, ... }  // absent field ⇒ 0
tagTimes:   { "review": [addMs, removeMs|0], ... }
projectTimes: { "<projectHash>": [addMs, removeMs|0] }
mergedIds:  { "<mergedAwayId>": { at: ms, visits: { /* same shape as visits */ } } }
```

Derived on every write, never merged directly: `count` = sum of all counters in `visits` and
in every `mergedIds[*].visits`; `tags` = sorted tags whose add > remove; `projectHashes` =
same rule over `projectTimes`. Memory-level: `__deleted: { "<id>": { at: ms, by: "user" | "agent" } }`.
`writerId` = `getIdentifier()` (`sync.js`, storage key `syncId`).

Last-edit-wins fields: every paper key except `id`, `visits`, `edited`, `tagTimes`,
`projectTimes`, `mergedIds`, `count`, `tags`, `projectHashes`, `addDate` (earliest wins),
`lastOpenDate` (latest wins), `provenance` (rule below). `favoriteDate` is stamped together
with `favorite`. Tie on equal times: the value whose `JSON.stringify` sorts higher wins
(deterministic on every **Sync writer**).

`provenance` merge: released on either side ⇒ released, keeping the earlier `releasedAt`;
neither released ⇒ the one with the earlier `addedAt`.

Remote object: key `papermemory/memory.json.gz` (`papermemory/tests-memory.json.gz` when
storage flag `syncTest` is set). Body = gzip of
`JSON.stringify({ format: 1, writer: "<writerId>", memory: { ... } })`.
Constant `SYNC_FORMAT = 1`. The `.json.gz` suffix is the encoding marker; `.enc` is reserved.

---

## PR 1 — `sync-1-model`: convergent model, migration and merge (pure)

### Step 1.1 — Create `src/shared/js/utils/convergent.js`
- Exports (pure, no storage, no `Date.now()` except where a `now` argument is passed):
  `SYNC_FORMAT`, `toConvergentPaper(paper)`, `derivePaper(paper)`,
  `mergePapersConvergent(a, b)`, `mergeMemories(local, remote)`,
  `stampEdit(paper, fields, now)`, `stampTags(paper, { add = [], remove = [] }, now)`,
  `stampProjects(paper, { add = [], remove = [] }, now)`, `stampVisit(paper, writerId, origin)`
  (`origin` ∈ `"h" | "a"`), `recordDeletion(memory, id, by, now)`,
  `absorbMerged(kept, mergedAway, now)`, `resolveMergedId(memory, id)`,
  `stableStringify(value)` (JSON with object keys sorted, recursively).
- `toConvergentPaper`: `count` → `visits.legacy.u`; each tag → `[0, 0]`; each project hash →
  `[0, 0]`; `edited = {}`; `mergedIds = {}`. Deterministic.
- `mergeMemories` rules (ADR 0003 decisions 2–8), in this order:
  1. Union of paper ids and of `__deleted` (per id keep the later `at`; on equal `at`, `"user"` wins).
  2. For a paper id listed in any present paper's `mergedIds`: never keep it as a paper; fold
     it into that kept paper: tag/project times merged into the kept paper's, its `visits`
     into `mergedIds[id].visits` by per-counter max, its `note` appended to the kept note
     after `\n\n` only if its `edited.note` > `mergedIds[id].at` and the text is not already
     contained. Metadata ignored.
  3. Papers on both sides: `mergePapersConvergent`.
  4. A paper with a `__deleted` entry stays deleted when its latest change time
     (max of `edited` values, tag/project add or remove times, `Date.parse(lastOpenDate)`)
     is ≤ the deletion `at`; else it is kept and the `__deleted` entry is removed. Exception:
     `by: "agent"` never deletes a paper whose `provenance.releasedAt` is set on either side.
  5. `mergedIds` maps union; `__notDuplicates` handled with `prunedNotDuplicates` as in
     `syncSettings.js` `startSync`; `__dataVersion` = the higher of the two;
     `__syncId` is never part of the Memory (strip it).
  6. `derivePaper` on every resulting paper.
- `absorbMerged(kept, mergedAway, now)`: what a local Possible duplicate merge does: add
  `mergedAway.id` (and every id in `mergedAway.mergedIds`) to `kept.mergedIds` with `at: now`
  and the merged-away paper's `visits`; union tag/project times; returns the kept paper.
- Verify: file exists, `node --check` passes, no import of storage or `chrome`.

### Step 1.2 — Migration step `(m20100) convergent sync`
- File: `data.js` `migrateData`. Add `if (currentVersion < 20100)` applying
  `toConvergentPaper` to every paper. Replace the hard-coded `latestDataVersion = 10000` with
  an exported `LATEST_DATA_VERSION = 20100` and use it in `memoryQueue.js` case `"migrate"`
  (`>= 10000` today). Set `package.json` `version` to `2.1.0`.
- Verify: `grep -n "10000" src/shared/js/utils/memoryQueue.js` → no gate on 10000 left.

### Step 1.3 — `validatePaper` knows the new keys
- File: `data.js` `validatePaper` `expectedKeys`: add `visits`, `edited`, `tagTimes`,
  `projectTimes`, `mergedIds` as `type: "object"`, each with a default that calls
  `toConvergentPaper` logic for that key (so a legacy paper gains them).
- Verify: `npm test` passes.

### Step 1.4 — Tests `test/test-convergent.js` (mocha, style of `test/test-memory-queue.js`)
- Property tests over 200 seeded random pairs/triples of small Memories (fixed seed, no
  library): `merge(a,b)` deep-equals `merge(b,a)`; `merge(merge(a,b),c)` deep-equals
  `merge(a,merge(b,c))`; `merge(a,a)` deep-equals `a`; `merge(merge(a,b),b)` deep-equals `merge(a,b)`.
- Scenario tests, one each: Q3 visits are not doubled by repeated merges; Q5 `review` removed
  on A + `proj-x` added on B ⇒ both outcomes kept; Q6 deleted on A, untouched on B ⇒ deleted;
  deleted on A, visited later on B ⇒ restored; Q7 agent deletion vs release on the other side
  ⇒ paper kept and released; Q8 X merged into Y on A, X tagged on B ⇒ no X, tag on Y, note
  appended once; Y later merged into Z ⇒ X resolves to Z.
- Migration determinism: migrating the same legacy fixture twice gives identical
  `JSON.stringify` output.
- Verify: `npm run test:file test/test-convergent.js` passes; `npm test` passes.

---

## PR 2 — `sync-2-ops`: every local write records the convergent data

### Step 2.1 — Stamp in the queue
- File: `memoryQueue.js` `apply` (switch on `op.op`). The queue gets `writerId` once per
  operation (await `getIdentifier()` before `apply`; pass via `ctx`) and `now = Date.now()`.
  - `patch`, `merge` (non-agent), `addTags`, `removeTags`, `retag`, `release`, `create`:
    call `stampEdit` / `stampTags` for exactly the fields or tags they change.
  - `visit` and `merge` with `op.visit`: replace the body of local `visit()` with
    `stampVisit(paper, writerId, op.agent ? "a" : "h")` then `derivePaper`; keep
    `lastOpenDate` update.
  - `addAgentFields`: tags via `stampTags`, project via `stampProjects`.
  - `delete`: `recordDeletion(memory, id, "user", now)`. The agent deletion in
    `agentAccess.js` (`delete papers[job.args.id]` inside its `change`) becomes
    `recordDeletion(papers, job.args.id, "agent", Date.now())` followed by the delete.
  - `mergeRecords` and the `merge` case's `fromId` branch: call `absorbMerged` before deleting
    the other record; no `__deleted` entry for a merged-away id.
  - Every case that writes ends with `derivePaper` on the touched papers.
- Verify: `npm run test:file test/test-memory-queue.js` passes after Step 2.3.

### Step 2.2 — Merged ids resolve locally
- In `memoryQueue.js` cases `visit`, `patch`, `merge`, `addTags`, `removeTags`, `release`:
  if `op.id` (or `op.paper.id`) is absent but `resolveMergedId(papers, id)` finds a kept
  paper, apply the operation to the kept paper.
- Verify: test in Step 2.3.

### Step 2.3 — Restore as a queue operation
- Add case `"restore"` (`op.memory` or `op.fromStaging`, as `replace`): for each local paper
  not in the restored copy ⇒ `recordDeletion(…, "user", now)`; each restored paper ⇒ its
  fields stamped `edited = now` for every last-edit-wins field, tag/project times `[now, 0]`
  for present ones and `[old add, now]` for local-only ones; `visits` kept as the max of both.
  Keep `recovery` behavior of `replace`.
- `io.js` `restoreFromFile` calls `restore` instead of `replaceMemory`; its confirmation text
  adds: `This also deletes, on every synced browser, the N papers added since this copy.`
  (N computed before asking).
- Tests in `test/test-memory-queue.js`: each stamped op; merged-id resolution; restore deletes
  and stamps; `npm test` passes.

---

## PR 3 — `sync-3-transport`: S3 transport and sync loop

### Step 3.1 — Dependency
- `npm install --save-exact aws4fetch@1.0.20`. Verify: `package.json` has `"aws4fetch": "1.0.20"`.

### Step 3.2 — Create `src/shared/js/utils/syncS3.js`
- Exports: `getS3Config()` → `{ endpoint, bucket, accessKeyId, secretAccessKey }` from
  storage keys `s3Endpoint`, `s3Bucket`, `s3AccessKeyId`, `s3SecretAccessKey`, or `null`;
  `getDataKey()`; `encodePayload(memory, writerId)` → `Uint8Array`;
  `decodePayload(bytes)` → `{ format, writer, memory }`;
  `s3Head({ key })` → `{ status, etag }`; `s3Get({ key, etag })` → `{ status: 200|304|404, etag, payload }`;
  `s3Put({ key, bytes, etag })` → `{ status: 200|412, etag }`; `s3TestConnection(config)` →
  `{ ok, error }` (PUT then GET `papermemory/connection-test.txt`, compare).
- `AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto", retries: 0 })`.
  URLs path-style `${endpoint}/${bucket}/${encodeURIComponent(segment)…}`.
- `s3Put` sends `If-Match: <etag>` when given, else `If-None-Match: *`. A `412` is a normal
  return. `501`/`400` answers to a conditional header ⇒ store `s3NoConditional = true` and
  retry once without conditional headers (B2).
- `s3Get` sends `If-None-Match` when given; if the provider answers `200` with the same ETag,
  treat it as `304`.
- Any other status throws `Error("S3 <status> <Code from XML body>")`; never headers.
- `Content-Type: application/gzip`; never set `Content-Encoding`.
- Verify: `grep -n "DELETE\|delete" src/shared/js/utils/syncS3.js` → nothing.

### Step 3.3 — Sync loop in `background.js`
- Replace `pullSyncPapers` / `pushSyncPapers` / `uploadMemory` bodies (keep their names and
  the `report` contract) with one function `syncOnce()`:
  1. `s3Get` with stored `s3ETag`. `304` ⇒ skip to 3. `404` ⇒ remote = empty Memory.
  2. `payload.format > SYNC_FORMAT` ⇒ set storage `syncBlocked = "update"`, badge error,
     stop (no merge, no push). Else migrate `payload.memory` in memory
     (`migrateData(memory, LATEST_DATA_VERSION, false)`), then run a new queue op
     `"mergeRemote"` (in `memoryQueue.js`: `mergeMemories(stored, remote)`, write only if
     `stableStringify` changed). After a `200`, store `s3RemoteHash` = SHA-256 hex of
     `stableStringify(remote memory)`.
  3. If SHA-256 of `stableStringify(local Memory)` ≠ `s3RemoteHash` ⇒ `s3Put` with the
     ETag; `412` ⇒ restart at 1 once; second `412` ⇒ badge error, stop. After a `200` put,
     `s3RemoteHash` = the hash just pushed.
  4. On success store `s3ETag`, `syncedAt` (ISO), and, after a push,
     `syncSize = { gzipBytes, rawBytes, papers, at }`.
- Pushes are batched: `writeSync` messages and the popup-disconnect push call
  `scheduleSync()`: timer 5 s after the last call, never two `syncOnce` within 10 s, never two
  concurrently (reuse the `uploading`/`nextUpload` pattern).
- Pulls: `scheduleSync()` also from (a) `chrome.alarms` alarm `"papermemory-sync"` every
  5 minutes while `syncState` is true, (b) existing page loads (`pullSync` message),
  (c) `agentAccess.js` `handleRequest` when `syncedAt` is older than 30 s (not awaited).
- `pullSync` answers keep `{ ok, papers }`; `sync.js` `pullFromRemote` must not call
  `replacePapers` any more (the merge already wrote); it only refreshes state.
- Remove `initGist` and `ensureGist` usage.
- Verify: `npm test` passes.

### Step 3.4 — Size watch data
- After each successful push, if `syncSize.gzipBytes > 1_000_000` and
  `gzipBytes > 1.5 × (syncSizeDismissed ?? 0)`, set storage `syncSizeWarning = true`.
- Verify: unit test with a mocked `s3Put` in `test/test-syncS3.js`.

### Step 3.5 — `syncedAt` in agent answers
- `agentAccess.js` `handleRequest`: when `outcome.result` is a plain object, set
  `outcome.result.syncedAt` to storage `syncedAt` or `null` (sync off). Follow the
  `agent-access-development` skill; bump the agent package only if its tests require it.
- Verify: `npm run test:file test/test-agent-access.js` passes; `cd agent && npm test` passes.

### Step 3.6 — Tests `test/test-syncS3.js` (mock `fetch`)
- Payload round trip on a ≥ 1 MB fixture; header rules of `s3Get`/`s3Put`; 200/304/404/412
  mapping; B2 fallback; no request URL or header contains the secret access key;
  `syncOnce` stops on `format: 2`; a `412` retries exactly once.
- Verify: `npm run test:file test/test-syncS3.js` passes.

---

## PR 4 — `sync-4-ui`: options, popup, Gist removal

### Step 4.1 — Options Sync section
- `src/entrypoints/options/index.html` section `#sync` and `src/options/syncSettings.js`:
  replace the PAT field with fields Endpoint URL, Bucket, Access key ID, Secret access key
  (`type="password"`), buttons **Test connection** (`s3TestConnection`), **Start syncing**,
  **Sync now**, **Stop syncing** (clears `syncState` and the four `s3*` credential keys and
  `s3ETag`; never touches the bucket).
- Status line under the buttons: `Synced copy: <size> compressed, <n> papers · last sync <time>`
  from `syncSize` / `syncedAt`. When `syncBlocked === "update"`:
  `Update PaperMemory on this browser to keep syncing: another browser uses a newer format.`
- First sync with an existing remote: keep `showSyncWarning` / `getSyncStrategy`; "Merge
  both" (default, first option) = normal `syncOnce`; "Use remote" / "Use mine" = queue op
  `restore` from that side, then `syncOnce`. Each first downloads both backups as today.
- Delete the `"merge"` branch's hand-written merge loop (now `mergeMemories`).

### Step 4.2 — Gist removal
- Delete the Gist functions of `sync.js` (`getPat`, `getGist`, `createGistWithFile`,
  `getDataForGistFile`, `updateGistFile`, `deleteGist`, `measureCacheTime`) and their callers;
  remove `@octokit/request` from `package.json`; delete `test/test-sync.js` and its
  `--exclude` in the `test` script.
- Migration of settings (in `background.js` startup, once): if `syncPAT` exists, remove it,
  `gistId`-like keys, and set `syncState = false`, `syncMovedFromGist = true`.
- When `syncMovedFromGist` is true, the Sync section shows:
  `Gist sync was removed. Set up a bucket below to sync again; your Memory is unchanged and your old Gist is still on GitHub (you can delete it there).`
- Verify: `grep -rn "gist\|octokit" src` → only that message and comments describing history.

### Step 4.3 — Popup size banner
- `src/popup/js/popup.js`: next to `showPairingBanner`, add `showSyncSizeBanner()` using the
  same `pm-banner` markup, shown when `syncSizeWarning` is true. Text:
  `Your Memory is getting large for sync (<size> compressed). Sync still works: please tell the maintainer so it keeps working as it grows.`
  Actions: **Report** opens
  `https://github.com/vict0rsch/PaperMemory/issues/new?title=Large%20synced%20Memory&body=<encoded>`
  with body lines `gzip bytes`, `raw bytes`, `papers`, `extension version`, `browser`,
  `provider: r2 | b2 | s3 | other` (host ends with `r2.cloudflarestorage.com` /
  `backblazeb2.com` / `amazonaws.com`; never the endpoint itself);
  **Dismiss** stores `syncSizeDismissed = gzipBytes`, `syncSizeWarning = false`. No badge.
- Verify: `npm run test:file test/test-popup-paper-ui.js` passes; add one test that the banner
  body contains no `s3Endpoint` value.

---

## PR 5 — `sync-5-docs`: docs and architecture

- `docs/configuration.md` (sync section) — user recipe: R2 by default (wrangler bucket create,
  **Object Read & Write** token scoped to that bucket only, never account-wide; paste the
  values only into PaperMemory, never into an AI chat; Test connection; Start syncing);
  B2 alternative with the mandatory "Keep only the last version" lifecycle rule; AWS S3 is
  compatible but its free plan expires; restores delete newer papers everywhere; sync lag.
- `docs/agents.md` and `agent/skills/papermemory/SKILL.md`: agents' view may lag by
  `syncedAt`; a paper the user reviewed on another browser can never be deleted by an agent;
  deleting is not final while another browser still visits the paper.
- `docs/privacy-policy.md`: replace Gist wording with the user's bucket.
- `system-architecture.md`: sync section, diagram node `Sync` → `syncS3.js` + `convergent.js`,
  remove Gist from the Mermaid graph, document `__deleted`, `mergedIds`, the sync loop, the
  alarm and the size watch.
- Set ADR 0003 `status: accepted`.
- Verify: `grep -rni "gist" docs system-architecture.md` → only the migration note;
  `mkdocs build` succeeds if installed.

---

## Manual test (before release; two Chrome profiles + one Firefox profile, test bucket, `syncTest` on)

1. Wrong credentials → Test connection shows an error; no secret in UI or console.
2. Right credentials → OK. Record: does R2 answer the conditional GET with `304`? Was a
   payment method required? (ADR 0003 open points.)
3. Profile 1 adds a paper → `npx wrangler r2 object get <bucket>/papermemory/tests-memory.json.gz --file out.gz`, `gunzip`, the paper is there with `format: 1`.
4. Profile 2: the paper appears within 5 minutes without opening anything; then via popup.
5. Offline profile 1 tags X; profile 2 removes `review` from X and an agent attaches Y; online → both changes on all profiles, counts not doubled.
6. Duplicate merge on profile 1 while profile 2 tags the merged-away paper → one paper, tag kept.
7. Restore an older file on profile 1 → confirmation states the count; newer papers deleted on all profiles.
8. Install the previous release on a profile with `syncPAT` → upgrade → token gone, notice shown, Memory unchanged.
9. Firefox repeats 3–5.

## Final acceptance check

- `npm test` and `cd agent && npm test` pass; `npm run build` succeeds.
- `grep -rn "DELETE" src/shared/js/utils/syncS3.js` → nothing; `grep -rn "s3SecretAccessKey" src`
  → only storage reads/writes and the `AwsClient` constructor.
- Every manual test item passes; the two R2 open points are recorded in the PR 5 description.
