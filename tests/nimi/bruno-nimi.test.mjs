import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ASSISTANT_SLOT_ID,
  NIMI_REVOCATION_REASON_CODES,
  attachNimiLifecyclePolicy,
  buildApiArchitectContextBlock,
  buildApiArchitectMessages,
  createNimiAiArchitect,
  createNimiLifecycleController,
  extractRequestDraftFromResponse,
  isNimiRevocationReasonCode,
  parseBruBlockToRequestDraft,
  redactHeaderValue,
  resolveNimiViewKey
} from '../../packages/bruno-app/src/nimi/ai-architect-core.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requireFromElectron = createRequire(path.join(repoRoot, 'packages', 'bruno-electron', 'package.json'));

describe('Bruno Nimi AI Architect & Lifecycle Contract', () => {
  it('declares assistant slot and strips PostHog telemetry cleanly', () => {
    assert.equal(ASSISTANT_SLOT_ID, 'assistant');
    const telemetrySrc = readFileSync(
      path.join(repoRoot, 'packages/bruno-app/src/providers/App/useTelemetry.js'),
      'utf8'
    );
    const electronMainSrc = readFileSync(
      path.join(repoRoot, 'packages/bruno-electron/src/index.js'),
      'utf8'
    );
    const brunoAppPkg = JSON.parse(
      readFileSync(path.join(repoRoot, 'packages/bruno-app/package.json'), 'utf8')
    );

    assert.equal(telemetrySrc.includes('posthog'), false);
    assert.equal(electronMainSrc.includes('posthog.com'), false);
    assert.equal(Object.hasOwn(brunoAppPkg.dependencies || {}, 'posthog-node'), false);
  });

  it('calls requireNimiRuntime on demand and cancels cleanly when disconnected without error toast', async () => {
    const calls = [];
    const errors = [];
    let promptedCount = 0;

    const architect = createNimiAiArchitect({
      requireRuntime: async (opts) => {
        calls.push(opts);
        return {
          ok: false,
          reason: 'not-connected',
          reasonCode: 'NIMI_CONNECTION_REQUIRED',
          prompted: true
        };
      }
    });

    const result = await architect.streamTurn({
      requestId: 'req-guest-1',
      messages: [{ role: 'user', text: 'Generate a GET /health request' }],
      onConnectionRequired: () => {
        promptedCount += 1;
      },
      onError: (err) => errors.push(err)
    });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      feature: 'AI Assistant',
      action: 'ai',
      slotId: 'assistant'
    });
    assert.equal(result.status, 'connection-required');
    assert.equal(promptedCount, 1);
    assert.equal(errors.length, 0);
  });

  it('streams text deltas from assistant slot and extracts bruno-request draft cleanly', async () => {
    const streamedChunks = [];
    let completedPayload = null;
    let streamTurnArgs = null;

    const markdown = [
      'Here is your POST request and Bruno tests:',
      '```bruno-request',
      JSON.stringify({
        name: 'Create Post',
        method: 'POST',
        url: 'http://127.0.0.1:4123/posts',
        headers: [{ name: 'Content-Type', value: 'application/json', enabled: true }],
        bodyMode: 'json',
        body: '{\n  "title": "Nimi",\n  "body": "Hello"\n}',
        tests: 'test("status is 201", function() {\n  expect(res.getStatus()).to.equal(201);\n});'
      }, null, 2),
      '```'
    ].join('\n');

    const controller = new AbortController();
    const architect = createNimiAiArchitect({
      requireRuntime: async () => ({
        ok: true,
        scope: {
          signal: controller.signal,
          client: {
            ai: {
              text: {
                streamTurn: async (args) => {
                  streamTurnArgs = args;
                  return {
                    cancel: async () => {},
                    async *[Symbol.asyncIterator]() {
                      const mid = Math.floor(markdown.length / 2);
                      yield { type: 'delta', text: markdown.slice(0, mid) };
                      yield { type: 'delta', text: markdown.slice(mid) };
                      yield { type: 'completed', finishReason: 'stop', usage: { totalTokens: 42 } };
                    }
                  };
                }
              }
            }
          }
        }
      })
    });

    const messages = buildApiArchitectMessages({
      userMessage: 'Generate POST /posts request with tests',
      requestContext: {
        method: 'GET',
        url: 'http://127.0.0.1:4123/posts',
        headers: [{ name: 'Authorization', value: 'Bearer super-secret-token', enabled: true }]
      }
    });

    // Confirm sensitive headers are redacted before leaving the app
    assert.equal(messages.some((m) => m.text.includes('super-secret-token')), false);
    assert.equal(messages.some((m) => m.text.includes('<redacted>')), true);

    const result = await architect.streamTurn({
      requestId: 'req-stream-1',
      messages,
      onDelta: (delta) => streamedChunks.push(delta),
      onComplete: (payload) => {
        completedPayload = payload;
      }
    });

    assert.equal(streamTurnArgs.selection.slotId, 'assistant');
    assert.equal(streamedChunks.length, 2);
    assert.equal(result.status, 'completed');
    assert.equal(completedPayload.requestDraft.method, 'POST');
    assert.equal(completedPayload.requestDraft.url, 'http://127.0.0.1:4123/posts');
    assert.equal(completedPayload.requestDraft.headers[0].name, 'Content-Type');
    assert.ok(completedPayload.requestDraft.tests.includes('expect(res.getStatus()).to.equal(201)'));
  });

  it('cancels active stream via stream.cancel() when stop or abortAllTurns is called', async () => {
    let streamCancelCalled = 0;
    let cancelledEvents = 0;
    let releaseNextChunk;

    const scopeController = new AbortController();
    const architect = createNimiAiArchitect({
      requireRuntime: async () => ({
        ok: true,
        scope: {
          signal: scopeController.signal,
          client: {
            ai: {
              text: {
                streamTurn: async () => ({
                  cancel: async () => {
                    streamCancelCalled += 1;
                    releaseNextChunk?.();
                  },
                  async *[Symbol.asyncIterator]() {
                    yield { type: 'delta', text: 'Partial output...' };
                    if (streamCancelCalled > 0) return;
                    await new Promise((resolve) => {
                      releaseNextChunk = resolve;
                    });
                    yield { type: 'delta', text: 'Should never arrive' };
                  }
                })
              }
            }
          }
        }
      })
    });

    const turnPromise = architect.streamTurn({
      requestId: 'req-cancel-1',
      messages: [{ role: 'user', text: 'Explain 502 error' }],
      onDelta: () => {
        architect.cancelTurn('req-cancel-1');
      },
      onCancelled: () => {
        cancelledEvents += 1;
      }
    });

    const result = await turnPromise;
    assert.equal(result.status, 'cancelled');
    assert.equal(streamCancelCalled >= 1, true);
    assert.equal(cancelledEvents, 1);
    assert.equal(architect.getActiveTurnCount(), 0);
  });

  it('parses raw .bru blocks into structured Bruno request drafts', () => {
    const bruSnippet = [
      '```bru',
      'meta {',
      '  name: Get Users',
      '  type: http',
      '}',
      'post {',
      '  url: http://127.0.0.1:4123/users',
      '  body: json',
      '}',
      'headers {',
      '  Accept: application/json',
      '  X-Trace-Id: abc-123',
      '}',
      'body:json {',
      '  {"role": "admin"}',
      '}',
      'tests {',
      '  test("ok", function() { expect(res.getStatus()).to.equal(200); });',
      '}',
      '```'
    ].join('\n');

    const draft = extractRequestDraftFromResponse(bruSnippet);
    assert.equal(draft.name, 'Get Users');
    assert.equal(draft.method, 'POST');
    assert.equal(draft.url, 'http://127.0.0.1:4123/users');
    assert.equal(draft.headers.length, 2);
    assert.equal(draft.bodyMode, 'json');
    assert.equal(draft.body, '{"role": "admin"}');
    assert.ok(draft.tests.includes('res.getStatus()'));
    assert.equal(parseBruBlockToRequestDraft(''), null);
  });

  it('preserves user drafts on transient scope-change(null) and only aborts on revoked or non-retained disconnect', () => {
    const target = new EventTarget();
    let aborts = 0;
    let cacheClears = 0;

    const detach = attachNimiLifecyclePolicy(target, {
      onAbortActiveAi: () => {
        aborts += 1;
      },
      onClearPrivateCache: () => {
        cacheClears += 1;
      }
    });

    // Transient scope drop & retained disconnect MUST NOT clear or abort
    target.dispatchEvent(new CustomEvent('nimi:scope-change', { detail: { scope: null } }));
    target.dispatchEvent(new CustomEvent('nimi:disconnected', { detail: { retained: true } }));
    assert.equal(aborts, 0);
    assert.equal(cacheClears, 0);

    // Genuine revocation aborts active AI turns
    target.dispatchEvent(new CustomEvent('nimi:revoked'));
    assert.equal(aborts, 1);
    assert.equal(cacheClears, 1);

    // Explicit sign-out (retained === false) aborts active AI turns
    target.dispatchEvent(new CustomEvent('nimi:disconnected', { detail: { retained: false } }));
    assert.equal(aborts, 2);
    assert.equal(cacheClears, 2);

    detach();
  });

  it('redacts sensitive headers and variables while preserving non-sensitive context', () => {
    assert.equal(redactHeaderValue('Authorization', 'Bearer xyz'), '<redacted>');
    assert.equal(redactHeaderValue('X-Api-Key', 'sk_live_123'), '<redacted>');
    assert.equal(redactHeaderValue('Content-Type', 'application/json'), 'application/json');

    const ctx = buildApiArchitectContextBlock({
      requestContext: {
        method: 'POST',
        url: 'http://127.0.0.1:4123/orders',
        headers: [
          { name: 'Authorization', value: 'Bearer secret123', enabled: true },
          { name: 'Content-Type', value: 'application/json', enabled: true }
        ],
        responseStatus: 422,
        responseData: { error: 'validation_failed', field: 'email', code: 1004 }
      },
      variables: [
        { name: 'baseUrl', value: 'http://127.0.0.1:4123', scope: 'env', secret: false },
        { name: 'apiToken', value: 'tok_secret_value', scope: 'env', secret: true }
      ]
    });

    assert.equal(ctx.includes('secret123'), false);
    assert.equal(ctx.includes('tok_secret_value'), false);
    assert.equal(ctx.includes('http://127.0.0.1:4123'), true);
    assert.equal(ctx.includes('Last Response Status: 422'), true);
    assert.equal(ctx.includes('<string>'), true);
  });
});

