# Convergent sync on Cloudflare R2: implementation plan

> Status: READY for handoff once Fable has re-reviewed this plan and ADR 0003 (PR #369).
> Earlier versions are in git history.

## Executor contract

- Follow the PRs and steps in order. Do only what each step says.
- If a file, symbol or anchor is missing, a Verify fails, or an assumption is false: STOP at
  that step and report. Do not improvise or continue.
- Make no decision that is not written here, in ADR 0003 or in `CONTEXT.md`. Do not commit,
  push or open PRs unless the orchestrator tells you to.
- Every new `test/test-*.js` file is added to `.github/workflows/_test-matrix.yml` (the
  `unit` entry's `files:` line) in the PR that creates it; `test/test-meta.js` fails otherwise.

## Goal

Release N (2.1.0): every **Sync writer** merges with the convergent merge of ADR 0003 and can
sync one gzipped file to the user's Cloudflare R2 bucket; Gist sync still works and is
announced as ending. Release N+1: Gist sync code removed. Stack:
`agentic-integrations` (#366) ← `agentic-backend` (#369, docs) ← `sync-1-model` ←
`sync-2-ops` ← `sync-3-r2` ← `sync-4-docs`. PR 5 `sync-5-remove-gist` is opened only after
release N ships, on top of the then-current `master`.

## Assumptions & preconditions

- `npm test` and `cd agent && npm test` pass on `agentic-backend` before PR 1.
- This release's data version is **20100** (2.1.0).
- Read first: ADR 0003; `CONTEXT.md` § Sync, § Agent access, § Credentials;
  `system-architecture.md`; `src/shared/js/utils/memoryQueue.js` (`apply`, `runMemoryOp`,
  `runMemoryOpFromMessage`); `src/shared/js/utils/data.js` (`migrateData`, `validatePaper`);
  `src/background/agentAccess.js` (`MUTATIONS`, `editPaper`, `deletePaper`, `addPaper`,
  `post`, `runJob`, `handleRequest`); `src/background/background.js` (`pullSyncPapers`,
  `pushSyncPapers`); `src/shared/js/utils/sync.js`; `src/options/syncSettings.js`;
  `src/options/io.js`; `.claude/skills/agent-access-development/SKILL.md`.

## Out of scope

- Client-side encryption, splitting the file, cloud-agent access, providers other than R2.
- Never send HTTP `DELETE` to a bucket. Never write a secret (R2 keys, `syncPAT`) to logs,
  errors, fixtures, docs or the UI after it is saved; log `[REDACTED]`.

## Data shapes (use these names exactly)

Times are epoch milliseconds. Per paper:

```js
visits:    { "<writerId>": { h: 3, a: 1 }, legacy: { u: 12 } } // h human, a agent, u unknown
absorbed:  { "<mergedAwayId>": { /* a visits map */ } }        // visits of papers merged in
edited:    { note: 1733040000000, favorite: 1733040000000 }   // absent ⇒ 0
tagTimes:  { "review": [add, remove] }                         // present iff add > remove
projectTimes: { "<projectHash>": [add, remove] }
touched:   { edit: 0, open: 0, auto: 0 } // last user edit, last human visit, last Automated write (real time)
```

Derived on every write, never merged: `count` = sum of every counter in `visits` and
`absorbed`; `tags` = sorted present tags; `projectHashes` = sorted present hashes.

Memory level: `__deleted: { "<id>": { user: ms, agent: ms } }` (0 when none);
`__merged: { "<mergedAwayId>": { into: "<keptId>", at: [mergedAt, unmergedAt] } }`;
`__notDuplicates` (canonical: sorted pairs, sorted, unique); `__dataVersion`.

Last-edit-wins fields: every paper key except `id`, `visits`, `absorbed`, `edited`,
`tagTimes`, `projectTimes`, `touched`, `count`, `tags`, `projectHashes`, `addDate` (earliest),
`lastOpenDate` (latest), `provenance`. `favoriteDate` is stamped with `favorite`. Tie on equal
times: absent < `""` < any other value; values compare by `stableStringify` code units,
higher wins.

`provenance`: released on either side ⇒ released (earlier `releasedAt`); present on one side
only ⇒ released, without `projectHash`, `releasedAt` = its `addedAt`; neither released ⇒
the earlier `addedAt`.

Visibility after a merge (in this order):
1. An active `__merged` entry (`mergedAt > unmergedAt`) hides its id unless that paper's
   `touched.edit > mergedAt`. Resolve chains through `into`; in a cycle, ignore the entry
   with the latest `mergedAt` (ties: the larger merged-away id). For one merged-away id the
   entry with the earliest `mergedAt` wins (ties: smaller `into`); `unmergedAt` = max.
2. A `__deleted` entry hides the paper unless `max(touched.edit, touched.open) > user` AND
   (`provenance.releasedAt` set OR `max(edit, open, auto) > agent`).
3. Entries of `__deleted` and `__merged` are never removed.

Remote object `papermemory/memory.json.gz` (`papermemory/tests-memory.json.gz` when storage
`syncTest` is set): gzip of `JSON.stringify({ format: 1, writer, memory })`. `SYNC_FORMAT = 1`.

---

## PR 1 — `sync-1-model`: the pure model (additive only)

### Step 1.1 — Create `src/shared/js/utils/convergent.js`
- Pure module: no storage, no `chrome`, no `Date.now()` (callers pass `now`), no network.
- Exports: `SYNC_FORMAT`; `stableStringify(v)` (keys sorted recursively);
  `toConvergentPaper(paper)` (legacy → shapes: `count` → `visits.legacy.u`, each tag and
  project hash → `[1, 0]`, `edited = {}`, `absorbed = {}`, `touched = { edit: 0, open:
  Date.parse(lastOpenDate) || 0, auto: 0 }`; idempotent: a paper that has `visits` is
  returned unchanged); `initNewPaper(paper, writerId, origin, now)` (`origin` `"h"`|`"a"`:
  `visits = { [writerId]: { [origin]: 1 } }`, tags `[1, 0]` (they are automatic), `edited =
  {}`, `touched.open = now` for `"h"`, `touched.auto = now` for `"a"`); `derivePaper(p)`;
  `stampUser(p, fields, now)` / `stampAuto(p, fields, now)` (fields = `{ key: value }`;
  writes and stamps only keys whose value changes; user: `max(now, prev + 1)` and
  `touched.edit = now`; auto: `prev + 1` and `touched.auto = now`);
  `stampTags(p, { add, remove }, who, now)` and `stampProjects(...)` (`who` `"user"`|`"auto"`,
  rules of ADR decision 5); `stampVisit(p, writerId, origin, now)` (counter + 1, `touched.open`
  or `touched.auto` = now);
  `recordDeletion(memory, id, who, now)`; `recordMerge(memory, mergedAwayId, keptId, now)`
  (also moves the merged-away paper's `visits` and `absorbed` into the kept paper's
  `absorbed`, and repoints entries whose `into` was the merged-away id);
  `recordUnmerge(memory, id, now)`; `resolveMergedId(memory, id)`;
  `mergeMemories(a, b)` → `{ memory, differsFrom: { a: bool, b: bool } }`
  (`differsFrom` compares `stableStringify` of the result with each input);
  `computeRestore(union, saved, now)` → `{ memory, deletes: n, changes: n }`.
- `mergeMemories`: union ids; per paper merge `visits`/`absorbed` per counter max,
  `edited` fields by the tie rules, tag/project pairs per element max of each side, `touched`
  per key max, `provenance` as above; `__deleted` per id and origin max; `__merged` as above;
  `__notDuplicates` = canonical union; `__dataVersion` = `a.__dataVersion` (callers merge only
  copies at the same version, Step 3.3); skip
  `__proto__`, `constructor`, `prototype` keys everywhere; then apply visibility and
  `derivePaper`.
- `computeRestore`: for each id of `union` absent from `saved` → `recordDeletion(…,"user")`;
  for each saved paper: absent from `union` ⇒ add with `touched.edit = now`; else stamp as
  user only the fields and tags that differ; `visits` keep the union's; every `__merged`
  entry whose merged-away id is in `saved` gets `recordUnmerge`. `changes` = papers stamped.
- Verify: `node --check` passes; `grep -nE "chrome|Date\.now|fetch|getStorage" src/shared/js/utils/convergent.js` → nothing.

### Step 1.2 — Create `test/test-convergent.js` and register it
- Style of `test/test-memory-queue.js`. Seeded generator (fixed seed, no library) of small
  Memories and random operations.
- Properties, 500 cases each: `merge(a,b)` equals `merge(b,a)`; `merge(a,a)` equals `a`;
  `merge(merge(a,b),b)` equals `merge(a,b)`.
- Simulation, 1,000 runs: 3 writers, one remote; random ops (user edit, auto edit, tag
  add/remove, visit, user/agent delete, duplicate merge, restore) and random sync order;
  after a final full sync round all three Memories are `stableStringify`-equal, and no paper
  the user kept is missing (a paper is "kept" if its last user action is a visit/edit/add
  later than any user deletion or merge of it).
- Scenarios, one test each: legacy tags/projects/count unchanged by `toConvergentPaper` +
  `derivePaper`; offline user note rewrite at 10:00 vs agent append stamped later from an
  older note ⇒ user's note wins; agent re-tag after a concurrent user removal ⇒ removed; user
  deletion then agent Attach on another writer ⇒ deleted; agent deletion of an Own addition
  vs review elsewhere ⇒ kept and released; agent copy + user copy without Provenance ⇒
  released; opposite merges X→Y and Y→X ⇒ exactly one survives on both orders; chain X→Y,
  Y→Z ⇒ X resolves to Z; late note edit on merged-away X from an unaware writer ⇒ X back;
  restore removes `{B}` against local `{A}` ∪ remote `{A,B}` ⇒ B deleted, count 1.
- Add the file to `_test-matrix.yml`.
- Verify: `npm run test:file test/test-convergent.js` and `npm test` pass.

---

## PR 2 — `sync-2-ops`: every local write keeps the convergent data

### Step 2.1 — Versions and migration (`data.js`, `memoryQueue.js`)
- Export `LATEST_DATA_VERSION = 20100` from `data.js`; replace local `latestDataVersion =
  10000` with it, store `LATEST_DATA_VERSION` (not `manifestDataVersion`) as
  `__dataVersion` in both branches of `migrateData`, and use it in the queue's `"migrate"`
  gate (`>= 10000` today). Add the step `if (currentVersion < 20100)` applying
  `toConvergentPaper` to every paper.
- `migrateData` keeps `__deleted`, `__merged` and `__notDuplicates` when it strips `__` keys.
- `(m450)`: when `store` is false (a remote or a file migrated in memory) set
  `venue = ""` instead of calling `makeVenue` (no network in such migrations).
- Set `package.json` `version` to `2.1.0`.
- Verify: `grep -n "10000" src/shared/js/utils/memoryQueue.js src/shared/js/utils/data.js` → nothing.

### Step 2.2 — Queue stamps (`memoryQueue.js` `apply`)
- Before `apply`, `runMemoryOp` reads `syncWriterId` from storage, creating it once (12
  random base36 chars); pass `{ writerId, now }` in `ctx`. Every case first runs
  `toConvergentPaper` on each paper it touches and ends with `derivePaper` on them.
- `patch`: `stampAuto` when `op.enrichment`, else `stampUser`. `visit`: `stampVisit` (origin
  `"a"` when `op.agent`) and keep the `lastOpenDate` update; `fill` via `stampAuto`.
  `create` and a creating `merge`: `initNewPaper` (origin `"a"` when `op.agent`). A
  non-creating `merge`: user stamps unless `op.enrichment` or `op.agent`.
  `addTags`/`removeTags`/`retag`: `stampTags(…, "user")`. `release`: `touched.edit = now`.
  `addAgentFields`: `stampTags`/`stampProjects` with `"auto"`.
- `delete`: `recordDeletion(memory, id, "user", now)` then remove the paper.
- `mergeRecords`: keep today's `reconcileRecords` result as user stamps on the kept paper,
  then `recordMerge(memory, otherId, keepId, now)`. The `__merged` entry is the user's
  deletion: write no `__deleted` entry (after opposite merges it would hide the survivor).
- `merge` with `fromId` (preprint → published): the destination absent ⇒ rename (the source
  becomes the destination with its own `visits`, nothing in `absorbed`); both present ⇒
  `recordMerge(memory, fromId, target, now)`.
- `visit`, `patch`, `merge`, `addTags`, `removeTags`, `release`: an id with an active
  `__merged` entry is replaced by `resolveMergedId` first.
- New case `"mergeRemote"` (`op.remote`): `mergeMemories(stored, remote)`; if the result
  removes ≥ 10 papers, store `memoryRecovery` first (as `replace` does); write only if
  `differsFrom.a`; return `{ differsFromRemote: differsFrom.b }`. `runMemoryOpFromMessage`
  refuses `mergeRemote`.
- New case `"restore"` (`op.fromStaging` like `replace`, plus `op.remote` and
  `op.ifRevision`): `computeRestore(mergeMemories(stored, remote).memory, saved, now)`;
  refuse on a revision mismatch with `{ conflict: true }`.
- Update `test/test-memory-queue.js` for the new shapes: assert each case stamps as listed,
  resolution of merged ids, `mergeRemote` and `restore`.
- Verify: `npm run test:file test/test-memory-queue.js` passes.

### Step 2.3 — Agent writes (`agentAccess.js`)
- The `agent` case passes `ctx` to `op.change(papers, ctx)`.
- `editPaper`, `deletePaper` and `addPaper`'s change: first
  `job.args.id = resolveMergedId(papers, job.args.id)`, then `validateArgs`.
- `MUTATIONS.attach_paper`: `stampTags`/`stampProjects` with `"auto"`; `add_tags`:
  `stampTags(…, "auto")`; `append_note`, `flag_for_deletion`, `appendAddedBy` and the note in
  `addPaper`: `stampAuto(paper, { note: <new note> })` (`flagForDeletion` also tags
  `to-delete` via `stampTags(…, "auto")`).
- `deletePaper`: `who = (await isOwnAddition(paper, job.auth)) ? "agent" : "user"`;
  `recordDeletion(papers, id, who, ctx.now)` before `delete papers[id]`.
- Tests in `test/test-agent-access.js`: each MCP write survives `mergeMemories(m, m)` and
  `mergeMemories(m, olderCopy)`; a deletion under `deleteProjectAdditions` is recorded
  `user`; a merged id resolves for `append_note`.
- Verify: `npm run test:file test/test-agent-access.js` and `npm test` pass.

### Step 2.4 — Backups (`io.js`)
- `checkBackupStructure`: accept `__deleted` (object of `{user, agent}` numbers) and
  `__merged` (object of `{into: string, at: [n, n]}`), reject anything else as today; accept
  a backup with zero papers when `__deleted` is present.
- `restoreFromFile` runs the `restore` op (sending the latest pulled remote, if sync is on)
  instead of `replaceMemory`; before asking, compute `deletes`/`changes` with
  `computeRestore` on a copy and show: `This deletes <deletes> papers and changes <changes>
  on every synced browser. Changes made later on a browser that is offline now still
  sync.` On `{ conflict: true }`, recompute and ask again.
- Tests in `test/test-options.js` (restore section): `__deleted` backups restore; an emptied
  Memory restores; the counts shown match the op's result.
- Verify: `npm test` passes.

---

## PR 3 — `sync-3-r2`: R2 transport, sync loop, UI

### Step 3.1 — Dependency and credentials
- `npm install --save-exact aws4fetch@1.0.20`.
- `config.js` `CREDENTIAL_KEYS`: add `"r2AccessKeyId"`, `"r2SecretAccessKey"`.
  `agentIngest.js` `HIDDEN_KEYS`: add `"r2Endpoint"`, `"r2Bucket"`, `"r2Sync"`,
  `"syncWriterId"`, `"legacyGistUrl"`.
- `test/test-agent-access.js` `#filterStorageRequest`: these keys read as absent.
- Verify: `npm run test:file test/test-agent-access.js` passes.

### Step 3.2 — Create `src/shared/js/utils/syncR2.js`
- `getR2Config()` → `{ endpoint, bucket, accessKeyId, secretAccessKey }` or `null`; the
  endpoint must start with `https://`.
- `AwsClient({ accessKeyId, secretAccessKey, service: "s3", retries: 0 })` (no `region`).
  Path-style URLs `${endpoint}/${bucket}/${key}`. Every fetch uses `cache: "no-store"`.
- `r2Get({ key, etag })` → `{ status: 200|304|404, etag, bytes }` (`If-None-Match` when
  given); `r2Put({ key, bytes, etag })` → `{ status: 200|412, etag }` (`If-Match` when
  `etag`, else `If-None-Match: *`; `409` is returned as `412`); any other status throws
  `Error("R2 <status> <Code from the XML body>")`. `Content-Type: application/gzip`.
- `encodePayload(memory, writerId)` / `decodePayload(bytes)` with `CompressionStream` /
  `DecompressionStream("gzip")`. `decodePayload` validates: `format` integer, `memory`
  object, each paper's counters and times finite numbers ≥ 0; an invalid paper is dropped and
  logged; an invalid envelope throws.
- `probeR2(config)`: on `papermemory/connection-test.txt`: PUT (`If-None-Match: *`, `412`
  accepted), GET → etag, PUT with `If-Match: "pm-wrong"` must answer `412`/`409`, PUT with the
  real etag must answer 200. Returns `{ ok }` or `{ ok: false, reason: "auth" | "conditions"
  | "network" }`.
- Create `test/test-syncR2.js` (mock `fetch`), register it: header rules, status mapping,
  payload round trip on a ≥ 1 MB fixture, invalid envelopes, probe refusing storage that
  accepts a wrong `If-Match`, no URL/header/error containing the secret.
- Verify: `npm run test:file test/test-syncR2.js` passes; `grep -n "DELETE" src/shared/js/utils/syncR2.js` → nothing.

### Step 3.3 — Sync loop (`background.js`)
- Storage `r2Sync = { scope, etag, revision, syncedAt, size }`, `scope` =
  `endpoint|bucket|key`. A different scope, Stop syncing or a `404` resets `etag` and
  `revision` to null.
- `syncOnce()`: GET with `etag` → `404`: remote empty, push with `If-None-Match: *`; `304`:
  push iff `papersRevision !== r2Sync.revision`; `200`: decode; `format > SYNC_FORMAT` or
  `memory.__dataVersion > LATEST_DATA_VERSION` ⇒ storage `syncBlocked = "update"`, stop;
  older `__dataVersion` ⇒ `migrateData(remote, LATEST_DATA_VERSION, false)`; then op
  `mergeRemote`; push iff `differsFromRemote`. A push answering `412` restarts `syncOnce`, at
  most 3 times, then badge error. Store `etag`, `revision = papersRevision`, `syncedAt`,
  and after a push `size = { gzipBytes, rawBytes, papers, at }` only once the PUT and the
  queue op are both acknowledged; check every `ok: false` answer.
- `requestPull()` runs `syncOnce` at once, joins a running one, does nothing within 30 s of
  the last pull. `schedulePush()`: 5 s after the last call, at most one per 10 s. Callers:
  `writeSync` → `schedulePush`; `pullSync` → `requestPull` and answer `{ ok: true }`
  immediately (never the remote papers); alarm `papermemory-sync` (created in background
  startup when R2 sync is on, every 5 minutes) → `requestPull`; agent requests →
  `requestPull` (Step 3.5).
- When `r2Sync` is on, the Gist functions never run. When only `syncState` (Gist) is on,
  today's Gist code runs unchanged.
- `sync.js` `pullFromRemote` and `syncBothWays`: with R2 on, send `pullSync`/`writeSync` and
  never `replacePapers`; pages refresh from storage on its change event.
- Verify: `npm test` passes.

### Step 3.4 — Options Sync section (`options/index.html` `#sync`, `syncSettings.js`)
- Add an R2 block: Endpoint URL, Bucket, Access key ID, Secret access key (`type="password"`,
  never filled back from storage; shows `Saved` when one is stored). Buttons **Test
  connection** (`probeR2`), **Start syncing**, **Sync now** (`requestPull` then reload from
  storage), **Stop syncing** (clears `r2Sync`, the R2 credentials and the alarm; never touches
  the bucket). Probe `conditions` failure text: `This storage does not refuse conflicting
  writes, so syncing could lose changes. PaperMemory supports Cloudflare R2.`
- **Start syncing**: on a profile where Gist sync is on, first read the Gist once
  (`getGist` + `getDataForGistFile`), store `legacyGistUrl =
  "https://gist.github.com/<gistId>"`, migrate it in memory and run `mergeRemote` with it,
  then set `syncState = false` (Gist off; `syncPAT` stays), then `syncOnce`. The first sync
  always merges: remove `getSyncStrategy`'s choices and the hand-written merge in
  `startSync`.
- Status line: `Synced copy: <size> compressed, <n> papers · last sync <time>`; when
  `syncBlocked === "update"`: `Update PaperMemory on this browser to keep syncing: another
  browser uses a newer version.`
- Link under the R2 block: `Use other S3-compatible storage? Say so here.` → the issue of
  Step 3.7.
- Tests in `test/test-options.js`: R2 fields never echo the secret; Start syncing on a Gist
  profile merges the Gist and turns Gist off; Gist-only flows still pass unchanged.

### Step 3.5 — `syncedAt` and pulls for agents (`agentAccess.js`)
- In `post()`: when the job was authorized (it carries `auth` and is not `hello`, `pair` or a
  pairing answer) and `result` is a plain object, set `result.syncedAt` to
  `r2Sync.syncedAt` or `null`. In `handleRequest`, after authorization succeeds, call
  `requestPull()` without awaiting.
- Follow `agent-access-development`: describe `syncedAt` in the shipped skill
  (`agent/skills/papermemory/SKILL.md`: answers may lag other browsers by `now - syncedAt`;
  an agent's deletion does not remove a paper the user reviewed elsewhere); bump the agent
  patch version and `HOST_VERSION`.
- Tests: `hello` has no `syncedAt`; a read and a queued mutation do.
- Verify: `npm run test:file test/test-agent-access.js` and `cd agent && npm test` pass.

### Step 3.6 — Popup banners (`popup/js/popup.js`, same `pm-banner` markup as `showPairingBanner`)
- Gist banner while `syncState` is true and R2 is off: `Gist sync stops in the next release.
  Set up your own Cloudflare R2 storage to keep your browsers in sync.` Actions **Set up**
  (options `#sync`) and **Later** (hides it 7 days, storage `gistBannerUntil`).
- Size banner as ADR decision 15: shown when `r2Sync.size.gzipBytes > 1_000_000` and
  `> 1.5 × (syncSizeDismissed ?? 0)`; **Report** opens a pre-filled issue with sizes, paper
  count, versions, browser and `provider: r2`; **Dismiss** stores `syncSizeDismissed`.
- `popup/html/modals/whatsnew.html`: a 2.1.0 entry with the Gist banner's text and a link to
  the setup guide.
- Test in `test/test-popup-paper-ui.js`: the size banner's issue body holds no endpoint.

### Step 3.7 — Issue for other providers
- With `gh issue create`, title `Sync: support other S3-compatible storage`, body: release N
  supports Cloudflare R2 only because each provider's conditional writes and signing must be
  tested; ask which provider people use and why. Put its URL in Step 3.4's link.
- Verify: the link opens the issue.

---

## PR 4 — `sync-4-docs`

- `docs/configuration.md` sync section: R2 recipe (bucket, an **Object Read & Write** token
  scoped to that bucket only, paste the values only into PaperMemory, Test connection, Start
  syncing); moving from Gist; downloading a Gist by hand and importing it as a file; a
  Restore deletes newer papers on every browser; sync lag. `docs/faq.md`, `docs/features.md`,
  `docs/index.md`, `Readme.md`: replace Gist sync wording with R2 (Gist "until the next
  release").
- `docs/agents.md`: `syncedAt`, lag, review beats agent deletion.
- `docs/privacy-policy.md`: what the bucket holds (ADR decision 14).
- `system-architecture.md`: sync section and diagram (`syncR2.js`, `convergent.js`,
  `__deleted`, `__merged`, the loop, the alarm, the banners).
- Verify: `grep -rniw "gists\?" docs/*.md Readme.md system-architecture.md` lists only
  sentences about the transition; `mkdocs build` succeeds if installed.

## Manual test (before release N; two Chrome profiles + one Firefox profile, `syncTest` on)

1. Wrong keys → Test connection fails; no secret in UI or console.
2. Right keys → OK. Record whether R2 required a payment method and answered `304`.
3. Profile 1 adds a paper → `npx wrangler r2 object get <bucket>/papermemory/tests-memory.json.gz --file out.gz`; the paper is there, `format: 1`.
4. Profile 2 shows it within 5 minutes without action.
5. Offline profile 1 rewrites a note; an agent on profile 2 appends to it; online → profile 1's note everywhere.
6. Opposite duplicate merges on profiles 1 and 2 → one paper on both.
7. Restore an older file on profile 1 → counts shown; newer papers deleted everywhere.
8. Profile with Gist sync on: banner shown; Start syncing R2 → Gist papers present in R2, Gist untouched on GitHub.
9. Firefox repeats 3–5.

## Release N acceptance

- `npm test`, `cd agent && npm test`, `npm run build` pass.
- Every manual test item passes; results of item 2 in the PR 4 description.
- ADR 0003 set to `accepted` in PR 4.

---

## PR 5 — `sync-5-remove-gist` (release N+1, after release N ships)

- Delete the Gist functions of `sync.js` (`getPat`, `getGist`, `createGistWithFile`,
  `getDataForGistFile`, `updateGistFile`, `deleteGist`, `measureCacheTime`), the Gist path of
  `background.js` (`initGist`, `ensureGist`, Gist branches of `pullSyncPapers` /
  `pushSyncPapers`), `@octokit/request`, `test/test-sync.js` and its `--exclude` in
  `package.json`, the Gist banner and the PAT UI.
- Startup migration (once): remove `syncPAT`; `syncState = false`; keep `legacyGistUrl` (or
  build it from a stored gist id if available) and show in `#sync`: `Gist sync has ended.
  Your old Gist is still on GitHub: <legacyGistUrl>.`
- Update the Gist-only flows of `test/test-options.js`; fix every remaining hit of
  `grep -rniwE "gists?|syncPAT|octokit" src test` (files today: `background.js`,
  `badge.js`, `agentAccess.js`, `options.js`, `syncSettings.js`, `io.js`, `tags.js`,
  `fullMemory.js`, `duplicates.js`, `config.js`, `data.js`, `whatsnew.html`,
  `options/index.html`, `welcome/index.html`) so only the URL message and history comments
  remain; same grep over `docs`, `Readme.md`, `contributing.md`, `agent/skills`.
- Verify: `npm test`, `npm run build` pass.
