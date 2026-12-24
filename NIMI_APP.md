# Bruno

Bruno is a fast, local-first, Git-native API client for exploring, testing, and documenting HTTP, GraphQL, gRPC, and WebSocket APIs. Collections are stored directly in your local folders as plain-text `.bru` or OpenCollection YAML files so you can inspect diffs, commit changes, and collaborate using Git.

## First steps

1. Open Bruno and create or open a local API collection from the sidebar or workspace view.
2. Create an HTTP, GraphQL, gRPC, or WebSocket request, enter a target URL, and run it directly from your machine without browser CORS restrictions.
3. Open **AI Assistant** (sparkle icon in the title bar or collection header) to generate requests from natural language, cURL, or OpenAPI snippets, write Bruno `test()` and `expect()` assertions, explain HTTP responses and errors, or convert response payloads into TypeScript, Zod, or JSON Schema.
4. Click **Apply to Request** to populate the active request or diff-review generated scripts, then save directly to your local `.bru` file.

## AI setup and sign-in

- Local collection editing, request execution, scripting, environments, and Git workflows work immediately without signing in to Nimi.
- AI actions in **AI Assistant** use your configured Nimi Runtime model slot (`assistant`). When you send an AI prompt while disconnected or without a model configured, Nimi Center opens so you can connect and choose a model for `assistant`.
- Bruno also preserves its optional local BYOK provider settings under **Preferences > AI** if you prefer external endpoints.

## Data handling and storage

- **Collections and environments**: Stored directly in the local filesystem folders you choose as plain-text `.bru` / YAML files.
- **App profile state**: Preferences, cookies, workspace history, and local search indexes are stored inside the Nimi-assigned Electron profile directory.
- **Network traffic**: API requests you execute are sent directly from your desktop to the endpoints you configure. Telemetry (`posthog-node`) has been removed in this Nimi build.
- **AI privacy**: Response bodies and secret variables are redacted by default before AI prompts are sent to the active `assistant` model.

## Limitations

- Requires the desktop `native` carrier for direct local filesystem access, Git operations, and unrestricted HTTP/GraphQL/gRPC/WebSocket execution.
- AI features require an available text model configured in Nimi Center for the `assistant` slot.

## Help and source

- Source repository: https://github.com/nimiplatform/bruno
- Issue tracker: [Nimi Issues](https://github.com/nimiplatform/nimi/issues)
- Upstream Bruno project: https://github.com/usebruno/bruno