describe('Bruno Nimi 0.28.0 Desktop Lifecycle & Revocation Latch', () => {
  it('enforces strict App Shell 0.28.0 viewKey precedence (never ephemeral scope.viewKey) and keeps view === null consistent across same-tick events', () => {
    assert.equal(
      resolveNimiViewKey({
        detail: { viewKey: 'web-1-1' },
        snapshot: {
          identity: { status: 'signed-in', viewKey: 'identity-1' },
          view: { viewKey: 'web-1-2', scope: null },
          runtime: { status: 'connected', scope: { viewKey: 'connection-9' } }
        }
      }),
      'web-1-1'
    );
    assert.equal(
      resolveNimiViewKey({
        snapshot: {
          identity: { status: 'signed-in', viewKey: 'identity-1' },
          view: { viewKey: 'web-1-2', scope: null },
          runtime: { status: 'connected', scope: { viewKey: 'connection-9' } }
        }
      }),
      'web-1-2'
    );
    // Strict 0.28.0 contract: snapshot.view === null MUST return null — NEVER fall back to ephemeral scope.viewKey or identity.viewKey
    assert.equal(
      resolveNimiViewKey({
        snapshot: {
          identity: { status: 'signed-in', viewKey: 'identity-1' },
          view: null,
          runtime: { status: 'connected', scope: { viewKey: 'connection-3' } }
        }
      }),
      null
    );
    assert.equal(
      resolveNimiViewKey({
        snapshot: {
          identity: { status: 'signed-in', viewKey: 'identity-1' },
          view: null,
          runtime: { status: 'disconnected' }
        }
      }),
      null
    );

    const target = new EventTarget();
    let currentSnapshot = null;
    const observed = [];
    const controller = createNimiLifecycleController(target, {
      getSnapshot: () => currentSnapshot,
      onStateChange: (s) => observed.push(s)
    });

    const scope = { viewKey: 'connection-1', signal: new AbortController().signal };
    // Desktop connect: view === null across nimi:scope-change + same-tick nimi:state-change
    currentSnapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope },
      view: { viewKey: scope.viewKey, scope },
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope, viewKey: 'connection-1', retained: false, reason: 'connected' }
    }));
    const afterScopeConnect = controller.getState();
    target.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: currentSnapshot }
    }));
    const afterStateConnect = controller.getState();

    assert.deepEqual(afterScopeConnect, afterStateConnect);
    assert.equal(afterStateConnect.viewKey, 'connection-1');
    assert.equal(afterStateConnect.connected, true);
    assert.equal(afterStateConnect.retained, false);
    assert.equal(afterStateConnect.revocationLatched, false);

    // Desktop disconnect: view === null -> viewKey null & retained false on BOTH same-tick events
    currentSnapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'unavailable' },
      view: null,
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'session-changed' }
    }));
    const afterScopeDrop = controller.getState();
    target.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: currentSnapshot }
    }));
    const afterStateDrop = controller.getState();

    assert.deepEqual(afterScopeDrop, afterStateDrop);
    assert.equal(afterStateDrop.viewKey, null);
    assert.equal(afterStateDrop.connected, false);
    assert.equal(afterStateDrop.retained, false);
    assert.ok(observed.length >= 4);

    controller.detach();
  });

  it('applies Shell revocation with or without a diagnostic code', () => {
    const expectedCodes = [
      'RUNTIME_CLIENT_SOURCE_PAUSED',
      'RUNTIME_CLIENT_NOT_ADMITTED',
      'SOURCE_NOT_ALLOWED',
      'RUNTIME_CLIENT_CONTEXT_INVALID',
      'PRIMARY_RUNTIME_BINDING_CHANGED',
      'RUNTIME_CLIENT_SOURCE_CHANGED'
    ];
    assert.deepEqual([...NIMI_REVOCATION_REASON_CODES], expectedCodes);

    for (const reasonCode of expectedCodes) {
      assert.equal(isNimiRevocationReasonCode(reasonCode), true);
      const target = new EventTarget();
      let aborts = 0;
      let clears = 0;
      const controller = createNimiLifecycleController(target, {
        onAbortActiveAi: () => { aborts += 1; },
        onClearPrivateCache: () => { clears += 1; }
      });

      target.dispatchEvent(new CustomEvent('nimi:state-change', {
        detail: {
          snapshot: {
            identity: { status: 'signed-in', viewKey: 'identity-1' },
            runtime: { status: 'connected', scope: { viewKey: 'connection-1' } },
            view: null,
            revoked: true,
            issue: { area: 'runtime', reasonCode, message: 'Revoked' }
          }
        }
      }));

      const state = controller.getState();
      assert.equal(state.revocationLatched, true, `Expected latch for ${reasonCode}`);
      assert.equal(state.revocationReasonCode, reasonCode);
      assert.equal(state.connected, false);
      assert.equal(state.viewKey, null);
      assert.equal(aborts, 1);
      assert.equal(clears, 1);
      controller.detach();
    }

    // revoked: true takes precedence even on a connected or signed-out snapshot
    const target = new EventTarget();
    let aborts = 0;
    const controller = createNimiLifecycleController(target, {
      onAbortActiveAi: () => { aborts += 1; }
    });
    target.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: {
        snapshot: {
          identity: { status: 'signed-out' },
          runtime: { status: 'disconnected', reason: 'signed-out' },
          view: null,
          revoked: true,
          issue: null
        }
      }
    }));
    assert.equal(controller.getState().revocationLatched, true);
    assert.equal(aborts, 1);
    controller.detach();
  });

  it('latches revocation across non-explicit identity: signed-out and only clears on clean explicit signed-out', () => {
    const target = new EventTarget();
    let currentSnapshot = null;
    let aborts = 0;
    let clears = 0;
    const controller = createNimiLifecycleController(target, {
      getSnapshot: () => currentSnapshot,
      onAbortActiveAi: () => { aborts += 1; },
      onClearPrivateCache: () => { clears += 1; }
    });

    // 1. Start connected on Desktop (App Shell 0.28.0 projects snapshot.view for connected sessions)
    const scope = { viewKey: 'connection-1', signal: new AbortController().signal };
    currentSnapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope },
      view: { viewKey: 'view-desktop-1', scope },
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope, viewKey: 'view-desktop-1', retained: false, reason: 'connected' }
    }));
    target.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: currentSnapshot }
    }));
    assert.equal(controller.getState().connected, true);
    assert.equal(controller.getState().revocationLatched, false);

    // 2. Same-tick unexpected non-explicit `identity: signed-out` (no `runtime.reason === 'signed-out'`)
    currentSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      view: null,
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' }
    }));
    target.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: currentSnapshot }
    }));
    assert.equal(controller.getState().revocationLatched, true);
    assert.equal(controller.getState().connected, false);
    assert.equal(controller.getState().viewKey, null);
    assert.equal(aborts, 1);
    assert.equal(clears, 1);

    // 3. Follow-up non-explicit `identity: signed-out` MUST keep revocation latched
    target.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: {
        snapshot: {
          identity: { status: 'signed-out' },
          runtime: { status: 'unavailable' },
          view: null,
          revoked: false,
          issue: null
        }
      }
    }));
    assert.equal(controller.getState().revocationLatched, true);

    // 4. Explicit `signed-out` WITH `revoked: true` MUST keep revocation latched
    target.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: {
        snapshot: {
          identity: { status: 'signed-out' },
          runtime: { status: 'disconnected', reason: 'signed-out' },
          view: null,
          revoked: true,
          issue: null
        }
      }
    }));
    assert.equal(controller.getState().revocationLatched, true);

    // 5. Clean explicit `signed-out` (`runtime.reason === 'signed-out'` without revoked) CLEARS latch
    target.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: {
        snapshot: {
          identity: { status: 'signed-out' },
          runtime: { status: 'disconnected', reason: 'signed-out' },
          view: null,
          revoked: false,
          issue: null
        }
      }
    }));
    assert.equal(controller.getState().revocationLatched, false);
    assert.equal(controller.getState().revocationReasonCode, null);

    controller.detach();
  });
});

