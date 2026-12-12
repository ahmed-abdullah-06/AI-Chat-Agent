  /* ============================================================
   ARIA — APPLICATION LOGIC
   Adaptive Real-life Intelligence Agent
   Streaming chat · conversations · analytics · PWA
   ============================================================ */

import { renderMarkdown, escapeHtml as escHtml, getCodeBlock } from './markdown.js';
import {
  isNearBottom,
  pickRestoreConversation,
  markInterruptedMessages,
  nextDesktopSidebar,
  sanitizeImport
} from './state-helpers.js';

/* ------------------------------------------------------------------
   1. STATE
------------------------------------------------------------------ */

const STORAGE_KEY = 'aria_state_v2';
const LEGACY_KEY = 'aria_app_state';
const MAX_CONVERSATIONS = 40;
const MAX_MESSAGES_PER_CONV = 80;
const MAX_INPUT_CHARS = 8000;

const appState = {
  currentMode: 'think',
  currentView: 'chat',
  conversations: [],        // [{id, title, mode, messages[], createdAt, updatedAt}]
  activeId: null,
  isTyping: false,
  editingMessageIndex: null,
  editingConversationId: null,
  abortController: null,
  modeCount: { think: 0, research: 0, create: 0, execute: 0 },
  totalMsgs: 0,
  sessions: 1,
  sumMs: 0,
  msCount: 0,
  activity: {},             // {'YYYY-MM-DD': messageCount}
  newsItems: [],
  newsFilter: 'all',
  historyQuery: '',
  recognition: null,
  isRecording: false,
  // Desktop sidebar intent. Drawer visibility is tracked separately so a
  // breakpoint change can never leave a stale class behind.
  sidebar: 'open',              // 'open' | 'collapsed'
  drawerOpen: false,            // mobile-only, transient
  lastConversationId: null,     // restore pointer that survives "New chat"
  stickToBottom: true,          // streaming auto-follow opt-in
  pendingImages: [],
  settings: {
    enterToSend: true,
    soundEnabled: false,
    autoScroll: true,
    showTimestamp: true,
    theme: 'dark',
    fontSize: 14,
    defaultMode: 'think',
    sidebar: 'open',
    userName: 'User',
    userTitle: '',
    streaming: true,
    temperature: 0.7,
    maxTokens: 2048,
    customInstructions: ''
  }
};

/* ------------------------------------------------------------------
   2. API CONFIG + PROVIDER CATALOG
------------------------------------------------------------------ */

const apiConfig = {
  provider: localStorage.getItem('aria_api_provider') || 'openrouter',
  keys: {
    gemini: localStorage.getItem('aria_api_key_gemini') || '',
    openai: localStorage.getItem('aria_api_key_openai') || '',
    anthropic: localStorage.getItem('aria_api_key_anthropic') || '',
    openrouter: localStorage.getItem('aria_api_key_openrouter') || '',
    local: localStorage.getItem('aria_api_key_local') || '' // optional (vLLM/LM Studio)
  },
  models: {
    gemini: localStorage.getItem('aria_api_model_gemini') || 'gemini-3.6-flash',
    openai: localStorage.getItem('aria_api_model_openai') || 'gpt-6-luna',
    anthropic: localStorage.getItem('aria_api_model_anthropic') || 'claude-sonnet-5-5',
    openrouter: localStorage.getItem('aria_api_model_openrouter') || 'nvidia/nemotron-3-ultra-550b-a55b:free',
    local: localStorage.getItem('aria_api_model_local') || 'llama3.2'
  }
};

/**
 * Providers retire model ids; a value saved months ago can 404 forever.
 * Rewrite any known-retired id to its current replacement and persist it, so a
 * stale localStorage entry can never silently break a working API key.
 */
function migrateRetiredModels() {
  let changed = false;
  for (const [provider, model] of Object.entries(apiConfig.models)) {
    const replacement = RETIRED_MODELS[model];
    if (replacement) {
      apiConfig.models[provider] = replacement;
      localStorage.setItem(`aria_api_model_${provider}`, replacement);
      changed = true;
      console.info(`[ARIA] Model "${model}" is retired — switched to "${replacement}".`);
    }
  }
  return changed;
}

// Offline fallback (the server's /api/models is the source of truth when reachable)
// Keep these in sync with server/providers.js — they are used when the API is down.
const providerModels = {
  gemini: [
    { value: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
    { value: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
    { value: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
    { value: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' }
  ],
  openai: [
    { value: 'gpt-6-luna', label: 'GPT-6 Luna' },
    { value: 'gpt-6-sol', label: 'GPT-6 Sol' },
    { value: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
    { value: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
    { value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' }
  ],
  anthropic: [
    { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { value: 'claude-opus-4-6', label: 'Claude Opus 4.6' }
  ],
  openrouter: [
    { value: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'Nemotron 3 Ultra 550b A55b (Free)' },
    { value: 'nvidia/nemotron-3.5-super-vl:free', label: 'Nemotron 3.5 Super Vl (Free)' },
    { value: 'openrouter/free', label: 'Free Models Router (Free)' },
    { value: 'google/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (OpenRouter)' },
    { value: 'openai/gpt-6-luna', label: 'GPT-6 Luna (OpenRouter)' },
    { value: 'openai/gpt-5.6-terra', label: 'GPT-5.6 Terra (OpenRouter)' },
    { value: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5 (OpenRouter)' },
    { value: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash (OpenRouter)' },
    { value: 'meta-llama/llama-3.3-70b-instruct', label: 'Llama 3.3 70B (OpenRouter)' }
  ],
  // Placeholder until /api/models/live returns what's actually pulled locally.
  local: [
    { value: 'llama3.2', label: 'Llama 3.2' },
    { value: 'qwen2.5:7b', label: 'Qwen 2.5 7B' },
    { value: 'gemma2:9b', label: 'Gemma 2 9B' },
    { value: 'phi4', label: 'Phi-4' },
    { value: 'mistral:7b', label: 'Mistral 7B' },
    { value: 'deepseek-r1:8b', label: 'DeepSeek R1 8B' }
  ]
};

/** Providers that run on the user's own machine and need no API key. */
const KEYLESS_PROVIDERS = new Set(['local']);

/**
 * Model ids that a provider has retired since this build shipped. A stale value
 * persisted in localStorage would otherwise 404 forever — swap it for a current
 * replacement instead of asking the user to guess.
 */
const RETIRED_MODELS = {
  'gemini-2.5-flash': 'gemini-3.6-flash',
  'gemini-2.5-pro': 'gemini-3.6-flash',
  'gemini-2.0-flash': 'gemini-3.5-flash',
  'gpt-4o-mini': 'gpt-6-luna',
  'gpt-4o': 'gpt-6-sol',
  'gpt-4.1-mini': 'gpt-5.6-terra',
  'gpt-4.1': 'gpt-5.6-sol',
  'o4-mini': 'gpt-5.6-luna',
  'claude-sonnet-4-20250514': 'claude-sonnet-5-5',
  'claude-3-7-sonnet-latest': 'claude-sonnet-4-6',
  'claude-3-5-haiku-latest': 'claude-haiku-5-5',
  'claude-3-5-sonnet-latest': 'claude-sonnet-5-5',
  'openai/gpt-4o-mini': 'openai/gpt-6-luna',
  'anthropic/claude-3.5-sonnet': 'anthropic/claude-sonnet-5.5',
  'google/gemini-2.5-flash': 'google/gemini-3.6-flash'
};
let remoteModels = null; // populated from /api/models

/* ------------------------------------------------------------------
   3. MODES
------------------------------------------------------------------ */

const modes = {
  think: {
    label: 'Think', color: 'var(--think)', icon: 'ti-bulb',
    system: `You are ARIA in THINK mode — a world-class strategic thinker and decision coach. Break down the user's problem using first principles, mental models, frameworks (SWOT, 80/20, inversion, etc.), clear pros/cons, and decisive recommendations. Be sharp, structured, practical, and confident. Aim for 150-200 words unless depth is required.`,
    chips: ['Help me decide: quit my job or stay?', 'Break down my biggest goal', 'What mental model fits my problem?', 'How do I build a daily discipline?', 'Analyse my decision from all angles']
  },
  research: {
    label: 'Research', color: 'var(--research)', icon: 'ti-search',
    system: `You are ARIA in RESEARCH mode — a world-class analyst and knowledge expert. Give structured, accurate, insightful answers with key facts, historical context, nuance, and clear takeaways. Use headers or bullet points when helpful. Cite what you know. Be comprehensive yet concise — 200-250 words unless the topic needs more depth.`,
    chips: ['Explain quantum computing simply', 'What is happening in AI right now?', 'How does the global economy actually work?', 'Explain CRISPR and gene editing', 'What caused the 2008 financial crisis?']
  },
  create: {
    label: 'Create', color: 'var(--create)', icon: 'ti-pencil',
    system: `You are ARIA in CREATE mode — a brilliant creative director, copywriter, and storyteller. Help the user create compelling, original, memorable content. Whether writing, brainstorming, crafting pitches, or generating ideas — be vivid, punchy, and surprising. Quality over quantity. 150-220 words unless a full draft is needed.`,
    chips: ['Write a powerful personal bio', '5 unique startup ideas for 2026', 'Cold email template that gets replies', 'Write an opening paragraph for my essay', 'Give my brand a killer tagline']
  },
  execute: {
    label: 'Execute', color: 'var(--execute)', icon: 'ti-rocket',
    system: `You are ARIA in EXECUTE mode — a master of planning, systems, and execution. Turn the user's goals into clear, prioritised, actionable step-by-step plans with timelines and milestones. No fluff — every line is an action the user can take. Use numbered lists or structured plans. 200-250 words.`,
    chips: ['Plan my week for maximum output', 'How do I launch a side project in 30 days?', 'Build a 90-day fitness plan', "What's the fastest way to learn a skill?", 'Create a morning routine that actually works']
  }
};

/* ------------------------------------------------------------------
   4. HELPERS
------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const timeLabel = (ts) =>
  new Date(ts || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function toast(msg, type = '') {
  const c = $('toastContainer');
  if (!c) return;
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const icon = type === 'success' ? 'ti-check' : type === 'error' ? 'ti-x' : 'ti-info-circle';
  const color = type === 'success' ? 'research' : type === 'error' ? 'create' : 'accent2';
  t.innerHTML = `<i class="ti ${icon}" style="font-size:15px;color:var(--${color})"></i><span>${escHtml(msg)}</span>`;
  c.appendChild(t);
  setTimeout(() => {
    t.style.animation = 'slideOut 0.25s ease forwards';
    setTimeout(() => t.remove(), 250);
  }, 3200);
}

function playSound(kind = 'send') {
  if (!appState.settings.soundEnabled) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.connect(g);
    g.connect(ctx.destination);
    o.type = 'sine';
    o.frequency.value = kind === 'recv' ? 660 : 880;
    g.gain.setValueAtTime(0.07, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    o.start();
    o.stop(ctx.currentTime + 0.18);
    o.onended = () => ctx.close();
  } catch (e) {
    /* audio unavailable */
  }
}

/* ------------------------------------------------------------------
   5. PERSISTENCE (with legacy migration + quota guard)
------------------------------------------------------------------ */

function serializeConversations(stripImages = false) {
  return appState.conversations.slice(0, MAX_CONVERSATIONS).map((c) => ({
    id: c.id,
    title: c.title,
    mode: c.mode,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    messages: c.messages.slice(-MAX_MESSAGES_PER_CONV).map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.images && !stripImages ? { images: m.images } : {}),
      ...(m.ms ? { ms: m.ms } : {}),
      ...(m.ts ? { ts: m.ts } : {}),
      ...(m.mode ? { mode: m.mode } : {}),
      ...(m.stopped ? { stopped: true } : {}),
      ...(m.interrupted ? { interrupted: true } : {}),
      ...(m.interrupted && m.interruptReason ? { interruptReason: m.interruptReason } : {}),
      ...(m.truncated ? { truncated: true } : {}),
      ...(m.truncated && m.truncatedMaxTokens ? { truncatedMaxTokens: m.truncatedMaxTokens } : {}),
      // Persisted mid-stream messages are marked interrupted when restored.
      ...(m.streaming ? { streaming: true } : {})
    }))
  }));
}

function persist() {
  const payload = () => ({
    v: 2,
    conversations: serializeConversations(false),
    activeId: appState.activeId,
    lastConversationId: appState.lastConversationId,
    modeCount: appState.modeCount,
    totalMsgs: appState.totalMsgs,
    sessions: appState.sessions,
    sumMs: appState.sumMs,
    msCount: appState.msCount,
    activity: appState.activity,
    settings: appState.settings
  });

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload()));
  } catch (e) {
    // Quota exceeded → shed image payloads first, then old conversations.
    try {
      const lean = payload();
      lean.conversations = serializeConversations(true);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(lean));
    } catch (e2) {
      try {
        const lean = payload();
        lean.conversations = serializeConversations(true).slice(0, 10);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(lean));
      } catch (e3) {
        console.warn('Persist failed:', e3);
      }
    }
  }
}
const persistDebounced = (() => {
  let t = null;
  return () => {
    clearTimeout(t);
    t = setTimeout(persist, 400);
  };
})();

