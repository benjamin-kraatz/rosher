# rosher

> Placeholder documentation for the upcoming implementation.

rosher is an npm package written in TypeScript with Effect v4. It is intended
to provide an SDK for building offline-first applications that can replicate
their data to a cloud service and restore that data into another offline
instance.

## Intended scope

The SDK is expected to provide client and server packages that communicate over
Effect RPC. It should include basic implementation layers for getting started
quickly, while allowing applications to replace or extend the underlying
services through Effect's dependency-injection model, including Services,
Contexts, and Runtimes.

An application using rosher should be able to:

- operate locally without a network connection;
- enable synchronization with a cloud service when connectivity is available;
- make the synchronized workspace available to another machine or browser;
- load replicated data into another offline-capable instance; and
- choose its own compatible storage and communication implementations.

The design is intended to remain infrastructure-agnostic. Storage, transport,
observability, and related concerns should be supplied through Effect layers
and defined services. This leaves room for custom protocols, OpenTelemetry
integration, and application-specific implementations, with RPC communication
remaining compatible with Effect RPC.

## Current non-goal

rosher is not currently intended to provide real-time synchronization. The
initial focus is robust, stable, and hardened offline-to-cloud replication with
a flexible integration surface.

## Planned package shape

The eventual package layout is expected to include:

- a client package for local operation and synchronization;
- a server package for cloud-side replication and workspace access; and
- shared protocols, services, and data types used by both sides.

These names and boundaries are provisional and may change during
implementation.

## Status

This project is a placeholder. The implementation, synchronization model,
conflict behavior, persistence requirements, authentication, and operational
guarantees have not yet been defined.
