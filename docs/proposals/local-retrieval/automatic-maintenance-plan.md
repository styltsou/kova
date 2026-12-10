# Automatic search maintenance and searchable-folder lifecycle

Created: 2026-12-10.

Status: **implementation plan for review; no implementation authorized by this document**.
The human requested this plan and approved these product decisions on 2026-12-10:

- Normal index maintenance is automatic. Manual checking is a recovery tool.
- Consent follows a **verified move of the selected searchable folder**, including a move outside
  its previous path. This does not authorize following arbitrary individual files out of scope.
- Derived index data for a missing selected folder may be cleaned up after 30 days under the
  eligibility rules below. **Disconnected drives are never subject to that automatic cleanup.**

Read with the [PRD](local-retrieval.md), [technical plan](technical-plan.md),
[interaction contract](../../interaction.md), and repository `AGENTS.md`. This document refines
search maintenance only. It does not start M4, bypass the existing T6 native-review gate, authorize
T7, add a headless indexer, or authorize Windows/macOS release work. Implement one approved task at
a time and stop at its gate.

## 1. Outcome and scope

While Kova is open, searchable folders remain up to date through successful Kova actions,
filesystem notifications, source reconnection, and bounded periodic reconciliation. A restart
catches up with changes made while closed. The selected browsing view and Settings visibility do
not determine which searchable folders receive maintenance.

Unchanged content keeps its compatible embedding through verified relocation. Unavailable sources
are excluded from current results but retain their index. A folder that stays missing on its
verified, available source eventually loses its derived data, without losing the small recovery
record or touching any original photo.

Automatic maintenance does not mean automatic reranking of an open query. Preserve the existing
search snapshot, selection, viewer ordering, and explicit Refresh results behavior. Invalidated
results may disappear; verified path changes may update locations without changing their order.

Out of scope: machine-wide searches for lost folders, writing marker files into photo folders,
tracking while Kova is closed, OS file-history services, cloud-provider indexing, automatic content
verification of every unchanged byte, new exclusion controls, and changing search ranking/models.

## 2. Current implementation and gaps

Inspection baseline: 2026-12-10 working tree, including the Settings change removing per-folder
pause. Reinspect before implementation because other work may change these files.

| Area | Current behavior | Required change |
| --- | --- | --- |
| `retrieval/folders.rs` | Version 1 native-byte path list; legacy paused entries load as active | Stable root IDs, identity evidence, revisions, crash-safe relocation |
| `retrieval/catalog.rs` | Schema version 2; incompatible schemas are dropped; path-keyed files and root scan times | Preserve existing vectors through supported migration; lifecycle and retention records |
| `retrieval/reconcile.rs` | Walks roots; inode-based file moves on Unix; unavailable roots retain rows; unlisted rows pruned | Scoped incremental checks, safe root relocation, retention-aware pruning |
| `retrieval/service.rs`, `index.rs` | Coalesced passes combine checking, hashing and embedding; normal pass requires an installed model | Model-independent maintenance scheduler and separately admitted inference |
| Kova action adapters | Save, Trash, undo and folder/file actions report affected paths | Structured successful operations with old/new paths and identity evidence |
| `gallery-core/src/watcher.rs` | Nonrecursive active-folder and recursive browsing-tree watchers | Shared bounded notifications covering all searchable roots, lifecycle and degradation reporting |
| `src-tauri/src/search.rs` | Launch catch-up and worker lifecycle | Resume, source-change and focus hints; maintenance events |
| Search/settings frontend | Unavailable state and manual checking; results are snapshots | Root lifecycle states, Locate folder, invalidation/remapping events |

Do not treat existing inode-based file matching as a complete root identity implementation. Do not
apply the current incompatible-schema drop policy to this upgrade: it would discard the very
offline-source vectors this work promises to retain.

## 3. Product and safety invariants

1. Retrieval never writes, moves, trashes, or deletes original media. Cleanup changes Kova data only.
2. A path is a location, not sufficient source identity. A new drive or directory at an old path
   does not inherit consent or old vectors automatically.
3. Root consent follows a verified directory relocation; a filename, folder name, similar contents,
   or a device/inode number alone after an arbitrary offline interval is not sufficient proof.
4. Ordinary files moved outside all selected roots leave search. Their destination is not enabled.
5. Unknown availability, permission errors, incomplete walks, and watch failures never prove deletion.
6. Disconnected roots and their referenced content/vectors are protected from every automatic GC
   path, including generic orphan cleanup and any storage budget. Explicit Stop searching or Clear
   index remain deliberate user actions, outside the automatic expiry policy.
