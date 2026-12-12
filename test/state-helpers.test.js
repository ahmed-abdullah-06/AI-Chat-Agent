// Pure state helpers: restore selection, stick-to-bottom and interruption
// marking. These encode the rules the browser acceptance tests rely on, so a
// regression is caught in milliseconds instead of a Playwright run.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isNearBottom,
  pickRestoreConversation,
  markInterruptedMessages,
  nextDesktopSidebar,
  sanitizeImport
} from '../src/state-helpers.js';

const conv = (id, updatedAt, extra = {}) => ({
  id,
  title: id,
  mode: 'think',
  updatedAt,
  createdAt: updatedAt,
  messages: [],
  ...extra
});

test('isNearBottom treats <80px from the end as following', () => {
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 800, clientHeight: 200 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 750, clientHeight: 200 }), true); // 50px away
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 700, clientHeight: 200 }), false); // 100px away
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 0, clientHeight: 200 }), false);
  assert.equal(isNearBottom({ scrollHeight: 0, scrollTop: 0, clientHeight: 0 }), true); // empty list
});

test('isNearBottom accepts a custom threshold', () => {
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 700, clientHeight: 200 }, 120), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 700, clientHeight: 200 }, 90), false);
});

test('restore prefers the active conversation when it still exists', () => {
  const conversations = [conv('a', 10), conv('b', 30)];
  assert.equal(pickRestoreConversation({ conversations, activeId: 'a', lastConversationId: 'b' }), 'a');
});

test('restore falls back to the last real conversation after New chat', () => {
  const conversations = [conv('a', 10), conv('b', 30)];
  // activeId is null because the tab was closed on an empty draft.
  assert.equal(pickRestoreConversation({ conversations, activeId: null, lastConversationId: 'a' }), 'a');
});

test('restore falls back to the most recently updated conversation', () => {
  const conversations = [conv('old', 10), conv('newest', 900), conv('mid', 400)];
  assert.equal(pickRestoreConversation({ conversations, activeId: null, lastConversationId: null }), 'newest');
});

test('restore ignores stale pointers and an empty history', () => {
  const conversations = [conv('a', 10)];
  assert.equal(pickRestoreConversation({ conversations, activeId: 'gone', lastConversationId: 'also-gone' }), 'a');
  assert.equal(pickRestoreConversation({ conversations: [], activeId: 'x', lastConversationId: 'y' }), null);
});

test('?action=new forces the welcome screen without losing the pointer', () => {
  const conversations = [conv('a', 10)];
  const pointers = { conversations, activeId: 'a', lastConversationId: 'a', forceNew: true };
  assert.equal(pickRestoreConversation(pointers), null);
});

test('mid-stream assistant messages are marked interrupted on reload', () => {
  const conversation = conv('a', 10, {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'half an ans', streaming: true, ms: undefined },
      { role: 'assistant', content: 'done', ms: 1200 }
    ]
  });
  const [restored] = markInterruptedMessages([conversation]);
  assert.equal(restored.messages[1].streaming, undefined);
  assert.equal(restored.messages[1].interrupted, true);
  assert.equal(restored.messages[1].stopped, undefined);
  assert.equal(restored.messages[1].interruptReason, 'The connection was interrupted.');
  assert.equal(restored.messages[2].interrupted, undefined);
  assert.equal(restored.messages[2].stopped, undefined);
  assert.equal(restored.messages[2].streaming, undefined);
  // Input is not mutated.
  assert.equal(conversation.messages[1].streaming, true);
});

test('markInterruptedMessages tolerates malformed state', () => {
  assert.deepEqual(markInterruptedMessages(null), []);
  assert.deepEqual(markInterruptedMessages([null]), [{ messages: [] }]);
});

test('desktop sidebar toggles between open and collapsed', () => {
  assert.equal(nextDesktopSidebar('open'), 'collapsed');
  assert.equal(nextDesktopSidebar('collapsed'), 'open');
  assert.equal(nextDesktopSidebar(undefined), 'collapsed');
});

