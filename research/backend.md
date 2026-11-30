# Handoff: Cloudflare R2 as a sync backend for PaperMemory

Status: ready for implementation · Author: Victor (with Claude) · Date: 2026-11-30

Read `AGENTS.md` and the `sync.js` section of `system-architecture.md` before starting.
This plan follows `AGENTS.md` §4: numbered steps, each with a verification check.

---

## 0. Context (read first)

### Why

GitHub Gist sync is slow for large libraries (~1.5 MB uncompressed). The Gist API
truncates file content above 1 MB, so every pull takes two requests: `GET /gists/:id`,
then `raw_url`. R2 gives:

- free egress
- an atomic compare-and-swap on writes (`If-Match`)
- strong read-after-write consistency
- encryption at rest by default

Users bring their own Cloudflare credentials, like the Gist PAT today.

### How sync works today (verified in the code, 2026-11-30)

- `src/shared/js/utils/sync.js`: Gist helpers (`getGist`, `getDataForGistFile`,
  `updateGistFile`, …). `pushToRemote()` and `pullFromRemote()` send `writeSync` and
  `pullSync` messages to the background.
- `src/background/background.js`: `pushSyncPapers()` uploads the **whole** `papers`
  object, stamped with `papers.__syncId = getIdentifier()`. `pullSyncPapers()`
  downloads the whole object, and ignores it if `__syncId` equals the local device id
  (echo suppression).
- `pushToRemote()` is called after every storage write (`paper.js`, `popup.js`,
  `fullMemory.js`, `options.js`).
- A pull **replaces** local papers with remote papers (`initState({ papers: remotePapers })`).
  Writes are last-writer-wins on the whole file, with no conflict detection. Today,
  concurrent edits on two devices can silently lose data.
- Sync setup lives in `src/options/options.js` (`setupSync`, `getSyncStrategy` with the
  `remote-local` / `local-remote` / `merge` strategies, backups via `downloadTextFile`)
  and `src/entrypoints/options/index.html`.
- `wxt.config.js`: `host_permissions: ["*://*/*"]`. Firefox builds are MV2.

### Scope of this handoff (v1)

Add R2 as a **second backend** next to Gist. Keep the same full-snapshot model, with
four improvements:

1. Gzip compression of the payload.
2. Conditional GET (`If-None-Match`) so unchanged remotes cost one tiny `304`.
3. Conditional PUT (`If-Match`) so a device never blindly overwrites another device's write.
4. Coalescing of rapid successive pushes.

### Out of scope for v1 (do not implement)

- Delta / per-paper sync, change logs, tombstones.
- Client-side encryption. The pipeline must leave a slot for it (see §3.4).
- Removing or refactoring Gist sync. Gist must keep working unchanged.
- Upstash or any other backend.

---

## 1. Decisions for Victor (answer before or during implementation)

| # | Decision | Recommended | Alternative |
|---|---|---|---|
| D1 | What to do when a PUT gets `412 Precondition Failed` (another device wrote first) | **Pull the remote, union-merge with local using the existing `mergePapers({syncMerge: true})` logic, retry the PUT once.** Known limitation: a paper deleted on device A while device B edits can come back. | Abort the push, show a sync error, let the user resolve it through the options page. No silent merge, but sync stalls. |
| D2 | Client-side encryption (AES-GCM, passphrase-derived key) | Separate follow-up PR. v1 keeps the slot in the pipeline. | Include in v1. |
| D3 | Dependency for AWS SigV4 signing | **`aws4fetch`** (small, fetch + SubtleCrypto, documented by Cloudflare for R2). Pin an exact version. | Hand-written SigV4 (more code, more risk). |
| D4 | Backend: R2 snapshot vs Upstash Redis with one key per paper | **R2 (decided).** Matches `research/agentic-research-backend.md`: bucket-scoped and prefix-scoped read-only temporary credentials fit a filtered, revocable agent view; SigV4 never sends the secret, while Upstash REST sends a bearer token on every request. Per-key Upstash mainly buys merge correctness, which tombstones (§7.2) give on R2 too, and pulls would need a per-paper change feed PM lacks. | Upstash, only if real delta sync (per-paper versions + change feed) is adopted later. |

