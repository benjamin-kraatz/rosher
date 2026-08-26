# Rosher architecture

This document is the v1 lock. Implementation starts only after this file is accepted.
If code and this document disagree, this document wins until we change it on purpose.

Rosher is a standalone sync SDK for Effect applications. It is not a product app,
and it does not mention or depend on any specific consumer. The first real app
that adopts it will teach us, but the protocol cannot know that app's domain.

## What rosher is

A client keeps a local SQLite database, works without a network, and when it
chooses to, replicates that database to a cloud authority. Another client can
restore the same workspace and keep it current as rows change.

The workspace is the SQLite database. Not a parallel document store. Not a
canonical record table the app has to project into and out of.

## What rosher is not

- Not a realtime multiplayer fabric. No presence, no live cursors, no
  operation-transform. Clients sync when they pull or push.
- Not a domain engine. No knowledge of orders, invoices, notes, or any other
  product type. Payloads are rows in tables the app owns.
- Not a CRDT library.
- Not storage-agnostic in v1. The store is SQLite. Transport and hosting stay
  replaceable.
- Not an auth system. Workspace isolation is `WorkspaceId`. The app wraps RPC
  with its own identity and permissions.

## The storage decision

Earlier scaffolding said core, client, and server would have no storage
opinion. That is the wrong v1 bet.

If the app already lives in SQLite, and the sync engine speaks opaque records,
the app must capture SQL writes, map them to records, ship them, then project
them back into SQL. That dual representation is where sync stops feeling like
the database and starts feeling like a second product. It is also where
"I just pulled and a write still looks stale" comes from: the SQL row, the
sync head, and the outbox disagree.

So v1 requires SQLite.

- Desktop and mobile: a normal SQLite file.
- Browser: SQLite compiled to WASM, usually on OPFS, or an online-only client
  that talks to the authority and does not keep a replica. Both are valid.
  Offline-first is not required on every host.
- Server authority: SQLite. A Durable Object's built-in SQLite is a valid
  host. So is a node process with a file. Rosher does not require Cloudflare.
  It has to _run_ there.

Transport stays pluggable. HTTP, Effect RPC over stdio, a test harness: those
are layers. Observability stays a layer. The database does not.

Full storage-agnosticism is a v2 question. IndexedDB, Postgres, or a custom
KV store can wait until a consumer actually needs them.

### Replicating the SQLite file

Shipping the `.db` bytes is the most honest backup story. One file. Open it.
It works. For a same-engine pair (two native desktops, or a desktop backup
restored later) it is the right artifact.

It is not a complete sync protocol.

- Two clients writing offline need a way to merge row changes, not a way to
  pick a winning file.
- Cloudflare Durable Object SQLite does not hand you a portable `workspace.db`
  image, and it does not load the SQLite session/changeset extension.
- WASM SQLite uses a different VFS. File images are not a reliable wire format
  across native, WASM, and Durable Objects.

So: the _database_ is the truth. The _wire_ is a consistent snapshot of
syncable rows, then a log of row changes. A native layer may still copy the
local file for backup. That copy is not how clients talk to the authority.

This is the honest middle. We keep the feeling that SQLite is the workspace.
We do not pretend WAL-file shipping is multi-writer sync.

## Core model

### Workspace

A workspace has a `WorkspaceId` and one authority. The authority is the
sequencer. It assigns a monotonic `LogSeq` (unsigned integer, starting at 0)
to every accepted change group.

Clients may write locally at any time. They do not assign `LogSeq`. They
learn `LogSeq` from a push receipt or a pull.

### Tables

The app owns its schema. Rosher owns tables prefixed `rosher_`.

The app registers tables into exactly one class:

| Class      | Synced | Meaning                                                                               |
| ---------- | ------ | ------------------------------------------------------------------------------------- |
| `syncable` | yes    | Whole rows. Source of truth on every replica.                                         |
| `local`    | no     | Device paths, credentials, UI state, host junk.                                       |
| `derived`  | no     | Search indexes, dashboards, anything rebuildable. The app rebuilds these after apply. |

There is no `mixed` class. If a current table has both syncable facts and
local paths, the app splits it before registering. Rosher will not sync a
subset of columns in v1. Column lists are how a sync engine becomes a second
schema.

A syncable table must have a stable primary key. Text keys (ULID, UUID) are
the default. Recycled integer `rowid` values are forbidden as the sync
identity. Composite primary keys are allowed. The key is part of the wire
row identity: `(table, pk)`.

### Rosher tables

These live in the same database file as the app tables.