7. Missing/deleted locations do not enter newly issued results. Existing snapshots are invalidated
   promptly without silently reranking the surviving results.
8. All work is bounded, cancellable, resumable and subordinate to browsing and submitted queries.
9. A stale event, action receipt, scan, or inference job cannot overwrite newer policy or location.
10. Manual checking is never required to recover from an ordinary missed event or watcher failure.

## 4. Root identity, availability and durable state

### 4.1 Authoritative preferences

Keep consent outside the disposable catalog. Extend the root-preference format with:

- A persistent opaque root ID, lossless native location, and monotonically increasing revision.
- Last verified volume identity, directory identity, and volume-relative location where available.
- Evidence strength and provenance; do not encode an unverified hint as a verified identity.
- Any unacknowledged relocation intent needed to replay a preference/catalog transition safely.

Choose the exact lossless, versioned encoding in AM1/AM2. Preserve non-UTF-8 Unix paths and legacy
`E`/`P` records. Reject damaged/unknown formats without silently replacing consent. Atomic writes
must preserve the old readable file until the new one is durable. Do not introduce a dependency
merely to generate IDs or serialize records when existing facilities suffice.

The catalog mirrors root ID/revision and stores observations, availability, pending maintenance,
retention accounting and scan coverage. Catalog loss resets uncertain cleanup history to zero;
preferences still identify all selected roots. Never infer elapsed missing time from a missing DB.

Represent live versus retained membership explicitly enough that an ancestor's successful walk cannot
discard data protected by a separately selected missing/offline descendant. A path range alone is
not a sufficient retention owner. Keep cleanup accounting per selected root, even when overlapping
roots share the same file row/content and are enumerated only once.

### 4.2 Platform evidence

Linux first: inspect the actual filesystem, mount topology and installed APIs in AM1. Assess stable
filesystem/volume identifiers, mount-instance identifiers, directory device/inode, birth/generation
information or persistent handles where available, and paired live move events. `st_dev` is not a
durable volume ID across mounts; a mount path or `/dev/...` name is not one either. Directory mtime
does not identify the directory or establish freshness of its whole subtree.

Record an explicit evidence matrix: which combination permits automatic relocation, which only
produces a candidate, and which yields unknown. Filesystems without sufficient evidence use Locate
folder rather than weaker automatic matching. Bind mounts, nested mounts, overlay/network filesystems
and inaccessible mount metadata must fail conservatively. Do not assume filesystem UUIDs alone
distinguish cloned volumes or simultaneous duplicate mounts.

Source checks belong behind small concrete, Tauri-independent adapters in core. `src-tauri` may
subscribe to native mount/resume events and deliver hints; core revalidates before acting. Choose
any additional native dependency only after AM1 establishes the need and it is approved.

### 4.3 Root lifecycle

Availability and maintenance freshness are separate properties; a present root may still have dirty
work or an incomplete check. Use typed backend states equivalent to these semantics:

| State | Evidence | Data and next action |
| --- | --- | --- |
| Available | Selected directory and source identity verified | Search eligible current entries; reconcile dirty work |
| Disconnected | Original source is absent/unmounted | Retain everything; exclude results; await reconnection |
| Missing | Original source is verified available, but selected directory is absent | Try bounded relocation; retain data during eligible grace time |
| Inaccessible | Source/path cannot be inspected due to access or I/O errors | Retain; suspend grace; retry with backoff |
| Identity uncertain | Old path now resolves to an unverified/different source or directory | Retain old data; do not index replacement; offer Locate |
| Cleaned | Missing-root grace expired and derived membership was reclaimed | Keep small root/recovery record; reprepare if located later |

On reconnection at a different mount point, resolve the verified volume-relative path, validate the
directory identity, rebind, then reconcile. An empty directory underneath an unmounted mount point
must never be mistaken for an available empty source.

## 5. Verified relocation and consent

### 5.1 Evidence and discovery boundaries

Accept a relocation only after revalidating its candidate against current disk state and root revision:

1. A successful Kova operation supplies an explicit old/new mapping and backend identity/receipt.
2. A paired native move notification supplies a candidate; core validates source/destination identity.
3. After restart or lost events, a candidate discovered in an already approved tree, the remembered
   parent's immediate directory entries, or a verified remounted source can qualify only if the
   platform adapter establishes identity strongly enough. Inspect candidate directories, not their
   photo contents, before consent is rebound.

Bound discovery: at most 4,096 immediate directory entries in the remembered parent per attempt,
no recursive expansion outside selected roots, and one coalesced discovery attempt per root per
maintenance cycle. Treat limits as incomplete discovery, never deletion evidence. Already approved
trees use the normal walk budgets. Recheck known candidates on relevant events rather than
repeatedly searching. These are starting engineering limits to measure in AM1/AM9.

