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
 * the next load. Mark it interrupted (NOT "stopped" — that label is reserved
 * for the Stop button) so the UI is honest about why it ends mid-sentence and
 * offers Continue/Retry.
 */
export function markInterruptedMessages(conversations = [], reason = 'The connection was interrupted.') {
  return (Array.isArray(conversations) ? conversations : []).map((conv) => ({
    ...(conv && typeof conv === 'object' ? conv : {}),
    messages: (Array.isArray(conv?.messages) ? conv.messages : []).map((msg) => {
      if (msg && msg.role === 'assistant' && msg.streaming) {
        const { streaming, ...rest } = msg;
        return { ...rest, interrupted: true, interruptReason: rest.interruptReason || reason };
      }
      return msg;
    })
  }));
}

/** Desktop Ctrl+B / button behavior: open <-> collapsed. */
export function nextDesktopSidebar(current) {
  return current === 'collapsed' ? 'open' : 'collapsed';
}

/* ------------------------------------------------------------------
   Import sanitising
   Imported JSON is untrusted. Keep only the shape the app understands,
   replace hostile/duplicate ids, and drop everything else before it ever
   reaches the DOM or localStorage.
   ------------------------------------------------------------------ */

export const MAX_IMPORT_CONVERSATIONS = 40;
const CONV_ID_RE = /^[a-z0-9_-]{1,40}$/i;
const MAX_TITLE = 200;
const MAX_IMPORT_MESSAGES = 500;
const MAX_MESSAGE_CHARS = 200000;
const MAX_IMAGES = 4;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function knownModeSet(modes) {
  if (modes instanceof Set) return new Set([...modes].filter((m) => typeof m === 'string'));
  if (Array.isArray(modes)) return new Set(modes.filter((m) => typeof m === 'string'));
  if (modes && typeof modes === 'object') return new Set(Object.keys(modes));
  return new Set();
}

function existingIdSet(existingIds) {
  const list = existingIds instanceof Set ? [...existingIds] : Array.isArray(existingIds) ? existingIds : [];
  return new Set(list.filter((id) => typeof id === 'string'));
}

function freshId(index, seen, reserved) {
  let n = index + 1;
  let candidate;
  do {
    candidate = `chat-${n}`;
    n++;
  } while (seen.has(candidate) || reserved.has(candidate));
  return candidate;
}

function finiteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function sanitizeNumberMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) continue;
    const n = finiteNonNegative(raw);
    if (n !== null) out[key] = n;
  }
  return out;
}

/** Accept data-URL strings (and legacy {mimeType,data} objects) as data URLs. */
const SAFE_IMAGE_MIME = /^image\/(?:png|jpe?g|gif|webp)$/i;
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

/** Accept raster image data URLs (and legacy {mimeType,data} objects) only. */
function imageDataUrl(value) {
  if (typeof value === 'string') return SAFE_IMAGE_DATA_URL.test(value.trim()) ? value.trim() : null;
  if (value && typeof value === 'object' && typeof value.mimeType === 'string' && typeof value.data === 'string') {
    if (!SAFE_IMAGE_MIME.test(value.mimeType) || !value.data) return null;
    return `data:${value.mimeType};base64,${value.data}`;
  }
  return null;
}

function sanitizeMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  const out = [];
  for (const raw of rawMessages.slice(0, MAX_IMPORT_MESSAGES)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    if (raw.role !== 'user' && raw.role !== 'assistant') continue;
    if (typeof raw.content !== 'string') continue;
    const images = Array.isArray(raw.images)
      ? raw.images.map(imageDataUrl).filter(Boolean).slice(0, MAX_IMAGES)
      : [];
    const ts = finiteNonNegative(raw.ts);
    out.push({
      role: raw.role,
      content: raw.content.slice(0, MAX_MESSAGE_CHARS),
      ts: ts === null ? 0 : ts,
      ...(images.length ? { images } : {})
    });
  }
  return out;
}

/**
 * Validate an imported ARIA export.
 * @returns {{ok:true, conversations:Array, stats:Object} | {ok:false, error:string}}
 */
export function sanitizeImport(data, existingIds = [], modes = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: 'Not an ARIA export file.' };
  }
  if (data.app !== 'aria' || !Array.isArray(data.conversations)) {
    return { ok: false, error: 'Not an ARIA export file.' };
  }

  const knownModes = knownModeSet(modes);
  const seen = existingIdSet(existingIds);
  const reserved = new Set(seen);
  for (const raw of data.conversations) {
    if (raw && typeof raw === 'object' && typeof raw.id === 'string' && CONV_ID_RE.test(raw.id)) {
      reserved.add(raw.id);
    }
  }

  const conversations = [];
  for (let i = 0; i < data.conversations.length && conversations.length < MAX_IMPORT_CONVERSATIONS; i++) {
    const raw = data.conversations[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;

    let id = typeof raw.id === 'string' && CONV_ID_RE.test(raw.id) ? raw.id : '';
    if (!id || seen.has(id)) id = freshId(i, seen, reserved);
    seen.add(id);
    reserved.add(id);

    const mode = typeof raw.mode === 'string' && knownModes.has(raw.mode) ? raw.mode : 'think';
    const createdAt = finiteNonNegative(raw.createdAt);
    const updatedAt = finiteNonNegative(raw.updatedAt);
    conversations.push({
      id,
      title: typeof raw.title === 'string' ? raw.title.slice(0, MAX_TITLE) : 'Untitled chat',
      mode,
      messages: sanitizeMessages(raw.messages),
      createdAt: createdAt === null ? 0 : createdAt,
      updatedAt: updatedAt === null ? 0 : updatedAt
    });
  }

  const stats = {};
  if (data.stats && typeof data.stats === 'object' && !Array.isArray(data.stats)) {
    for (const key of ['totalMsgs', 'sessions', 'sumMs', 'msCount']) {
      const n = finiteNonNegative(data.stats[key]);
      if (n !== null) stats[key] = n;
    }
    if (data.stats.modeCount && typeof data.stats.modeCount === 'object') {
      stats.modeCount = sanitizeNumberMap(data.stats.modeCount);
    }
    if (data.stats.activity && typeof data.stats.activity === 'object') {
      stats.activity = sanitizeNumberMap(data.stats.activity);
    }
  }

  return { ok: true, conversations, stats };
}