describe('Bruno Desktop onSessionInvalidated (Unconditional Reset, Zero retryable Retention)', () => {
  it('unconditionally resets host & renderer and aborts active AI regardless of cause.retryable without losing saved collections', async () => {
    const {
      NIMI_SESSION_INVALIDATED_CHANNEL,
      createNimiSessionInvalidationBridge
    } = requireFromElectron('./src/utils/nimi-session');

    // Create a real Bruno collection file on disk to prove session invalidation never deletes user data
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'bruno-nimi-invalidation-'));
    const bruFilePath = path.join(tmpDir, 'saved-request.bru');
    const savedBruContent = 'meta {\n  name: Saved Request\n  type: http\n}\n\nget {\n  url: http://127.0.0.1:9999/health\n}\n';
    writeFileSync(bruFilePath, savedBruContent, 'utf8');

    try {
      const ipcEvents = [];
      let mainResets = 0;
      const rendererListeners = new Map();
      const fakeMainWindow = {
        webContents: {
          isDestroyed: () => false,
          send: (channel, payload) => {
            ipcEvents.push({ channel, payload });
            const listener = rendererListeners.get(channel);
            listener?.(payload);
          }
        }
      };

      const bridge = createNimiSessionInvalidationBridge({
        getMainWindow: () => fakeMainWindow,
        onMainReset: () => {
          mainResets += 1;
        }
      });

      // Early invalidation before did-finish-load (with retryable: true!) MUST reset main and buffer for renderer
      bridge.onSessionInvalidated({ reasonCode: 'runtime-reconnecting', retryable: true });
      assert.equal(mainResets, 1);
      assert.equal(bridge.hasPendingInvalidation(), true);
      assert.equal(ipcEvents.length, 0);

      // Wire renderer lifecycle + active AI turn
      let streamCancelCalled = 0;
      let cacheClears = 0;
      let releaseStream;
      const architect = createNimiAiArchitect({
        requireRuntime: async () => ({
          ok: true,
          scope: {
            signal: new AbortController().signal,
            client: {
              ai: {
                text: {
                  streamTurn: async () => ({
                    cancel: async () => {
                      streamCancelCalled += 1;
                      releaseStream?.();
                    },
                    async *[Symbol.asyncIterator]() {
                      yield { type: 'delta', text: 'Streaming...' };
                      await new Promise((resolve) => {
                        releaseStream = resolve;
                      });
                    }
                  })
                }
              }
            }
          }
        })
      });

      const target = new EventTarget();
      const lifecycle = createNimiLifecycleController(target, {
        onAbortActiveAi: () => architect.abortAllTurns(),
        onClearPrivateCache: () => {
          cacheClears += 1;
        }
      });

      rendererListeners.set(NIMI_SESSION_INVALIDATED_CHANNEL, (payload) => {
        lifecycle.handleHostSessionInvalidated(payload);
      });

      // Mark renderer ready -> flushes buffered invalidation immediately without retryable retention
      bridge.markRendererReady();
      assert.equal(bridge.hasPendingInvalidation(), false);
      assert.equal(ipcEvents.length, 1);
      assert.equal(ipcEvents[0].channel, NIMI_SESSION_INVALIDATED_CHANNEL);
      assert.equal(ipcEvents[0].payload.reasonCode, 'runtime-reconnecting');
      assert.equal(Object.hasOwn(ipcEvents[0].payload, 'retryable'), false);
      assert.equal(cacheClears, 1);

      // Start an active AI turn, then fire onSessionInvalidated with retryable: true -> MUST abort unconditionally!
      const turnPromise = architect.streamTurn({
        requestId: 'req-invalidated-1',
        messages: [{ role: 'user', text: 'Generate test assertions' }],
        onDelta: () => {
          bridge.onSessionInvalidated({ reasonCode: 'transient-session-drop', retryable: true });
        }
      });

      const turnResult = await turnPromise;
      assert.equal(turnResult.status, 'cancelled');
      assert.equal(streamCancelCalled >= 1, true);
      assert.equal(architect.getActiveTurnCount(), 0);
      assert.equal(mainResets, 2);
      assert.equal(cacheClears, 2);
      assert.equal(lifecycle.getState().connected, false);
      assert.equal(lifecycle.getState().viewKey, null);

      // Also verify retryable: false resets unconditionally
      bridge.onSessionInvalidated({ reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED', retryable: false });
      assert.equal(mainResets, 3);
      assert.equal(cacheClears, 3);
      assert.equal(lifecycle.getState().revocationLatched, true);

      // Saved Bruno collection file on disk MUST remain 100% intact
      assert.equal(readFileSync(bruFilePath, 'utf8'), savedBruContent);
      lifecycle.detach();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Bruno Core Collection, Environment & Synthetic Loopback HTTP Workflow (No AI)', () => {
  it('opens a .bru collection, selects environment, sends a local 127.0.0.1 HTTP request, saves and reopens without AI', async () => {
    const filestore = requireFromElectron('@usebruno/filestore');
    const axios = requireFromElectron('axios');
    const { readCollectionForApiSpec } = requireFromElectron('./src/utils/collection-reader');
    const interpolateVars = requireFromElectron('./src/ipc/network/interpolate-vars');

    // Local synthetic loopback HTTP server (127.0.0.1 ONLY — never hits external APIs)
    const receivedRequests = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        receivedRequests.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body
        });
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, echo: JSON.parse(body || '{}'), trace: req.headers['x-trace-id'] }));
      });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const collectionDir = mkdtempSync(path.join(os.tmpdir(), 'bruno-local-http-'));

    try {
      mkdirSync(path.join(collectionDir, 'environments'), { recursive: true });
      writeFileSync(
        path.join(collectionDir, 'bruno.json'),
        JSON.stringify({ version: '1', name: 'Synthetic Loopback API', type: 'collection' }, null, 2),
        'utf8'
      );

      const envContent = filestore.stringifyEnvironment(
        {
          name: 'Local',
          variables: [
            { name: 'baseUrl', value: baseUrl, enabled: true, secret: false, type: 'text' },
            { name: 'traceId', value: 'local-no-ai-trace', enabled: true, secret: false, type: 'text' }
          ]
        },
        { format: 'bru' }
      );
      writeFileSync(path.join(collectionDir, 'environments', 'Local.bru'), envContent, 'utf8');

      const requestPath = path.join(collectionDir, 'Create Item.bru');
      const initialRequestObj = {
        type: 'http-request',
        name: 'Create Item',
        seq: 1,
        request: {
          method: 'POST',
          url: '{{baseUrl}}/v1/items',
          headers: [
            { name: 'Content-Type', value: 'application/json', enabled: true },
            { name: 'X-Trace-Id', value: '{{traceId}}', enabled: true }
          ],
          params: [],
          body: {
            mode: 'json',
            json: '{"name":"bruno-offline","count":1}'
          },
          auth: { mode: 'none' },
          vars: { req: [], res: [] },
          assertions: [],
          script: {},
          tests: 'test("created", function() { expect(res.getStatus()).to.equal(201); });'
        }
      };
      writeFileSync(requestPath, filestore.stringifyRequest(initialRequestObj, { format: 'bru' }), 'utf8');

      // 1. Open original collection & select Local environment (zero AI / zero Nimi)
      const opened = await readCollectionForApiSpec(collectionDir);
      assert.equal(opened.configFile, 'bruno.json');
      assert.equal(opened.skipped.length, 0);
      assert.equal(opened.requests.length, 1);
      assert.ok(Array.isArray(opened.envVariables.Local));

      const selectedEnvVars = Object.fromEntries(
        opened.envVariables.Local.filter((v) => v.enabled).map((v) => [v.name, v.value])
      );
      assert.equal(selectedEnvVars.baseUrl, baseUrl);
      assert.equal(selectedEnvVars.traceId, 'local-no-ai-trace');

      // 2. Interpolate request with selected environment and send over loopback HTTP
      const loadedItem = opened.requests[0];
      const headersObj = Object.fromEntries(
        (loadedItem.request.headers || []).filter((h) => h.enabled !== false).map((h) => [h.name, h.value])
      );
      const interpolated = interpolateVars(
        {
          mode: loadedItem.request.body.mode,
          method: loadedItem.request.method,
          url: loadedItem.request.url,
          headers: headersObj,
          data: loadedItem.request.body.json
        },
        selectedEnvVars
      );

      assert.equal(interpolated.url, `${baseUrl}/v1/items`);
      assert.equal(interpolated.headers['X-Trace-Id'], 'local-no-ai-trace');

      const response = await axios({
        method: interpolated.method,
        url: interpolated.url,
        headers: interpolated.headers,
        data: interpolated.data,
        proxy: false
      });

      assert.equal(response.status, 201);
      assert.equal(response.data.ok, true);
      assert.deepEqual(response.data.echo, { name: 'bruno-offline', count: 1 });
      assert.equal(response.data.trace, 'local-no-ai-trace');
      assert.equal(receivedRequests.length, 1);
      assert.equal(receivedRequests[0].method, 'POST');
      assert.equal(receivedRequests[0].url, '/v1/items');

      // 3. Edit, save to disk, and reopen the collection to verify persistence without AI
      const updatedRequestObj = {
        ...loadedItem,
        request: {
          ...loadedItem.request,
          url: '{{baseUrl}}/v1/items?saved=1',
          body: {
            ...loadedItem.request.body,
            json: '{"name":"bruno-saved","count":2}'
          }
        }
      };
      writeFileSync(requestPath, filestore.stringifyRequest(updatedRequestObj, { format: 'bru' }), 'utf8');

      const reopened = await readCollectionForApiSpec(collectionDir);
      assert.equal(reopened.requests.length, 1);
      assert.equal(reopened.requests[0].request.url, '{{baseUrl}}/v1/items?saved=1');
      assert.equal(reopened.requests[0].request.body.json.trim(), '{"name":"bruno-saved","count":2}');
      assert.equal(reopened.skipped.length, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      rmSync(collectionDir, { recursive: true, force: true });
    }
  });

  it('round-trips OpenCollection YAML collections and environments via workspace @usebruno/filestore', async () => {
    const filestore = requireFromElectron('@usebruno/filestore');
    const { readCollectionForApiSpec } = requireFromElectron('./src/utils/collection-reader');
    const ymlDir = mkdtempSync(path.join(os.tmpdir(), 'bruno-local-yml-'));

    try {
      mkdirSync(path.join(ymlDir, 'environments'), { recursive: true });
      const collectionYml = filestore.stringifyCollection(
        {},
        { name: 'Yml Loopback Collection', version: '1', opencollection: '1.0.0' },
        { format: 'yml' }
      );
      writeFileSync(path.join(ymlDir, 'opencollection.yml'), collectionYml, 'utf8');

      const envYml = filestore.stringifyEnvironment(
        {
          name: 'LocalYml',
          variables: [{ name: 'baseUrl', value: 'http://127.0.0.1:4123', enabled: true, secret: false }]
        },
        { format: 'yml' }
      );
      writeFileSync(path.join(ymlDir, 'environments', 'LocalYml.yml'), envYml, 'utf8');

      const reqYml = filestore.stringifyRequest(
        {
          type: 'http-request',
          name: 'Ping',
          seq: 1,
          request: {
            method: 'GET',
            url: '{{baseUrl}}/ping',
            headers: [],
            params: [],
            body: { mode: 'none' },
            auth: { mode: 'none' }
          }
        },
        { format: 'yml' }
      );
      writeFileSync(path.join(ymlDir, 'Ping.yml'), reqYml, 'utf8');

      const opened = await readCollectionForApiSpec(ymlDir);
      assert.equal(opened.configFile, 'opencollection.yml');
      assert.equal(opened.skipped.length, 0);
      assert.equal(opened.requests.length, 1);
      assert.equal(opened.requests[0].request.url, '{{baseUrl}}/ping');
      assert.equal(opened.envVariables.LocalYml[0].value, 'http://127.0.0.1:4123');
    } finally {
      rmSync(ymlDir, { recursive: true, force: true });
    }
  });
});