If the parent or an ancestor also moved beyond what these checks can establish, or native identity
is insufficient, offer Locate folder. The plan does not promise automatic discovery of an arbitrary
offline move to an unknown location elsewhere on the computer.

Consent following a root is distinct from allowing new unrelated parents or siblings: only the
verified selected subtree becomes searchable at its new location. Newly moved-in contents of that
subtree then follow normal search eligibility. Independently selected nested roots follow a verified
ancestor move as well; do not silently create registrations for unselected descendants.

### 5.2 Commit sequence

1. Validate candidate, no-symlink containment, identity evidence, root policy revision and affected
   nested registrations. Confirm the old source is not still present as a distinct copy.
2. Persist one revisioned relocation intent with authoritative preferences, covering all affected
   selected roots. Stop admitting work from their old revisions. Queries cannot mix old/new mappings.
3. Under the writer lease, transactionally remap affected file/root paths using native component
   boundaries; preserve file/content IDs and vectors where valid. Resolve overlapping roots and
   destination collisions before publishing. A conflict triggers reconciliation, never overwrite.
4. Apply/replay the preference intent idempotently, update watches and work roots, publish the new
   revision, then acknowledge the intent. Unlisted-row pruning must wait for this replay barrier.
5. Reconcile the destination and drain events received during transition. Relocation alone does not
   certify that every file is unchanged. Current content observations and safe-open checks still apply.

Preferences and SQLite cannot commit atomically together. AM2 must specify and test the exact intent
ordering and startup replay protocol, including failure at every persistence boundary. No startup
cleanup may destroy old rows because only half a relocation committed. Catalog rebuild reconstructs
the current preferences without resurrecting an obsolete mapping.

A same-volume verified move can preserve existing content links without rehashing unchanged files.
A cross-volume move needs a successful Kova operation or explicit Locate to establish the new root
when native identity does not survive. Hash destination bytes to reuse compatible content vectors;
similar contents alone never transfer consent. Keep source vectors protected until destination
reconciliation completes or its retention protection expires safely. Partial operations report only
their committed mappings. Undo uses the existing Rust-issued receipt and the same reverse protocol.

Locate accepts a root ID, expected revision, and native-picker candidate. Rust validates and
reconciles it. The user selecting a replacement explicitly authorizes that location; an unrelated
replacement gets fresh associations, never old vectors by matching relative names.

## 6. Automatic updates and scheduling

### 6.1 Two work classes

Separate **maintenance** (availability, locations, metadata observations, invalidation, relocation,
and cleanup) from **preparation** (content hashing/decoding/inference). Maintenance must work when
the model is absent, unloaded, removed, or failed. Avoid loading the model for unchanged checks,
deletions or path remaps. Model loading happens only when eligible inference/query work needs it.

Keep one coordinated writer and bounded work queues. Reuse the existing lease and foreground gate;
do not build an independent concurrent writer. Prioritize urgent invalidations, interactive browsing,
submitted queries, small maintenance batches, preparation, then bulk verification/cleanup. Break long
walks and commits into bounded units so they do not hold up query handling.

The existing global Pause remains a preparation pause: no recursive walks, hashing or inference
while paused. Successful Kova-operation invalidations, cheap source-state checks, and dirty hints
remain active to prevent known-stale results. Dirty queues collapse when necessary and drain on
Resume. Suspend automatic expiry while paused. Do not reintroduce per-folder Pause. Record this
precise interpretation in the interaction contract and tests when implementing it.

### 6.2 Trigger matrix

| Trigger | Work | Admission/coalescing |
| --- | --- | --- |
| Launch | Replay intents; verify sources; attach watches; reconcile roots; queue preparation | Background, fair root order; no startup UI blocking |
| Add root / Locate / Resume | Verify identity and schedule affected root | Immediate coalesced request |
| Successful Kova action | Apply exact invalidation/remap; mark affected paths/subtrees dirty | Prompt; preserve operation order/revision |
| External create/modify/delete/rename | Validate event and reconcile affected scope | 250 ms quiet debounce, at most 2 s initial batching delay |
| Source connection/disconnection or mount change | Reclassify affected roots, suspend/protect or reattach | Prompt; precedes pruning/cleanup |
| System resume | Treat coverage as uncertain, revalidate sources/watches, catch up | One coalesced cycle; no credit for sleep |
| App regains focus | Cheap source check; schedule already overdue/dirty reconciliation | Rate limit to once per 30 s; no full scan on every focus |
| Periodic safety cycle | Check source states, due root coverage and degraded watchers | Every 10 min; bounded round-robin work |
| Watch overflow/failure/gap | Mark affected coverage uncertain and request reconciliation | Automatic; no requirement to press Check |
| Search finds stale candidate | Exclude it and enqueue a deduplicated path hint | Never trigger one full pass per query |
| Manual Check for changes | Raise priority of reconciliation and retry watch attachment | Same scheduler/safety rules; no special correctness path |