test('sanitizeImport rejects non-ARIA and malformed files', () => {
  assert.equal(sanitizeImport(null).ok, false);
  assert.equal(sanitizeImport([]).ok, false);
  assert.equal(sanitizeImport({ app: 'other', conversations: [] }).ok, false);
  assert.equal(sanitizeImport({ app: 'aria', conversations: {} }).ok, false);
});

test('sanitizeImport replaces hostile ids and drops unknown fields', () => {
  const data = {
    app: 'aria',
    conversations: [
      {
        id: "x');window.__pwn=1;//",
        title: '<img src=x onerror=window.__pwn=2>',
        mode: 'evil',
        extra: 'drop me',
        messages: [
          {
            role: 'user',
            content: 'hello',
            ts: 123,
            unknown: true,
            images: [
              'data:image/png;base64,AAA',
              'https://evil.test/x.png',
              'data:text/html,<script>',
              { mimeType: 'image/jpeg', data: 'BBB' },
              'data:image/gif;base64,CCC',
              'data:image/webp;base64,DDD',
              'data:image/png;base64,EEE'
            ]
          },
          { role: 'system', content: 'drop this role' },
          { role: 'assistant', content: 'world', ts: 'not-a-number' }
        ]
      }
    ]
  };

  const result = sanitizeImport(data, ['existing-id'], { think: {}, research: {} });
  assert.equal(result.ok, true);
  const [c] = result.conversations;
  assert.match(c.id, /^[a-z0-9_-]{1,40}$/i);
  assert.notEqual(c.id, data.conversations[0].id);
  assert.equal(c.title, '<img src=x onerror=window.__pwn=2>');
  assert.equal(c.mode, 'think');
  assert.equal(c.extra, undefined);
  assert.equal(c.messages.length, 2);
  assert.deepEqual(c.messages[0].images, [
    'data:image/png;base64,AAA',
    'data:image/jpeg;base64,BBB',
    'data:image/gif;base64,CCC',
    'data:image/webp;base64,DDD'
  ]);
  assert.equal(c.messages[0].unknown, undefined);
  assert.equal(c.messages[1].ts, 0);
});

test('sanitizeImport keeps ids unique against existing ids and the file itself', () => {
  const result = sanitizeImport(
    {
      app: 'aria',
      conversations: [
        { id: 'same', title: 'a', mode: 'think', messages: [] },
        { id: 'same', title: 'b', mode: 'think', messages: [] },
        { id: 'existing', title: 'c', mode: 'think', messages: [] }
      ]
    },
    ['existing'],
    { think: {} }
  );
  const ids = result.conversations.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.includes('existing'), false);
  assert.equal(ids[0], 'same');
});

test('sanitizeImport caps collections and truncates long strings', () => {
  const conversations = Array.from({ length: 50 }, (_, i) => ({
    id: `c${i}`,
    title: 't'.repeat(250),
    mode: 'think',
    messages: Array.from({ length: 600 }, () => ({ role: 'user', content: 'x'.repeat(200005), ts: 1 }))
  }));
  const result = sanitizeImport({ app: 'aria', conversations }, [], { think: {} });
  assert.equal(result.conversations.length, 40);
  assert.equal(result.conversations[0].title.length, 200);
  assert.equal(result.conversations[0].messages.length, 500);
  assert.equal(result.conversations[0].messages[0].content.length, 200000);
});

test('sanitizeImport keeps only finite non-negative stats', () => {
  const result = sanitizeImport(
    {
      app: 'aria',
      conversations: [],
      stats: {
        totalMsgs: 5,
        sessions: -1,
        sumMs: Infinity,
        modeCount: { think: 3, research: -2, bad: 'x' },
        activity: { '2026-01-01': 2, bad: -1 }
      }
    },
    [],
    { think: {} }
  );
  assert.equal(result.stats.totalMsgs, 5);
  assert.equal(result.stats.sessions, undefined);
  assert.equal(result.stats.sumMs, undefined);
  assert.deepEqual(result.stats.modeCount, { think: 3 });
  assert.deepEqual(result.stats.activity, { '2026-01-01': 2 });
});