- `rosher_meta`: `workspace_id`, `replica_id`, `applied_log_seq`, schema
  generation, protocol version.
- `rosher_outbox`: local change groups not yet accepted. Payload is the
  changeset. Client-generated `change_group_id` and per-row `change_id` for
  idempotency.
- `rosher_log` (authority, optional on clients): accepted change groups
  indexed by `log_seq`. Clients may keep a truncated prefix or none at all.
  They only need `applied_log_seq` plus the materialized tables.
- `rosher_tombstone`: optional physical delete log if the app wants soft
  deletes as rows instead of SQL `DELETE`. v1 prefers SQL `DELETE` captured
  as a delete op. Tombstone rows are not required if deletes are in the log.

### Change

A change is one row mutation:

```text
Change {
  changeId
  table
  pk            // canonical encoding of the primary key
  op            // insert | update | delete
  after         // full row image for insert/update; absent on delete
}
```

`after` is the whole row, column names to SQL values. No domain union. No
expected revision on the row.

A change group is the set of changes from one local SQLite transaction
(bounded; see quotas). The authority assigns one `LogSeq` to the group.

### Snapshot

A snapshot is the fold of the log at a `LogSeq`:

```text
Snapshot {
  workspaceId
  logSeq
  schemaGeneration
  tables: [{ name, rows }]
}
```

It contains every syncable table, not `local` or `derived`. It is labeled
with the same `LogSeq` the log uses. There is no second cursor.

Bootstrap and disaster restore use a snapshot. Catch-up uses groups with
`log_seq > applied_log_seq`. Same apply function on the client: for each
change, `INSERT`/`UPDATE`/`DELETE` the row. Applying a snapshot is "replace
syncable tables with these rows, then set `applied_log_seq`."

That is the whole seam. Do not add a bootstrap protocol that speaks a
different position type than the log.

## Protocol

Effect RPC in `@rosher/core`. Two methods in v1. Paging arrives with the
first large-workspace slice, as extra fields on the same methods, not as a
second API.

### `pushChanges`

```text
pushChanges({
  workspaceId
  replicaId
  changeGroupId
  baseLogSeq        // client's applied_log_seq before this group
  changes           // 1..N
}) -> PushReceipt {
  logSeq            // assigned by authority
  changeGroupId
  replayed          // true if this changeGroupId was already accepted
}
```

`baseLogSeq` is not a compare-and-swap on the whole workspace. The authority
does not reject a push because the client is behind. Behind is normal. The
client is expected to pull independently.

`baseLogSeq` exists so the authority can detect a replica that skipped
forward (client claims 90, authority head is 40) and so later slices can
offer an optional per-row `base` if an app wants check-and-set. v1 does not
reject on a low `baseLogSeq`.

Idempotency is `changeGroupId`. The same group sent twice returns the same
`logSeq` and `replayed: true`. The authority does not apply it again.

The receipt is the ack. The client writes `applied_log_seq`, drops the
outbox group, and does **not** pull the log to "make heads converge." If
implementation later adds a pull after push, that is a bug unless the client
had other replicas' changes to fetch.

### `pullRecords`

```text
pullRecords({
  workspaceId
  replicaId
  since             // applied_log_seq; 0 means "I have nothing"
}) -> PullResult {
  logSeq
  kind              // "snapshot" | "changes"
  snapshot?         // when kind is snapshot (empty replica, or gap, or compaction)
  changes?          // when kind is changes: groups (since, logSeq]
}
```

The authority chooses snapshot vs changes. A new replica, a replica whose
`since` is older than the retained log, or a replica at 0, gets a snapshot.
A replica that is close to head gets changes.

The client apply path:

1. If snapshot: replace syncable tables in one transaction, set
   `applied_log_seq`, rebuild `derived`.
2. If changes: apply each group in `log_seq` order in one transaction per
   group or one transaction for the page, set `applied_log_seq` to the last
   applied group, rebuild `derived`.
3. Never advance `applied_log_seq` past a group that failed to apply.

Gaps are not skipped. If the client has 10 and the authority sends a group
at 12 with no 11, the client throws and the next pull should request a
snapshot.

### What is not in the protocol

- Domain operation kinds
- Per-entity `expectedRevision`
- Speculative heads separate from the SQLite row
- Mandatory read-back of accepted commits
- Authorization epochs (apps can add their own token layer)
- Conflict objects that freeze the workspace

## Capture

The app writes SQL the way it already writes SQL. Rosher installs `AFTER
INSERT/UPDATE/DELETE` triggers on registered `syncable` tables. The triggers
append to a connection-local change buffer. On commit, rosher folds that
buffer into one outbox group.

