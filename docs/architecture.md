# Rosher architecture

Rosher is a standalone sync SDK for Effect applications. Its job is narrow:
keep a SQLite workspace available locally, send local changes to an authority
when a connection exists, and bring another replica up to date later. Rosher
does not know whether those rows describe notes, inventory, invoices, or
something else. It has no dependency on the first application that adopts it.

This document locks the v1 direction. We will not implement the sync kernel
until it reads correctly.

## The decision

Rosher v1 requires SQLite. That is a deliberate narrowing of the earlier idea
that storage should be completely abstract.

The reason is simple: an application already using SQLite should have one
workspace, not a SQLite database plus a second record store that exists only
for sync. As soon as an application has to translate database rows into
"sync records" and then project those records back into the database, it has
two sources of truth. That is where stale cursors, speculative heads, and
read-back checks start to pile up.

SQLite remains the workspace. Rosher observes selected SQLite rows, records
their changes, and applies remote changes back into those same tables.

This does not mean that live replicas exchange database files. Copying a `.db`
file is excellent for backup and restore, especially between two native
machines. It is not a multi-writer sync protocol. Two offline clients cannot
merge by choosing one complete file, Cloudflare Durable Object SQLite cannot
hand out a portable database image, and a browser's WASM SQLite file system is
not a native SQLite file system.

The wire protocol therefore exchanges a snapshot of rows when a replica needs
to be initialized, then row changes while it stays current. Both use the same
monotonic position, `LogSeq`. There is no independent snapshot reference and
incremental cursor that must be kept in agreement.

Transport and hosting still stay open. An authority can run in a Cloudflare
Durable Object, a Node service, or another SQLite-capable host. Desktop,
mobile, and browser clients can use different SQLite drivers. Storage
abstraction can return when a real consumer needs it, but it is not a v1
constraint.

## How a workspace moves

Every workspace has one authority. The authority is the sequencer: it assigns
a new `LogSeq` to each accepted group of changes. A replica never invents a
server sequence. It only remembers the highest sequence it has applied.

```mermaid
sequenceDiagram
  participant ReplicaA
  participant Authority
  participant ReplicaB

  ReplicaA->>ReplicaA: Write rows in local SQLite
  ReplicaA->>Authority: Push local change group
  Authority-->>ReplicaA: Receipt at LogSeq 41
  ReplicaB->>Authority: Pull since LogSeq 40
  Authority-->>ReplicaB: Change group at LogSeq 41
  ReplicaB->>ReplicaB: Apply rows to local SQLite
```

A new replica receives a snapshot at a particular sequence, say `LogSeq 40`.
That snapshot means "these are the syncable tables after every change through
40 has been applied." Once installed, the replica asks for changes after 40.

An existing replica normally receives only the missing change groups. If it is
too far behind because the authority compacted the old part of the log, the
authority gives it another snapshot. The client still has only one position to
store and one rule to apply: rows in sequence order. A snapshot replaces the
syncable rows at its advertised sequence. A change group inserts, updates, or
deletes rows after that sequence.

## The application data boundary

Rosher does not own an application's schema. The application registers tables
with rosher and classifies each one as `syncable`, `local`, or `derived`.

A syncable table contains business state that every replica should eventually
share. A local table contains machine-specific data such as credentials, file
paths, or UI preferences. A derived table contains anything the application
can rebuild from syncable data, for example search indexes and dashboards.
Rosher copies only the first class.

There is intentionally no `mixed` class. When a table contains both business
facts and device-only values, the application must split it before registering
it. Synchronizing a hand-picked set of columns would make rosher a parallel
schema for every application. That would lose the main advantage of choosing
SQLite as the workspace.

Every syncable table needs a stable primary key. ULIDs and UUIDs are good
defaults. Composite primary keys are fine. Reused integer row ids are not a
safe sync identity.

A rosher change remains generic:

```text
Change {
  table
  primaryKey
  operation   // insert | update | delete
  row         // full row after insert or update; absent for delete
}
```

Rosher sends whole rows, not domain operations. An application may still have
a command such as reserving a unique number, freezing a legal document, or
performing an approval. That command belongs to the application authority. It
writes the resulting rows into SQLite, and rosher replicates those rows.

Rosher keeps its bookkeeping in the same database as the application's rows.
`rosher_meta` records the workspace, replica, schema generation, and applied
sequence. `rosher_outbox` holds local change groups until the authority
acknowledges them. The authority also has `rosher_log`, the ordered history it
uses to serve catch-up requests and create snapshots.

## Pushes are acknowledged once

A local SQLite transaction that touches syncable rows also writes its outbox
entry in the same transaction. If the application transaction fails, there is
no outbox entry. If it commits, the eventual sync work is durable.

The client sends an outbox entry through `pushChanges`:

```text
pushChanges({
  workspaceId,
  replicaId,
  changeGroupId,
  baseLogSeq,
  changes
}) -> {
  logSeq,
  changeGroupId,
  replayed
}
```

The authority first checks `changeGroupId`. If it has already accepted that
group, it returns the original receipt with `replayed: true`. If not, it
applies the changes to its SQLite workspace, stores the group in its log,
assigns the next `LogSeq`, and returns the receipt.

The receipt is enough to acknowledge the client's own write. The client marks
the outbox group delivered and moves on. It must not pull the same group back
just to make a separate local head agree with the server. There is no separate
head.

