export const ASSISTANT_SLOT_ID = 'assistant';

const SENSITIVE_KEY_PATTERN = /(?:authorization|cookie|set-cookie|api[_-]?key|token|secret|password|credential)/i;

const HTTP_METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS'
]);

export function redactHeaderValue(name, value) {
  if (!name) return value ?? '';
  if (SENSITIVE_KEY_PATTERN.test(String(name))) {
    return '<redacted>';
  }
  return value == null ? '' : String(value);
}

export function summarizeJsonShape(value, depth = 0) {
  if (depth > 4) return '<nested>';
  if (value === null) return '<null>';
  if (value === undefined) return '<undefined>';
  if (Array.isArray(value)) {
    if (value.length === 0) return [];
    return [summarizeJsonShape(value[0], depth + 1)];
  }
  if (typeof value === 'object') {
    const out = {};
    const keys = Object.keys(value).slice(0, 30);
    for (const key of keys) {
      out[key] = summarizeJsonShape(value[key], depth + 1);
    }
    return out;
  }
  return `<${typeof value}>`;
}

export function buildApiArchitectSystemPrompt({ activeContentType = 'request' } = {}) {
  return [
    'You are Bruno\'s built-in AI API Architect & Test Assistant.',
    'You help developers design, debug, test, and document HTTP, GraphQL, gRPC, and WebSocket API requests in Bruno.',
    '',
    '## Capabilities',
    '1. Generate HTTP or GraphQL requests from natural language, cURL commands, or OpenAPI specs.',
    '2. Write Bruno test suites using `test("name", function() { expect(...); })` with `res`, `req`, `bru`, and Chai `expect`.',
    '3. Write Bruno pre-request (`req`, `bru`) and post-response (`res`, `req`, `bru`) scripts.',
    '4. Explain HTTP status codes, response headers, and error payloads clearly with actionable fixes.',
    '5. Convert API responses into TypeScript interfaces, Zod schemas, or JSON Schema.',
    '',
    '## Applying Changes Directly to Bruno Requests',
    'Whenever the user asks to generate, import, or modify a request, tests, scripts, or docs, include a single fenced JSON block tagged `bruno-request` containing ONLY the fields to apply:',
    '```bruno-request',
    '{',
    '  "name": "Create User",',
    '  "method": "POST",',
    '  "url": "https://api.example.com/v1/users",',
    '  "headers": [{ "name": "Content-Type", "value": "application/json", "enabled": true }],',
    '  "bodyMode": "json",',
    '  "body": "{\\n  \\"name\\": \\"Ada\\"\\n}",',
    '  "tests": "test(\\"status is 201\\", function() {\\n  expect(res.getStatus()).to.equal(201);\\n});",',
    '  "preRequestScript": "",',
    '  "postResponseScript": "",',
    '  "docs": ""',
    '}',
    '```',
    '- Omit empty/unchanged fields from the `bruno-request` block.',
    '- For pure explanations or TypeScript/Zod/JSON Schema conversions, reply concisely with clear Markdown and standard language-tagged code blocks (`ts`, `json`, etc.) without a `bruno-request` block.',
    '- Never hard-code redacted secret placeholders (`<redacted>`) as literal credentials; use Bruno variables like `{{apiToken}}` or `bru.getEnvVar("apiToken")`.',
    `Current focused editor section: ${activeContentType}.`
  ].join('\n');
}

