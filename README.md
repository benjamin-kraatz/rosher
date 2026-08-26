# rosher

> This repository is in planning. The notes below describe the intended
> shape. Implementation has not started.

The repo is a Vite+ monorepo. `packages/utils` (`@rosher/utils`) and
`examples/website` are scaffolding only. The packages in the table below
are not implemented yet.

Offline-first data replication for Effect applications.

rosher is a TypeScript SDK built on Effect v4. Applications keep a local
workspace, replicate it to a cloud service when they choose, and restore that
data into another offline instance.

Core, client, and server packages are infrastructure-agnostic. Storage,
transport, and observability are supplied by the application, or by optional
layers packages.

## Intended use

An application using rosher should be able to:

- operate locally without a network connection
- enable synchronization with a cloud service when connectivity is available
- make the synchronized workspace available to another machine or browser
- load replicated data into another offline-capable instance
- choose its own compatible storage and communication implementations

Client and server communicate over Effect RPC. Services, Contexts, and Layers
are the extension points. Custom protocols and OpenTelemetry stay compatible
as long as the RPC contract is preserved.

## Current non-goal

rosher is not a real-time sync system. The first focus is robust
offline-to-cloud replication and restore.

## Packages

| Package                 | Role                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `@rosher/core`          | Shared schemas, errors, RPC protocol, service interfaces. `effect` only.                |
| `@rosher/client`        | Local workspace orchestration and sync client. No storage or transport implementations. |
| `@rosher/server`        | Cloud-side accept, replicate, and restore. No storage or transport implementations.     |
| `@rosher/layers-client` | Optional **client** layers (IndexedDB, later Expo SQLite, client transports).           |
| `@rosher/layers-server` | Optional **server** layers (filesystem/SQL, HTTP/RPC server).                           |

If a type is needed on both sides, it belongs in `@rosher/core`. If it opens a
socket, file, or database, it belongs in a layers package.

## Examples

The notes app is the reference that drives the public API:

- `examples/notes-web` — browser client
- `examples/notes-mobile` — Expo client
- `examples/notes-server` — server that accepts and restores a workspace

`notes-web` and `notes-server` come first. `notes-mobile` follows once the
client storage interface is stable enough to prove it is not DOM-only.