it('honors the latched Shell decision on first mount without classifying an issue', () => {
  const state = { identity: { status: 'signed-in' }, view: null, revoked: true, issue: null };
  let aborts = 0;
  let clears = 0;
  const lifecycle = createNimiLifecycleController(new EventTarget(), {
    getSnapshot: () => state,
    onAbortActiveAi: () => { aborts += 1; },
    onClearPrivateCache: () => { clears += 1; }
  });
  assert.equal(lifecycle.getState().revocationLatched, true);
  assert.equal(lifecycle.getState().connected, false);
  assert.equal(aborts, 1);
  assert.equal(clears, 1);
  lifecycle.detach();
});

it('never treats snapshot.view === null with revoked === false as revocation and preserves local drafts on guest mount', () => {
  const target = new EventTarget();
  let aborts = 0;
  let clears = 0;
  const guestSnapshot = {
    identity: { status: 'checking' },
    runtime: { status: 'disconnected' },
    view: null,
    revoked: false,
    issue: null
  };
  const lifecycle = createNimiLifecycleController(target, {
    getSnapshot: () => guestSnapshot,
    onAbortActiveAi: () => { aborts += 1; },
    onClearPrivateCache: () => { clears += 1; }
  });

  assert.equal(lifecycle.getState().revocationLatched, false);
  assert.equal(lifecycle.getState().connected, false);
  assert.equal(lifecycle.getState().viewKey, null);
  assert.equal(aborts, 0);
  assert.equal(clears, 0);

  // Follow-up unavailable state with view: null and revoked: false still must NOT revoke or clear
  target.dispatchEvent(new CustomEvent('nimi:state-change', {
    detail: {
      snapshot: {
        identity: { status: 'unavailable' },
        runtime: { status: 'unavailable' },
        view: null,
        revoked: false,
        issue: null
      }
    }
  }));
  assert.equal(lifecycle.getState().revocationLatched, false);
  assert.equal(aborts, 0);
  assert.equal(clears, 0);
  lifecycle.detach();
});