export function buildApiArchitectContextBlock({
  requestContext = null,
  allContent = {},
  variables = [],
  activeContentType = 'request'
} = {}) {
  const sections = [];

  if (requestContext && (requestContext.url || requestContext.method)) {
    const lines = [
      `Method: ${requestContext.method || 'GET'}`,
      `URL: ${requestContext.url || '(empty)'}`
    ];

    const headers = Array.isArray(requestContext.headers)
      ? requestContext.headers.filter((h) => h && h.enabled !== false && h.name)
      : [];
    if (headers.length > 0) {
      lines.push(
        'Headers:',
        ...headers.slice(0, 25).map((h) => `  ${h.name}: ${redactHeaderValue(h.name, h.value)}`)
      );
    }

    const body = requestContext.body;
    if (body && body.mode && body.mode !== 'none') {
      const rawBody = body[body.mode];
      if (typeof rawBody === 'string' && rawBody.trim()) {
        lines.push(`Body (${body.mode}):\n${rawBody.slice(0, 4000)}`);
      }
    }

    if (requestContext.responseStatus != null || requestContext.responseData != null) {
      lines.push(`Last Response Status: ${requestContext.responseStatus ?? 'unknown'}`);
      if (requestContext.responseData != null) {
        const shape = typeof requestContext.responseData === 'object'
          ? JSON.stringify(summarizeJsonShape(requestContext.responseData), null, 2)
          : `<${typeof requestContext.responseData}>`;
        lines.push(`Last Response Redacted Shape:\n${shape.slice(0, 3000)}`);
      }
    }

    sections.push(`## Active Bruno Request\n${lines.join('\n')}`);
  }

  if (Array.isArray(variables) && variables.length > 0) {
    const varLines = variables.slice(0, 40).map((entry) => {
      const val = entry.secret || SENSITIVE_KEY_PATTERN.test(entry.name || '')
        ? '<redacted>'
        : String(entry.value ?? '').slice(0, 80);
      return `- {{${entry.name}}} (${entry.scope || 'var'}): ${val}`;
    });
    sections.push(`## Available Variables\n${varLines.join('\n')}`);
  }

  const contentEntries = Object.entries(allContent || {})
    .filter(([, value]) => typeof value === 'string' && value.trim().length > 0);
  if (contentEntries.length > 0) {
    const snippets = contentEntries.map(([key, value]) =>
      `### ${key}${key === activeContentType ? ' (active)' : ''}\n\`\`\`\n${value.slice(0, 3000)}\n\`\`\``
    );
    sections.push(`## Existing Scripts & Docs\n${snippets.join('\n\n')}`);
  }

  return sections.join('\n\n');
}

export function buildApiArchitectMessages({
  userMessage,
  history = [],
  requestContext = null,
  allContent = {},
  variables = [],
  activeContentType = 'request'
}) {
  const systemText = buildApiArchitectSystemPrompt({ activeContentType });
  const contextBlock = buildApiArchitectContextBlock({
    requestContext,
    allContent,
    variables,
    activeContentType
  });

  const messages = [{ role: 'system', text: systemText }];

  const prior = Array.isArray(history)
    ? history.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    : [];

  for (const item of prior.slice(-16)) {
    messages.push({ role: item.role, text: item.content });
  }

  const userPayload = contextBlock
    ? `${contextBlock}\n\n## User Request\n${userMessage}`
    : userMessage;
  messages.push({ role: 'user', text: userPayload });

  return messages;
}

