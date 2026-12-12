// Streaming guard + truncation tests: fake OpenAI-compatible upstream, real SSE
// proxy. Limits are deliberately tiny so the whole file stays well under 10s.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';
process.env.GEMINI_API_KEY = '';
process.env.OPENAI_API_KEY = '';
process.env.ANTHROPIC_API_KEY = '';
process.env.OPENROUTER_API_KEY = '';
process.env.FIRST_BYTE_TIMEOUT_MS = '1200';
process.env.STREAM_IDLE_TIMEOUT_MS = '1000';
process.env.STREAM_MAX_MS = '8000';

const realFetch = globalThis.fetch;
const encoder = new TextEncoder();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolve after ms, or immediately when the upstream request is aborted. */
function wait(ms, signal) {
  return new Promise((resolve) => {
    if (!ms || signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

const sseData = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const openAiDelta = (text) => sseData({ choices: [{ delta: { content: text } }] });
const openAiFinish = (reason) => sseData({ choices: [{ delta: {}, finish_reason: reason }] });

function timedStream(init, { count = 1, intervalMs = 200, text = (i) => `part${i} `, finishReason = null } = {}) {
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      try {
        for (let i = 0; i < count; i++) {
          if (i > 0) await wait(intervalMs, init.signal);
          if (init.signal?.aborted) return close();
          controller.enqueue(encoder.encode(openAiDelta(text(i))));
        }
        if (finishReason) controller.enqueue(encoder.encode(openAiFinish(finishReason)));
        close();
      } catch {
        close();
      }
    }
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function neverResponds(init) {
  const stream = new ReadableStream({
    async start(controller) {
      await wait(10000, init.signal);
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    }
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function parseEvents(text) {
  return [...text.matchAll(/event: (\w+)\ndata: ([^\n]+)/g)].map((m) => ({
    event: m[1],
    data: JSON.parse(m[2])
  }));
}

async function withServer(handler, fn) {
  globalThis.fetch = handler;
  const { createApp } = await import('../server/app.js');
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    globalThis.fetch = realFetch;
  }
}

function streamRequest(base, extra = {}) {
  return fetch(`${base}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'local',
      model: 'fake-model',
      messages: [{ role: 'user', content: 'hi' }],
      ...extra
    })
  });
}

test('a stream that keeps sending chunks past the idle limit completes', async () => {
  await withServer(
    async (url, init) =>
      String(url).includes('/chat/completions') ? timedStream(init, { count: 10, intervalMs: 250 }) : realFetch(url, init),
    async (base) => {
      const res = await streamRequest(base);
      assert.equal(res.status, 200);
      const events = parseEvents(await res.text());
      const deltas = events.filter((e) => e.event === 'delta').map((e) => e.data.text);
      assert.equal(deltas.join(''), Array.from({ length: 10 }, (_, i) => `part${i} `).join(''));
      assert.equal(events.some((e) => e.event === 'error'), false);
      assert.equal(events.at(-1).event, 'done');
    }
  );
});

test('silence past the idle limit ends with a friendly idle timeout', async () => {
  await withServer(
    async (url, init) =>
      String(url).includes('/chat/completions') ? timedStream(init, { count: 2, intervalMs: 5000 }) : realFetch(url, init),
    async (base) => {
      const res = await streamRequest(base);
      const events = parseEvents(await res.text());
      assert.equal(events.filter((e) => e.event === 'delta')[0].data.text, 'part0 ');
      const error = events.find((e) => e.event === 'error');
      assert.ok(error, 'an error event must be emitted');
      assert.equal(error.data.code, 'upstream_idle_timeout');
      assert.equal(error.data.status, 504);
      assert.match(error.data.error, /stopped sending data/i);
      assert.doesNotMatch(error.data.error, /upstream_idle_timeout/);
    }
  );
});

test('an upstream that never sends a first byte hits the first-byte timeout', async () => {
  await withServer(
    async (url, init) =>
      String(url).includes('/chat/completions') ? neverResponds(init) : realFetch(url, init),
    async (base) => {
      const res = await streamRequest(base);
      const events = parseEvents(await res.text());
      assert.equal(events.some((e) => e.event === 'delta'), false);
      const error = events.find((e) => e.event === 'error');
      assert.ok(error, 'an error event must be emitted');
      assert.equal(error.data.code, 'upstream_first_byte_timeout');
      assert.equal(error.data.status, 504);
      assert.match(error.data.error, /start responding/i);
      assert.doesNotMatch(error.data.error, /upstream_first_byte_timeout/);
    }
  );
});

test('finish_reason "length" emits truncated before done', async () => {
  await withServer(
    async (url, init) =>
      String(url).includes('/chat/completions')
        ? timedStream(init, { count: 1, text: () => 'Hello', finishReason: 'length' })
        : realFetch(url, init),
    async (base) => {
      const res = await streamRequest(base, { maxTokens: 128 });
      const events = parseEvents(await res.text());
      const names = events.map((e) => e.event);
      assert.ok(names.includes('truncated'));
      assert.ok(names.indexOf('truncated') < names.indexOf('done'));
      assert.equal(events.find((e) => e.event === 'truncated').data.maxTokens, 128);
      assert.equal(events.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), 'Hello');
    }
  );
});

test('Anthropic temperature above 1 is clamped before the request', async () => {
  let sent = null;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('api.anthropic.com')) {
      sent = JSON.parse(init.body);
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return realFetch(url, init);
  };
  try {
    const { chat } = await import('../server/providers.js');
    const result = await chat({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 1.7,
      apiKey: 'test-key'
    });
    assert.equal(result.reply, 'ok');
    assert.ok(sent.temperature <= 1, 'Anthropic must never receive temperature > 1');
    assert.equal(sent.temperature, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