For degraded/unavailable watches, attempt reconciliation of affected roots every 2 minutes, with
fairness/backoff and the same budgets. Retry unavailable source discovery at most every 60 seconds
when native notifications are unavailable, backing off to at most 10 minutes for persistent errors;
explicit source/focus/resume hints can wake it sooner. Healthy quiet roots need only the 10-minute
safety cycle. These are initial defaults, not user-facing settings or throughput guarantees.

Schedule from monotonic deadlines while running. Do not replay a timer for every missed interval
after sleep or launch. Maintain a per-root due/dirty state, coalesce overlapping subtree work, and
ensure one busy root cannot indefinitely starve other roots. Keep failed/delayed work queued with
bounded exponential backoff; surface persistent failures.

### 6.3 Watch service

- Search coverage persists for all selected roots while the app runs, independent of navigation.
- Use one shared notification service, deduplicating overlapping search/browsing subscriptions where
  practical. A logical root subscription is not one OS watch: recursive Linux coverage uses directory
  watches. Do not create watches per image or tile.
- Watch selected roots recursively and their relevant parents nonrecursively to discover root renames
  and deletion/recreation. A parent watch does not authorize indexing siblings. Mount/source hints
  cover unavailable roots whose old parent cannot be watched.
- Start subscription before initial enumeration, buffer/coalesce events during the walk, and drain
  them before reporting current coverage. Increment watch/scan epochs across reattachment.
- Retain paired rename information and event-loss signals; the existing path-only callback is not
  enough. Events are hints and require validation, never unconditional SQL instructions.
- Start with a shared search budget of 10,000 watched directories, additionally bounded by actual OS
  availability. Do not raise system limits automatically. Report covered/degraded roots explicitly.
- Bound pending event/dirty entries to 8,192. On overflow, collapse affected scope to a root-dirty flag
  and schedule a full bounded check. Unknown affected roots means mark every subscribed root dirty.
- Handle all watcher errors, not only max-watch errors. A failed subscription, lost stream or silently
  detached subtree must not leave the UI claiming updates are current.
- Ignore Kova-owned cache/config writes and file-access notifications. Deduplicate action hints and
  their later watcher echoes. Close/unsubscribe cleanly without callback/shutdown deadlocks.

### 6.4 Incremental reconciliation and file stability

Use the smallest scope justified by the event: one file, both sides of a rename, or a subtree.
Deletion of a directory invalidates its descendants promptly. Root deletion goes through the source
state machine rather than the ordinary descendant-delete path. Changes to `.nomedia`, eligibility,
new directories, or ambiguous events require an appropriate subtree/root check.

Do not interpret a single write event as a completed photo. Wait for a stable observation/closed-write
hint where available; validate again during safe-open/hash and before commit. Transient missing,
partially written, locked or swapped files remain retryable and must not become permanent corrupt
photo failures. A 2-second batch deadline starts work, not permission to publish unstable content.

Retain the existing walk caps (200,000 images / 50,000 directories), skip rules and unreadable-subtree
protection. Partial/cancelled/limited checks never remove unobserved data. A bounded cycle may leave
backlog; report last completed coverage and dirty state honestly, and avoid restarting the same prefix
forever. Record continuation/fairness strategy in AM3. Metadata checks are not a guarantee against
metadata-preserving byte edits; the separate thorough-verification control remains outside this work.

## 7. Thirty-day cleanup and reusable content

### 7.1 Grace-time semantics

The grace is **30 eligible days (720 hours), not 30 wall-clock days since the last sighting**.
This conservative interpretation is required because the app cannot observe a disconnected source
while it is closed. It can take longer than a calendar month to reclaim data, especially for users
who rarely run Kova. Never claim otherwise in the UI or implementation report.

A root may accrue eligible missing time only while all of these conditions hold:

1. The original source identity is verified available; the expected mount topology is intact.
2. The selected directory is definitively absent, with sufficient accessible ancestry to rule out a
   permission failure or missing nested mount. A different object at the old path is uncertainty.
3. Bounded relocation attempts have not established the new location and no relevant transition,
   queued relocation or verification is unresolved.
4. Kova is running, monitoring source availability reliably, not suspended, and not globally paused.