function normalizeRequestDraft(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const draft = {};
  if (typeof raw.name === 'string' && raw.name.trim()) {
    draft.name = raw.name.trim();
  }
  if (typeof raw.method === 'string' && HTTP_METHODS.has(raw.method.trim().toUpperCase())) {
    draft.method = raw.method.trim().toUpperCase();
  }
  if (typeof raw.url === 'string' && raw.url.trim()) {
    draft.url = raw.url.trim();
  }
  if (Array.isArray(raw.headers)) {
    const headers = raw.headers
      .filter((h) => h && typeof h.name === 'string' && h.name.trim())
      .map((h) => ({
        name: h.name.trim(),
        value: h.value == null ? '' : String(h.value),
        enabled: h.enabled !== false
      }));
    if (headers.length > 0) {
      draft.headers = headers;
    }
  } else if (raw.headers && typeof raw.headers === 'object') {
    const headers = Object.entries(raw.headers)
      .filter(([name]) => name && name.trim())
      .map(([name, value]) => ({
        name: name.trim(),
        value: value == null ? '' : String(value),
        enabled: true
      }));
    if (headers.length > 0) {
      draft.headers = headers;
    }
  }

  if (typeof raw.bodyMode === 'string' && raw.bodyMode.trim()) {
    draft.bodyMode = raw.bodyMode.trim();
  }
  if (typeof raw.body === 'string' && raw.body.trim()) {
    draft.body = raw.body;
    if (!draft.bodyMode) {
      draft.bodyMode = raw.body.trim().startsWith('{') || raw.body.trim().startsWith('[')
        ? 'json'
        : 'text';
    }
  } else if (raw.body && typeof raw.body === 'object') {
    draft.body = JSON.stringify(raw.body, null, 2);
    draft.bodyMode = draft.bodyMode || 'json';
  }

  if (typeof raw.tests === 'string' && raw.tests.trim()) {
    draft.tests = raw.tests.trim();
  }
  if (typeof raw.preRequestScript === 'string' && raw.preRequestScript.trim()) {
    draft.preRequestScript = raw.preRequestScript.trim();
  }
  if (typeof raw.postResponseScript === 'string' && raw.postResponseScript.trim()) {
    draft.postResponseScript = raw.postResponseScript.trim();
  }
  if (typeof raw.docs === 'string' && raw.docs.trim()) {
    draft.docs = raw.docs.trim();
  }

  return Object.keys(draft).length > 0 ? draft : null;
}

/**
 * Lightweight parser for raw `.bru` fenced blocks so even plain `.bru` outputs
 * can be applied directly to the active Bruno request.
 */
export function parseBruBlockToRequestDraft(bruText) {
  if (typeof bruText !== 'string' || !bruText.trim()) return null;

  const draft = {};
  const metaMatch = bruText.match(/meta\s*\{([\s\S]*?)\}/i);
  if (metaMatch) {
    const nameMatch = metaMatch[1].match(/^\s*name:\s*(.+)$/m);
    if (nameMatch) draft.name = nameMatch[1].trim();
  }

  const methodBlockMatch = bruText.match(/\b(get|post|put|patch|delete|head|options)\s*\{([\s\S]*?)\}/i);
  if (methodBlockMatch) {
    draft.method = methodBlockMatch[1].toUpperCase();
    const urlMatch = methodBlockMatch[2].match(/^\s*url:\s*(.+)$/m);
    if (urlMatch) draft.url = urlMatch[1].trim();
    const bodyModeMatch = methodBlockMatch[2].match(/^\s*body:\s*(\w+)/m);
    if (bodyModeMatch && bodyModeMatch[1] !== 'none') {
      draft.bodyMode = bodyModeMatch[1].trim();
    }
  }

  const headersMatch = bruText.match(/headers\s*\{([\s\S]*?)\}/i);
  if (headersMatch) {
    const headers = headersMatch[1]
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && line.includes(':') && !line.startsWith('~'))
      .map((line) => {
        const idx = line.indexOf(':');
        return {
          name: line.slice(0, idx).trim(),
          value: line.slice(idx + 1).trim(),
          enabled: true
        };
      });
    if (headers.length > 0) draft.headers = headers;
  }

  const bodyJsonMatch = bruText.match(/body:(json|text|xml|graphql)\s*\{([\s\S]*?)\n\}/i);
  if (bodyJsonMatch) {
    draft.bodyMode = bodyJsonMatch[1].toLowerCase();
    draft.body = bodyJsonMatch[2].trim();
  }

  const testsMatch = bruText.match(/tests\s*\{([\s\S]*?)\n\}/i);
  if (testsMatch && testsMatch[1].trim()) {
    draft.tests = testsMatch[1].trim();
  }

  const preScriptMatch = bruText.match(/script:pre-request\s*\{([\s\S]*?)\n\}/i);
  if (preScriptMatch && preScriptMatch[1].trim()) {
    draft.preRequestScript = preScriptMatch[1].trim();
  }

  const postScriptMatch = bruText.match(/script:post-response\s*\{([\s\S]*?)\n\}/i);
  if (postScriptMatch && postScriptMatch[1].trim()) {
    draft.postResponseScript = postScriptMatch[1].trim();
  }

  const docsMatch = bruText.match(/docs\s*\{([\s\S]*?)\n\}/i);
  if (docsMatch && docsMatch[1].trim()) {
    draft.docs = docsMatch[1].trim();
  }

  return normalizeRequestDraft(draft);
}