`baseLogSeq` reports the sequence the client had seen before making the local
write. It is useful for diagnostics and leaves room for a later explicit
compare-and-set API. It is not a whole-workspace precondition. A replica at
40 may push while the authority is at 60. Being behind is normal, and that
push becomes the next accepted change if the request is valid.

## Pulls use the same sequence

The client asks the authority for data through `pullRecords`:

```text
pullRecords({ workspaceId, replicaId, since }) -> {
  logSeq,
  kind,       // snapshot | changes
  snapshot?,
  changes?
}
```

The authority chooses the smallest correct reply. A new replica receives a
snapshot. A current replica receives the groups after `since`. A replica whose
requested history has been compacted receives a snapshot again.

Applying remote data is an ordinary SQLite transaction. The client applies
changes in `LogSeq` order and only advances `appliedLogSeq` after the rows are
written. If it sees a gap, it stops rather than guessing and requests a
snapshot. Once remote rows are applied, the application rebuilds its derived
tables. Rosher never synchronizes those projections.

## Conflict behavior

The v1 default is deterministic: the last change accepted by the authority
wins for that row.

This means two replicas can edit different rows while both are offline, push
later, and retain both edits. If they edit the same row, both pushes still
succeed. The later accepted group becomes the row every replica eventually
sees. One contested row never freezes the rest of the workspace.

This is a deliberate trade-off. Last-write-wins is not suitable for every
business action, which is why stronger actions stay outside rosher. An
application command can enforce a unique number, legal immutability, or a
state transition before it writes rows. Rosher will later gain optional
per-row compare-and-set when an application needs it. It will be an explicit
row-level operation, not an invisible global revision check.

## Capturing SQLite changes

V1 capture uses SQLite `AFTER INSERT`, `AFTER UPDATE`, and `AFTER DELETE`
triggers on registered syncable tables. Triggers add the changed rows to the
outbox as part of the application's transaction. They make capture proportional
to the rows the application touched, not the size of the workspace.

The SQLite session extension may later optimize that mechanism on hosts that
provide it. It cannot define v1 because Cloudflare Durable Object SQLite does
not provide the extension. The outbox format must stay the same regardless of
how a layer detects changes.

Large imports are expected. Rosher will split the resulting captured changes
into bounded groups for transport. It must never roll back an otherwise valid
application import merely because one sync request would be too large.

## Large workspaces and schema changes

Snapshot and change responses are paged when they exceed a transport limit.
Snapshot pages are ordered by table and primary key, but all pages refer to the
same `LogSeq`. Change pages are ordered by `LogSeq`. The authority can compact
old log entries after retaining a snapshot at the same point. A client that is
older than the retained log simply receives that snapshot.

Applications keep control of SQLite migrations. Rosher does not replicate DDL.
Each compatible syncable schema has a generation number, recorded in
`rosher_meta` and at the authority. A mismatch fails closed until the client or
authority is upgraded. This is intentionally strict for v1. We can introduce
additive schema compatibility only when we have a concrete reason and tests.

Large binary data also stays out of row changes. Rows can refer to a digest,
size, and display name. A later artifact layer can upload and verify
content-addressed bytes before the row that references them is accepted.

## Packages and hosts

The package split remains useful, even though storage is no longer abstract.
`@rosher/core` defines schemas, RPC, errors, and table registration. The
client package captures local changes, maintains the outbox, pushes, pulls, and
applies data. The server package sequences changes, serves snapshots, and
compacts the log. SQLite drivers and transports live in the two layers
packages.

```text
core ← client ← layers-client
core ← server ← layers-server
```

Core does not import a native SQLite driver. Layers provide a `Sqlite` service
to the client or server runtime. Effect v4 supplies the service, layer, schema,
and RPC tools. The implementation will follow the repository's Effect guidance
when it starts.

A desktop or mobile replica uses a native SQLite file. A browser replica can
use WASM SQLite on OPFS. An online-only browser can send writes directly to the
authority without keeping a local replica. A server authority can use a normal
SQLite file or Durable Object SQLite. Realtime notifications are a later
transport feature. They may tell a client that a newer sequence exists, but
clients will still use `pullRecords` to retrieve data.

## What v1 deliberately leaves out

Rosher v1 does not try to synchronize raw SQLite files between live replicas,
solve realtime collaboration, provide CRDTs, carry domain operations, manage
authentication, or store binary artifacts. It also does not include optional
per-row compare-and-set yet.

Those omissions keep the first kernel honest. It proves one SQLite workspace,
one sequence, idempotent pushes, predictable row-level convergence, and a
snapshot path for a new replica. If that cannot make a second offline instance
behave reliably, adding more features will not rescue it.

## Implementation order

This document change implements none of the following.

The first code slice will use temporary SQLite databases and in-process RPC
tests. It will register two tables, capture writes, push them to an authority,
and pull them into a second replica. The tests must prove idempotent retry,
different-row offline edits, same-row last-write-wins, and acknowledgement
without a read-back pull.

Once that holds, the next slices add paging and compaction, concrete SQLite and
transport layers, and thin example applications. Artifacts, authentication
wrappers, and optional row compare-and-set wait until a consumer needs them.

When code requires changing one of these decisions, the same commit changes
this document.