The rest of this plan assumes the **recommended** options.

---

## 2. Hard rules

1. **Never issue an HTTP `DELETE`** to R2, from code, tests or docs. The connection test
   overwrites a fixed key instead of creating and deleting one.
2. **Never remove the Gist code path**, and never change its behavior.
3. **Never write secrets** (access key id, secret access key) to logs, the console,
   error messages, test fixtures or docs. Log `[REDACTED]`, as `options.js` already does
   for the PAT.
4. Before any operation that overwrites **local** papers with remote data, keep the
   existing backup behavior: `downloadTextFile(...)` in the options flows.
5. Match existing code style. Make surgical edits only (`AGENTS.md` §3).

---

## 3. Design

### 3.1 Storage keys (`chrome.storage.local`)

| Key | Type | Meaning |
|---|---|---|
| `syncBackend` | `"gist"` \| `"r2"` | Absent means `"gist"` (backward compatible). |
| `syncState` | bool | Existing. Unchanged meaning: sync enabled. |
| `r2Endpoint` | string | S3 API endpoint, e.g. `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`. Ask for the full URL, not the account id, so EU-jurisdiction endpoints also work. |
| `r2Bucket` | string | Bucket name. |
| `r2AccessKeyId` | string | Secret. Never log. |
| `r2SecretAccessKey` | string | Secret. Never log. |
| `r2ETag` | string | Last ETag this device read or wrote. Store it verbatim, quotes included. |

### 3.2 Object layout in the bucket

- Data: `papermemory/memory.json.gz`. Production only.
- Tests (`syncTest` storage flag set, mirroring the Gist `TestsPaperMemorySync`):
  `papermemory/tests-memory.json.gz`.
- Connection test: `papermemory/connection-test.txt`. Each test overwrites it; it is
  never deleted.

### 3.3 Request URLs

Use path style: `${r2Endpoint}/${r2Bucket}/${key}`. Sign every request with
`new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto" })`.

### 3.4 Payload pipeline

```
push: papers (object) → JSON.stringify → gzip (CompressionStream) → [future: encrypt] → PUT body
pull: GET body → [future: decrypt] → gunzip (DecompressionStream) → JSON.parse → papers
```

- Upload with `Content-Type: application/gzip`. **Do not** set
  `Content-Encoding: gzip`, so that `fetch` never decompresses implicitly.
- Keep the `__syncId` stamping exactly as in `pushSyncPapers()`.

### 3.5 Sync algorithm

**Pull** (`pullSyncPapers` when backend is `r2`):

1. `GET` the data key with `If-None-Match: <r2ETag>` if `r2ETag` is set.
2. `304`: return `null`-equivalent "no change". Local papers stay untouched.
3. `404`: no remote yet. Return "no remote", as the Gist path does for a missing file.
4. `200`: decode (§3.4) and store the response `ETag` in `r2ETag`. Then apply the
   existing `__syncId` echo logic and return the papers, as the Gist path does.

**Push** (`pushSyncPapers` when backend is `r2`):

1. Encode the local papers (§3.4).
2. `PUT` with `If-Match: <r2ETag>` if `r2ETag` is set. Otherwise use `If-None-Match: *`,
   which only creates the object if it doesn't exist yet.
3. `200`: store the response `ETag` in `r2ETag`.
4. `412` (D1): pull without `If-None-Match`, union-merge remote into local with the merge
   logic extracted in step 4, write the merged papers to storage, then retry the PUT
   once with the new ETag. If it fails again, show the badge error and stop. Never loop.

**Coalescing:** if a push is in flight when another `writeSync` arrives, set
`pushPending = true`. When the in-flight push finishes, run exactly one more push.

### 3.6 To verify at implementation time (assumptions, not facts)

