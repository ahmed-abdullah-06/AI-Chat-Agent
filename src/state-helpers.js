/* ============================================================
   ARIA — pure state helpers
   Side-effect-free functions shared by main.js and the unit
   tests. Keeping them here makes the tricky restore/scroll rules
   testable without a browser.
   ============================================================ */

/**
 * True when the viewport is close enough to the bottom that new streamed
 * tokens should keep following. 80px matches the ChatGPT/Claude feel: one
 * intentional wheel notch while reading disables auto-follow.
 */
export function isNearBottom({ scrollHeight = 0, scrollTop = 0, clientHeight = 0 } = {}, threshold = 80) {
  const distance = Number(scrollHeight) - Number(scrollTop) - Number(clientHeight);
  return distance < threshold;
}

/**
 * Pick which conversation to open on launch.
 *
 * Order matters:
 *   1. ?action=new always starts a fresh draft (but never erases the pointer).
 *   2. A valid active conversation wins.
 *   3. Otherwise the last *real* conversation the user was in.
 *   4. Otherwise the most recently updated conversation.
 *   5. No conversations at all -> welcome screen.
 */
export function pickRestoreConversation({
  conversations = [],
  activeId = null,
  lastConversationId = null,
  forceNew = false
} = {}) {
  if (forceNew) return null;
  const list = (Array.isArray(conversations) ? conversations : []).filter((c) => c && c.id);
  const has = (id) => Boolean(id) && list.some((c) => c.id === id);

  if (has(activeId)) return activeId;
  if (has(lastConversationId)) return lastConversationId;
  if (!list.length) return null;

  return list.reduce((best, c) => ((c.updatedAt || 0) > (best.updatedAt || 0) ? c : best), list[0]).id;
}

/**
 * A message persisted while its stream was still running can never finish on
 * the next load. Mark it as stopped so the UI is honest about why it ends
 * mid-sentence (and never shows a live cursor forever).
 */
export function markInterruptedMessages(conversations = []) {
  return (Array.isArray(conversations) ? conversations : []).map((conv) => ({
    ...(conv && typeof conv === 'object' ? conv : {}),
    messages: (Array.isArray(conv?.messages) ? conv.messages : []).map((msg) => {
      if (msg && msg.role === 'assistant' && msg.streaming) {
        const { streaming, ...rest } = msg;
        return { ...rest, stopped: true };
      }
      return msg;
    })
  }));
}

/** Desktop Ctrl+B / button behavior: open <-> collapsed. */
export function nextDesktopSidebar(current) {
  return current === 'collapsed' ? 'open' : 'collapsed';
}