// Streaming can run for minutes; persisting every token would jank the UI and
// hammer localStorage. Once a second is enough to survive a swipe-away.
let lastStreamPersist = 0;
function persistStreaming() {
  const now = Date.now();
  if (now - lastStreamPersist < 1000) return;
  lastStreamPersist = now;
  persist();
}

function migrateLegacy() {
  // v1 shape: {allHistory:[{id,mode,label,msgs,time}], modeCount, totalMsgs, sessions, settings}
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const old = JSON.parse(raw);
    const conversations = (old.allHistory || [])
      .filter((h) => Array.isArray(h.msgs) && h.msgs.length)
      .map((h, i) => ({
        id: h.id || uid(),
        title: h.label || 'Conversation',
        mode: h.mode in modes ? h.mode : 'think',
        createdAt: Date.now() - (i + 1) * 60000,
        updatedAt: Date.now() - i * 60000,
        messages: h.msgs.map((m) => ({ role: m.role, content: m.content, ts: Date.now() }))
      }));

    return {
      v: 2,
      conversations,
      activeId: null,
      modeCount: old.modeCount || { think: 0, research: 0, create: 0, execute: 0 },
      totalMsgs: old.totalMsgs || 0,
      sessions: old.sessions || 1,
      sumMs: 0,
      msCount: 0,
      activity: {},
      settings: { ...appState.settings, ...(old.settings || {}) }
    };
  } catch (e) {
    console.warn('Legacy migration failed:', e);
    return null;
  }
}

function loadState() {
  let parsed = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch (e) {
    console.warn('Failed to read state:', e);
  }
  if (!parsed) parsed = migrateLegacy();

  if (parsed && typeof parsed === 'object') {
    appState.conversations = markInterruptedMessages(
      Array.isArray(parsed.conversations) ? parsed.conversations : []
    );
    appState.activeId = parsed.activeId || null;
    appState.lastConversationId = parsed.lastConversationId || null;
    appState.modeCount = { ...appState.modeCount, ...(parsed.modeCount || {}) };
    appState.totalMsgs = parsed.totalMsgs || 0;
    appState.sessions = parsed.sessions || 1;
    appState.sumMs = parsed.sumMs || 0;
    appState.msCount = parsed.msCount || 0;
    appState.activity = parsed.activity || {};
    appState.settings = { ...appState.settings, ...(parsed.settings || {}) };
    if (parsed.v !== 2) persist();
  }

  // Drop conversations whose active id no longer exists.
  if (appState.activeId && !appState.conversations.some((c) => c.id === appState.activeId)) {
    appState.activeId = null;
  }
}

/* ------------------------------------------------------------------
   6. CONVERSATIONS
------------------------------------------------------------------ */

function activeConv() {
  return appState.conversations.find((c) => c.id === appState.activeId) || null;
}

function ensureConversation() {
  let conv = activeConv();
  if (!conv) {
    conv = {
      id: uid(),
      title: '',
      mode: appState.currentMode,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    appState.conversations.unshift(conv);
    appState.activeId = conv.id;
    appState.sessions++;
  }
  return conv;
}

function conversationTitle(text) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > 52 ? clean.slice(0, 52) + '…' : clean;
}

function clearMessageEdit({ clearInput = false } = {}) {
  appState.editingMessageIndex = null;
  appState.editingConversationId = null;
  $('editNotice')?.classList.add('hidden');
  if (clearInput) {
    const input = $('chatInput');
    input.value = '';
    input.style.height = 'auto';
    $('charCount').textContent = '';
  }
}

function editMessage(idx) {
  const conv = activeConv();
  const msg = conv?.messages[idx];
  if (!conv || !msg || msg.role !== 'user' || appState.isTyping) return;
  appState.editingMessageIndex = idx;
  appState.editingConversationId = conv.id;
  $('chatInput').value = msg.content;
  onInputChange($('chatInput'));
  $('editNotice')?.classList.remove('hidden');
  $('chatInput').focus();
}

function cancelMessageEdit() {
  clearMessageEdit({ clearInput: true });
  $('chatInput').focus();
}

function renderConversationList() {
  const el = $('historyList');
  if (!el) return;
  const q = appState.historyQuery.trim().toLowerCase();
  const list = appState.conversations.filter(
    (c) => !q || (c.title || '').toLowerCase().includes(q) || c.messages.some((m) => (m.content || '').toLowerCase().includes(q))
  );

  if (!list.length) {
    el.innerHTML = `<div class="hist-empty">${q ? 'No chats match your search.' : 'No chats yet — start one with the button above.'}</div>`;
    return;
  }

  const now = Date.now();
  const buckets = { Today: [], Yesterday: [], 'Previous 7 days': [], Older: [] };
  for (const c of list) {
    const age = now - c.updatedAt;
    if (age < 864e5 && new Date(c.updatedAt).getDate() === new Date().getDate()) buckets.Today.push(c);
    else if (age < 1728e5) buckets.Yesterday.push(c);
    else if (age < 7 * 864e5) buckets['Previous 7 days'].push(c);
    else buckets.Older.push(c);
  }

  const html = Object.entries(buckets)
    .filter(([, items]) => items.length)
    .map(([label, items]) => {
      const rows = items
        .map((c) => {
          const icon = modes[c.mode]?.icon || 'ti-message';
          const color = modes[c.mode]?.color || 'var(--text3)';
          const active = c.id === appState.activeId ? ' active' : '';
          return `<div class="hist-item${active}" data-conv="${escHtml(c.id)}" role="listitem" title="${escHtml(c.title || 'Untitled chat')}">
            <i class="ti ${icon}" style="color:${color}"></i>
            <span class="hist-item-label">${escHtml(c.title || 'Untitled chat')}</span>
            <button class="hist-del" data-del="${escHtml(c.id)}" title="Delete chat" aria-label="Delete chat"><i class="ti ti-x"></i></button>
          </div>`;
        })
        .join('');
      return `<div class="hist-group-label">${label}</div>${rows}`;
    })
    .join('');

  el.innerHTML = html;
}

function openConversation(id) {
  const conv = appState.conversations.find((c) => c.id === id);
  if (!conv) return;
  if (appState.isTyping) stopGeneration();
  clearMessageEdit({ clearInput: true });
  appState.activeId = id;
  appState.lastConversationId = id;
  if (conv.mode && modes[conv.mode]) switchMode(conv.mode, { keepView: true });
  renderConversation();
  renderConversationList();
  showView('chat');
  closeMobileSidebar();
  persistDebounced();
}

function renameConversation(id) {
  const conv = appState.conversations.find((c) => c.id === id);
  const row = document.querySelector(`.hist-item[data-conv="${id}"] .hist-item-label`);
  if (!conv || !row) return;
  const input = document.createElement('input');
  input.className = 'hist-rename';
  input.value = conv.title || '';
  input.setAttribute('aria-label', 'Rename chat');
  row.replaceWith(input);
  input.focus();
  input.select();
  const commit = () => {
    conv.title = input.value.trim() || conv.title || 'Untitled chat';
    conv.updatedAt = Date.now();
    renderConversationList();
    persistDebounced();
  };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') { input.value = conv.title || ''; input.blur(); }
    e.stopPropagation();
  });
}

function deleteConversation(id) {
  const conv = appState.conversations.find((c) => c.id === id);
  if (!conv) return;
  if (!confirm(`Delete "${conv.title || 'this chat'}"? This cannot be undone.`)) return;
  appState.conversations = appState.conversations.filter((c) => c.id !== id);
  if (appState.activeId === id) {
    appState.activeId = null;
    renderConversation();
  }
  if (appState.lastConversationId === id) {
    const newest = appState.conversations.reduce(
      (best, c) => (!best || (c.updatedAt || 0) > (best.updatedAt || 0) ? c : best),
      null
    );
    appState.lastConversationId = newest ? newest.id : null;
  }
  renderConversationList();
  persist();
  toast('Chat deleted');
}

function filterHistory(value) {
  appState.historyQuery = value || '';
  renderConversationList();
}

function clearAllHistory() {
  if (!appState.conversations.length) {
    toast('No history to clear');
    return;
  }
  if (!confirm('Clear ALL conversations? This cannot be undone.')) return;
  if (appState.isTyping) stopGeneration();
  appState.conversations = [];
  appState.activeId = null;
  appState.lastConversationId = null;
  renderConversation();
  renderConversationList();
  persist();
  toast('History cleared', 'success');
}

/* ------------------------------------------------------------------
   7. SIDEBAR / VIEW SWITCHING
------------------------------------------------------------------ */

const MOBILE_MEDIA = '(max-width: 700px)';
const mobileQuery = window.matchMedia(MOBILE_MEDIA);
const isMobileViewport = () => mobileQuery.matches;

function syncVisualViewportLayout() {
  const app = $('app');
  const viewport = window.visualViewport;
  if (!app) return;
  if (!viewport || !isMobileViewport()) {
    app.style.removeProperty('--visual-viewport-height');
    app.style.removeProperty('--visual-viewport-top');
    return;
  }
  app.style.setProperty('--visual-viewport-height', `${viewport.height}px`);
  app.style.setProperty('--visual-viewport-top', `${viewport.offsetTop}px`);
}

/**
 * The one owner of every sidebar/drawer class, ARIA state and body lock.
 * Desktop: state is 'open' | 'collapsed'. Mobile: 'open' means the transient
 * drawer is open, 'collapsed' means closed. The persisted desktop choice is
 * never touched while the mobile drawer is being opened/closed.
 */