Triggers are the portable capture path. The SQLite session extension is a
better primitive and we should use it where it exists, but Durable Object
SQLite does not ship it, and we will not have two capture semantics. Triggers
are v1. Session extension is an optimization behind the same outbox schema.

Rules:

- Capture is proportional to the rows touched, not the table size.
- A failed transaction rolls back app rows and outbox together.
- Writes to `syncable` tables outside a rosher-aware connection are
  undefined. Layers should fail closed where the driver can (authorizer,
  wrapper, or documented "you must open through rosher").
- `local` and `derived` tables have no triggers.
- Bulk imports that touch tens of thousands of rows must be split across
  change groups at a documented limit. A limit that rolls back the user's
  whole import is a defect. The capture layer splits; the app transaction
  still commits.

## Apply

Apply is SQL. Insert writes the `after` image. Update writes the `after`
image by primary key (upsert). Delete removes the row.

Last accepted `LogSeq` for that `(table, pk)` wins. If two replicas update
the same row, both pushes succeed. The later `LogSeq` is the row. The earlier
replica learns on pull. No workspace-wide conflict state. No "stop replaying
everyone else because one note collided."

If an app needs a unique invoice number or a legal freeze, that is an
**application command** against whatever authority the app already has. The
command writes the resulting rows into SQLite. Rosher replicates those rows.
Rosher does not reserve numbers.

## Client runtime

`@rosher/client` orchestrates one SQLite connection.

- `open(db, { workspaceId, replicaId, syncable, local, derived })`
- `local` writes go through the same connection. Triggers fill the outbox.
- `push()` sends the oldest outbox groups, applies receipts, stops on
  transport failure, retries by `changeGroupId`.
- `pull()` applies snapshot or changes, rebuilds derived via an app callback.
- `status()`: `applied_log_seq`, outbox count, last successful sync time.

Unacked local writes are visible in the local tables. That is ordinary
SQLite. They are also in the outbox. There is no second "speculative
revision" column that must match the server before the next write is legal.

A second instance of the same app on the same file is one replica. A second
machine is a second `replicaId` and a second file. After pull, its
`applied_log_seq` matches the authority and its rows match the fold. The next
local write does not need a revision token from the last pull. It is just
another SQL write.

## Server runtime

`@rosher/server` is the sequencer.

- One SQLite database per workspace (physical file, or one Durable Object).
- Accept is serial. Durable Objects already serialize. Other hosts take a
  write lock for accept.
- Accept: verify schema generation is compatible, dedupe `changeGroupId`,
  apply changes to materialized tables, append `rosher_log`, increment
  `log_seq`, return the receipt.
- Pull: if `since` is current, return empty changes at head. If `since` is
  in the retained log, return groups. Otherwise return a snapshot.
- Compaction: drop log groups below a watermark once a snapshot at that
  watermark exists. Clients older than the watermark get a snapshot.

The authority's materialized tables are the same syncable schema the clients
use. Not a different canonical model.

## Quotas and pages

First implementation can use small fixtures. The types still name limits so
we do not invent a second protocol later.

- Change group: max 1000 changes (split above that).
- Pull page: max 500 groups or a snapshot of max 500 rows per table page.
  Snapshot paging uses `(table, pk)` cursors, still at one `logSeq`.
- Request body: apps and layers enforce a byte cap. Exact numbers live in
  code constants, not here, until we measure.

## Schema generation

The app migrates SQLite. Rosher does not ship app DDL.

`rosher_meta.schema_generation` is an integer the app bumps when a
**syncable** table is added, dropped, or has a column change that older
replicas cannot ignore.

- Newer client against older authority: push/pull fail with
  `SchemaMismatch`. The app must upgrade the authority first.
- Older client against newer authority: fail closed the same way. The app
  must upgrade the client.
- Additive columns with defaults may keep the generation if we later add a
  compatibility matrix. v1 is fail-closed. Simpler, less clever.

Rosher does not replicate `CREATE TABLE`. All replicas already know the
schema, or they refuse.

## Blobs

PDFs, templates, and other bytes are not rows. v1 records may store
`sha256`, `byte_length`, and a display name. The bytes move through an
optional artifact layer: content-addressed put/get, verify digest, then
commit the row.

v1 of the protocol can ship without artifacts. The row fields are enough
to keep the door open. Do not embed large blobs in `after` images.

## Errors

Tagged Effect errors, closed union:

