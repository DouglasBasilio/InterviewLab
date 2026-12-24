// Regression for the CI-only HTTP 500: server/ollama.mjs threw `ReferenceError: ModelUnavailableError is not defined`
// whenever Ollama was unreachable (or answered badly), so users saw a generic 500 instead of the documented 503.
// Local machines with a running Ollama never hit this path. Everything here is deterministic: fetch is faked, Ollama is never contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ollamaAnswer, ollamaAnswerStream } from '../server/ollama.mjs';
import { ModelUnavailableError } from '../server/errors.mjs';
import { createApp } from '../server/app.mjs';

const params = { question: 'What is dependency injection?', resume: '', job: '', playbook: '', style: '', language: 'en', mode: 'qa' };

async function withFetch(impl, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = (url, ...rest) => (String(url).includes(':11434') ? impl(String(url), ...rest) : real(url, ...rest));
  try { return await fn(); } finally { globalThis.fetch = real; }
}

const refused = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));

test('unreachable Ollama raises ModelUnavailableError (503), never a ReferenceError', async () => {
  await withFetch(refused, async () => {
    for (const call of [() => ollamaAnswer(params), () => ollamaAnswerStream(params)]) {
      await assert.rejects(call, error => {
        assert.ok(error instanceof ModelUnavailableError, `expected ModelUnavailableError, got ${error?.name}: ${error?.message}`);
        assert.equal(error.status, 503);
        assert.equal(error.code, 'model_unavailable');
        return true;
      });
    }
  });
});

test('Ollama timeout, missing model, error payload and empty answer all map to ModelUnavailableError', async () => {
  const cases = {
    timeout: () => Promise.reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })),
    notInstalled: () => Promise.resolve(new Response('{}', { status: 404 })),
    errorPayload: () => Promise.resolve(Response.json({ error: 'boom' })),
    emptyAnswer: () => Promise.resolve(Response.json({ message: { content: '' } })),
  };
  for (const [name, impl] of Object.entries(cases)) {
    await withFetch(impl, () => assert.rejects(ollamaAnswer(params), error => {
      assert.ok(error instanceof ModelUnavailableError, `${name}: got ${error?.name}: ${error?.message}`);
      return true;
    }));
  }
});

test('/api/answer-stream and /api/answer report 503 model_unavailable when Ollama is down (production wiring, no injected answer deps)', async () => {
  const speech = { status: 'pronto', queueDepth: 0, async warmup() { return { status: 'pronto' }; } };
  const app = createApp({ speech, streaming: { enabled: false }, match: () => null });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await withFetch(refused, async () => {
      for (const route of ['/api/answer-stream', '/api/answer']) {
        const res = await fetch(`http://127.0.0.1:${port}${route}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ question: 'What is dependency injection?', language: 'en', resume: 'Senior Engineer using C# and Angular.' }),
        });
        const body = await res.json();
        assert.equal(res.status, 503, `${route}: ${JSON.stringify(body)}`);
        assert.equal(body.code, 'model_unavailable');
      }
    });
  } finally { server.close(); }
});