it('clears AI Architect session once on direct viewKey switch & session-changed while preserving same-view reconnect and local collections', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'bruno-view-switch-'));
  const savedRequestPath = path.join(tmpDir, 'draft.bru');
  const savedDraftContent = 'meta {\n  name: Draft Request\n  type: http\n}\n\nget {\n  url: http://127.0.0.1:4123/draft\n}\n';
  writeFileSync(savedRequestPath, savedDraftContent, 'utf8');

  try {
    const target = new EventTarget();
    let currentSnapshot = null;
    let aborts = 0;
    let clears = 0;
    const lifecycle = createNimiLifecycleController(target, {
      getSnapshot: () => currentSnapshot,
      onAbortActiveAi: () => { aborts += 1; },
      onClearPrivateCache: () => { clears += 1; }
    });

    // 1. First-time connect (`null` -> `view-A`, retained: false): MUST NOT clear!
    const scopeA1 = { viewKey: 'connection-1', signal: new AbortController().signal };
    currentSnapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: scopeA1 },
      view: { viewKey: 'view-A', scope: scopeA1 },
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeA1, viewKey: 'view-A', retained: false, reason: 'connected' }
    }));
    target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: currentSnapshot } }));
    assert.equal(lifecycle.getState().viewKey, 'view-A');
    assert.equal(aborts, 0);
    assert.equal(clears, 0);

    // 2. Transient disconnect + reconnect on SAME viewKey (`view-A`) with new ephemeral scope.viewKey (`connection-2`): MUST NOT clear!
    currentSnapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'recovering' },
      view: { viewKey: 'view-A', scope: null },
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: 'view-A', retained: true, reason: 'transient-disconnect' }
    }));
    target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: currentSnapshot } }));
    assert.equal(lifecycle.getState().retained, true);
    assert.equal(lifecycle.getState().viewKey, 'view-A');
    assert.equal(aborts, 0);
    assert.equal(clears, 0);

    const scopeA2 = { viewKey: 'connection-2', signal: new AbortController().signal };
    currentSnapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-1' },
      runtime: { status: 'connected', scope: scopeA2 },
      view: { viewKey: 'view-A', scope: scopeA2 },
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeA2, viewKey: 'view-A', retained: true, reason: 'connected' }
    }));
    target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: currentSnapshot } }));
    assert.equal(lifecycle.getState().connected, true);
    assert.equal(lifecycle.getState().viewKey, 'view-A');
    assert.equal(aborts, 0);
    assert.equal(clears, 0);

    // 3. Direct viewKey switch (`view-A` -> `view-B`): MUST abort & clear ONCE across same-tick events!
    const scopeB = { viewKey: 'connection-3', signal: new AbortController().signal };
    currentSnapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-2' },
      runtime: { status: 'connected', scope: scopeB },
      view: { viewKey: 'view-B', scope: scopeB },
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeB, viewKey: 'view-B', retained: false, reason: 'connected' }
    }));
    target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: currentSnapshot } }));
    assert.equal(lifecycle.getState().connected, true);
    assert.equal(lifecycle.getState().viewKey, 'view-B');
    assert.equal(aborts, 1);
    assert.equal(clears, 1);

    // 4. `session-changed` (`view: null`, `revoked: false`): clears AI session WITHOUT latching revocation!
    currentSnapshot = {
      identity: { status: 'signed-in', viewKey: 'identity-2' },
      runtime: { status: 'disconnected' },
      view: null,
      revoked: false,
      issue: null
    };
    target.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'session-changed' }
    }));
    target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: currentSnapshot } }));
    assert.equal(lifecycle.getState().connected, false);
    assert.equal(lifecycle.getState().viewKey, null);
    assert.equal(lifecycle.getState().revocationLatched, false);
    assert.equal(aborts, 2);
    assert.equal(clears, 2);

    // Local Bruno request draft file remains completely intact
    assert.equal(readFileSync(savedRequestPath, 'utf8'), savedDraftContent);
    lifecycle.detach();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