function setSidebar(state) {
  const mobile = isMobileViewport();
  if (mobile) {
    appState.drawerOpen = state === 'open';
  } else {
    appState.drawerOpen = false;
    appState.sidebar = state === 'collapsed' ? 'collapsed' : 'open';
  }

  const sidebar = $('sidebar');
  const overlay = $('sidebarOverlay');
  const btn = $('drawerToggle');
  if (!sidebar) return;

  const collapsed = !mobile && appState.sidebar === 'collapsed';
  const drawer = mobile && appState.drawerOpen;

  sidebar.classList.toggle('collapsed', collapsed);
  sidebar.classList.toggle('mobile-open', drawer);
  overlay?.classList.toggle('hidden', !drawer);
  document.body.classList.toggle('drawer-open', drawer);
  sidebar.setAttribute('aria-hidden', mobile && !drawer ? 'true' : 'false');

  if (btn) {
    const icon = btn.querySelector('i');
    if (mobile) {
      if (icon) icon.className = drawer ? 'ti ti-x' : 'ti ti-menu-2';
      btn.title = drawer ? 'Close menu' : 'Open menu';
      btn.setAttribute('aria-expanded', String(drawer));
    } else {
      if (icon) {
        icon.className = collapsed ? 'ti ti-layout-sidebar-left-expand' : 'ti ti-menu-2';
      }
      btn.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
      btn.setAttribute('aria-expanded', String(!collapsed));
    }
    btn.setAttribute('aria-label', btn.title);
  }

  // The rail hides the labels — expose them as native tooltips instead.
  document.querySelectorAll('#sidebar .nav-item').forEach((item) => {
    const label = item.querySelector('.ni-label')?.textContent.trim();
    if (!label) return;
    if (collapsed) item.title = label;
    else item.removeAttribute('title');
  });
}

/** Ctrl+B and every sidebar button route through this single toggle. */
function toggleSidebar() {
  if (isMobileViewport()) {
    setSidebar(appState.drawerOpen ? 'collapsed' : 'open');
    return;
  }
  const next = nextDesktopSidebar(appState.sidebar);
  setSidebar(next);
  appState.settings.sidebar = next;
  persistDebounced();
}

/** Backwards-compatible alias: the topbar hamburger uses the same toggle. */
function toggleDrawer() {
  toggleSidebar();
}

/** Crossing the breakpoint must never carry a stale class across. */
function normalizeSidebarForViewport() {
  if (isMobileViewport()) {
    // Drawer closed, no desktop rail. Persisted desktop state is untouched.
    setSidebar('collapsed');
  } else {
    setSidebar(appState.settings.sidebar === 'collapsed' ? 'collapsed' : 'open');
  }
  closeOverflowMenu();
  renderChips();
}

function openMobileSidebar() {
  if (isMobileViewport()) setSidebar('open');
}
function closeMobileSidebar() {
  if (isMobileViewport() && appState.drawerOpen) setSidebar('collapsed');
}

function switchMode(mode, opts = {}) {
  if (!modes[mode]) return;
  appState.currentMode = mode;
  ['think', 'research', 'create', 'execute'].forEach((m) => $('nav-' + m)?.classList.remove('active'));
  $('nav-' + mode)?.classList.add('active');

  // The welcome pills and the composer picker mirror the active mode.
  document.querySelectorAll('[data-mode]').forEach((el) => {
    const on = el.dataset.mode === mode;
    el.classList.toggle('selected', on);
    el.setAttribute('aria-pressed', String(on));
  });
  const composerMode = $('composerMode');
  if (composerMode) composerMode.value = mode;

  $('topDot').setAttribute('style', `background:${modes[mode].color}`);
  $('topModeLabel').textContent = modes[mode].label;

  const conv = activeConv();
  if (conv && conv.messages.length) conv.mode = mode;

  if (!opts.keepView) showView('chat');
  renderChips();
  closeMobileSidebar();
}

function showView(view) {
  appState.currentView = view;
  ['chatView', 'dashView', 'newsView', 'settingsView'].forEach((v) => $(v)?.classList.add('hidden'));
  $(view + 'View')?.classList.remove('hidden');

  const labels = { chat: 'Chat', news: 'World Feed', dash: 'Dashboard', settings: 'Settings' };
  const colors = {
    chat: modes[appState.currentMode].color,
    news: 'var(--news)',
    dash: 'var(--accent2)',
    settings: 'var(--accent)'
  };
  ['think', 'research', 'create', 'execute', 'chat', 'news', 'dash', 'settings'].forEach((n) =>
    $('nav-' + n)?.classList.remove('active')
  );

  const viewLabel = $('topViewLabel');
  if (viewLabel) viewLabel.textContent = labels[view] || 'ARIA';

  if (view === 'chat') {
    $('nav-chat')?.classList.add('active');
    $('topDot').setAttribute('style', `background:${modes[appState.currentMode].color}`);
    $('topModeLabel').textContent = modes[appState.currentMode].label;
  } else {
    $('nav-' + view)?.classList.add('active');
    $('topDot').setAttribute('style', `background:${colors[view] || 'var(--accent)'}`);
    $('topModeLabel').textContent = labels[view] || 'ARIA';
  }

  if (view === 'dash') renderDashboard();
  if (view === 'news' && !appState.newsItems.length) loadNews();
  if (view === 'settings') syncSettingsUI();
  closeMobileSidebar();
}

/* ------------------------------------------------------------------
   8. CHIPS
------------------------------------------------------------------ */

function renderChips() {
  const all = modes[appState.currentMode]?.chips || [];
  // Mobile: at most two chips, in a horizontally scrollable row, so the
  // welcome screen never pushes the input below the fold.
  const chips = isMobileViewport() ? all.slice(0, 2) : all;
  const row = $('chipsRow');
  if (row) {
    row.innerHTML = chips
      .map((c) => `<button class="chip" onclick="fillChip(this.textContent)">${escHtml(c)}</button>`)
      .join('');
  }
}
function fillChip(text) {
  $('chatInput').value = text;
  onInputChange($('chatInput'));
  sendMessage();
}

/** Idea cards on the welcome screen: pick a mode and seed the draft only. */
function setDraft(text, mode) {
  if (mode && modes[mode]) switchMode(mode);
  const input = $('chatInput');
  if (!input) return;
  input.value = text || '';
  onInputChange(input);
  input.focus();
}

/** Response presets write the same temperature the Settings slider uses. */
function onComposerPreset(value) {
  const presets = { fast: 0.3, balanced: 0.7, advanced: 1.0 };
  const temperature = presets[value] ?? 0.7;
  appState.settings.temperature = temperature;
  const range = $('tempRange');
  if (range) range.value = String(temperature);
  const label = $('tempVal');
  if (label) label.textContent = temperature.toFixed(1);
  persistDebounced();
}

/** Keep the composer model picker honest and in sync with Settings. */
function syncComposerModel() {
  const select = $('composerModel');
  if (!select) return;
  const provider = apiConfig.provider;
  const remote = remoteModels?.find((p) => p.id === provider);
  const list = remote?.models?.length ? remote.models : providerModels[provider] || [];
  select.innerHTML = list.length
    ? list.map((m) => `<option value="${escHtml(m.value)}">${escHtml(m.label)}</option>`).join('')
    : '<option value="">Select model</option>';
  const desired = apiConfig.models[provider];
  const chosen = list.some((m) => m.value === desired) ? desired : list[0]?.value || '';
  select.value = chosen;
}

function onComposerModel(value) {
  if (!value) return;
  apiConfig.models[apiConfig.provider] = value;
  localStorage.setItem(`aria_api_model_${apiConfig.provider}`, value);
  const settingModel = $('settingModel');
  if (settingModel && [...settingModel.options].some((o) => o.value === value)) {
    settingModel.value = value;
  }
}

function syncComposerPreset() {
  const select = $('composerPreset');
  if (!select) return;
  const temperature = Number(appState.settings.temperature ?? 0.7);
  select.value = temperature <= 0.45 ? 'fast' : temperature >= 0.95 ? 'advanced' : 'balanced';
}

/* ------------------------------------------------------------------
   9. INPUT + IMAGE ATTACHMENTS
------------------------------------------------------------------ */

function onInputChange(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 160) + 'px';
  const len = el.value.length;
  $('charCount').textContent = len > MAX_INPUT_CHARS - 1000 ? `${len}/${MAX_INPUT_CHARS}` : '';
  if (len > MAX_INPUT_CHARS) {
    el.value = el.value.slice(0, MAX_INPUT_CHARS);
    toast('Message length limit reached', 'error');
  }
}

function handleInputKey(e) {
  if (appState.settings.enterToSend && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    onSendClick();
  }
}

function pickImage() {
  if (appState.pendingImages.length >= 4) {
    toast('Maximum 4 images per message', 'error');
    return;
  }
  $('imageInput').click();
}

async function handleFiles(files) {
  const list = Array.from(files || []).slice(0, 4 - appState.pendingImages.length);
  for (const file of list) {
    if (!file.type.startsWith('image/')) continue;
    if (file.size > 12 * 1024 * 1024) {
      toast(`${file.name} is too large (max 12MB)`, 'error');
      continue;
    }
    try {
      const img = await downscaleImage(file);
      appState.pendingImages.push(img);
    } catch (e) {
      toast('Could not read that image', 'error');
    }
  }
  $('imageInput').value = '';
  renderAttachTray();
}