/**
 * Extracts an actionable Bruno request/script draft from an AI response.
 * Supports `bruno-request` JSON blocks and raw `bru` blocks.
 */
export function extractRequestDraftFromResponse(markdownText) {
  if (typeof markdownText !== 'string' || !markdownText.trim()) return null;

  const jsonBlockMatch = markdownText.match(/```bruno-request\s*\n([\s\S]*?)```/i);
  if (jsonBlockMatch) {
    try {
      const parsed = JSON.parse(jsonBlockMatch[1].trim());
      const normalized = normalizeRequestDraft(parsed);
      if (normalized) return normalized;
    } catch {
      // Fall through to .bru / code parsing.
    }
  }

  const bruBlockMatch = markdownText.match(/```bru\s*\n([\s\S]*?)```/i);
  if (bruBlockMatch) {
    const parsed = parseBruBlockToRequestDraft(bruBlockMatch[1]);
    if (parsed) return parsed;
  }

  return null;
}

export function createNimiAiArchitect({
  requireRuntime,
  isConnectionRequired = (result) => Boolean(result && result.ok === false && result.reasonCode === 'NIMI_CONNECTION_REQUIRED')
}) {
  if (typeof requireRuntime !== 'function') {
    throw new Error('createNimiAiArchitect requires a requireRuntime function');
  }

  const activeTurns = new Map();
  let sessionEpoch = 0;
  let anonymousTurnCounter = 0;

  function cancelTurn(requestId) {
    const active = activeTurns.get(requestId);
    if (!active) return false;
    activeTurns.delete(requestId);
    active.cancel(false);
    return true;
  }

  function abortAllTurns() {
    sessionEpoch += 1;
    const entries = [...activeTurns.entries()];
    activeTurns.clear();
    for (const [, active] of entries) {
      try {
        active.cancel(true);
      } catch {
        // Best-effort cancellation on teardown/revocation.
      }
    }
    return entries.length;
  }

  async function streamTurn({
    requestId,
    messages,
    feature = 'AI Assistant',
    slotId = ASSISTANT_SLOT_ID,
    silent = false,
    temperature = 0.2,
    maxTokens = 4096,
    signal,
    onDelta,
    onComplete,
    onCancelled,
    onError,
    onConnectionRequired
  }) {
    const turnEpoch = sessionEpoch;
    const turnKey = requestId || `__anon_turn_${++anonymousTurnCounter}`;

    let cancelled = false;
    let sessionReset = false;
    let streamCancel = null;
    const cancel = (isSessionReset = false) => {
      if (isSessionReset) sessionReset = true;
      if (cancelled) return;
      cancelled = true;
      void streamCancel?.().catch(() => undefined);
    };

    const isStale = () => cancelled || turnEpoch !== sessionEpoch || Boolean(signal?.aborted);
    const makeCancelledResult = (text) => {
      const wasReset = sessionReset || turnEpoch !== sessionEpoch;
      onCancelled?.({ text, sessionReset: wasReset });
      return wasReset
        ? { status: 'cancelled', text, sessionReset: true }
        : { status: 'cancelled', text };
    };

    if (requestId) {
      cancelTurn(requestId);
    }
    const entry = { cancel };
    activeTurns.set(turnKey, entry);

    const onExternalAbort = () => cancel(false);
    signal?.addEventListener?.('abort', onExternalAbort, { once: true });

    let scope = null;
    let fullText = '';
    let sawTerminal = false;

    try {
      if (isStale()) {
        return makeCancelledResult('');
      }

      const guard = await requireRuntime({
        feature,
        action: 'ai',
        slotId,
        ...(silent ? { silent: true } : {}),
        ...(signal ? { signal } : {})
      });

      if (isStale()) {
        return makeCancelledResult('');
      }

      if (!guard || guard.ok !== true) {
        if (isConnectionRequired(guard) || guard?.prompted || silent) {
          onConnectionRequired?.(guard);
          return {
            status: 'connection-required',
            reason: guard?.reason || 'disconnected'
          };
        }
        const message = guard?.reason || 'Nimi AI runtime is unavailable.';
        onError?.(new Error(message));
        return { status: 'error', error: message };
      }

      scope = guard.scope;
      if (!scope?.client?.ai?.text?.streamTurn) {
        const err = new Error('Nimi Runtime text generation client is unavailable.');
        onError?.(err);
        return { status: 'error', error: err.message };
      }

      if (isStale() || scope.signal?.aborted) {
        return makeCancelledResult('');
      }

      scope.signal?.addEventListener?.('abort', onExternalAbort, { once: true });

      const stream = await scope.client.ai.text.streamTurn({
        selection: { slotId },
        messages,
        temperature,
        maxTokens
      });
      streamCancel = typeof stream?.cancel === 'function' ? () => stream.cancel() : null;

      if (isStale() || scope.signal?.aborted) {
        await streamCancel?.().catch(() => undefined);
        return makeCancelledResult(fullText);
      }

      for await (const event of stream) {
        if (isStale() || scope.signal?.aborted) {
          await streamCancel?.().catch(() => undefined);
          return makeCancelledResult(fullText);
        }

        if (event?.type === 'delta' && typeof event.text === 'string') {
          fullText += event.text;
          onDelta?.(event.text, fullText);
          if (isStale() || scope.signal?.aborted) {
            await streamCancel?.().catch(() => undefined);
            return makeCancelledResult(fullText);
          }
        } else if (event?.type === 'completed') {
          if (isStale() || scope.signal?.aborted) {
            await streamCancel?.().catch(() => undefined);
            return makeCancelledResult(fullText);
          }
          sawTerminal = true;
          const requestDraft = extractRequestDraftFromResponse(fullText);
          const result = {
            status: 'completed',
            text: fullText,
            requestDraft,
            finishReason: event.finishReason,
            usage: event.usage
          };
          onComplete?.(result);
          return result;
        } else if (event?.type === 'failed') {
          if (isStale() || scope.signal?.aborted) {
            await streamCancel?.().catch(() => undefined);
            return makeCancelledResult(fullText);
          }
          sawTerminal = true;
          const message = event.actionHint
            ? `${event.reasonCode}: ${event.actionHint}`
            : `Model execution failed (${event.reasonCode || 'unknown'})`;
          const err = new Error(message);
          onError?.(err);
          return { status: 'error', error: message, text: fullText };
        }
      }

      if (isStale() || scope.signal?.aborted) {
        return makeCancelledResult(fullText);
      }

      if (!sawTerminal && fullText.trim()) {
        const requestDraft = extractRequestDraftFromResponse(fullText);
        const result = { status: 'completed', text: fullText, requestDraft };
        onComplete?.(result);
        return result;
      }

      const err = new Error('Nimi Runtime stream ended before completion.');
      onError?.(err);
      return { status: 'error', error: err.message, text: fullText };
    } catch (error) {
      if (isStale() || scope?.signal?.aborted || error?.name === 'AbortError') {
        return makeCancelledResult(fullText);
      }
      const err = error instanceof Error ? error : new Error(String(error));
      onError?.(err);
      return { status: 'error', error: err.message, text: fullText };
    } finally {
      scope?.signal?.removeEventListener?.('abort', onExternalAbort);
      signal?.removeEventListener?.('abort', onExternalAbort);
      if (activeTurns.get(turnKey) === entry) {
        activeTurns.delete(turnKey);
      }
    }
  }

  return {
    streamTurn,
    cancelTurn,
    abortAllTurns,
    getActiveTurnCount: () => activeTurns.size
  };
}

