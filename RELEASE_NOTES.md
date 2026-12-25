# Release Notes — Bruno 2.0.4

- Packaged upstream **Bruno** (local-first, Git-native HTTP, GraphQL, gRPC, and WebSocket API client, MIT) as a Nimi native desktop app (`windows-x86_64` and `macos-aarch64`) with plain-text `.bru` and OpenCollection YAML folders, telemetry removed, and host-profile-bound local storage.
- Added the on-demand **API Architect & Test Assistant** (`assistant` text generation slot) to generate requests from natural language, cURL, or OpenAPI snippets, author Bruno test scripts, explain responses, and convert payloads to TypeScript, Zod, or JSON Schema with default secret redaction.
- Adopted Nimi App Shell 0.28.0, SDK 0.27.1, and App Tools 0.18.1 with canonical `snapshot.revoked` handling, stable `snapshot.view.viewKey` isolation, and stale-turn epoch guards for AI chat sessions while preserving local collections and unsaved edits across transient disconnects.
- Bootstrapped missing workspace package builds (`@usebruno/filestore`, `@usebruno/requests`, sandbox bundle, and script API manifest) automatically before `test:app` on clean checkouts.
- Release 2.0.4: configured dedicated Apple Silicon macOS build workflow and upgraded `@nimiplatform/app-tools` to `0.18.4` for dual-platform desktop packaging.