Accumulate conservative, monotonic intervals between qualifying checks, with fresh checks at both
ends. Each interval is at most 60 seconds and requires uninterrupted trustworthy source monitoring.
An event-stream gap, disconnect, I/O/access failure, clock/suspend discontinuity, or unknown state
discards the uncheckpointed interval. Without trustworthy source monitoring, do not accrue time.
Never reconstruct eligible time from wall-clock subtraction after restart, sleep, or a monitoring gap.
Checkpoint the accumulated duration; a crash may lose some credited time, never add uncertain time.

Disconnect or uncertainty suspends accrual and **forbids cleanup regardless of previously accrued
time**. Reconnection requires fresh source verification and a missing-folder check before further
accrual. A verified return/relocation resets missing time. Merely changing the clock must not mature a
root, nor make a disconnected source eligible. Thirty days of disconnected time contributes zero.

### 7.2 Cleanup transaction and recovery

At or above 720 eligible hours, immediately before admitting cleanup, recheck current source identity,
availability, root revision, definitive absence, pending transitions and protection references. The
root must still be Missing. Serialize cleanup with source transitions and the writer lease. A detected
disconnect/gap cancels remaining batches; eligibility cannot be latched at the start of a long job.
Checkpoint each bounded batch and allow interruption. Native observations are not an atomic promise
that a drive cannot disconnect one instant later; AM1/AM7 must test the actual observation/commit race
and document the boundary, with conservative cancellation on any detected uncertainty.

Remove that root's retained file membership and associated jobs; keep files covered by another root.
Only garbage-collect content/vectors that no live or retained membership, active job, relocation,
or undo-reuse protection still needs. Mark the root Cleaned and keep its small recovery/consent record.
Locating/returning later rechecks the location and builds missing derived data automatically. If identity
cannot be reestablished, require explicit Locate; never index a replacement at the old name silently.

Normal successful checks may remove deleted descendants without waiting 30 days; this grace protects
an unavailable **selected root**, not every deleted photo. Explicit Stop searching removes consent
and its protection immediately (preserving overlap) and queues bounded data cleanup. Neither operation
ever permanently deletes original files or empties the system Trash.

### 7.3 Short content reuse retention

Separate eligibility from retention. Deleted locations leave search immediately, but their unreferenced
content vectors may stay in a private reuse cache for up to 7 days, capped at 256 MiB initially, oldest
unprotected entries evicted first. This supports ordinary undo and copy/delete moves across volumes
without holding stale file paths in the searchable universe. Missing selected-root data and offline
root references are not this cache and are never charged to or evicted by its cap.

Protect content required by an in-progress verified relocation/reconciliation, subject to bounded
job lifetime/recovery; abandoned jobs must release protection. Reattachment/restoration hashes current
bytes before linking retained content. Retention never makes a stale path searchable. Explicit model
removal and Clear index keep their documented intentional removal semantics. Under disk pressure,
report protected storage rather than silently sacrificing disconnected-root vectors.

These short-cache numbers are proposed engineering defaults, distinct from the approved 30-day root
policy; measure them at AM7/AM9. Do not change the root protection rule to meet a cache-size target.

## 8. Persistence, queries and frontend contract

Persist per-root dirty/check-required intent before acknowledging work where needed; individual watcher
events need not be journaled exhaustively. On crash/restart all roots get a catch-up check, so a lost
hint is not permanent lost work. Use root revision, scan/watch epoch and file observation to reject
obsolete completions. Preserve content AUTOINCREMENT/non-reuse safety. Extend the existing single-writer
lease to migrations, maintenance, relocation, and GC; recover dead work through normal expiry rules.

Scope eligibility must use verified root/source membership and revisions, not just old path prefixes.
Candidate validation must check available native file identity as well as size/time, so a replacement
at the same path cannot borrow a previous file's embedding before the next walk. Update both meaning
and name search validation as needed. A retained row is not a ready current location. Keep stable
location IDs non-reused, or pair them with a generation, so invalidating an old snapshot cannot target
a different file after deletion/reinsertion. Readiness still cannot detect every byte edit that
preserves identity and metadata; do not imply that ordinary checks are thorough hashing.

Use real in-place migration from the current supported schema, preserving all profiles/vectors and
unavailable-root rows. Back up or fail safely on incompatible/failed upgrades; no drop-and-rebuild
fallback that discards offline data silently. No missing-time credit for legacy roots. Available legacy
paths acquire verified evidence on inspection; unavailable legacy roots remain unknown/protected until
reattached or explicitly located. Cache rebuild is still a deliberate recoverable operation, not the
default migration method. Do not promise that external OS cache eviction preserves the index.