/** Compress before upload: keeps payloads small and payloads fast. */
function downscaleImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const image = new Image();
      image.onerror = reject;
      image.onload = () => {
        const max = 1280;
        let { width, height } = image;
        if (width > max || height > max) {
          const ratio = Math.min(max / width, max / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(image, 0, 0, width, height);
        const mimeType = file.type === 'image/png' && file.size < 400000 ? 'image/png' : 'image/jpeg';
        const dataUrl = canvas.toDataURL(mimeType, 0.85);
        resolve({
          mimeType,
          data: dataUrl.split(',')[1],
          preview: dataUrl,
          name: file.name || 'image'
        });
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function renderAttachTray() {
  const tray = $('attachTray');
  if (!appState.pendingImages.length) {
    tray.classList.add('hidden');
    tray.innerHTML = '';
    return;
  }
  tray.classList.remove('hidden');
  tray.innerHTML = appState.pendingImages
    .map(
      (img, i) => `<div class="attach-chip"><img src="${img.preview}" alt="${escHtml(img.name)}">
        <button onclick="removeImage(${i})" title="Remove" aria-label="Remove image"><i class="ti ti-x"></i></button></div>`
    )
    .join('');
}
function removeImage(i) {
  appState.pendingImages.splice(i, 1);
  renderAttachTray();
}
/* ------------------------------------------------------------------
   11. MESSAGE RENDERING
------------------------------------------------------------------ */

function showChatMessages() {
  $('welcomeScreen').classList.add('hidden');
  $('chatMessages').classList.remove('hidden');
  $('chipsArea')?.classList.add('hidden');
}
function hideChatMessages() {
  $('welcomeScreen').classList.remove('hidden');
  $('chatMessages').classList.add('hidden');
  $('chipsArea')?.classList.remove('hidden');
}

function buildUserEl(msg, idx) {
  const div = document.createElement('div');
  div.className = 'msg-group fade-up';
  div.dataset.idx = idx;
  const images =
    msg.images && msg.images.length
      ? `<div class="msg-images">${msg.images
          .map((im) => {
            const src = typeof im === 'string' ? im : `data:${im.mimeType};base64,${im.data}`;
            return `<img src="${escHtml(src)}" alt="Attachment">`;
          })
          .join('')}</div>`
      : '';
  const ts = appState.settings.showTimestamp ? `<span class="meta-time"> · ${timeLabel(msg.ts)}</span>` : '';
  div.innerHTML = `<div class="msg-row user-row">
      <div class="msg-av user"><i class="ti ti-user" style="font-size:13px"></i></div>
      <div class="msg-content">
        <div class="msg-meta" style="justify-content:flex-end">You${ts}</div>
        <div class="msg-bubble user-b">${images}${escHtml(msg.content)}</div>
        <div class="msg-actions user-actions">
          <button class="msg-act-btn" data-act="edit" data-idx="${idx}" title="Edit message"><i class="ti ti-pencil"></i> Edit</button>
        </div>
      </div>
    </div>`;
  return div;
}

function buildAssistantEl(msg, idx, conv) {
  const div = document.createElement('div');
  div.className = 'msg-group fade-up';
  div.dataset.idx = idx;
  const mode = modes[msg.mode] || modes[conv?.mode] || modes.think;
  const streaming = Boolean(msg.streaming);
  const timeBits = [];
  if (appState.settings.showTimestamp) timeBits.push(timeLabel(msg.ts));
  if (msg.ms) timeBits.push(`${(msg.ms / 1000).toFixed(1)}s`);
  const meta = timeBits.length ? `<span class="meta-time"> · ${timeBits.join(' · ')}</span>` : '';

  const isLast = idx === (conv?.messages.length || 0) - 1;
  const actions = streaming
    ? ''
    : `<div class="msg-actions">
        <button class="msg-act-btn" data-act="copy" data-idx="${idx}" title="Copy"><i class="ti ti-copy"></i> Copy</button>
        ${
          isLast
            ? `<button class="msg-act-btn" data-act="speak" data-idx="${idx}" title="Read aloud"><i class="ti ti-volume"></i> Speak</button>
        <button class="msg-act-btn regenerate" data-act="regen" data-idx="${idx}" title="Regenerate"><i class="ti ti-refresh"></i> Regenerate</button>`
            : ''
        }
      </div>`;

  div.innerHTML = `<div class="msg-row">
      <div class="msg-av aria"><img class="brand-logo" src="/aria-favicon-64.png" alt=""></div>
      <div class="msg-content">
        <div class="msg-meta"><strong>ARIA</strong> <span class="msg-badge">${mode.label}</span>${meta}</div>
        <div class="msg-bubble aria-b" data-md="${idx}">${renderMarkdown(msg.content)}${
          streaming ? '<span class="cursor-blink"></span>' : ''
        }</div>
        ${
          msg.stopped
            ? '<div class="stop-note"><i class="ti ti-player-stop"></i> Stopped by you</div>'
            : ''
        }
        ${
          msg.interrupted && !streaming
            ? `<div class="interrupt-note"><div><i class="ti ti-alert-triangle"></i> Response interrupted: ${escHtml(
                msg.interruptReason || 'The connection was interrupted.'
              )}</div><div class="interrupt-actions">
                <button class="msg-act-btn" data-act="continue" data-idx="${idx}">Continue</button>
                <button class="msg-act-btn" data-act="retry" data-idx="${idx}">Retry</button>
              </div></div>`
            : ''
        }
        ${
          msg.truncated && !msg.interrupted && !streaming
            ? `<div class="interrupt-note truncate-note"><div><i class="ti ti-alert-triangle"></i> Reached the max length (${Number(
                msg.truncatedMaxTokens || appState.settings.maxTokens || 0
              )} tokens)</div><div class="interrupt-actions">
                <button class="msg-act-btn" data-act="continue" data-idx="${idx}">Continue</button>
                <button class="msg-act-btn" data-act="settings" data-idx="${idx}">Settings</button>
              </div></div>`
            : ''
        }
        ${actions}
      </div>
    </div>`;
  return div;
}

function buildMessageEl(msg, idx) {
  const conv = activeConv();
  return msg.role === 'user' ? buildUserEl(msg, idx) : buildAssistantEl(msg, idx, conv);
}

function renderConversation() {
  const cm = $('chatMessages');
  const conv = activeConv();
  cm.innerHTML = '';
  if (!conv || !conv.messages.length) {
    hideChatMessages();
    return;
  }
  showChatMessages();
  const frag = document.createDocumentFragment();
  conv.messages.forEach((m, i) => frag.appendChild(buildMessageEl(m, i)));
  cm.appendChild(frag);
  appState.stickToBottom = true;
  scrollDown(true);
}

function appendMessageEl(msg, idx) {
  const cm = $('chatMessages');
  const el = buildMessageEl(msg, idx);
  cm.appendChild(el);
  scrollDown();
  return el;
}

/**
 * Scroll to the newest message. `force` is only used for a brand-new user
 * message / opening a conversation — streaming follows only while the reader
 * is already at the bottom and has Auto-scroll enabled.
 */
function scrollDown(force = false) {
  const cm = $('chatMessages');
  if (!cm || cm.classList.contains('hidden')) return;
  const allowed = force || (appState.settings.autoScroll && appState.stickToBottom);
  if (!allowed) {
    refreshScrollButton();
    return;
  }
  appState.stickToBottom = true;
  // Instant, not smooth: intermediate smooth-scroll events would otherwise
  // look like the reader scrolling up and disable following.
  const previous = cm.style.scrollBehavior;
  cm.style.scrollBehavior = 'auto';
  cm.scrollTop = cm.scrollHeight;
  cm.style.scrollBehavior = previous;
  $('scrollDownBtn')?.classList.add('hidden');
}

function refreshScrollButton() {
  const cm = $('chatMessages');
  const btn = $('scrollDownBtn');
  if (!btn || cm.classList.contains('hidden')) return;
  const distance = cm.scrollHeight - cm.scrollTop - cm.clientHeight;
  btn.classList.toggle('hidden', distance < 120);
}

function applyFontSize(size) {
  const px = parseInt(size, 10) || 14;
  document.documentElement.style.setProperty('--msg-size', px + 'px');
  appState.settings.fontSize = px;
  const sel = $('fontSizeSetting');
  if (sel) sel.value = String(px);
  persistDebounced();
}

/* ------------------------------------------------------------------
   12. CHAT FLOW (streaming + fallback)
------------------------------------------------------------------ */

function buildSystemPrompt(mode) {
  const base = modes[mode]?.system || modes.think.system;
  const custom = (appState.settings.customInstructions || '').trim();
  return custom ? `${base}\n\nUser-level instructions that always apply:\n${custom}` : base;
}

function buildPayload(conv) {
  const history = conv.messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && (m.content || '').trim().length > 0)
    .slice(-14)
    .map((m) => ({ role: m.role, content: m.content, ...(m.images?.length ? { images: m.images } : {}) }));
  return {
    provider: apiConfig.provider,
    model: apiConfig.models[apiConfig.provider],
    messages: history,
    system: buildSystemPrompt(conv.mode),
    temperature: appState.settings.temperature,
    maxTokens: appState.settings.maxTokens
  };
}

function requestHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  const key = apiConfig.keys[apiConfig.provider];
  if (key) headers['x-api-key'] = key;
  return headers;
}

function setSendState(state) {
  const btn = $('sendBtn');
  const icon = $('sendIcon');
  if (!btn || !icon) return;
  if (state === 'stop') {
    btn.classList.add('stop');
    icon.className = 'ti ti-player-stop';
    btn.title = 'Stop generating (Esc)';
    btn.setAttribute('aria-label', 'Stop generating');
  } else {
    btn.classList.remove('stop');
    icon.className = 'ti ti-arrow-up';
    btn.title = 'Send (Enter)';
    btn.setAttribute('aria-label', 'Send message');
  }
}

function onSendClick() {
  if (appState.isTyping) stopGeneration();
  else sendMessage();
}

function stopGeneration() {
  if (appState.abortController) {
    appState.abortController.abort();
    toast('Stopped');
  }
}

async function readSse(res, { onDelta, onTruncated }) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = null;
  let truncated = null;
  while (true) {
    const { done: finished, value } = await reader.read();
    if (finished) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split(/\r?\n\r?\n/);
    buffer = chunks.pop() || '';
    for (const chunk of chunks) {
      let event = 'message';
      let data = '';
      for (const line of chunk.split(/\r?\n/)) {
        if (line.startsWith(':')) continue; // SSE keep-alive comment
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) continue;
      let parsed;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      if (event === 'delta' && parsed.text) onDelta(parsed.text);
      else if (event === 'truncated') {
        truncated = parsed;
        onTruncated?.(parsed);
      } else if (event === 'done') done = parsed;
      else if (event === 'error') {
        throw Object.assign(new Error(parsed.error || 'Generation failed.'), {
          code: parsed.code,
          status: parsed.status
        });
      }
    }
  }
  return { done, truncated };
}

/** Never surface a raw abort/guard token in the UI. */
function friendlyErrorMessage(error) {
  const message = String(error?.message || '').trim();
  const code = String(error?.code || '');
  if (/^(upstream_timeout|upstream_first_byte_timeout|upstream_idle_timeout|upstream_max_duration)$/.test(message)) {
    return 'The provider stopped responding. Try again or pick a faster model.';
  }
  if (/abort/i.test(message) || code === 'client_aborted') return 'The connection was interrupted.';
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return 'The connection was interrupted. Check your network and try again.';
  }
  return message || 'Something went wrong. Try again.';
}