it('suppresses stale async AI responses when abortAllTurns runs during pending requireRuntime or anonymous turns', async () => {
  let resolveRequireRuntime;
  let streamStarted = 0;
  let deltaCount = 0;
  let completeCount = 0;
  let errorCount = 0;
  let connectionRequiredCount = 0;
  const cancelledPayloads = [];

  const architect = createNimiAiArchitect({
    requireRuntime: () => new Promise((resolve) => {
      resolveRequireRuntime = resolve;
    })
  });

  // Start an anonymous turn (no requestId, like aiGenerateText) while requireRuntime is still pending
  const turnPromise = architect.streamTurn({
    messages: [{ role: 'user', text: 'Summarize response' }],
    onDelta: () => { deltaCount += 1; },
    onComplete: () => { completeCount += 1; },
    onError: () => { errorCount += 1; },
    onConnectionRequired: () => { connectionRequiredCount += 1; },
    onCancelled: (payload) => { cancelledPayloads.push(payload); }
  });

  assert.equal(architect.getActiveTurnCount(), 1);
  // Revocation/account switch aborts all active turns BEFORE requireRuntime resolves
  const abortedCount = architect.abortAllTurns();
  assert.equal(abortedCount, 1);
  assert.equal(architect.getActiveTurnCount(), 0);

  // Now the stale requireRuntime resolves with an old scope
  resolveRequireRuntime({
    ok: true,
    scope: {
      signal: new AbortController().signal,
      client: {
        ai: {
          text: {
            streamTurn: async () => {
              streamStarted += 1;
              return {
                cancel: async () => {},
                async *[Symbol.asyncIterator]() {
                  yield { type: 'delta', text: 'STALE LEAK' };
                  yield { type: 'completed' };
                }
              };
            }
          }
        }
      }
    }
  });

  const result = await turnPromise;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.sessionReset, true);
  assert.equal(streamStarted, 0);
  assert.equal(deltaCount, 0);
  assert.equal(completeCount, 0);
  assert.equal(errorCount, 0);
  assert.equal(connectionRequiredCount, 0);
  assert.equal(cancelledPayloads.length, 1);
  assert.equal(cancelledPayloads[0].sessionReset, true);
});