Backend status should distinguish source state, last complete check, current dirty/backlog state,
watch degradation, preparation progress and retained/cleaned state. Existing model runtime state is
not a sufficient maintenance status. Keep emitted aggregate status free of routine full user paths;
path-bearing remaps/invalidation payloads are explicit authorized UI data, bounded and revisioned.

Add semantic commands/events, final names chosen at implementation:

- Locate a selected root using its ID, expected revision and picker candidate; report verified
  relocation versus explicitly authorized replacement and reconciliation progress.
- Maintenance invalidation/remapping carrying stable IDs, root revisions and affected scopes.
  For large changes send a revisioned scope invalidation, not millions of IPC paths.
- Read maintenance/source/retention status; manual Check goes through the same scheduler.

React uses typed wrappers and never accesses the filesystem. UI copy says Disconnected, Missing,
Cannot access, Checking location, or Index cleaned as appropriate; it does not guess deletion from
unavailability. Locate and Stop searching remain available. No modal/toast for every timer or ordinary
event. Preserve the title-bar activity convention and existing snapshot/keyboard contract. When
invalidating a viewed item, reuse the existing recoverable missing-file behavior and selection rules.

## 9. Delivery tasks, dependencies and gates

This is a new AM sequence, not a renumbering of existing T1–T9. Completion of a task does not authorize
the next task. The human explicitly approves implementation tasks; this request is documentation only.

### AM1 — Source identity and event feasibility

**Scope:** inspect Linux native interfaces and current dependencies; use generated fixtures and small
test probes only when this task is authorized. Define evidence strength, source monitoring, and the
limits of verifying offline relocation. Establish an injectable source/clock/watch interface for tests.

**Deliverable:** `am1-results.md` with evidence matrix, filesystem support/fallbacks, mount/sleep
monitoring reliability, root-follow behavior, proposed dependency changes, and exact preference/schema
design for AM2. Validate rename pairing, root/parent moves, unplug/replug classification and reused
mount paths. External drive mutation requires explicit test-source selection; never delete real photos.

**Gate:** human reviews feasibility before formats or cleanup logic are implemented. If safe identity
or availability cannot be established for a filesystem, explicitly choose protected unknown/Locate;
do not lower the safety requirement.

### AM2 — Root identities, migrations and replay protocol

**Depends on:** AM1 approval. **Ownership:** `retrieval/folders.rs`, `catalog.rs`, core root/source
types and focused tests. Add authoritative root IDs/revisions and durable relocation intents; catalog
mirror/lifecycle/protection fields and supported in-place schema migration. Specify overlap/membership
representation without importing the entire original draft data model unnecessarily.

**Acceptance:** legacy `E`/`P`, non-UTF-8 paths, damaged preferences, available/unavailable legacy roots,
failed/partial migration, schema mismatch, multi-root intent replay and all crash boundaries preserve
consent and existing vectors. No automatic cleanup enabled yet. Unsupported older versions must not
silently overwrite the newer preference format.

**Gate:** review migration/replay test evidence and format compatibility before scheduling changes.

### AM3 — Model-independent maintenance and bounded scheduler

**Depends on:** AM2. **Ownership:** `retrieval/service.rs`, `index.rs`, `reconcile.rs`, scheduling types
and tests; `src-tauri/src/search.rs` lifecycle adaptation only.

Implement maintenance/preparation split, root-dirty coalescing, timers, launch catch-up, fairness,
continuation and backoff. Connect core source-state checks. Implement global Pause semantics and
model-independent name catalog maintenance. Introduce injectable time; no wall-clock sleeps in timer
tests. Maintain query priority/foreground yielding and idle model unloading.

**Acceptance:** launch and periodic checks catch offline fixture changes with no Settings action;
model absent/failed stays unloaded during maintenance; repeated focus/timer hints do not flood work;
one large root cannot starve others; pause/resume and process-kill recovery preserve pending work.
No expiry collection enabled yet.

**Gate:** review scheduling/cancellation and browsing-impact evidence.

### AM4 — Structured Kova action integration

**Depends on:** AM3. **Ownership:** core action receipts and retrieval adaptation; thin adapters in
`src-tauri/src/commands/{files,folders,clipboard}.rs` and undo paths as required.

Deliver exact successful create/change/delete/restore/move mappings and root revisions instead of
flattening all operations to touched paths. Invalidate directory descendants and handle partial actions
without false success. Wire verified root/nested-root remapping with replay. Do not alter filesystem
operation safety, Trash semantics or Rust-issued undo tokens.

**Acceptance:** internal rename/root move, file move, flatten, save-as-copy, replace save, Trash and
undo update catalog/locations automatically, without inference for unchanged verified moves. Failed
actions cannot remap roots. Stale completions and action/watcher echoes are harmless.