- `WorkspaceNotFound`
- `InvalidChangeSet` (schema, empty group, bad pk)
- `SchemaMismatch`
- `QuotaExceeded`
- `TransportFailure` (retryable flag)
- `Unavailable` (optional retry-after)

No `RevisionConflict` on a normal behind-client push. That error is how the
stale-after-pull feeling gets a type. If we add per-row check-and-set later,
it is a distinct `RowConflict { table, pk, serverLogSeq }` on that row only.

## Packages

```text
@rosher/core            schemas, errors, RPC, table-class types
@rosher/client          open, capture, outbox, push, pull, apply
@rosher/server          accept, pull, snapshot, compaction
@rosher/layers-client   better-sqlite3, wa-sqlite, in-memory SQLite, RPC client transport
@rosher/layers-server   node SQLite, Durable Object SQLite, RPC server transport
```

Dependency direction stays:

```text
core ← client ← layers-client
core ← server ← layers-server
```

`core` still does not import a native driver. It may describe SQL types and
the RPC. Drivers live in layers. Client and server orchestrate; they take a
`Sqlite` service, they do not open files themselves.

Examples (`notes-web`, `notes-server`, `notes-mobile`) stay thin consumers.
They are how we prove the SDK. They are not the SDK.

## Effect

Effect v4. `Context.Service` and `Layer` for `Sqlite`, `ReplicationClient`,
`ReplicationServer`, clocks, and random ids. Schemas via `effect/unstable/schema`.
RPC via `effect/unstable/rpc`. Tests via `vite-plus/test` and `Effect.provide`.
Not `@effect/vitest`. Consult effect-solutions when writing the code. This
document does not restate those guides.

## Hosts

| Host            | Store                         | Offline | Writer    |
| --------------- | ----------------------------- | ------- | --------- |
| Native desktop  | file SQLite                   | yes     | yes       |
| Native mobile   | file SQLite                   | yes     | yes       |
| Browser replica | wa-sqlite / OPFS              | yes     | yes       |
| Browser online  | none; RPC to authority        | no      | yes       |
| Authority       | file or Durable Object SQLite | n/a     | sequencer |

A browser online client is a writer that does not keep `applied_log_seq`
locally. It still sends `changeGroupId` and receives a receipt. That is how
a web UI can mutate a workspace another machine will pull. It is not
offline-first. That is fine.

Realtime push from authority to clients (websocket of `logSeq`) is a later
layer. v1 is pull/push. Apps may poll.

## Security

v1 assumes a trusted app on a trusted replica. The authority still must not
apply a change group for the wrong `workspaceId`. Replica ids are
identifiers, not credentials. Auth tokens, device grants, and epoch rotation
belong to the app or a later rosher layer. Do not invent them to start.

## Why this and not the other shapes

**Whole-workspace last-write-wins file or blob.** Simple. Destroys
multi-writer. Too large for tens of thousands of mutating rows.

**Domain operation log with expected revisions.** This is a product protocol.
It forces dual heads, read-back, and a conflict that can freeze the
workspace. Rosher would stop being a sync SDK.

**Opaque records in a non-SQL store.** Cleaner core, worse adoption. The
first serious app would rebuild the SQL projection layer on top of us.

**CR-SQLite or Electric as the engine.** Possible layers someday. Not the
core. We would inherit their hosting and conflict model.

**SQLite required, snapshot plus changeset log, server sequences, LWW per
row, receipt is the ack.** This is v1. It is slightly less romantic than
"just copy the file," and much more likely to survive a second instance and
a web writer.

## Implementation slices (not started)

Do not implement these in the same change as this document.

1. **Lock (this file).** Architecture only.
2. **Kernel, tests only.** In-memory SQLite (or a temp file), register a
   couple of tables, trigger capture, `pushChanges` / `pullRecords`, receipt
   without a follow-up pull, two replicas, different-row success, same-row
   LWW. No example UI.
3. **Paging and compaction.** Snapshot pages, change pages, log watermark.
4. **Drivers.** better-sqlite3, wa-sqlite, Durable Object SQL as layers.
5. **Example notes.** Thin web and server apps that use the kernel. Mobile
   after the client driver is not desktop-only.
6. **Artifacts, auth wrappers, optional row CAS.** When an app needs them.

## Open questions

These are not blocked. They are the things we will answer with the first
consumer, not with more invention.

- Exact change-group and page size numbers after a real workspace is
  measured.
- Whether browser online-only is in slice 5 or later.
- Whether `derived` rebuild is a callback or a SQL trigger the app installs.
- Whether we keep a client-side `rosher_log` for debugging. Default is no.

When we change a locked decision, we edit this file in the same commit as
the code.