/** Non-streaming request used as a fallback and when streaming is disabled. */
async function fetchPlainReply(payload, signal) {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: requestHeaders(),
    body: JSON.stringify(payload),
    signal
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Server error ${res.status}`);
  return data.reply || '';
}

async function sendMessage() {
  const input = $('chatInput');
  const text = input.value.trim();
  if (appState.isTyping) return;
  if (!text && !appState.pendingImages.length) return;
  if (!text && appState.pendingImages.length) {
    toast('Add a caption for your image', 'error');
    return;
  }

  if (appState.editingMessageIndex !== null) {
    const conv = activeConv();
    const idx = appState.editingMessageIndex;
    const msg = conv?.messages[idx];
    if (!conv || conv.id !== appState.editingConversationId || !msg || msg.role !== 'user') {
      clearMessageEdit({ clearInput: true });
      toast('This message can no longer be edited', 'error');
      return;
    }

    msg.content = text;
    msg.ts = Date.now();
    conv.messages.splice(idx + 1);
    if (idx === 0) conv.title = conversationTitle(text);
    conv.updatedAt = Date.now();
    appState.lastConversationId = conv.id;
    clearMessageEdit({ clearInput: true });
    renderConversation();
    scrollDown(true);
    renderConversationList();
    persist();
    playSound('send');
    await requestReply(conv);
    return;
  }

  input.value = '';
  input.style.height = 'auto';
  $('charCount').textContent = '';

  const conv = ensureConversation();
  const isFirst = conv.messages.length === 0;
  if (isFirst && !conv.title) conv.title = conversationTitle(text);
  // Only a brand-new conversation adopts the current mode. Restored chats
  // keep the mode they were saved with (switchMode already applied it).
  if (isFirst) conv.mode = appState.currentMode;
  conv.updatedAt = Date.now();
  appState.lastConversationId = conv.id;

  const userMsg = {
    role: 'user',
    content: text,
    ts: Date.now(),
    ...(appState.pendingImages.length ? { images: appState.pendingImages.map(({ mimeType, data }) => ({ mimeType, data })) } : {})
  };
  conv.messages.push(userMsg);

  const trayHadImages = appState.pendingImages.length > 0;
  appState.pendingImages = [];
  renderAttachTray();

  showChatMessages();
  appendMessageEl(userMsg, conv.messages.length - 1);
  // A new message always jumps to the latest turn, even if the reader had
  // scrolled up while the previous answer streamed.
  scrollDown(true);

  appState.totalMsgs++;
  appState.modeCount[conv.mode] = (appState.modeCount[conv.mode] || 0) + 1;
  bumpActivity();
  renderConversationList();
  persist();
  playSound('send');

  if (trayHadImages && apiConfig.provider === 'anthropic') {
    // Anthropic only supports PNG/JPEG/GIF/WebP.
    toast('Tip: Anthropic accepts PNG, JPEG, GIF and WebP only', 'info');
  }

  await requestReply(conv);
}

async function requestReply(conv, options = {}) {
  conv = conv || activeConv();
  if (!conv) return;

  const appendTo = options.appendTo && conv.messages.includes(options.appendTo) ? options.appendTo : null;
  const extraMessages = Array.isArray(options.extraMessages) ? options.extraMessages : [];
  let msg;
  let idx;
  let el;
  let mdEl;
  if (appendTo) {
    // Continue an interrupted/truncated answer in place. Keep the existing
    // partial text and append the new tokens to the same bubble.
    msg = appendTo;
    idx = conv.messages.indexOf(msg);
    delete msg.interrupted;
    delete msg.interruptReason;
    delete msg.truncated;
    delete msg.truncatedMaxTokens;
    delete msg.stopped;
    msg.streaming = true;
    renderConversation();
    el = $('chatMessages').querySelector(`.msg-group[data-idx="${idx}"]`);
    if (!el) el = appendMessageEl(msg, idx);
    mdEl = el.querySelector(`[data-md="${idx}"]`);
  } else {
    msg = { role: 'assistant', content: '', mode: conv.mode, ts: Date.now(), streaming: true };
    conv.messages.push(msg);
    idx = conv.messages.length - 1;
    el = appendMessageEl(msg, idx);
    mdEl = el.querySelector(`[data-md="${idx}"]`);
  }
  const beforeLength = msg.content.length;

  appState.isTyping = true;
  setSendState('stop');
  const controller = new AbortController();
  appState.abortController = controller;

  const started = performance.now();
  let paintQueued = false;
  const paint = () => {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(() => {
      paintQueued = false;
      const cm = $('chatMessages');
      // Replacing the bubble's innerHTML can make the browser's scroll
      // anchoring drift. While the reader is scrolled up, keep their exact
      // position across every paint; only follow when stickToBottom is true.
      const anchorTop = cm ? cm.scrollTop : 0;
      if (mdEl) mdEl.innerHTML = renderMarkdown(msg.content) + '<span class="cursor-blink"></span>';
      if (cm && !appState.stickToBottom) cm.scrollTop = anchorTop;
      // Follow only when the reader is already at the bottom. If they scrolled
      // up, the viewport must not move — but the jump-to-latest button appears.
      scrollDown();
      refreshScrollButton();
      persistStreaming();
    });
  };

  const finish = (stopped = false) => {
    msg.streaming = false;
    msg.ms = Math.round(performance.now() - started);
    if (stopped) msg.stopped = true;
    if (!msg.content) {
      conv.messages.splice(idx, 1);
      el.remove();
      if (!conv.messages.length) renderConversation();
    } else {
      // Update the existing bubble in place instead of replacing the element:
      // replacement detaches the node and can shift the scroll position above
      // the viewport. Keeping the same node lets scroll anchoring do its job.
      const cm = $('chatMessages');
      const previousTop = cm ? cm.scrollTop : 0;
      const fresh = buildMessageEl(msg, idx);
      el.className = fresh.className;
      el.dataset.idx = fresh.dataset.idx;
      el.innerHTML = fresh.innerHTML;
      if (cm && !appState.stickToBottom) cm.scrollTop = previousTop;
      scrollDown();
      refreshScrollButton();
      playSound('recv');
    }
    conv.updatedAt = Date.now();
    if (msg.ms) {
      appState.sumMs += msg.ms;
      appState.msCount++;
    }
    persist();
    renderConversationList();
  };

  try {
    const payload = buildPayload(conv);
    if (extraMessages.length) payload.messages = [...payload.messages, ...extraMessages];

    const applyReply = (text) => {
      msg.content = appendTo ? msg.content + text : text;
    };

    if (appState.settings.streaming) {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: requestHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      if (res.status === 404) {
        // Older proxy without the streaming endpoint — fall back to a plain request.
        applyReply(await fetchPlainReply(payload, controller.signal));
      } else if (!res.ok || !res.body) {
        let data = {};
        try {
          data = await res.json();
        } catch {
          /* non-JSON error */
        }
        throw new Error(data.error || `Server error ${res.status}`);
      } else {
        let truncation = null;
        const result = await readSse(res, {
          onDelta: (t) => {
            msg.content += t;
            paint();
          },
          onTruncated: (info) => {
            truncation = info;
          }
        });
        if (!result.done) throw new Error('The connection was interrupted before the response finished.');
        if (truncation) {
          msg.truncated = true;
          msg.truncatedMaxTokens = truncation.maxTokens || payload.maxTokens || appState.settings.maxTokens;
        }
      }
    } else {
      applyReply(await fetchPlainReply(payload, controller.signal));
    }

    if (!msg.content.trim() || (appendTo && msg.content.length === beforeLength)) {
      throw new Error('The model returned an empty response.');
    }
    finish(false);
  } catch (error) {
    const aborted = controller.signal.aborted;
    const friendly = friendlyErrorMessage(error);
    if (aborted) {
      // The Stop button is the only path that may use the "Stopped by you"
      // label; a network/upstream failure is an interruption.
      finish(Boolean(msg.content));
      if (!msg.content) toast('Generation stopped');
    } else if (msg.content) {
      // Keep the partial answer and let the user Continue exactly where the
      // provider stopped, or Retry from scratch.
      msg.interrupted = true;
      msg.interruptReason = friendly;
      delete msg.truncated;
      delete msg.truncatedMaxTokens;
      finish(false);
      console.error('Chat error:', error);
    } else {
      // Roll back the empty placeholder and surface a retryable error bubble.
      conv.messages.splice(idx, 1);
      el.remove();
      showErrorBubble(friendly, conv);
      console.error('Chat error:', error);
    }
  } finally {
    appState.isTyping = false;
    appState.abortController = null;
    setSendState('send');
    persist();
    $('chatInput').focus();
  }
}

function showErrorBubble(message, conv) {
  const cm = $('chatMessages');
  const div = document.createElement('div');
  div.className = 'msg-group fade-up';
  div.innerHTML = `<div class="msg-row">
      <div class="msg-av" style="background:rgba(240,98,146,0.15);color:var(--create)"><i class="ti ti-alert-triangle" style="font-size:13px"></i></div>
      <div class="msg-content">
        <div class="msg-meta" style="color:var(--create)">Error</div>
        <div class="msg-bubble" style="background:rgba(240,98,146,0.07);border:1px solid rgba(240,98,146,0.3);color:var(--text)">${escHtml(
          message
        )}</div>
        <div class="msg-actions" style="opacity:1">
          <button class="msg-act-btn" onclick="retryLast(${conv && conv.messages.length ? conv.messages.length - 1 : -1})"><i class="ti ti-refresh"></i> Retry</button>
          <button class="msg-act-btn" onclick="showView('settings')"><i class="ti ti-settings"></i> Settings</button>
        </div>
      </div>
    </div>`;
  cm.appendChild(div);
  scrollDown();
  toast(message, 'error');
}

function retryLast() {
  const conv = activeConv();
  if (!conv || appState.isTyping) return;
  // Remove trailing error bubbles, then re-run from the last real message.
  const cm = $('chatMessages');
  Array.from(cm.querySelectorAll('.msg-group')).forEach((el) => {
    if (el.querySelector('[onclick*="retryLast"]')) el.remove();
  });
  if (!conv.messages.some((m) => m.role === 'user')) return;
  requestReply(conv);
}

/** Restart a failed/truncated answer from scratch, discarding the partial text. */
function retryMessage(idx) {
  const conv = activeConv();
  if (!conv || appState.isTyping) return;
  const target = Number(idx);
  if (Number.isNaN(target) || !conv.messages[target] || conv.messages[target].role !== 'assistant') return;
  conv.messages.splice(target);
  renderConversation();
  if (!conv.messages.some((m) => m.role === 'user')) return;
  requestReply(conv);
}

/**
 * Continue an interrupted/truncated answer. The partial text stays as the
 * assistant turn, a single continuation instruction is appended to the wire
 * payload, and the reply is appended to the same bubble.
 */
function continueMessage(idx) {
  const conv = activeConv();
  if (!conv || appState.isTyping) return;
  const target = Number(idx);
  const msg = conv.messages[target];
  if (!msg || msg.role !== 'assistant') return;
  requestReply(conv, {
    appendTo: msg,
    extraMessages: [{ role: 'user', content: "Continue exactly where you stopped, don't repeat." }]
  });
}

function regenerate(idx) {
  const conv = activeConv();
  if (!conv || appState.isTyping) return;
  const target = Number(idx);
  if (Number.isNaN(target) || !conv.messages[target] || conv.messages[target].role !== 'assistant') return;
  conv.messages.splice(target, 1);
  renderConversation();
  requestReply(conv);
}

function newChat() {
  if (appState.isTyping) stopGeneration();
  clearMessageEdit({ clearInput: true });
  appState.activeId = null;
  renderConversation();
  renderConversationList();
  showView('chat');
  renderChips();
  const input = $('chatInput');
  input.value = '';
  input.style.height = 'auto';
  closeMobileSidebar();
  persist();
  input.focus();
}

/* ------------------------------------------------------------------
   13. MESSAGE ACTIONS (copy / speak / regenerate / code)
------------------------------------------------------------------ */

async function copyToClipboard(text, okMsg = 'Copied!') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, 'success');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(okMsg, 'success');
    } catch {
      toast('Copy failed', 'error');
    }
    ta.remove();
  }
}

function speakText(text) {
  if (!window.speechSynthesis) {
    toast('Text-to-speech not supported', 'error');
    return;
  }
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 0.98;
  utter.pitch = 1.05;
  window.speechSynthesis.speak(utter);
  toast('Speaking…');
}

function handleBubbleClick(e) {
  const codeBtn = e.target.closest('.code-copy');
  if (codeBtn) {
    const code = getCodeBlock(codeBtn.dataset.cb);
    if (code !== undefined) copyToClipboard(code, 'Code copied');
    return;
  }
  const action = e.target.closest('[data-act]');
  if (!action) return;
  const conv = activeConv();
  if (!conv) return;
  const idx = Number(action.dataset.idx);
  const msg = conv.messages[idx];
  if (!msg) return;

  const act = action.dataset.act;
  if (act === 'edit') editMessage(idx);
  else if (act === 'copy') copyToClipboard(msg.content);
  else if (act === 'speak') speakText(msg.content);
  else if (act === 'regen') regenerate(idx);
  else if (act === 'continue') continueMessage(idx);
  else if (act === 'retry') retryMessage(idx);
  else if (act === 'settings') showView('settings');
}

/* ------------------------------------------------------------------
   14. STATS + DASHBOARD
------------------------------------------------------------------ */

function bumpActivity() {
  const key = dayKey();
  appState.activity[key] = (appState.activity[key] || 0) + 1;
}

function computeStreak() {
  let streak = 0;
  const cursor = new Date();
  if (!appState.activity[dayKey(cursor)]) cursor.setDate(cursor.getDate() - 1);
  while (appState.activity[dayKey(cursor)]) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function renderDashboard() {
  const total = appState.totalMsgs;
  const counts = Object.entries(appState.modeCount).sort((a, b) => b[1] - a[1]);
  const fav = counts[0];
  const favLabel = fav && fav[1] > 0 ? modes[fav[0]]?.label : '—';
  const avgMs = appState.msCount ? Math.round(appState.sumMs / appState.msCount) : 0;

  $('statGrid').innerHTML = [
    { val: total, label: 'Messages' },
    { val: appState.conversations.length, label: 'Conversations' },
    { val: computeStreak(), label: 'Streak' },
    { val: favLabel, label: 'Favourite mode' },
    { val: avgMs ? (avgMs / 1000).toFixed(1) + 's' : '—', label: 'Avg. response' }
  ]
    .map(
      (s) => `<div class="stat-card">
      <p class="stat-label">${s.label}</p>
      <p class="stat-val">${s.val}</p>
    </div>`
    )
    .join('');

  // Real 7-day activity (no synthetic data)
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push({ key: dayKey(d), label: d.toLocaleDateString([], { weekday: 'short' }) });
  }
  const vals = days.map((d) => appState.activity[d.key] || 0);
  const max = Math.max(...vals, 1);
  $('activityChart').innerHTML = days
    .map(
      (d, i) => `<div class="bar-wrap">
        <div class="bar" style="height:${Math.max(4, Math.round((vals[i] / max) * 100))}%;opacity:${
        vals[i] ? 1 : 0.3
      }" title="${d.label}: ${vals[i]} messages"></div>
        <div class="bar-label">${d.label}</div>
      </div>`
    )
    .join('');

  const modeList = [
    { k: 'think', label: 'Think', color: 'var(--think)' },
    { k: 'research', label: 'Research', color: 'var(--research)' },
    { k: 'create', label: 'Create', color: 'var(--create)' },
    { k: 'execute', label: 'Execute', color: 'var(--execute)' }
  ];
  const mTotal = Object.values(appState.modeCount).reduce((a, b) => a + b, 0) || 1;
  $('modeGrid').innerHTML = modeList
    .map((m) => {
      const count = appState.modeCount[m.k] || 0;
      const pct = Math.round((count / mTotal) * 100);
      return `<div class="mode-stat">
      <div class="mode-stat-name">${m.label} · ${count}</div>
      <div class="mode-stat-bar-wrap"><div class="mode-stat-bar" style="width:${pct}%;background:${m.color}"></div></div>
    </div>`;
    })
    .join('');

  $('recentList').innerHTML =
    appState.conversations
      .slice(0, 5)
      .map((c) => {
        return `<div class="recent-item" style="cursor:pointer" data-conv="${escHtml(c.id)}" role="button" tabindex="0">
      <div class="recent-text">${escHtml(c.title || 'Untitled chat')}</div>
      <div class="recent-time">${timeLabel(c.updatedAt)}</div>
    </div>`;
      })
      .join('') || '<div style="font-size:13px;color:var(--text3);padding:12px">No recent activity yet — start a conversation.</div>';
}

/* ------------------------------------------------------------------
   15. WORLD FEED (news)
------------------------------------------------------------------ */

async function loadNews() {
  $('newsGrid').innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:60px 0;color:var(--text3)">
    <i class="ti ti-satellite" style="font-size:32px;display:block;margin-bottom:10px"></i>Fetching world feed…</div>`;
  try {
    const res = await fetch('/api/news', {
      method: 'POST',
      headers: requestHeaders(),
      body: JSON.stringify({ provider: apiConfig.provider, model: apiConfig.models[apiConfig.provider] })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'API server returned error ' + res.status);
    appState.newsItems = data.news || [];
    renderNews();
    if (String(data.source || '').startsWith('fallback')) {
      toast('Showing sample stories — configure an AI provider for generated briefings', 'info');
    } else {
      toast('Feed updated', 'success');
    }
  } catch (e) {
    $('newsGrid').innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:60px 0;color:var(--text3)">
      <i class="ti ti-wifi-off" style="font-size:28px;display:block;margin-bottom:10px"></i>
      Could not load the feed. <button class="ghost-btn" style="margin-top:12px" onclick="loadNews()"><i class="ti ti-refresh"></i> Retry</button>
    </div>`;
  }
}

function filterNews(cat, btn) {
  appState.newsFilter = cat;
  document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  renderNews();
}

function renderNews() {
  const items =
    appState.newsFilter === 'all'
      ? appState.newsItems
      : appState.newsItems.filter((n) => n.category === appState.newsFilter);
  if (!items.length) {
    $('newsGrid').innerHTML = '<div style="grid-column:1/-1;color:var(--text3);padding:40px;text-align:center">No items in this category</div>';
    return;
  }
  const urgLabel = { high: 'Priority', medium: 'Developing', low: 'Briefing' };
  $('newsGrid').innerHTML = items
    .map(
      (item) => `
    <article class="card news-card fade-up" onclick="deepDive(this.dataset.title)" data-title="${escHtml(item.title)}" role="button" tabindex="0">
      <span class="badge">${escHtml(item.category)} · ${urgLabel[item.urgency] || 'Briefing'}</span>
      <h2 class="news-title">${escHtml(item.title)}</h2>
      <p class="news-summary secondary">${escHtml(item.summary)}</p>
      <span class="pill news-more">Deep dive <i class="ti ti-arrow-right"></i></span>
    </article>`
    )
    .join('');
}

function deepDive(title) {
  switchMode('research');
  $('chatInput').value = `Tell me more about: ${title}`;
  onInputChange($('chatInput'));
  showView('chat');
  sendMessage();
}

/* ------------------------------------------------------------------
   16. API SETTINGS UI
------------------------------------------------------------------ */

function onProviderChange(provider) {
  // The dropdown is the user's intent — write it through immediately so the
  // payload object can never disagree with what Settings shows on screen.
  apiConfig.provider = provider;
  localStorage.setItem('aria_api_provider', provider);
  syncTemperatureRange();
  populateModels(provider);
  syncApiKeyField(provider);
  // Refresh the picker from the provider's live catalog for this key.
  fetchLiveModelsFor(provider);
}

/**
 * Anthropic rejects temperature > 1. Keep the slider honest for that provider
 * (max 1, stored value clamped) and restore 0-2 for everyone else. The composer
 * "Advanced" preset is 1.0, so it keeps working for both ranges.
 */
function syncTemperatureRange() {
  const range = $('tempRange');
  if (!range) return;
  const max = apiConfig.provider === 'anthropic' ? 1 : 2;
  let value = Number(appState.settings.temperature);
  if (!Number.isFinite(value)) value = 0.7;
  value = Math.max(0, Math.min(max, value));
  if (value !== Number(appState.settings.temperature)) {
    appState.settings.temperature = value;
    persistDebounced();
  }
  range.max = String(max);
  range.value = String(value);
  const label = $('tempVal');
  if (label) label.textContent = value.toFixed(1);
  syncComposerPreset();
}

/**
 * Keyless providers (local Ollama) must not look like they're waiting for a
 * key — otherwise "Test connection" gets blocked by a field that is optional.
 */
function syncApiKeyField(provider) {
  const input = $('settingApiKey');
  if (!input) return;
  const keyless = KEYLESS_PROVIDERS.has(provider);
  input.value = apiConfig.keys[provider] || '';
  input.placeholder = keyless ? 'No API key required (local server)' : 'Enter API Key here...';
  const desc = $('apiKeyDesc');
  if (desc) {
    desc.textContent = keyless
      ? 'Runs on your own machine — nothing is sent to any cloud provider'
      : 'Stored only in this browser and sent straight to the proxy';
  }
}

/**
 * The model <select> had no change handler, so picking a model updated the UI
 * but not apiConfig — "Test connection" (reads the DOM) passed while Send
 * (reads apiConfig) still shipped the retired id and 404'd. Write through.
 */
function onModelChange(model) {
  const provider = $('settingProvider').value || apiConfig.provider;
  apiConfig.models[provider] = model;
  localStorage.setItem(`aria_api_model_${provider}`, model);
  syncComposerModel();
}

function populateModels(provider) {
  const select = $('settingModel');
  if (!select) return;
  const remote = remoteModels?.find((p) => p.id === provider);
  const list = remote?.models?.length ? remote.models : providerModels[provider] || [];
  select.innerHTML = list.map((m) => `<option value="${escHtml(m.value)}">${escHtml(m.label)}</option>`).join('');
  const desired = apiConfig.models[provider];
  const chosen = list.some((m) => m.value === desired) ? desired : list[0]?.value || '';
  select.value = chosen;
  // The <select> and apiConfig must never disagree — otherwise the UI shows a
  // valid model while the request still carries the retired one.
  if (chosen && chosen !== desired) {
    apiConfig.models[provider] = chosen;
    localStorage.setItem(`aria_api_model_${provider}`, chosen);
  }
  syncComposerModel();
}

/**
 * The key field writes straight through to apiConfig as the user types.
 * Pasting a key and hitting Send now works without pressing "Save" first —
 * which was the most common way to end up with a working key that never applied.
 */
function onApiKeyInput(value) {
  const provider = $('settingProvider').value;
  apiConfig.keys[provider] = String(value).trim();
  localStorage.setItem(`aria_api_key_${provider}`, String(value).trim());
}

function toggleApiKeyVisibility() {
  const input = $('settingApiKey');
  const icon = $('toggleKeyBtn').querySelector('i');
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  icon.className = reveal ? 'ti ti-eye-off' : 'ti ti-eye';
}

/**
 * Read the Settings form into apiConfig. Single source of truth: every path
 * that talks to the provider (Save, Test connection, Send) goes through here,
 * so the dropdown, the stored config and the wire payload can never disagree.
 */
function syncApiConfigFromForm() {
  const provider = $('settingProvider').value || apiConfig.provider;
  const key = $('settingApiKey').value.trim();
  const model = $('settingModel').value;

  apiConfig.provider = provider;
  apiConfig.keys[provider] = key;
  if (model) apiConfig.models[provider] = model;

  localStorage.setItem('aria_api_provider', provider);
  localStorage.setItem(`aria_api_key_${provider}`, key);
  if (model) localStorage.setItem(`aria_api_model_${provider}`, model);

  return { provider, key, model };
}

function saveApiConfig() {
  syncApiConfigFromForm();
  toast('API settings saved', 'success');
  // Re-query /api/health so the "Server" badge reflects the new configuration.
  fetchServerInfo();
}

async function testConnection(btn) {
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i class="ti ti-loader-2" style="animation:spin 1s linear infinite"></i> Testing…';
  const started = performance.now();
  try {
    // Sync the form into apiConfig first, then test *that*. Test connection and
    // Send must read the same source — otherwise the test can pass while the
    // very next message 404s on a stale model id.
    syncApiConfigFromForm();
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: requestHeaders(),
      body: JSON.stringify({
        provider: apiConfig.provider,
        model: apiConfig.models[apiConfig.provider],
        messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
        maxTokens: 16,
        temperature: 0
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    toast(`Connected in ${Math.round(performance.now() - started)}ms`, 'success');
  } catch (e) {
    toast(e.message || 'Connection failed', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

function loadApiConfig() {
  $('settingProvider').value = apiConfig.provider;
  onProviderChange(apiConfig.provider);
}

async function fetchServerInfo() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (data.ok) {
      const badge = $('aboutServer');
      if (badge) badge.textContent = `Server: online · v${data.version} · uptime ${Math.round(data.uptime / 60)}m`;
      const version = $('aboutVersion');
      if (version) version.textContent = `v${data.version}`;
      setConnection(true);
      return data;
    }
    throw new Error('bad payload');
  } catch {
    setConnection(false);
    return null;
  }
}

async function fetchModels() {
  try {
    const res = await fetch('/api/models');
    const data = await res.json();
    if (data.ok && Array.isArray(data.providers)) {
      remoteModels = data.providers;
      populateModels(apiConfig.provider);
    }
  } catch {
    /* offline → local catalog */
  }
  // Then upgrade the active provider with the live catalog for this key.
  fetchLiveModelsFor(apiConfig.provider);
}

/**
 * Ask the server which models *this* key can actually use, and swap them into
 * the dropdown. Providers retire model ids without notice — this keeps the
 * picker honest instead of offering ids that 404. Silently degrades to the
 * static catalog if the key is missing or the provider is unreachable.
 */
async function fetchLiveModelsFor(provider) {
  if (!provider) return;
  const key = apiConfig.keys[provider];
  try {
    const headers = {};
    if (key) headers['x-api-key'] = key;
    const res = await fetch(`/api/models/live?provider=${encodeURIComponent(provider)}`, { headers });
    const data = await res.json();
    if (!data.ok || !Array.isArray(data.models) || !data.models.length) return;

    // Local inference: say so out loud when the server isn't running, instead
    // of letting the user discover it later as a confusing chat failure.
    if (provider === 'local' && data.source === 'static' && data.reachable === false) {
      toast('Ollama is not running — start it with "ollama serve", then reselect Local.', 'error');
      return;
    }

    if (!remoteModels) remoteModels = [];
    const entry = remoteModels.find((p) => p.id === provider);
    if (entry) entry.models = data.models;
    else remoteModels.push({ id: provider, models: data.models });

    // Only repaint the <select> if this provider is the one on screen.
    if ($('settingProvider')?.value === provider) populateModels(provider);
  } catch {
    /* static catalog stays */
  }
}

/* ------------------------------------------------------------------
   17. VOICE + TTS
------------------------------------------------------------------ */

function toggleVoice() {
  const btn = $('voiceBtn');
  const inpBtn = $('micBtn');
  if (!('webkitSpeechRecognition' in window || 'SpeechRecognition' in window)) {
    toast('Voice input is not supported in this browser', 'error');
    return;
  }
  if (appState.isRecording) {
    appState.recognition?.stop();
    return;
  }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recognition = new SR();
  appState.recognition = recognition;
  recognition.lang = navigator.language || 'en-US';
  recognition.continuous = false;
  recognition.interimResults = true;

  recognition.onresult = (event) => {
    const transcript = Array.from(event.results)
      .map((r) => r[0].transcript)
      .join('');
    $('chatInput').value = transcript;
    onInputChange($('chatInput'));
    if (event.results[event.results.length - 1].isFinal) {
      stopRecording();
      sendMessage();
    }
  };
  recognition.onerror = (e) => {
    stopRecording();
    toast(e.error === 'not-allowed' ? 'Microphone permission denied' : 'Voice input error', 'error');
  };
  recognition.onend = () => stopRecording();
  recognition.start();
  appState.isRecording = true;
  btn?.classList.add('recording');
  inpBtn?.classList.add('recording');
  if (btn) btn.innerHTML = '<i class="ti ti-microphone-off"></i>';
  if (inpBtn) inpBtn.innerHTML = '<i class="ti ti-microphone-off"></i>';
  toast('Listening… speak now');
}

function stopRecording() {
  appState.isRecording = false;
  const btn = $('voiceBtn');
  const inpBtn = $('micBtn');
  btn?.classList.remove('recording');
  inpBtn?.classList.remove('recording');
  if (btn) btn.innerHTML = '<i class="ti ti-microphone"></i>';
  if (inpBtn) inpBtn.innerHTML = '<i class="ti ti-microphone"></i>';
}

/* ------------------------------------------------------------------
   18. THEMES
------------------------------------------------------------------ */

const themes = {
  dark: {
    '--bg': '#08080e', '--bg2': '#0f0f18', '--bg3': '#14141f', '--bg4': '#1a1a28',
    '--s1': '#0f0f18', '--s2': '#14141f', '--s3': '#1a1a28', '--selected': '#25203d',
    '--line': '#ffffff1a', '--edge': '#ffffff29',
    '--border': 'rgba(255,255,255,0.06)', '--border2': 'rgba(255,255,255,0.10)', '--border3': 'rgba(255,255,255,0.16)',
    '--text': '#ede9ff', '--text2': '#a29ebc', '--text3': '#6b6787',
    '--glow': 'rgba(123,104,238,0.12)', '--glow2': 'rgba(123,104,238,0.22)'
  },
  light: {
    '--bg': '#f5f4ff', '--bg2': '#ffffff', '--bg3': '#eeebfa', '--bg4': '#e5e4f5',
    '--s1': '#ffffff', '--s2': '#ffffff', '--s3': '#eeebfa', '--selected': '#e9e1ff',
    '--line': '#21163e24', '--edge': '#21163e42',
    '--border': 'rgba(33,22,62,0.09)', '--border2': 'rgba(33,22,62,0.14)', '--border3': 'rgba(33,22,62,0.24)',
    '--text': '#1a1830', '--text2': '#57516d', '--text3': '#8a849e',
    '--glow': 'rgba(123,104,238,0.08)', '--glow2': 'rgba(123,104,238,0.15)'
  },
  purple: {
    '--bg': '#0d0820', '--bg2': '#160f29', '--bg3': '#1c1333', '--bg4': '#261940',
    '--s1': '#160f29', '--s2': '#1c1333', '--s3': '#261940', '--selected': '#332450',
    '--line': '#ffffff1a', '--edge': '#ffffff29',
    '--border': 'rgba(255,255,255,0.07)', '--border2': 'rgba(255,255,255,0.12)', '--border3': 'rgba(255,255,255,0.2)',
    '--text': '#ede9ff', '--text2': '#a29ebc', '--text3': '#6b6685',
    '--glow': 'rgba(140,110,255,0.15)', '--glow2': 'rgba(140,110,255,0.28)'
  }
};

function setTheme(theme) {
  const vars = themes[theme] || themes.dark;
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  Object.entries(vars).forEach(([k, v]) => root.style.setProperty(k, v));
  document.querySelectorAll('.theme-opt').forEach((o) => o.classList.remove('active'));
  $('th' + theme.charAt(0).toUpperCase() + theme.slice(1))?.classList.add('active');
  const icons = { dark: 'ti-moon', light: 'ti-sun', purple: 'ti-sparkles' };
  const themeBtn = $('themeBtn');
  if (themeBtn) themeBtn.innerHTML = `<i class="ti ${icons[theme] || 'ti-moon'}"></i>`;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', vars['--bg']);
  appState.settings.theme = theme;
  persistDebounced();
}

function cycleTheme() {
  const order = ['dark', 'light', 'purple'];
  const cur = appState.settings.theme || 'dark';
  setTheme(order[(order.indexOf(cur) + 1) % order.length]);
}

/* ------------------------------------------------------------------
   19. SETTINGS
------------------------------------------------------------------ */

function toggleSetting(key, el) {
  el.classList.toggle('on');
  appState.settings[key] = el.classList.contains('on');
  persist();
}

function setDefaultMode(value) {
  appState.settings.defaultMode = value;
  persist();
}

function onTemperature(value) {
  const max = apiConfig.provider === 'anthropic' ? 1 : 2;
  let v = Number(value);
  if (!Number.isFinite(v)) v = 0.7;
  v = Math.max(0, Math.min(max, v));
  appState.settings.temperature = v;
  const range = $('tempRange');
  if (range) range.value = String(v);
  $('tempVal').textContent = v.toFixed(1);
  persistDebounced();
}

function setMaxTokens(value) {
  appState.settings.maxTokens = parseInt(value, 10) || 2048;
  persist();
}

function saveInstructions() {
  appState.settings.customInstructions = ($('settingInstructions')?.value || '').slice(0, 4000);
  persist();
  toast('Instructions saved', 'success');
}

function saveProfile() {
  appState.settings.userName = $('settingName').value.trim() || 'User';
  appState.settings.userTitle = $('settingTitle').value.trim() || '';
  updateProfile();
  toast('Profile saved', 'success');
  persist();
}

function updateProfile() {
  const name = appState.settings.userName || 'User';
  const av = $('profileAv');
  const nameEl = $('profileName');
  const sub = document.querySelector('.profile-sub');
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (av) av.textContent = ((parts[0]?.[0] || 'U') + (parts[1]?.[0] || '')).toUpperCase();
  if (nameEl) nameEl.textContent = name;
  if (sub) sub.textContent = appState.settings.userTitle || 'Personal workspace';
}

function syncSettingsUI() {
  const s = appState.settings;
  $('settingName').value = s.userName || 'User';
  $('settingTitle').value = s.userTitle || '';
  $('settingInstructions').value = s.customInstructions || '';
  $('tempRange').value = s.temperature ?? 0.7;
  $('tempVal').textContent = Number(s.temperature ?? 0.7).toFixed(1);
  $('maxTokensSetting').value = String(s.maxTokens || 2048);
  $('fontSizeSetting').value = String(s.fontSize || 14);
  $('defaultMode').value = s.defaultMode || 'think';

  const toggles = {
    enterToSend: 'toggleEnter',
    soundEnabled: 'toggleSound',
    autoScroll: 'toggleScroll',
    showTimestamp: 'toggleTimestamp',
    streaming: 'toggleStream'
  };
  Object.entries(toggles).forEach(([key, id]) => {
    const el = $(id);
    if (el) el.classList.toggle('on', Boolean(s[key]));
  });
  syncComposerPreset();
  loadApiConfig();
}

/* ------------------------------------------------------------------
   20. EXPORT / IMPORT
------------------------------------------------------------------ */

function openExportModal() {
  const conv = activeConv();
  if (!conv || !conv.messages.length) {
    toast('No messages to export yet', 'error');
    return;
  }
  $('exportModal').classList.remove('hidden');
}
function closeExportModal() {
  $('exportModal').classList.add('hidden');
}

function downloadFile(content, filename, type = 'text/plain') {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function exportChat(format) {
  const conv = activeConv();
  if (!conv || !conv.messages.length) return;
  const msgs = conv.messages;
  const stamp = new Date().toISOString().slice(0, 10);
  let content = '';
  let filename = `aria-chat-${stamp}`;

  if (format === 'txt') {
    content = msgs.map((m) => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n---\n\n');
    filename += '.txt';
  } else if (format === 'json') {
    content = JSON.stringify({ exported: new Date().toISOString(), title: conv.title, mode: conv.mode, messages: msgs }, null, 2);
    filename += '.json';
  } else {
    content =
      `# ${conv.title || 'ARIA Chat'}\n_Mode: ${modes[conv.mode]?.label || 'Think'} · ${new Date().toLocaleString()}_\n\n---\n\n` +
      msgs.map((m) => `**${m.role === 'user' ? 'You' : 'ARIA'}:**\n\n${m.content}`).join('\n\n---\n\n');
    filename += '.md';
  }
  downloadFile(content, filename);
  closeExportModal();
  toast('Chat exported', 'success');
}