// Native invalidation events have no Shell snapshot. Only that event path classifies raw codes.
export const NIMI_REVOCATION_REASON_CODES = Object.freeze([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED'
]);

const REVOCATION_REASON_CODE_SET = new Set(NIMI_REVOCATION_REASON_CODES);

export function isNimiRevocationReasonCode(reasonCode) {
  return typeof reasonCode === 'string' && REVOCATION_REASON_CODE_SET.has(reasonCode);
}

/**
 * Stable `viewKey` resolution matching `@nimiplatform/app-shell@0.28.0`.
 * Reads `detail.viewKey` or `snapshot.view.viewKey` ONLY — never falls back
 * to ephemeral `scope.viewKey` (`connection-*`) or `identity.viewKey`.
 */
export function resolveNimiViewKey({ detail = null, snapshot = null } = {}) {
  if (detail && Object.prototype.hasOwnProperty.call(detail, 'viewKey')) {
    return typeof detail.viewKey === 'string' && detail.viewKey.length > 0 ? detail.viewKey : null;
  }
  const viewKey = snapshot?.view?.viewKey;
  return typeof viewKey === 'string' && viewKey.length > 0 ? viewKey : null;
}

export function isNimiSnapshotRevoked(snapshot) {
  return snapshot?.revoked === true;
}

