# rosher

Offline-first data replication for Effect applications.

This repository is a scaffolded Vite+ monorepo. Its package boundaries,
build tooling, and reference applications are ready for implementation, but
rosher replication behavior has not been implemented yet.

Applications will keep a local workspace, replicate it to a cloud service when
they choose, and restore that data into another offline instance. Core, client,
and server packages remain infrastructure-agnostic; storage, transport, and
observability belong to application-provided or optional layers.

## Requirements

- Node.js 22.18 or newer
- Bun 1.4.0
- Vite+ (`vp`)

Install the complete workspace from the repository root:

```sh
vp install
```

## Workspace

### Packages

| Package                 | Role                                                           |
| ----------------------- | -------------------------------------------------------------- |
| `@rosher/core`          | Shared schemas, errors, RPC protocols, and service interfaces. |
| `@rosher/client`        | Local workspace orchestration and synchronization client.      |
| `@rosher/server`        | Cloud-side replication and restore orchestration.              |
| `@rosher/layers-client` | Optional client storage and transport layers.                  |
| `@rosher/layers-server` | Optional server storage and transport layers.                  |

The intended dependency direction is:

```text
core ← client ← layers-client
core ← server ← layers-server
```

The packages currently expose empty entrypoints. They include Vite+ packaging,
declaration generation, repository metadata, and registry-neutral public
package metadata so npm or GitHub Packages can be selected later. Nothing has
been published.

### Examples

| Example                | Stack                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `@rosher/notes-web`    | React, TypeScript, TanStack Router, Vite, Tailwind CSS, and shadcn/ui with Base UI. |
| `@rosher/notes-mobile` | Expo, React Native, TypeScript, Expo Router, and Uniwind.                           |
| `@rosher/notes-server` | Hono on Cloudflare Workers with Wrangler.                                           |

These projects retain their official CLI-generated starter screens and routes.
They demonstrate that the framework wiring is present; they do not demonstrate
rosher functionality yet.

## Commands

Run an example from the repository root:

```sh
vp run dev:web
vp run dev:mobile
vp run dev:server
```

Run workspace checks or builds:

```sh
vp run check
vp run build
```

Package-specific commands can be selected by package name:

```sh
vp run @rosher/core#build
vp run @rosher/notes-web#check
```

The root `ready` task runs formatting/lint/type checks, workspace tests, and
workspace builds for CI or an explicitly requested full verification pass.

## Versioning

The publishable packages use Changesets for semantic versioning and changelog
generation. The private root and example applications are not versioned or
tagged by Changesets.

```sh
vp run changeset
vp run changeset:status
vp run changeset:version
```

There is intentionally no publishing script or automated npm publishing setup
yet. Package versions start at `0.0.1`.

## Intended use

An application using rosher should eventually be able to:

- operate locally without a network connection;
- enable synchronization with a cloud service when connectivity is available;
- make the synchronized workspace available to another machine or browser;
- load replicated data into another offline-capable instance; and
- provide its own compatible storage and communication implementations.

Client and server will communicate over Effect RPC. Services, Contexts, and
Layers are the extension points. Custom protocols and OpenTelemetry remain
compatible as long as the RPC contract is preserved.

## Current non-goal

rosher is not a real-time synchronization system. The first implementation
focus is robust offline-to-cloud replication and restore.