**Gate:** review action/undo and crash-consistency evidence.

### AM5 — Search-wide notifications and incremental reconciliation

**Depends on:** AM3/AM4. **Ownership:** `gallery-core/src/watcher.rs`, retrieval notification/dirty
handling and existing browsing subscriptions where needed; minimal Tauri wiring.

Add shared bounded subscriptions for all roots/parents, paired rename hints, watch epochs and all
error/overflow reporting. Watch-before-walk/drain protocol; incremental file/subtree work and stable
write retries. Add automatic fallback, retry and fair watch-budget allocation. Verify browsing watcher
behavior remains intact across navigation.

**Acceptance:** an externally changed file in an unopened searchable root is updated automatically;
bulk import settles without a pass per event; `.nomedia` and subtree moves reconcile correctly;
startup races, queue overflow, watch limits and failed watches all recover automatically. Unstable
writes are retried; no out-of-scope sibling contents are read.

**Gate:** native Linux watcher check plus queue/fallback test review.

### AM6 — External root relocation, reconnect and Locate

**Depends on:** AM2–AM5. **Ownership:** core root/source lifecycle and intent replay; Tauri command,
DTO/bindings and focused Locate UI. Implement platform event hints for mounts/resume in the adapter.

Implement verified external move/rebind, bounded offline discovery, volume-relative reconnect,
identity-uncertain handling and explicit Locate. Update nested registrations, watches, jobs and scope
as one logical transition. Copies and cross-volume moves never acquire consent through similarity.

**Acceptance:** live same-volume root rename, selected ancestor move, restart with nearby rename,
reconnect at new mount location, ambiguous duplicate, different directory at same path, failed Locate,
and unrelated explicitly selected replacement all behave according to §§4–5. Insufficient evidence
retains vectors and asks for Locate instead of guessing. Same-content destination can reuse vectors.

**Gate:** human checks external rename/move and real reconnection/Locate in the native Linux window.

### AM7 — Retention accounting and protected cleanup

**Depends on:** AM6 and its native gate. **Ownership:** core lifecycle/GC/protection/reuse-cache records
and tests. Implement eligible-time accumulation and checkpointing, preflight/revalidation, interruptible
cleanup, overlap preservation and small recovery records. Audit every existing garbage-collection path.

**Acceptance:** fake-clock tests cross 720 eligible hours; 90 disconnected calendar days contribute
zero; disconnected roots with previously matured counters are still protected; restart/sleep/unknown
gaps add no time; clock jumps cannot expire data; reconnect/Locate/return cancels or resets expiry;
permission errors, nested mount loss, replaced mounts and identity uncertainty preserve data. Inject
disconnect/rename/crash during each cleanup batch. Shared/offline vectors survive unrelated root or
short-cache cleanup; caps never evict protected content. A successful ancestor scan cannot reclaim
a separately selected missing/offline child's retained data. Explicit Stop searching still removes
consent.

**Gate:** safety review of the complete GC call graph and race evidence before automatic expiry is
enabled in normal startup. Until this gate, keep expiry collection disabled rather than approximate it.

### AM8 — Maintenance status and stable search views

**Depends on:** AM5–AM7. **Ownership:** status DTOs/events, typed frontend API, search store/results,
Settings/Locate status and interaction regression tests. Complete any preliminary AM6 UI integration.

**Acceptance:** distinguish disconnected/missing/inaccessible/uncertain/cleaned, automatic fallback
and dirty coverage; reflect invalidations/remaps in palette, search grid and viewer; preserve ranking,
selection and keyboard semantics; Refresh results remains explicit; Check is a safety control, never
required by the happy path. No inference triggered by periodic UI polling. Update interaction docs
with the approved behavior and tests together; do not redesign Settings or start general M4 polish.

**Gate:** human reviews native UI states and snapshot behavior.

### AM9 — Integration, performance and release evidence

**Depends on:** AM1–AM8. Run the entire required check suite and generated-fixture native scenarios.
Record cold/warm 20k/100k maintenance, burst imports, deep moves, mixed available/offline roots,
watch-budget degradation, query latency, CPU/wakeups, model loads, RSS and storage retention. Record
backlog completion and per-root fairness rather than only the fastest root. Compare browsing/indexing
on and off against the existing blueprint budgets. Tune only measured engineering defaults.

Targets for small, quiet local fixtures: Kova action invalidation visible within 1 second; external
stable deletion/change admitted to maintenance within about 1 second with healthy watches; no model
load for an unchanged cycle or pure deletion/remap. New-photo semantic readiness additionally depends
on queue and inference time, and is not promised within 1 second. A periodic cycle starts by its due
time but cannot promise full completion of every huge tree in 10 minutes.