| # | Assumption | How to verify | Fallback if false |
|---|---|---|---|
| A1 | With `host_permissions: ["*://*/*"]`, fetch from the background (Chrome MV3 service worker, Firefox MV2 background page) is **not** subject to CORS, so no bucket CORS policy is needed. | Step 7 manual test on a bucket **without** a CORS policy, in both browsers. | Document a CORS policy in the user recipe, allowing the extension origin with `GET`, `PUT`, `HEAD` and exposing the `ETag` header. |
| A2 | The response `ETag` header is readable by extension code. | Log `response.headers.get("ETag") !== null` (not the value) in step 7. | CORS `ExposeHeaders: ["ETag"]`, as for A1. |
| A3 | R2 honors `If-None-Match` on GET (returns `304`). | Step 7. | Use `HEAD`, compare the ETag, then `GET` only if it changed. |
| A4 | `CompressionStream` / `DecompressionStream` are available in all supported browser versions (Chrome ≥ 80, Firefox ≥ 113). | Check `wxt.config.js` / store minimum versions. | Bump the minimum version, or skip compression when unavailable (header flag). |

Facts already checked in Cloudflare's docs: PutObject supports `If-Match` /
`If-None-Match`, evaluated atomically; R2 is strongly consistent for read-after-write;
objects are AES-256 encrypted at rest; egress is free; free tier is 10 GB storage,
1M Class A ops and 10M Class B ops per month.

---

## 4. Implementation steps

Each step ends with a **Verify** check. Do not start a step until the previous one
verifies.

**Step 1 — Add the dependency.**
Run `npm install --save-exact aws4fetch`.
*Verify:* `package.json` lists `aws4fetch` with an exact version (no `^`); `npm run build` succeeds.

**Step 2 — Create `src/shared/js/utils/syncR2.js`** with exactly these exports:

- `getR2Config()` → `{ endpoint, bucket, accessKeyId, secretAccessKey }` from storage, or `null` if any field is missing.
- `encodePapers(papers)` → `Uint8Array` (stringify + gzip).
- `decodePapers(bytes)` → object (gunzip + parse).
- `r2Get({ key, etag })` → `{ status, etag, papers }`, `status` ∈ `200 | 304 | 404`.
- `r2Put({ key, papers, etag })` → `{ status, etag }`, `status` ∈ `200 | 412`.
- `r2TestConnection(config)` → `{ ok, error }`. PUT then GET `papermemory/connection-test.txt`, and compare the content. No DELETE.
- `getR2DataKey()` → the data key, honoring `syncTest`.

Throw on any other HTTP status. The error message carries the status and R2's error code
from the XML body, **never** the request headers.
*Verify:* the file lints; `grep -n "DELETE\|delete" src/shared/js/utils/syncR2.js` returns nothing.

**Step 3 — Unit tests**: `test/test-syncR2.js` (mocha, matching existing test style). Mock `fetch`.

- `decodePapers(await encodePapers(x))` deep-equals `x`, for a fixture of ≥ 1 MB.
- `r2Get` sends `If-None-Match` only when an etag is given, and maps 200/304/404.
- `r2Put` sends `If-Match` when an etag is given and `If-None-Match: *` otherwise, and maps 200/412.
- No mocked request URL or header contains the secret access key (only the signature).

*Verify:* `npm run test:file test/test-syncR2.js` passes.

**Step 4 — Extract the merge logic.**
Move the union-merge block of the `"merge"` branch in `options.js` (the loop that builds
`mergedPapers` with `mergePapers({ ..., syncMerge: true })`) into an exported pure
function `mergeSyncPapers(localPapers, remotePapers)` in `sync.js`. Make the options
`"merge"` branch call it. Change no behavior.
*Verify:* existing tests pass (`npm test`). A new unit test checks that the result keeps
papers that exist on only one side, and that `__dataVersion = min(local, remote)`.

**Step 5 — Branch the background on `syncBackend`.**
In `background.js`, make `pushSyncPapers()` and `pullSyncPapers()` call the R2 path
(§3.5) when `(await getStorage("syncBackend")) === "r2"`. Otherwise run the existing
Gist code, untouched. Add the coalescing flag (§3.5). Make `initGist()` a no-op when the
backend is `r2`.
*Verify:* the diff of the Gist branches is empty except for indentation. A Gist sync
smoke test (existing manual `test/test-sync.js`) still passes.

