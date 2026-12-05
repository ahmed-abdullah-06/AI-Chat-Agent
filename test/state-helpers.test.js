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
  nextDesktopSidebar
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

test('mid-stream assistant messages are marked stopped on reload', () => {
  const conversation = conv('a', 10, {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'half an ans', streaming: true, ms: undefined },
      { role: 'assistant', content: 'done', ms: 1200 }
    ]
  });
  const [restored] = markInterruptedMessages([conversation]);
  assert.equal(restored.messages[1].streaming, undefined);
  assert.equal(restored.messages[1].stopped, true);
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