function exportAllData() {
  const data = {
    exported: new Date().toISOString(),
    app: 'aria',
    version: 2,
    stats: {
      totalMsgs: appState.totalMsgs,
      sessions: appState.sessions,
      modeCount: appState.modeCount,
      activity: appState.activity
    },
    settings: appState.settings,
    conversations: appState.conversations
  };
  downloadFile(JSON.stringify(data, null, 2), `aria-data-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  toast('Data exported', 'success');
}

function importData() {
  $('importInput').click();
}

/** Convert a validated data-URL string into the shape the chat payload uses. */
function importedImageObject(url) {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/i.exec(url);
  return match ? { mimeType: match[1], data: match[2] } : null;
}

function normalizeImportedConversations(conversations) {
  return conversations.map((conv) => ({
    ...conv,
    messages: conv.messages.map((msg) => {
      if (!msg.images || !msg.images.length) return msg;
      const images = msg.images.map(importedImageObject).filter(Boolean);
      const { images: _raw, ...rest } = msg;
      return images.length ? { ...rest, images } : rest;
    })
  }));
}

function handleImportFile(files) {
  const file = files && files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      const result = sanitizeImport(
        data,
        appState.conversations.map((c) => c.id),
        modes
      );
      if (!result.ok) {
        toast(result.error || 'Import failed', 'error');
        return;
      }
      if (!result.conversations.length) {
        toast('No conversations found in that file', 'error');
        return;
      }
      if (!confirm(`Import ${result.conversations.length} conversation(s)? They will be added to your current history.`)) {
        return;
      }
      const imported = normalizeImportedConversations(result.conversations);
      appState.conversations = [...imported, ...appState.conversations].slice(0, MAX_CONVERSATIONS);
      const stats = result.stats || {};
      if (stats.totalMsgs !== undefined) {
        appState.totalMsgs = Math.max(appState.totalMsgs, stats.totalMsgs);
      }
      if (stats.modeCount) {
        appState.modeCount = { ...appState.modeCount, ...stats.modeCount };
      }
      if (stats.activity) {
        appState.activity = { ...stats.activity, ...appState.activity };
      }
      renderConversationList();
      persist();
      toast('Data imported', 'success');
    } catch (e) {
      toast(e.message || 'Import failed', 'error');
    } finally {
      $('importInput').value = '';
    }
  };
  reader.readAsText(file);
}

function resetAllStats() {
  if (!confirm('Reset stats (messages, streak, activity)? Conversations are kept.')) return;
  appState.totalMsgs = 0;
  appState.sessions = 1;
  appState.modeCount = { think: 0, research: 0, create: 0, execute: 0 };
  appState.activity = {};
  appState.sumMs = 0;
  appState.msCount = 0;
  persist();
  renderDashboard();
  toast('Stats reset');
}

/* ------------------------------------------------------------------
   21. SHORTCUTS / CONNECTION / SCROLL
------------------------------------------------------------------ */

function openShortcuts() {
  $('shortcutsModal').classList.remove('hidden');
}
function closeShortcuts() {
  $('shortcutsModal').classList.add('hidden');
}

/* ---- Mobile topbar overflow menu -------------------------------------- */
function toggleOverflowMenu() {
  const menu = $('topbarMenu');
  const btn = $('overflowBtn');
  if (!menu) return;
  const willOpen = menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !willOpen);
  btn?.setAttribute('aria-expanded', String(willOpen));
}
function closeOverflowMenu() {
  $('topbarMenu')?.classList.add('hidden');
  $('overflowBtn')?.setAttribute('aria-expanded', 'false');
}
function runOverflow(action) {
  closeOverflowMenu();
  if (action === 'export') openExportModal();
  else if (action === 'shortcuts') openShortcuts();
  else if (action === 'theme') cycleTheme();
  else if (action === 'voice') toggleVoice();
}

function setConnection(online) {
  const pill = $('connPill');
  const label = $('connLabel');
  if (!pill) return;
  pill.classList.toggle('offline', !online);
  if (label) label.textContent = online ? 'Online' : 'Offline';
}

function onScrollChat() {
  const cm = $('chatMessages');
  if (!cm) return;
  // Any scroll event that does not end at the bottom means the reader moved
  // the viewport (wheel/touch/keyboard/scrollbar). Our own programmatic
  // scrolls always land at the bottom, so they can never disable following.
  appState.stickToBottom = isNearBottom({
    scrollHeight: cm.scrollHeight,
    scrollTop: cm.scrollTop,
    clientHeight: cm.clientHeight
  });
  refreshScrollButton();
}

function registerShortcuts() {
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

    if (mod && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      newChat();
    } else if (mod && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleSidebar();
    } else if (mod && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      cycleTheme();
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      showView('chat');
      $('chatInput').focus();
    } else if (mod && e.key === '/') {
      e.preventDefault();
      $('shortcutsModal').classList.contains('hidden') ? openShortcuts() : closeShortcuts();
    } else if (e.key === 'Escape') {
      if (appState.isTyping) stopGeneration();
      closeExportModal();
      closeShortcuts();
      closeOverflowMenu();
      const drawerWasOpen = appState.drawerOpen;
      closeMobileSidebar();
      if (drawerWasOpen) $('drawerToggle')?.focus();
    } else if (e.key === '?' && !inField) {
      openShortcuts();
    }
  });
}

/* ------------------------------------------------------------------
   22. INIT
------------------------------------------------------------------ */

function init() {
  // Opening index.html straight from disk (file://) makes every /api call fail
  // silently — the most common "it doesn't work" report. Say so instead.
  if (location.protocol === 'file:') {
    document.body.innerHTML = `<div style="font-family:system-ui;max-width:560px;margin:15vh auto;padding:32px;
      border:1px solid #e4e4ef;border-radius:14px;line-height:1.65;color:#222">
      <h2 style="margin-top:0">Start the app with npm</h2>
      <p>ARIA can't run by opening this file directly — it needs its local API server.</p>
      <pre style="background:#f4f4fa;padding:14px;border-radius:9px;overflow:auto">npm install
npm run build
npm start</pre>
      <p>Then open <strong>http://localhost:3000</strong>.</p>
      <p style="color:#666;font-size:14px">For development use <code>npm run dev</code> (port 5173).</p>
    </div>`;
    return;
  }

  syncVisualViewportLayout();
  window.addEventListener('resize', syncVisualViewportLayout);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncVisualViewportLayout);
    window.visualViewport.addEventListener('scroll', syncVisualViewportLayout);
  }

  migrateRetiredModels();
  loadState();

  const params = new URLSearchParams(location.search);
  const forceNew = params.get('action') === 'new';
  const requestedView = params.get('view');

  // Restore the last real conversation, even when the previous tab was closed
  // on an empty "New chat" draft. ?action=new is the only way to force welcome.
  appState.activeId = pickRestoreConversation({
    conversations: appState.conversations,
    activeId: appState.activeId,
    lastConversationId: appState.lastConversationId,
    forceNew
  });
  const restored = activeConv();
  if (restored) appState.lastConversationId = restored.id;

  // Structure. Apply the restored conversation's mode before painting it so
  // sendMessage() never has a reason to overwrite conv.mode.
  normalizeSidebarForViewport();
  renderConversationList();
  const startMode = restored && modes[restored.mode] ? restored.mode : appState.settings.defaultMode || 'think';
  switchMode(startMode, { keepView: true });
  renderConversation();

  // Appearance + preferences
  setTheme(appState.settings.theme || 'dark');
  applyFontSize(appState.settings.fontSize || 14);
  updateProfile();
  syncSettingsUI();
  syncComposerModel();

  // Delegated message actions (copy / speak / regenerate / code copy)
  $('chatMessages').addEventListener('click', handleBubbleClick);
  $('chatMessages').addEventListener('scroll', onScrollChat, { passive: true });

  // Conversation list: open / delete / rename
  $('historyList').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      deleteConversation(del.dataset.del);
      return;
    }
    const item = e.target.closest('[data-conv]');
    if (item) openConversation(item.dataset.conv);
  });
  $('historyList').addEventListener('dblclick', (e) => {
    const item = e.target.closest('[data-conv]');
    if (item) renameConversation(item.dataset.conv);
  });

  // Dashboard recent list: same delegated pattern, no ids in inline handlers.
  $('recentList').addEventListener('click', (e) => {
    const item = e.target.closest('[data-conv]');
    if (item) openConversation(item.dataset.conv);
  });
  $('recentList').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const item = e.target.closest('[data-conv]');
    if (!item) return;
    e.preventDefault();
    openConversation(item.dataset.conv);
  });

  registerShortcuts();

  // Connectivity
  window.addEventListener('online', () => {
    setConnection(true);
    toast('Back online', 'success');
    fetchServerInfo();
  });
  window.addEventListener('offline', () => {
    setConnection(false);
    toast('You are offline — messages will fail until you reconnect', 'error');
  });

  // Flush state before the tab closes. Mobile browsers often skip pagehide,
  // so visibilitychange/freeze cover swiped-away tabs too.
  window.addEventListener('pagehide', persist);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persist();
  });
  document.addEventListener('freeze', persist);

  // Breakpoints: normalize both layouts so classes can never go stale.
  if (mobileQuery.addEventListener) {
    mobileQuery.addEventListener('change', () => {
      normalizeSidebarForViewport();
      syncVisualViewportLayout();
    });
  } else {
    mobileQuery.addListener(() => {
      normalizeSidebarForViewport();
      syncVisualViewportLayout();
    });
  }

  // Close the mobile overflow menu when tapping anywhere else.
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#topbarMenu') && !e.target.closest('#overflowBtn')) closeOverflowMenu();
  });

  // Server metadata (health + provider/model catalog)
  fetchServerInfo();
  fetchModels();

  // PWA service worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => console.log('[Service Worker] registered:', reg.scope))
        .catch((err) => console.warn('[Service Worker] registration failed:', err));
    });
  }

  // Wire dynamic SVG spinner keyframe (used by the Test connection button)
  const style = document.createElement('style');
  style.textContent = '@keyframes spin{to{transform:rotate(360deg)}}';
  document.head.appendChild(style);

  // PWA manifest shortcuts (?action=new, ?view=news) were previously dead.
  if (requestedView === 'news') showView('news');
  else if (forceNew) showView('chat');
  if (forceNew || requestedView) {
    try {
      history.replaceState(null, '', location.pathname + location.hash);
    } catch (e) {
      /* file:// or sandboxed context */
    }
  }

  $('chatInput').focus();
}

/* ------------------------------------------------------------------
   23. EXPOSE FOR INLINE HTML HANDLERS
------------------------------------------------------------------ */
Object.assign(window, {
  toggleSidebar, toggleDrawer, setSidebar, openMobileSidebar, closeMobileSidebar,
  toggleOverflowMenu, closeOverflowMenu, runOverflow,
  switchMode, showView,
  fillChip, setDraft, onComposerPreset, onComposerModel, onInputChange, handleInputKey, onSendClick, sendMessage, newChat,
  filterHistory, clearAllHistory, openConversation,
  filterNews, loadNews, deepDive,
  onProviderChange, onModelChange, toggleApiKeyVisibility, onApiKeyInput,
  syncApiConfigFromForm, saveApiConfig, testConnection,
  toggleVoice, speakText,
  setTheme, cycleTheme, toggleSetting, applyFontSize, onTemperature, setMaxTokens,
  saveProfile, saveInstructions, setDefaultMode,
  openExportModal, closeExportModal, exportChat, exportAllData, importData, handleImportFile, resetAllStats,
  openShortcuts, closeShortcuts, scrollDown,
  pickImage, handleFiles, removeImage,
  retryLast, cancelMessageEdit
});

init();