export function isCleanExplicitSignedOut(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  return (
    snapshot.runtime?.reason === 'signed-out'
    && !snapshot.revoked
  );
}

/**
 * Wires non-intrusive Nimi `@nimiplatform/app-shell@0.28.0` session lifecycle listeners.
 * - Uses strict App Shell 0.28.0 `snapshot.revoked` and `snapshot.view?.viewKey ?? null`
 *   (never ephemeral `scope.viewKey`, never treats `snapshot.view === null` as revocation).
 * - Handles late-mount `snapshot.revoked === true` immediately, aborts & clears private AI
 *   sessions on direct `viewKey` switch, `session-changed`, sign-out, or revocation.
 * - Latches revocation across non-explicit `identity: signed-out` (including same-tick unexpected sign-out)
 *   and only clears the revocation latch on clean explicit `signed-out` (`runtime.reason === 'signed-out'`
 *   without `revoked`) or a clean re-admitted `connected` session.
 * - Preserves Bruno's local collections, environments, and unsaved request drafts across all session events.
 */
export function createNimiLifecycleController(
  target,
  { onAbortActiveAi, onClearPrivateCache, onStateChange, getSnapshot } = {}
) {
  const state = {
    viewKey: null,
    connected: false,
    retained: false,
    revocationLatched: false,
    revocationReasonCode: null
  };
  let hadPrivateSession = false;
  let clearedForCurrentLoss = false;

  const emitState = () => {
    onStateChange?.({ ...state });
  };

  const abortAndClear = ({ force = false } = {}) => {
    if (!force && clearedForCurrentLoss) return;
    clearedForCurrentLoss = true;
    onAbortActiveAi?.();
    onClearPrivateCache?.();
  };

  const readTargetSnapshot = () => {
    if (typeof getSnapshot === 'function') return getSnapshot() ?? null;
    return target?.snapshot ?? null;
  };

  const latchRevocation = (reasonCode, { forceAbort = false } = {}) => {
    state.revocationLatched = true;
    state.revocationReasonCode = reasonCode || state.revocationReasonCode || 'RUNTIME_CLIENT_SOURCE_PAUSED';
    state.connected = false;
    state.viewKey = null;
    state.retained = false;
    hadPrivateSession = false;
    abortAndClear({ force: forceAbort });
    emitState();
  };

  const handleRevoked = (event) => {
    const rawReason = typeof event?.detail?.reasonCode === 'string' && event.detail.reasonCode.trim()
      ? event.detail.reasonCode.trim()
      : null;
    latchRevocation(rawReason || 'RUNTIME_CLIENT_SOURCE_PAUSED', { forceAbort: true });
  };

  const handleDisconnected = (event) => {
    const retained = event?.detail?.retained;
    if (retained === false) {
      state.connected = false;
      state.viewKey = null;
      state.retained = false;
      hadPrivateSession = false;
      abortAndClear({ force: true });
      emitState();
    } else if (retained === true) {
      state.connected = false;
      state.retained = true;
      emitState();
    }
  };

  const handleScopeChange = (event) => {
    const detail = event?.detail ?? {};
    const snapshot = readTargetSnapshot();
    const scope = detail.scope ?? null;
    const reason = detail.reason ?? null;
    const nextViewKey = resolveNimiViewKey({ detail, snapshot });

    if (reason === 'revoked' || isNimiSnapshotRevoked(snapshot)) {
      latchRevocation(snapshot?.issue?.reasonCode ?? 'PENDING_REVOCATION');
      return;
    }

    if (scope !== null) {
      const switchedView = state.viewKey !== null && nextViewKey !== null && state.viewKey !== nextViewKey;
      if (switchedView) {
        abortAndClear({ force: true });
      }
      state.connected = true;
      state.viewKey = nextViewKey;
      state.retained = false;
      state.revocationLatched = false;
      state.revocationReasonCode = null;
      hadPrivateSession = true;
      clearedForCurrentLoss = false;
      emitState();
      return;
    }

    state.connected = false;
    const hasRetainedView = snapshot
      ? snapshot.view !== null && nextViewKey !== null
      : (detail.retained === true && nextViewKey !== null);
    state.viewKey = hasRetainedView ? nextViewKey : null;
    state.retained = hasRetainedView;

    if (reason === 'signed-out') {
      if (isCleanExplicitSignedOut(snapshot)) {
        state.revocationLatched = false;
        state.revocationReasonCode = null;
      } else if (hadPrivateSession) {
        state.revocationLatched = true;
        state.revocationReasonCode = state.revocationReasonCode || 'UNEXPECTED_SIGN_OUT';
      }
      hadPrivateSession = false;
      abortAndClear();
      emitState();
      return;
    }

    if (reason === 'manual-disconnect' || reason === 'session-changed' || detail.retained === false) {
      hadPrivateSession = false;
      abortAndClear();
      emitState();
      return;
    }

    // Transient scope drop (`retained === true` or `{ scope: null }` without `retained === false`):
    // preserve active drafts & private cache across reconnect.
    emitState();
  };

  const applySnapshot = (snapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return;

    const scope = snapshot.view?.scope ?? null;
    const nextViewKey = resolveNimiViewKey({ snapshot });

    if (isNimiSnapshotRevoked(snapshot)) {
      latchRevocation(snapshot?.issue?.reasonCode ?? 'PENDING_REVOCATION');
      return;
    }

    // 2. Clean explicit `signed-out` (`runtime.reason === 'signed-out'` without `revoked`).
    if (isCleanExplicitSignedOut(snapshot)) {
      const hadActive = hadPrivateSession || state.connected || state.viewKey !== null;
      state.revocationLatched = false;
      state.revocationReasonCode = null;
      state.connected = false;
      state.viewKey = null;
      state.retained = false;
      hadPrivateSession = false;
      if (hadActive) {
        abortAndClear();
      }
      clearedForCurrentLoss = false;
      emitState();
      return;
    }

    // 3. Non-explicit `identity: signed-out` (including same-tick unexpected sign-out).
    // Latch revocation on unexpected session loss and never clear an existing revocation latch.
    if (snapshot.identity?.status === 'signed-out') {
      if (hadPrivateSession || state.connected) {
        latchRevocation(state.revocationReasonCode || 'UNEXPECTED_SIGN_OUT');
      } else {
        state.connected = false;
        state.viewKey = null;
        state.retained = false;
        emitState();
      }
      return;
    }

    // 4. Clean re-admitted / connected session (passed revocation-first check above).
    if (snapshot.identity?.status === 'signed-in' && snapshot.runtime?.status === 'connected' && scope !== null && nextViewKey !== null) {
      const switchedView = state.viewKey !== null && state.viewKey !== nextViewKey;
      if (switchedView) {
        abortAndClear({ force: true });
      }
      state.connected = true;
      state.viewKey = nextViewKey;
      state.retained = false;
      state.revocationLatched = false;
      state.revocationReasonCode = null;
      hadPrivateSession = true;
      clearedForCurrentLoss = false;
      emitState();
      return;
    }

    // 5. Other non-connected states. NEVER treat `snapshot.view === null` as revocation;
    // only clear active private session if we previously held one without view retention.
    const hadActive = hadPrivateSession || state.connected || state.viewKey !== null;
    state.connected = false;
    const hasRetainedView = snapshot.view !== null && nextViewKey !== null;
    const switchedRetainedView = hasRetainedView && state.viewKey !== null && state.viewKey !== nextViewKey;
    state.viewKey = hasRetainedView ? nextViewKey : null;
    state.retained = hasRetainedView;

    if (switchedRetainedView) {
      abortAndClear({ force: true });
      clearedForCurrentLoss = false;
    } else if (snapshot.runtime?.reason === 'manual-disconnect' || (!hasRetainedView && hadActive)) {
      hadPrivateSession = false;
      abortAndClear();
    }
    emitState();
  };

  /**
   * Unconditional host session invalidation reset (ZERO `cause.retryable` retention).
   */
  const handleHostSessionInvalidated = (cause) => {
    state.connected = false;
    state.viewKey = null;
    state.retained = false;
    hadPrivateSession = false;
    const reasonCode = typeof cause?.reasonCode === 'string' && cause.reasonCode.trim()
      ? cause.reasonCode.trim()
      : null;
    if (isNimiRevocationReasonCode(reasonCode)) {
      state.revocationLatched = true;
      state.revocationReasonCode = reasonCode;
    }
    abortAndClear({ force: true });
    emitState();
  };

  const handleStateChange = (event) => applySnapshot(event.detail.snapshot);
  if (target && typeof target.addEventListener === 'function') {
    target.addEventListener('nimi:revoked', handleRevoked);
    target.addEventListener('nimi:disconnected', handleDisconnected);
    target.addEventListener('nimi:scope-change', handleScopeChange);
    target.addEventListener('nimi:state-change', handleStateChange);
    applySnapshot(readTargetSnapshot());
  }

  const detach = () => {
    if (!target || typeof target.removeEventListener !== 'function') return;
    target.removeEventListener('nimi:revoked', handleRevoked);
    target.removeEventListener('nimi:disconnected', handleDisconnected);
    target.removeEventListener('nimi:scope-change', handleScopeChange);
    target.removeEventListener('nimi:state-change', handleStateChange);
  };

  return {
    detach,
    getState: () => ({ ...state }),
    handleHostSessionInvalidated
  };
}

export function attachNimiLifecyclePolicy(target, options = {}) {
  const controller = createNimiLifecycleController(target, options);
  const detach = () => controller.detach();
  detach.getState = controller.getState;
  detach.handleHostSessionInvalidated = controller.handleHostSessionInvalidated;
  return detach;
}
