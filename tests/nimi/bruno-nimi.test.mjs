import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ASSISTANT_SLOT_ID,
  attachNimiLifecyclePolicy,
  buildApiArchitectContextBlock,
  buildApiArchitectMessages,
  createNimiAiArchitect,
  extractRequestDraftFromResponse,
  parseBruBlockToRequestDraft,
  redactHeaderValue
} from '../../packages/bruno-app/src/nimi/ai-architect-core.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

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
        url: 'https://jsonplaceholder.typicode.com/posts',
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
        url: 'https://api.example.com/posts',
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
    assert.equal(completedPayload.requestDraft.url, 'https://jsonplaceholder.typicode.com/posts');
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
      '  url: https://api.example.com/users',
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
    assert.equal(draft.url, 'https://api.example.com/users');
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
        url: 'https://api.example.com/orders',
        headers: [
          { name: 'Authorization', value: 'Bearer secret123', enabled: true },
          { name: 'Content-Type', value: 'application/json', enabled: true }
        ],
        responseStatus: 422,
        responseData: { error: 'validation_failed', field: 'email', code: 1004 }
      },
      variables: [
        { name: 'baseUrl', value: 'https://api.example.com', scope: 'env', secret: false },
        { name: 'apiToken', value: 'tok_secret_value', scope: 'env', secret: true }
      ]
    });

    assert.equal(ctx.includes('secret123'), false);
    assert.equal(ctx.includes('tok_secret_value'), false);
    assert.equal(ctx.includes('https://api.example.com'), true);
    assert.equal(ctx.includes('Last Response Status: 422'), true);
    assert.equal(ctx.includes('<string>'), true);
  });
});