**Deliverable:** `automatic-maintenance-results.md`, updated progress/decisions/platform checklist,
actual commands/results, performance evidence and remaining limitations. Validate installed Linux
build with network off, Wayland/X11 where available, restart/forced termination and native reconnection.

**Gate:** stop for human review; no automatic M4, T7, headless indexing, or Windows/macOS release work.

## 10. Verification matrix

Use temporary generated fixtures; simulate source identities, clocks, watch failures and alternate
volumes through injected adapters when native fixtures cannot reproduce them. Clearly label simulated
evidence. Do not claim real mount/unplug testing from a directory rename simulation.

| Family | Required cases |
| --- | --- |
| Consent/identity | Verified root follow outside old scope; ordinary file leaving scope; copy versus move; reused inode candidate; cloned/ambiguous volume; symlink/ancestor swap; same name different source |
| Root topology | Selected root/ancestor rename; nested selected roots; overlapping destination; collision; bind/nested mount; non-UTF-8; simultaneous root moves |
| Live/offline changes | Internal/external add/edit/delete; deep directory delete; offline rename/move; cross-volume copy/delete; new mount location; move outside watched discovery bounds |
| Watch correctness | Watch-before-walk race; rename sides split across batches; unmatched move; queue overflow; backend failure; 10k budget; new deep subtree; no search/browser duplicate storm |
| Scheduling | Launch/focus/resume/reconnect; quiet periodic check; failed-watch fallback; burst debounce/max delay; continuous import; fair roots; pause/model absent; timer drift and shutdown |
| Content stability | Partial writes; atomic replace; read/permission failure then recovery; new inode same size/time; stale inference; content reuse on restore and verified cross-volume relocation |
| Retention | 720 eligible hours; source absent 90 days; matured then disconnected; unknown/sleep/closed intervals; UTC jumps; shared vectors; disk pressure; GC interrupted by root return/disconnect |
| Persistence | Legacy preferences/catalog; corrupt/unknown versions; migration rollback; intent replay at every boundary; policy revision races; lease contention; process kill; catalog deliberately rebuilt |
| User-visible behavior | Name/meaning results exclude missing paths; snapshot stable; selection/viewer remap; Locate cancellation/failure; cleaned root return; degraded coverage; manual Check optional |

Run checks required by `AGENTS.md` for each implementation task, with task-specific tests first:

```bash
bun install
bun run typecheck
bun run lint
bun run test
bun run build
cargo fmt --check --manifest-path Cargo.toml
cargo clippy --manifest-path Cargo.toml --all-targets --workspace -- -D warnings
cargo test --manifest-path Cargo.toml --workspace
```

Run native checks through `bun run tauri:dev` / `bun run tauri:build` with a desktop session. Record
skipped/unavailable tests explicitly. This planning-only change requires document formatting, link
and diff inspection, not a claim that the proposed behavior has passed implementation tests.

## 11. Cross-platform follow-up and documentation amendments

Linux is the implementation target. Keep the same core lifecycle/scheduler/retention rules for future
ports. Before each platform ships, implement and validate native directory/volume identity, move
notifications and overflow, mount/reconnect/resume adaptation, lossless native paths, safe traversal,
and native Locate behavior. Windows file IDs/volume identity and macOS identity/event semantics are
explicit porting tasks; Unix inode code alone is not certification. Unsupported evidence always
means protected uncertainty, never automatic cleanup or guessed consent.

This plan amends the earlier PRD/technical-plan language as follows:

- A verified **selected root move** can transfer consent beyond its old path; an individual file move
  outside selected roots cannot. Locate remains the fallback for unverified root destinations.
- Missing selected-root data is retained under the 30-eligible-day policy; disconnected, inaccessible
  and identity-uncertain sources remain protected. A failed root stat never starts deletion by itself.
- Search maintenance runs automatically while the app is open and independently of model loading.
- Global Pause blocks recursive/preparation work and expiry, while cheap source checks, event hints
  and successful-action invalidations maintain safety.

Before implementation merges, update the blueprint's search scope/safety wording where needed, the
PRD, technical plan, interaction contract and `docs/decisions.md` to point to the finalized behavior.
Preserve historical T3–T6 result reports as evidence of what those tasks delivered; annotate later
superseding behavior rather than rewriting their past test claims. Keep `docs/progress.md` current
after each AM task. No dependency, persisted format or native evidence strength is approved by a
proposed identifier in this document; freeze those at the AM1/AM2 gates.