**Step 6 — Options UI.**
In `src/entrypoints/options/index.html` and `options.js` (`setupSync`):

- Add a backend selector (GitHub Gist / Cloudflare R2), stored in `syncBackend`.
- Add R2 fields: endpoint, bucket, access key id, secret access key (`type="password"`).
- Add a **"Test connection"** button calling `r2TestConnection`. Show OK or the error
  message, without secrets.
- When enabling R2 sync with an existing remote object, reuse the existing
  `showSyncWarning` / `getSyncStrategy` flow (`remote-local` / `local-remote` / `merge`),
  including the backup downloads, with `r2Get` / `r2Put` instead of the Gist calls.
- "Stop syncing" clears only `syncState` and the R2 secrets, as it does for the PAT. It
  never touches the bucket.

*Verify:* the manual run in step 7 covers this flow.

**Step 7 — Manual end-to-end test** (two Chrome profiles + one Firefox profile, one real
test bucket, `syncTest` enabled):

1. Enter wrong credentials, then Test connection → clear error, no secret visible in the UI or console.
2. Enter correct credentials → Test connection OK. Record A1/A2 results (bucket has **no** CORS policy).
3. Profile 1: add a paper → the object appears in the bucket (`wrangler r2 object get <bucket>/papermemory/tests-memory.json.gz --file out.gz`, then `gunzip` and check the JSON).
4. Profile 2: open the popup → the paper appears. Reopen → the network log shows a `304` with no body (A3).
5. Go offline in profile 1, add paper X. Profile 2 adds paper Y. Bring profile 1 back online and trigger a push → `412`, merge, retry → both X and Y are on both profiles.
6. Repeat steps 3–4 in Firefox (A4).
7. Switch the backend back to Gist → Gist sync still works.

*Verify:* every item passes. Note the results for A1–A4 in the PR description.

**Step 8 — Docs.**

- `system-architecture.md`: extend the `sync.js` section with the R2 backend, the object
  layout, the ETag/412 behavior and the known limitation (deletes can come back on merge).
- `docs/`: add a user recipe "Sync with Cloudflare R2" (see §5).

*Verify:* `mkdocs build` (if used in CI) succeeds, and the recipe contains no real credentials.

---

## 5. User setup recipe (for `docs/`, usable by a human or their coding agent)

1. Create a Cloudflare account. Enabling R2 may require a payment method on file. The
   free tier covers PaperMemory's usage.
2. Create the bucket:
   ```sh
   npx wrangler login
   npx wrangler r2 bucket create papermemory
   ```
3. In the dashboard, go to **R2 → Manage R2 API tokens → Create token**. Choose
   permission **Object Read & Write**, scoped to the **papermemory bucket only**. Never
   create an account-wide token for this: your Cloudflare account may also control
   your domains and DNS.
4. Copy the **S3 endpoint URL**, the **Access Key ID** and the **Secret Access Key**
   directly into PaperMemory → Options → Sync → Cloudflare R2. Don't paste them into a
   chat with an AI agent.
5. Click **Test connection**, then **Start syncing**.
6. *(Only if A1 turned out false)* apply the CORS policy:
   `npx wrangler r2 bucket cors set papermemory --file cors.json`.

---

## 6. Done criteria

- [ ] All steps verified. `npm test` and `test/test-syncR2.js` pass.
- [ ] Gist sync behavior is unchanged (step 5 and step 7.7).
- [ ] No HTTP `DELETE` anywhere in the R2 code path.
- [ ] No secret in logs, errors, tests or docs (grep for `r2SecretAccessKey` usages: only storage reads and the `AwsClient` constructor).
- [ ] A1–A4 results recorded in the PR.
- [ ] D1–D3 choices recorded in the PR.

## 7. Follow-ups (separate PRs)

1. Client-side encryption (D2), in the §3.4 slot.
2. Tombstones (`deletedAt`) so merges no longer bring back deleted papers.
3. Measure: compressed size of a real 1.5 MB Memory; cold and warm pull times for Gist and R2.
