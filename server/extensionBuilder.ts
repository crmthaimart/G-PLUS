import JSZip from 'jszip';

export interface ExtensionFileEntry {
  filename: string;
  language: string;
  description: string;
  content: string;
}

export function getExtensionFiles(
  serverOrigin: string,
  extensionToken: string,
  defaultScraperWindowCount = 3
): ExtensionFileEntry[] {
  const cleanOrigin = serverOrigin.replace(/\/+$/, '');
  const defaultWindowCount = Math.max(
    1,
    Math.min(15, Math.round(Number(defaultScraperWindowCount) || 3))
  );

  const hostPermissions = Array.from(
    new Set([
      'https://www.facebook.com/*',
      'https://web.facebook.com/*',
      'https://m.facebook.com/*',
      'https://aistudio.google.com/*',
      'https://*.run.app/*',
      'https://*.vercel.app/*',
      'https://*.web.app/*',
      'https://*.usercontent.goog/*',
      'https://*.googleusercontent.com/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
      `${cleanOrigin}/*`,
    ])
  );

  const bridgeMatches = Array.from(
    new Set([
      'https://*.run.app/*',
      'https://*.vercel.app/*',
      'https://*.web.app/*',
      'https://*.usercontent.goog/*',
      'https://*.googleusercontent.com/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
      `${cleanOrigin}/*`,
    ])
  );

  const manifestJson = JSON.stringify(
    {
      manifest_version: 3,
      name: 'G-PLUS Facebook Group Collector',
      version: '2.2.21',
      description:
        'ดึงโพสต์ โพสต์ขาย คอมเมนต์ รูปภาพจริง สติกเกอร์จริง และคำตอบย่อยครบทุกกลุ่มและเพจ พร้อมระบบตรวจสอบความครบถ้วนของโพสต์และคอมเมนต์อัตโนมัติ',
      permissions: ['storage', 'alarms', 'tabs', 'scripting', 'windows'],
      host_permissions: hostPermissions,
      background: {
        service_worker: 'background.js',
      },
      action: {
        default_popup: 'popup.html',
        default_title: 'G-PLUS Collector v2.2.21',
      },
      content_scripts: [
        {
          matches: [
            'https://www.facebook.com/*',
            'https://web.facebook.com/*',
            'https://m.facebook.com/*',
          ],
          js: ['content.js'],
          run_at: 'document_idle',
        },
        {
          matches: bridgeMatches,
          js: ['bridge.js'],
          run_at: 'document_idle',
          all_frames: true,
        },
      ],
    },
    null,
    2
  );

  const backgroundJs = `// G-PLUS Background Scheduler (Manifest V3 - v2.2.21)
const DEFAULT_CONFIG = {
  serverUrl: ${JSON.stringify(cleanOrigin)},
  extensionToken: ${JSON.stringify(extensionToken)},
  frequencyMinutes: 15,
  historyDays: 15,
  scraperWindowCount: ${defaultWindowCount},
  autoEnabled: true
};

const SYNC_STALE_MS = 15 * 60 * 1000;
let isSyncRunning = false;
let syncStartedAtMs = 0;
let activeSyncRunId = 0;
let activeSyncPromise = Promise.resolve();
let lastBridgeAtMs = 0;
const ownedSessionWindowIds = new Set();
const ownedSessionTabIds = new Set();
const manualCommentWindowIds = new Set();
const manualCommentTabIds = new Set();
const activeManualPostTasks = new Map();

function isRunAborted(runId) {
  return Boolean(runId && runId !== activeSyncRunId);
}

function throwIfAborted(shouldAbort) {
  if (shouldAbort && shouldAbort()) {
    const err = new Error('คำสั่งดึงข้อมูลถูกแทนที่ด้วยคำสั่งใหม่');
    err.isSyncAborted = true;
    throw err;
  }
}

async function persistOwnedScraperHandles() {
  try {
    await chrome.storage.local.set({
      ownedScraperWindowIds: Array.from(ownedSessionWindowIds),
      ownedScraperTabIds: Array.from(ownedSessionTabIds)
    });
  } catch (_e) {}
}

async function registerOwnedScraperHandles(winIds = [], tabIds = []) {
  for (const wid of winIds) {
    if (typeof wid === 'number' && wid > 0) ownedSessionWindowIds.add(wid);
  }
  for (const tid of tabIds) {
    if (typeof tid === 'number' && tid > 0) ownedSessionTabIds.add(tid);
  }
  try {
    const stored = await chrome.storage.local.get(['ownedScraperWindowIds', 'ownedScraperTabIds']);
    for (const wid of Array.isArray(stored.ownedScraperWindowIds) ? stored.ownedScraperWindowIds : []) {
      if (typeof wid === 'number' && wid > 0) ownedSessionWindowIds.add(wid);
    }
    for (const tid of Array.isArray(stored.ownedScraperTabIds) ? stored.ownedScraperTabIds : []) {
      if (typeof tid === 'number' && tid > 0) ownedSessionTabIds.add(tid);
    }
  } catch (_e) {}
  await persistOwnedScraperHandles();
}

async function persistManualScraperHandles() {
  try {
    await chrome.storage.local.set({
      manualScraperWindowIds: Array.from(manualCommentWindowIds),
      manualScraperTabIds: Array.from(manualCommentTabIds)
    });
  } catch (_e) {}
}

async function registerManualScraperHandles(winIds = [], tabIds = []) {
  let changed = false;
  for (const wid of winIds) {
    if (typeof wid === 'number' && wid > 0 && !manualCommentWindowIds.has(wid)) {
      manualCommentWindowIds.add(wid);
      changed = true;
    }
  }
  for (const tid of tabIds) {
    if (typeof tid === 'number' && tid > 0 && !manualCommentTabIds.has(tid)) {
      manualCommentTabIds.add(tid);
      changed = true;
    }
  }
  if (changed) {
    await persistManualScraperHandles();
  }
}

async function cleanupManualScraperHandles(winIds = [], tabIds = []) {
  const closeWinIds = new Set();
  const closeTabIds = new Set();
  for (const wid of winIds || []) {
    if (typeof wid === 'number' && wid > 0) closeWinIds.add(wid);
  }
  for (const tid of tabIds || []) {
    if (typeof tid === 'number' && tid > 0) closeTabIds.add(tid);
  }
  await Promise.all(
    Array.from(closeWinIds).map(async (wid) => {
      await chrome.windows.remove(wid).catch(() => {});
      manualCommentWindowIds.delete(wid);
    })
  );
  await Promise.all(
    Array.from(closeTabIds).map(async (tid) => {
      await chrome.tabs.remove(tid).catch(() => {});
      manualCommentTabIds.delete(tid);
    })
  );
  await persistManualScraperHandles();
}

function buildManualCommentProgressText() {
  const entries = Array.from(activeManualPostTasks.values());
  if (entries.length === 0) return '';
  if (entries.length === 1) {
    return entries[0].progress || ('แยกจอดึงคอมเมนต์ "' + (entries[0].label || 'Facebook') + '"...');
  }
  const latest = entries[entries.length - 1];
  return (
    'แยกจอดึงคอมเมนต์ทำงานอยู่ ' +
    entries.length +
    ' จอ · ล่าสุด: ' +
    (latest.progress || latest.label || 'Facebook')
  );
}

function isLegacyOrphanedScraperPopup(win, protectedTabIds = null, protectedWindowIds = null) {
  if (!win || win.focused) return false;
  if (protectedWindowIds && win.id && protectedWindowIds.has(win.id)) return false;
  const tabs = Array.isArray(win.tabs) ? win.tabs : [];
  if (tabs.length < 1 || tabs.length > 4) return false;
  if (protectedTabIds && tabs.some((t) => t && protectedTabIds.has(t.id))) {
    return false;
  }
  const allScraperTabs = tabs.every((t) => {
    const u = String((t && (t.url || t.pendingUrl)) || '');
    return !u || u === 'about:blank' || u.includes('facebook.com/');
  });
  if (!allScraperTabs) return false;
  const w = Number(win.width) || 0;
  const h = Number(win.height) || 0;
  const left = Number(win.left);
  const top = Number(win.top);
  const nearScraperOrigin = left >= 10 && left <= 420 && top >= 10 && top <= 420;
  const nearScraperSize =
    (Math.abs(w - 1024) <= 32 && Math.abs(h - 760) <= 48) ||
    (Math.abs(w - 960) <= 32 && Math.abs(h - 700) <= 48);
  if (win.type === 'popup') {
    return (
      (w === 960 && h === 700) ||
      (w === 960 && h === 720) ||
      (w === 1024 && h === 760) ||
      (w === 1040 && h === 780) ||
      (w === 1180 && h === 880) ||
      (w === 1220 && h === 900) ||
      (nearScraperOrigin && nearScraperSize)
    );
  }
  if (win.type === 'normal') {
    return nearScraperOrigin && nearScraperSize;
  }
  return false;
}

async function cleanupAllOwnedScraperSessions(extraWinIds = [], extraTabIds = [], scanOrphans = true) {
  const winIdsToClose = new Set(scanOrphans ? ownedSessionWindowIds : []);
  const tabIdsToClose = new Set(scanOrphans ? ownedSessionTabIds : []);
  for (const wid of extraWinIds || []) {
    if (typeof wid === 'number' && wid > 0) winIdsToClose.add(wid);
  }
  for (const tid of extraTabIds || []) {
    if (typeof tid === 'number' && tid > 0) tabIdsToClose.add(tid);
  }

  const protectedTabIds = new Set(manualCommentTabIds);
  const protectedWindowIds = new Set(manualCommentWindowIds);
  if (scanOrphans) {
    try {
      const stored = await chrome.storage.local.get([
        'ownedScraperWindowIds',
        'ownedScraperTabIds',
        'manualScraperWindowIds',
        'manualScraperTabIds',
        'bridgeTabId'
      ]);
      if (typeof stored.bridgeTabId === 'number' && stored.bridgeTabId > 0) {
        protectedTabIds.add(stored.bridgeTabId);
      }
      for (const wid of Array.isArray(stored.manualScraperWindowIds) ? stored.manualScraperWindowIds : []) {
        if (typeof wid === 'number' && wid > 0) protectedWindowIds.add(wid);
      }
      for (const tid of Array.isArray(stored.manualScraperTabIds) ? stored.manualScraperTabIds : []) {
        if (typeof tid === 'number' && tid > 0) protectedTabIds.add(tid);
      }
      for (const wid of Array.isArray(stored.ownedScraperWindowIds) ? stored.ownedScraperWindowIds : []) {
        if (typeof wid === 'number' && wid > 0 && !protectedWindowIds.has(wid)) winIdsToClose.add(wid);
      }
      for (const tid of Array.isArray(stored.ownedScraperTabIds) ? stored.ownedScraperTabIds : []) {
        if (typeof tid === 'number' && tid > 0 && !protectedTabIds.has(tid)) {
          tabIdsToClose.add(tid);
        }
      }
    } catch (_e) {}

    for (const wid of protectedWindowIds) {
      winIdsToClose.delete(wid);
    }
    for (const tid of protectedTabIds) {
      tabIdsToClose.delete(tid);
    }

    try {
      if (chrome.windows && chrome.windows.getAll) {
        const allWins = await chrome.windows.getAll({ populate: true });
        for (const w of allWins || []) {
          if (w && w.id && isLegacyOrphanedScraperPopup(w, protectedTabIds, protectedWindowIds)) {
            winIdsToClose.add(w.id);
          }
        }
      }
    } catch (_e) {}
  }

  await Promise.all(
    Array.from(winIdsToClose).map(async (wid) => {
      await chrome.windows.remove(wid).catch(() => {});
      ownedSessionWindowIds.delete(wid);
    })
  );
  await Promise.all(
    Array.from(tabIdsToClose).map(async (tid) => {
      await chrome.tabs.remove(tid).catch(() => {});
      ownedSessionTabIds.delete(tid);
    })
  );

  if (scanOrphans) {
    ownedSessionWindowIds.clear();
    ownedSessionTabIds.clear();
  }
  await persistOwnedScraperHandles();
}

// On MV3 Service Worker startup/restart, clear stale 'running' state AND close any orphaned scraper windows/tabs left behind
chrome.storage.local
  .get([
    'syncState',
    'ownedScraperWindowIds',
    'ownedScraperTabIds',
    'manualScraperWindowIds',
    'manualScraperTabIds',
    'manualCommentActiveCount'
  ])
  .then(async (s) => {
    if (!isSyncRunning && activeManualPostTasks.size === 0) {
      const manualWinLeft = Array.isArray(s && s.manualScraperWindowIds) ? s.manualScraperWindowIds : [];
      const manualTabLeft = Array.isArray(s && s.manualScraperTabIds) ? s.manualScraperTabIds : [];
      if (manualWinLeft.length > 0 || manualTabLeft.length > 0) {
        await cleanupManualScraperHandles(manualWinLeft, manualTabLeft);
        manualCommentWindowIds.clear();
        manualCommentTabIds.clear();
        await persistManualScraperHandles();
      }
      if ((s && s.manualCommentActiveCount) > 0) {
        await chrome.storage.local.set({ manualCommentActiveCount: 0, manualCommentProgress: '' });
      }
      const hasLeftovers =
        (Array.isArray(s && s.ownedScraperWindowIds) && s.ownedScraperWindowIds.length > 0) ||
        (Array.isArray(s && s.ownedScraperTabIds) && s.ownedScraperTabIds.length > 0);
      if ((s && s.syncState === 'running') || hasLeftovers) {
        await cleanupAllOwnedScraperSessions();
      }
      if (s && s.syncState === 'running') {
        await chrome.storage.local.set({ syncState: 'idle', syncProgress: '' });
      }
    }
  })
  .catch(() => {});

function normalizeScraperWindowCount(val, fallback = DEFAULT_CONFIG.scraperWindowCount || 3) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) {
    return Math.max(1, Math.min(15, Math.round(Number(fallback) || 3)));
  }
  return Math.max(1, Math.min(15, Math.round(n)));
}

async function getConfig() {
  const stored = await chrome.storage.local.get([
    'serverUrl',
    'extensionToken',
    'frequencyMinutes',
    'historyDays',
    'scraperWindowCount',
    'autoEnabled'
  ]);
  return {
    serverUrl: (stored.serverUrl || DEFAULT_CONFIG.serverUrl).replace(/\\/+$/, ''),
    extensionToken: stored.extensionToken || DEFAULT_CONFIG.extensionToken,
    frequencyMinutes: Number(stored.frequencyMinutes) || DEFAULT_CONFIG.frequencyMinutes,
    historyDays: Math.max(1, Math.min(3650, Number(stored.historyDays) || DEFAULT_CONFIG.historyDays)),
    scraperWindowCount: normalizeScraperWindowCount(stored.scraperWindowCount, DEFAULT_CONFIG.scraperWindowCount),
    autoEnabled: stored.autoEnabled !== undefined ? Boolean(stored.autoEnabled) : DEFAULT_CONFIG.autoEnabled
  };
}

function getBangkokTodayCutoffMs(nowMs = Date.now()) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' });
    const ymd = fmt.format(new Date(nowMs));
    const parsed = Date.parse(ymd + 'T00:00:00+07:00');
    if (!Number.isNaN(parsed)) return parsed;
  } catch (_e) {}
  return nowMs - 24 * 3600 * 1000;
}

function normalizeSyncWindow(rawWindow, fallbackDays = 15) {
  const nowMs = Date.now();
  const safeDays = Math.max(1, Math.min(3650, Math.round(Number(fallbackDays) || 15)));

  if (typeof rawWindow === 'string' && rawWindow && rawWindow !== 'server') {
    rawWindow = { range: rawWindow };
  }

  if (rawWindow && typeof rawWindow === 'object') {
    const r = String(rawWindow.range || '').trim();
    if (r === 'all') {
      return { range: 'all', cutoffMs: 0, untilMs: 0, days: 3650, label: 'ทั้งหมดทุกช่วงเวลา' };
    }
    if (r === 'today') {
      return { range: 'today', cutoffMs: getBangkokTodayCutoffMs(nowMs), untilMs: 0, days: 1, label: 'เฉพาะวันนี้' };
    }
    if (r === '24h') {
      return { range: '24h', cutoffMs: nowMs - 24 * 3600 * 1000, untilMs: 0, days: 1, label: '24 ชั่วโมงล่าสุด' };
    }
    if (r === '7d') {
      return { range: '7d', cutoffMs: nowMs - 7 * 86400 * 1000, untilMs: 0, days: 7, label: '7 วันล่าสุด' };
    }
    if (r === '15d') {
      return { range: '15d', cutoffMs: nowMs - 15 * 86400 * 1000, untilMs: 0, days: 15, label: '15 วันล่าสุด' };
    }
    if (r === '30d') {
      return { range: '30d', cutoffMs: nowMs - 30 * 86400 * 1000, untilMs: 0, days: 30, label: '30 วันล่าสุด' };
    }
    if (r === 'custom' || rawWindow.fromDate || rawWindow.toDate || typeof rawWindow.cutoffMs === 'number') {
      const cutoffMs = Number(rawWindow.cutoffMs) || 0;
      const untilMs = Number(rawWindow.untilMs) || 0;
      const days =
        cutoffMs > 0
          ? Math.max(1, Math.ceil((Math.max(nowMs, untilMs || nowMs) - cutoffMs) / 86400000))
          : 3650;
      return {
        range: r || 'custom',
        cutoffMs,
        untilMs,
        days,
        label: rawWindow.label || (cutoffMs === 0 ? 'ทั้งหมดทุกช่วงเวลา' : 'ตามช่วงวันที่ที่เลือก')
      };
    }
  }

  if (safeDays >= 3650) {
    return { range: 'all', cutoffMs: 0, untilMs: 0, days: 3650, label: 'ทั้งหมดทุกช่วงเวลา' };
  }
  return {
    range: safeDays + 'd',
    cutoffMs: nowMs - safeDays * 86400 * 1000,
    untilMs: 0,
    days: safeDays,
    label: 'ย้อนหลัง ' + safeDays + ' วัน'
  };
}

function setupAlarm(enabled) {
  chrome.alarms.clear('gplus-sync-alarm', () => {
    if (enabled) {
      chrome.alarms.create('gplus-sync-alarm', {
        delayInMinutes: 1,
        periodInMinutes: 1
      });
    }
  });
}

async function ensureAlarmRunning() {
  try {
    const cfg = await getConfig();
    if (!cfg.autoEnabled) return false;
    const existing = await new Promise((resolve) => {
      try {
        chrome.alarms.get('gplus-sync-alarm', (a) => resolve(a || null));
      } catch (_e) {
        resolve(null);
      }
    });
    if (!existing || !existing.periodInMinutes) {
      setupAlarm(true);
      return true;
    }
    return false;
  } catch (_e) {
    return false;
  }
}

void ensureAlarmRunning();

const BRIDGE_INJECT_URL_PATTERNS = Array.from(
  new Set(
    [
      'https://aistudio.google.com/*',
      'https://*.run.app/*',
      'https://*.vercel.app/*',
      'https://*.web.app/*',
      'https://*.usercontent.goog/*',
      'https://*.googleusercontent.com/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
      DEFAULT_CONFIG.serverUrl ? DEFAULT_CONFIG.serverUrl + '/*' : ''
    ].filter(Boolean)
  )
);

async function injectBridgeIntoOpenWebTabs() {
  if (!chrome.tabs || !chrome.tabs.query || !chrome.scripting || !chrome.scripting.executeScript) {
    return;
  }
  try {
    const matchedTabs = await chrome.tabs.query({ url: BRIDGE_INJECT_URL_PATTERNS });
    await Promise.all(
      (matchedTabs || []).map((t) => {
        if (!t || !t.id) return Promise.resolve();
        return chrome.scripting
          .executeScript({
            target: { tabId: t.id, allFrames: true },
            files: ['bridge.js']
          })
          .catch(() => {});
      })
    );
  } catch (_e) {}
}

chrome.runtime.onInstalled.addListener(async (details) => {
  void injectBridgeIntoOpenWebTabs();
  await cleanupAllOwnedScraperSessions();
  const stored = await chrome.storage.local.get(['frequencyMinutes', 'historyDays', 'autoEnabled']);
  const nextCfg = {
    serverUrl: DEFAULT_CONFIG.serverUrl,
    extensionToken: DEFAULT_CONFIG.extensionToken,
    frequencyMinutes: Number(stored.frequencyMinutes) || DEFAULT_CONFIG.frequencyMinutes,
    historyDays: Math.max(1, Math.min(3650, Number(stored.historyDays) || DEFAULT_CONFIG.historyDays)),
    autoEnabled: stored.autoEnabled !== undefined ? Boolean(stored.autoEnabled) : true,
    syncState: 'idle',
    syncProgress: ''
  };
  await chrome.storage.local.set(nextCfg);
  setupAlarm(nextCfg.autoEnabled);
  if (nextCfg.autoEnabled && (details.reason === 'install' || details.reason === 'update')) {
    setTimeout(() => {
      runScheduledSync(false).catch(() => {});
    }, 4000);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  void injectBridgeIntoOpenWebTabs();
  await cleanupAllOwnedScraperSessions();
  const cfg = await getConfig();
  await chrome.storage.local.set({ syncState: 'idle', syncProgress: '' });
  setupAlarm(cfg.autoEnabled);
  if (cfg.autoEnabled) {
    setTimeout(() => {
      runScheduledSync(false).catch(() => {});
    }, 5000);
  }
});

async function runPendingPostSyncs() {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.extensionToken) {
    return { skipped: true };
  }
  const data = await fetchWithRetry(cfg, '/api/extension/groups', { method: 'GET' });
  const pending = Array.isArray(data && data.pendingPostSyncs) ? data.pendingPostSyncs : [];
  if (pending.length === 0) {
    return { skipped: true, processed: 0 };
  }
  const stored = await chrome.storage.local.get(['processedManualPostSyncs']);
  const processedMap =
    stored && stored.processedManualPostSyncs && typeof stored.processedManualPostSyncs === 'object'
      ? { ...stored.processedManualPostSyncs }
      : {};
  const nowMs = Date.now();
  for (const [k, v] of Object.entries(processedMap)) {
    const ts = Date.parse(String(v || ''));
    if (!Number.isFinite(ts) || nowMs - ts > 7 * 24 * 60 * 60 * 1000) {
      delete processedMap[k];
    }
  }
  const nextItem = pending.find(
    (item) => item && item.postId && item.requestedAt && processedMap[item.postId] !== item.requestedAt
  );
  if (!nextItem) {
    return { skipped: true, processed: 0 };
  }
  processedMap[nextItem.postId] = nextItem.requestedAt;
  const entries = Object.entries(processedMap);
  const trimmedMap =
    entries.length > 100 ? Object.fromEntries(entries.slice(entries.length - 100)) : processedMap;
  await chrome.storage.local.set({ processedManualPostSyncs: trimmedMap });
  // Run in isolated parallel lane so manual/Viewer single-post requests never wait behind feed syncs
  void runDedicatedSinglePostCommentSync(nextItem.postId).catch(() => {});
  return { ok: true, processed: 1, postId: nextItem.postId };
}

async function runPendingRemoteQueueWhenAutoOff() {
  if (isSyncRunning && syncStartedAtMs && Date.now() - syncStartedAtMs <= SYNC_STALE_MS) {
    return { skipped: true };
  }
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.extensionToken) return { skipped: true };
  const data = await fetchWithRetry(cfg, '/api/extension/groups', { method: 'GET' });
  const nowMs = Date.now();
  const syncAllReqMs =
    data.settings && data.settings.syncAllRequestedAt
      ? Date.parse(data.settings.syncAllRequestedAt)
      : 0;
  const hasQueuedGroup = (data.groups || []).some((g) => {
    if (!g || g.status !== 'active') return false;
    const lastMs = g.lastScrapedAt ? Date.parse(g.lastScrapedAt) : 0;
    const reqMs = g.forceSyncRequestedAt ? Date.parse(g.forceSyncRequestedAt) : 0;
    if (reqMs && nowMs - reqMs <= 6 * 60 * 60 * 1000 && (!lastMs || reqMs > lastMs)) return true;
    if (syncAllReqMs && nowMs - syncAllReqMs <= 2 * 60 * 60 * 1000 && (!lastMs || syncAllReqMs > lastMs)) return true;
    return false;
  });
  if (hasQueuedGroup) {
    return await runScheduledSync(false);
  }
  const watchReqStr = data.settings && data.settings.watchlistForceRequestedAt;
  if (watchReqStr) {
    const stored = await chrome.storage.local.get(['processedRemoteWatchlistAt']);
    const watchReqMs = Date.parse(watchReqStr);
    if (
      Number.isFinite(watchReqMs) &&
      nowMs - watchReqMs <= 30 * 60 * 1000 &&
      stored.processedRemoteWatchlistAt !== watchReqStr
    ) {
      await chrome.storage.local.set({ processedRemoteWatchlistAt: watchReqStr });
      return await runWatchlistSync(false, null, null, false);
    }
  }
  return { skipped: true };
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'gplus-sync-alarm') {
    const cfg = await getConfig();
    // Always pick up explicit manual/Viewer single-post comment requests even if auto-sync is off or feed sync is running
    try {
      await runPendingPostSyncs();
    } catch (_e) {}
    if (!cfg.autoEnabled) {
      try {
        await runPendingRemoteQueueWhenAutoOff();
      } catch (_e) {}
      return;
    }
    // Always prioritize scheduled/queued group feed scans FIRST so new posts stay fresh and pinned posts never starve group cycles
    let schedAborted = false;
    try {
      const schedRes = await runScheduledSync(false);
      schedAborted = Boolean(schedRes && schedRes.aborted);
    } catch (_e) {}
    if (!schedAborted) {
      try {
        await runWatchlistSync(false, null, null, false);
      } catch (_e) {}
    }
  }
});

function isValidServerOrigin(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch (_e) {
    return false;
  }
}

function parseNumericFbId(rawId) {
  if (!rawId || typeof rawId !== 'string') return null;
  const clean = rawId.replace(/^r_/, '').trim();
  if (!/^\\d{6,25}$/.test(clean)) return null;
  try {
    return BigInt(clean);
  } catch (_e) {
    return null;
  }
}

function compareNumericIdsDesc(idA, idB) {
  const a = parseNumericFbId(idA);
  const b = parseNumericFbId(idB);
  if (a !== null && b !== null && a !== b) {
    return b > a ? 1 : -1;
  }
  return 0;
}

function compareCommentsTimelineDesc(a, b) {
  const ta = Date.parse(a.createdAt) || 0;
  const tb = Date.parse(b.createdAt) || 0;
  const aPrec = Number(a.timestampPrecision) || (a.hasParsedTimestamp ? 2 : 0);
  const bPrec = Number(b.timestampPrecision) || (b.hasParsedTimestamp ? 2 : 0);
  // If both are coarse relative timestamps within 2 minutes of each other, use deterministic FB ID order
  if (aPrec <= 1 && bPrec <= 1 && Math.abs(tb - ta) <= 120000) {
    const idCmp = compareNumericIdsDesc(a.commentId, b.commentId);
    if (idCmp !== 0) return idCmp;
  }
  if (tb !== ta) return tb - ta;
  const idCmp = compareNumericIdsDesc(a.commentId, b.commentId);
  if (idCmp !== 0) return idCmp;
  return (Number(b.domOrder) || 0) - (Number(a.domOrder) || 0);
}

function comparePostsTimelineDesc(a, b) {
  const ta = Date.parse(a.postedAt) || 0;
  const tb = Date.parse(b.postedAt) || 0;
  const aPrec = Number(a.timestampPrecision) || (a.hasParsedTimestamp ? 2 : 0);
  const bPrec = Number(b.timestampPrecision) || (b.hasParsedTimestamp ? 2 : 0);
  if (aPrec <= 1 && bPrec <= 1 && Math.abs(tb - ta) <= 120000) {
    const idCmp = compareNumericIdsDesc(a.postId, b.postId);
    if (idCmp !== 0) return idCmp;
  }
  if (tb !== ta) return tb - ta;
  const idCmp = compareNumericIdsDesc(a.postId, b.postId);
  if (idCmp !== 0) return idCmp;
  return (Number(a.feedOrder) || 0) - (Number(b.feedOrder) || 0);
}

function isPlaceholderAuthor(name) {
  if (!name || typeof name !== 'string') return true;
  const t = name.trim();
  if (!t) return true;
  return (
    t === 'สมาชิกกลุ่ม/เพจ Facebook' ||
    t === 'ผู้แสดงความคิดเห็น' ||
    /ตัวบ่งชี้สถานะออนไลน์|กำลังใช้งาน|Active status|ติดตามกลับ|Follow back/i.test(t)
  );
}

function sendMessageToTab(tabId, message, frameId) {
  return new Promise((resolve) => {
    try {
      const cb = (resp) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(resp || null);
      };
      if (typeof frameId === 'number') {
        chrome.tabs.sendMessage(tabId, message, { frameId }, cb);
      } else {
        chrome.tabs.sendMessage(tabId, message, cb);
      }
    } catch (_e) {
      resolve(null);
    }
  });
}

async function fetchViaOpenTabFrame(cfg, apiPath, options) {
  const method = (options && options.method) || 'GET';
  const bodyStr = options && options.body ? String(options.body) : '';
  const storedMeta = await chrome.storage.local.get(['bridgeTabId', 'bridgeFrameId']);
  const allTabs = await chrome.tabs.query({});

  const isFbOrInternal = (url) =>
    !url ||
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.includes('facebook.com/');

  const scoreTab = (t) => {
    if (!t || !t.id || isFbOrInternal(t.url)) return -1;
    let score = 0;
    if (t.url.startsWith(cfg.serverUrl)) score += 500;
    if (storedMeta.bridgeTabId && t.id === storedMeta.bridgeTabId) score += 100;
    if (
      t.url.includes('.run.app/') ||
      t.url.includes('.vercel.app/') ||
      t.url.includes('.usercontent.goog/') ||
      t.url.startsWith('http://localhost') ||
      t.url.startsWith('http://127.0.0.1')
    ) {
      score += 60;
    }
    if (t.url.startsWith('https://aistudio.google.com/')) score += 50;
    if (t.active) score += 10;
    return score;
  };

  const candidateTabs = allTabs
    .map((t) => ({ tab: t, score: scoreTab(t) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.tab);

  const sawCandidateTab = candidateTabs.length > 0;
  let sawAuthRedirect = false;
  let sawTokenMismatch = false;
  let lastServerError = null;
  const reqTimeoutMs = apiPath.startsWith('/api/ingest')
    ? 45000
    : apiPath.startsWith('/api/extension/report-failure')
      ? 10000
      : 28000;

  const handleProxyResult = async (val, tabId) => {
    if (!val || typeof val !== 'object') return { handled: false };
    if (val.refreshedToken && typeof val.refreshedToken === 'string') {
      cfg.extensionToken = val.refreshedToken;
      await chrome.storage.local.set({ extensionToken: val.refreshedToken }).catch(() => {});
    }
    if (val.ct && val.ct.includes('application/json')) {
      let parsed;
      try {
        parsed = JSON.parse(val.text);
      } catch (_e) {
        return { handled: false };
      }
      if (val.ok) {
        if (val.origin && isValidServerOrigin(val.origin) && val.origin !== cfg.serverUrl) {
          cfg.serverUrl = val.origin;
          await chrome.storage.local.set({ serverUrl: val.origin, bridgeTabId: tabId }).catch(() => {});
        } else if (tabId) {
          await chrome.storage.local.set({ bridgeTabId: tabId }).catch(() => {});
        }
        return { handled: true, data: parsed };
      }
      if (val.status === 401) {
        sawTokenMismatch = true;
        return { handled: false };
      }
      if (val.status === 400 || val.status === 413 || val.status === 422) {
        const err = new Error(parsed.error || 'HTTP ' + val.status);
        err.isHttpClientError = true;
        throw err;
      }
      if (val.status >= 500 || val.status === 429) {
        const err = new Error(parsed.error || 'HTTP ' + val.status);
        err.isRetryableServerError = true;
        lastServerError = err;
        throw err;
      }
      return { handled: false };
    }
    if (val.error && val.status === 0) {
      lastServerError = new Error(String(val.error));
    }
    if (val.isGplusFrame) {
      sawAuthRedirect = true;
    }
    return { handled: false };
  };

  for (const tab of candidateTabs) {
    const bridgePayload = {
      type: 'PROXY_API_FETCH',
      targetOrigin: cfg.serverUrl,
      apiPath,
      method,
      extensionToken: cfg.extensionToken,
      body: bodyStr
    };
    const preferredFrameId =
      storedMeta.bridgeTabId === tab.id && typeof storedMeta.bridgeFrameId === 'number'
        ? storedMeta.bridgeFrameId
        : undefined;
    let bridgeResp = await sendMessageToTab(tab.id, bridgePayload, preferredFrameId);
    if (!bridgeResp && preferredFrameId !== undefined) {
      bridgeResp = await sendMessageToTab(tab.id, bridgePayload);
    }
    if (bridgeResp) {
      const outcome = await handleProxyResult(bridgeResp, tab.id);
      if (outcome.handled) return outcome.data;
    }

    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: async (targetOrigin, reqPath, reqMethod, token, payloadStr, timeoutMs) => {
          const origin = window.location.origin;
          const title = document.title || '';
          const isGplusTitle = title.includes('G-PLUS');
          const isExactOrigin = origin === targetOrigin;
          const isGplusApp =
            isGplusTitle &&
            (origin.endsWith('.run.app') ||
              origin.endsWith('.vercel.app') ||
              origin.endsWith('.usercontent.goog') ||
              origin.startsWith('http://localhost') ||
              origin.startsWith('http://127.0.0.1'));
          if (!isExactOrigin && !isGplusApp) return null;

          const headers = { 'X-Extension-Token': token };
          if (payloadStr) headers['Content-Type'] = 'application/json';
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs || 28000);
          try {
            const res = await fetch(reqPath, {
              method: reqMethod,
              credentials: 'include',
              headers,
              body: payloadStr || undefined,
              signal: controller.signal
            });
            const ct = res.headers.get('content-type') || '';
            const text = await res.text();
            return {
              ok: res.ok,
              status: res.status,
              ct,
              text,
              origin,
              isGplusFrame: isGplusTitle
            };
          } catch (err) {
            return {
              ok: false,
              status: 0,
              ct: '',
              text: '',
              error: err && err.name === 'AbortError' ? 'การเชื่อมต่อระบบหลังบ้านใช้เวลานานเกินกำหนด (Timeout)' : (err && err.message) || 'fetch failed',
              origin,
              isGplusFrame: isGplusTitle
            };
          } finally {
            clearTimeout(timer);
          }
        },
        args: [cfg.serverUrl, apiPath, method, cfg.extensionToken, bodyStr, reqTimeoutMs]
      });

      for (const frameRes of results || []) {
        const val = frameRes && frameRes.result;
        if (!val) continue;
        const outcome = await handleProxyResult(val, tab.id);
        if (outcome.handled) return outcome.data;
      }
    } catch (e) {
      if (e && (e.isHttpClientError || e.isRetryableServerError)) throw e;
    }
  }

  if (lastServerError) {
    throw lastServerError;
  }
  if (sawTokenMismatch) {
    const tokenErr = new Error(
      'Extension Token ไม่ตรงกับเซิร์ฟเวอร์ กรุณารีเฟรชแท็บเว็บ G-PLUS (ที่ล็อกอินแล้ว) 1 ครั้ง หรือดาวน์โหลด Chrome Extension v2.2.21 ใหม่'
    );
    tokenErr.isHttpClientError = true;
    throw tokenErr;
  }
  if (!sawCandidateTab) {
    throw new Error(
      'ไม่พบแท็บเว็บ G-PLUS ที่เปิดอยู่ (กรุณาเปิดหน้าเว็บ G-PLUS ค้างไว้ 1 แท็บใน Chrome นี้)'
    );
  }
  if (sawAuthRedirect) {
    throw new Error(
      'เซสชันแท็บเว็บ G-PLUS หมดอายุหรือยังไม่ผ่านหน้ายืนยันตัวตน กรุณารีเฟรชแท็บเว็บ G-PLUS 1 ครั้ง'
    );
  }
  throw new Error(
    'ไม่สามารถเชื่อมต่อ G-PLUS Server (กรุณาเปิดแท็บเว็บ G-PLUS ค้างไว้ 1 แท็บใน Chrome นี้แล้วรีเฟรช 1 ครั้ง)'
  );
}

async function apiFetch(cfg, apiPath, options = {}) {
  const fullUrl = cfg.serverUrl + apiPath;
  const headers = {
    ...(options.headers || {}),
    'X-Extension-Token': cfg.extensionToken
  };
  const timeoutMs = apiPath.startsWith('/api/ingest')
    ? 45000
    : apiPath.startsWith('/api/extension/report-failure')
      ? 10000
      : 28000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(fullUrl, {
      ...options,
      headers,
      credentials: 'include',
      signal: controller.signal
    });
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json();
      if (res.ok) return data;
      // Only 401/403/404 fall through to open tab frame bridge; 400/413/422 & 5xx/429 surface real server errors
      const err = new Error(data.error || 'HTTP ' + res.status);
      if (res.status === 400 || res.status === 413 || res.status === 422) {
        err.isHttpClientError = true;
      } else if (res.status >= 500 || res.status === 429) {
        err.isRetryableServerError = true;
      }
      throw err;
    }
  } catch (err) {
    if (err && (err.isHttpClientError || err.isRetryableServerError)) throw err;
  } finally {
    clearTimeout(timer);
  }

  return await fetchViaOpenTabFrame(cfg, apiPath, options);
}

async function fetchWithRetry(cfg, apiPath, options, maxRetries = 4) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await apiFetch(cfg, apiPath, options);
    } catch (err) {
      lastError = err;
      if (err && err.isHttpClientError) break;
    }
    if (attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, Math.min(5000, 1200 * attempt)));
    }
  }
  throw lastError;
}

async function reportFailure(cfg, groupId, groupName, errorMessage) {
  try {
    await apiFetch(cfg, '/api/extension/report-failure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupId, groupName, errorMessage })
    });
  } catch (e) {
    // Non-fatal telemetry: use warn so Chrome MV3 doesn't flag a red Errors badge on transient timeouts
    console.warn('Failed to report failure to G-PLUS:', e && e.message ? e.message : e);
  }
}

async function isTabAlive(tabId) {
  if (!tabId) return false;
  try {
    const tab = await chrome.tabs.get(tabId);
    return Boolean(tab && tab.id);
  } catch (_e) {
    return false;
  }
}

async function ensureContentScript(tabId) {
  const check = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => typeof window.__gplusExtractGroupPosts === 'function' && window.__gplusVersion === '2.2.21'
  });
  const ready = check && check[0] && check[0].result;
  if (!ready) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
  }
}

async function waitInitialFeed(tabId, isSinglePost = false, shouldAbort = null) {
  const startedAt = Date.now();
  const deadline = startedAt + (isSinglePost ? 16000 : 20000);
  let nudged = false;
  let firstSeenAt = 0;
  let loginSeenSince = 0;

  while (Date.now() < deadline) {
    throwIfAborted(shouldAbort);
    let snap = null;
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        func: (singlePostMode, doNudge) => {
          // Count actual post cards (NOT raw post links inside 1 card) including Buy/Sell, shared, photo & Page timeline cards
          const cardSelector = singlePostMode
            ? '[aria-posinset], [data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [data-pagelet*="FeedUnit"], [role="main"] [role="article"], [data-ad-rendering-role="story_message"]'
            : '[aria-posinset], [data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [data-pagelet*="FeedUnit"], [role="feed"] > div, [data-pagelet="GroupFeed"] > div, [data-pagelet="ProfileTimeline"] > div, [role="main"] [role="article"]';
          const rawCards = Array.from(document.querySelectorAll(cardSelector));
          const distinctCards = rawCards.filter((el) => {
            const aria = (el.getAttribute && el.getAttribute('aria-label')) || '';
            if (/ความคิดเห็น|ความเห็น|Comment|ตอบกลับ|Reply/i.test(aria) && el.getAttribute('role') === 'article') return false;
            return Boolean(
              el.querySelector(
                '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="multi_permalinks="], a[href*="/photo"], a[href*="/videos/"], a[href*="/reel/"], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], a[href*="/share/"]'
              ) || el.getAttribute('data-ad-rendering-role') === 'story_message'
            );
          });
          const postCount = distinctCards.length;
          const hasFeed = Boolean(
            document.querySelector('[role="feed"], [data-pagelet="GroupFeed"], [data-pagelet="ProfileTimeline"]')
          );
          const hasDialog = Boolean(
            document.querySelector(
              '[role="dialog"] [data-ad-rendering-role="story_message"], [role="dialog"] a[href*="comment_id="], [role="dialog"] [aria-label*="ความคิดเห็น"], [role="dialog"] [aria-label*="Comment"]'
            )
          );
          const hasCommentsMounted = Boolean(
            document.querySelector(
              'a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label*="ความคิดเห็นจาก"], [aria-label*="ความคิดเห็นของ"], [aria-label*="ความเห็นของ"], [aria-label*="การตอบกลับ"], [aria-label*="Comment by"]'
            )
          );
          const hasLogin = Boolean(document.querySelector('form[action*="login"], input[name="pass"], #login_form'));
          if (doNudge) {
            try {
              window.scrollBy(0, 360);
              window.dispatchEvent(new Event('scroll'));
            } catch (_e) {}
          }
          return { postCount, hasFeed, hasDialog, hasCommentsMounted, hasLogin };
        },
        args: [Boolean(isSinglePost), !nudged && Date.now() > deadline - (isSinglePost ? 12000 : 15000)]
      });
      snap = res && res[0] && res[0].result;
      if (!nudged && Date.now() > deadline - (isSinglePost ? 12000 : 15000)) {
        nudged = true;
      }
    } catch (_e) {
      if (Date.now() - startedAt < 2500) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      break;
    }

    if (!snap) break;
    // Public pages/groups often render a floating login bar even while posts/feed are visible — NEVER abort while feed/posts/dialog exist!
    const hasAnyRealContent = snap.postCount > 0 || snap.hasDialog || snap.hasCommentsMounted || snap.hasFeed;
    if (snap.hasLogin && !hasAnyRealContent) {
      if (!loginSeenSince) loginSeenSince = Date.now();
      if (Date.now() - loginSeenSince >= 5500) break;
    } else {
      loginSeenSince = 0;
    }

    if (isSinglePost) {
      if ((snap.postCount >= 1 || snap.hasDialog) && !firstSeenAt) {
        firstSeenAt = Date.now();
      }
      if (snap.hasCommentsMounted && (snap.postCount >= 1 || snap.hasDialog)) {
        await new Promise((r) => setTimeout(r, 150));
        break;
      }
      if (firstSeenAt && Date.now() - firstSeenAt >= 1800) break;
    } else {
      if (snap.postCount >= 3 || snap.hasDialog) break;
      if (snap.postCount >= 1) {
        if (!firstSeenAt) firstSeenAt = Date.now();
        if (Date.now() - firstSeenAt >= 1600) break;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (!isSinglePost) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          try { window.scrollTo(0, 0); } catch (_e) {}
        }
      });
    } catch (_e) {}
  }
  await new Promise((r) => setTimeout(r, isSinglePost ? 160 : 200));
}

function mergeScrapedComments(existingComments, incomingComments) {
  const commentMap = new Map();
  for (const c of existingComments || []) commentMap.set(c.commentId, c);
  for (const c of incomingComments || []) {
    const prev = commentMap.get(c.commentId);
    if (prev) {
      const prevPrec = Number(prev.timestampPrecision) || (prev.hasParsedTimestamp ? 2 : 0);
      const nextPrec = Number(c.timestampPrecision) || (c.hasParsedTimestamp ? 2 : 0);
      const preferIncomingTs =
        (c.hasParsedTimestamp && !prev.hasParsedTimestamp) ||
        nextPrec > prevPrec ||
        (nextPrec === prevPrec && c.hasParsedTimestamp && c.createdAt !== prev.createdAt && nextPrec >= 2);
      commentMap.set(c.commentId, {
        ...prev,
        ...c,
        authorName: !isPlaceholderAuthor(c.authorName) ? c.authorName : prev.authorName,
        content:
          c.content && (!prev.content || c.content.length >= prev.content.length)
            ? c.content
            : prev.content,
        createdAt: preferIncomingTs ? c.createdAt : prev.createdAt,
        hasParsedTimestamp: Boolean(c.hasParsedTimestamp || prev.hasParsedTimestamp),
        timestampPrecision: Math.max(prevPrec, nextPrec),
        domOrder: typeof prev.domOrder === 'number' ? prev.domOrder : c.domOrder,
        mediaUrls: Array.from(new Set([...(prev.mediaUrls || []), ...(c.mediaUrls || [])])).slice(0, 12),
        stickerUrls: Array.from(new Set([...(prev.stickerUrls || []), ...(c.stickerUrls || [])])).slice(0, 10),
        stickerLabels: Array.from(new Set([...(prev.stickerLabels || []), ...(c.stickerLabels || [])])).slice(0, 10)
      });
    } else {
      commentMap.set(c.commentId, c);
    }
  }
  return Array.from(commentMap.values()).sort(compareCommentsTimelineDesc);
}

async function runExpandRounds(tabId, maxRounds, allowModalToggle, scrollToButtons = false, shouldAbort = null) {
  let lastProgressSig = '';
  let idleAfterClick = 0;
  let totalClickedAny = 0;
  let waitingForMenuSince = 0;
  let menuWaitPolls = 0;
  let lastActionWasExpand = false;
  let asyncWaitRetries = 0;

  for (let expRound = 0; expRound < maxRounds; expRound++) {
    throwIfAborted(shouldAbort);
    const skipFilterTriggers = waitingForMenuSince > 0 && menuWaitPolls < 6;
    const expRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (allowToggle, doScrollBtns, skipTrig) =>
        window.__gplusExpandComments
          ? window.__gplusExpandComments(allowToggle, doScrollBtns, skipTrig)
          : { clicked: 0, clickedExpand: 0, clickedSeeMore: 0, sig: '', switchedFilter: false, openedFilterMenu: false, hasBusy: false },
      args: [Boolean(allowModalToggle), Boolean(scrollToButtons), Boolean(skipFilterTriggers)]
    });
    const out = (expRes && expRes[0] && expRes[0].result) || {
      clicked: 0,
      clickedExpand: 0,
      clickedSeeMore: 0,
      sig: '',
      switchedFilter: false,
      openedFilterMenu: false,
      dismissedDialogs: 0,
      hasBusy: false
    };
    const clickedCount = typeof out === 'number' ? out : Number(out.clicked) || 0;
    const clickedExpand = Number(out.clickedExpand) || 0;
    const sig = typeof out === 'object' && out ? String(out.sig || '') : '';
    const switchedFilter = Boolean(typeof out === 'object' && out && out.switchedFilter);
    const openedFilterMenu = Boolean(typeof out === 'object' && out && out.openedFilterMenu);
    const dismissedDialogs = Number(typeof out === 'object' && out && out.dismissedDialogs) || 0;
    const hasBusy = Boolean(typeof out === 'object' && out && out.hasBusy);

    if (dismissedDialogs > 0 && clickedCount === 0) {
      await new Promise((r) => setTimeout(r, 380));
      continue;
    }

    if (openedFilterMenu) {
      waitingForMenuSince = Date.now();
      menuWaitPolls = 0;
      totalClickedAny += clickedCount;
      await new Promise((r) => setTimeout(r, 480));
      continue;
    }

    if (switchedFilter) {
      waitingForMenuSince = 0;
      menuWaitPolls = 0;
      lastActionWasExpand = true;
      asyncWaitRetries = 0;
      totalClickedAny += clickedCount;
      await new Promise((r) => setTimeout(r, 1400));
      continue;
    }

    if (clickedCount === 0) {
      if (waitingForMenuSince > 0 && menuWaitPolls < 10) {
        menuWaitPolls++;
        await new Promise((r) => setTimeout(r, 380));
        continue;
      }
      waitingForMenuSince = 0;
      menuWaitPolls = 0;
      // Throttled background windows often take 600-1800ms for GraphQL comment/reply batches to mount without a progressbar
      const maxWaits = hasBusy ? 8 : 4;
      if ((lastActionWasExpand || hasBusy) && asyncWaitRetries < maxWaits) {
        asyncWaitRetries++;
        await new Promise((r) => setTimeout(r, hasBusy ? 600 : 480));
        continue;
      }
      break;
    }

    waitingForMenuSince = 0;
    menuWaitPolls = 0;
    asyncWaitRetries = 0;
    lastActionWasExpand = clickedExpand > 0;
    totalClickedAny += clickedCount;
    if (sig && sig === lastProgressSig) {
      idleAfterClick++;
      if (idleAfterClick >= 12) break;
    } else {
      idleAfterClick = 0;
    }
    lastProgressSig = sig;
    const delayMs = clickedExpand === 0 ? 150 : idleAfterClick >= 2 ? 750 : 380;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return totalClickedAny;
}

function extractTargetIdentityFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return { kind: 'unknown', targetId: '' };
  try {
    const u = new URL(rawUrl.trim());
    if (!u.hostname.includes('facebook.com')) return { kind: 'unknown', targetId: '' };
    const grpMatch = u.pathname.match(/\\/groups\\/([^/?#]+)/i);
    if (grpMatch && grpMatch[1]) {
      const seg = grpMatch[1].trim();
      if (/^(?:feed|discover|joins|notifications|search)$/i.test(seg)) {
        return { kind: 'unknown', targetId: '' };
      }
      return { kind: 'group', targetId: seg };
    }
    const profileId = u.searchParams.get('id');
    if (u.pathname.includes('/profile.php') && profileId) {
      return { kind: 'page', targetId: profileId.trim() };
    }
    const peopleMatch = u.pathname.match(/^\\/people\\/[^/?#]+\\/(\\d+)(?:\\/|$)/i);
    if (peopleMatch && peopleMatch[1]) {
      return { kind: 'page', targetId: peopleMatch[1].trim() };
    }
    const pageMatch = u.pathname.match(/^\\/([^/?#]+)/);
    if (pageMatch && pageMatch[1]) {
      const seg = pageMatch[1].trim();
      const reserved = [
        'groups', 'posts', 'photo.php', 'photo', 'watch', 'reel', 'video', 'share',
        'hashtag', 'search', 'events', 'marketplace', 'gaming', 'stories',
        'permalink.php', 'plugins', 'login', 'help', 'policies', 'privacy', 'people'
      ];
      if (reserved.indexOf(seg.toLowerCase()) === -1) {
        return { kind: 'page', targetId: seg };
      }
    }
  } catch (_e) {}
  return { kind: 'unknown', targetId: '' };
}

function extractPostOwnerGroupKeyFromUrl(postUrl) {
  if (!postUrl || typeof postUrl !== 'string') return '';
  try {
    const u = new URL(postUrl.trim());
    if (!u.hostname.includes('facebook.com')) return '';
    const m = u.pathname.match(/\\/groups\\/([^/?#]+)\\/(?:posts|permalink)\\/[^/?#]+/i);
    if (m && m[1]) return m[1].trim();
  } catch (_e) {
    const m = String(postUrl).match(/\\/groups\\/([^/?#]+)\\/(?:posts|permalink)\\/[^/?#]+/i);
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

function extractPostIdFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const grpPost = rawUrl.match(/\\/groups\\/[^/]+\\/(?:posts|permalink)\\/([^/?&#]+)/i);
  if (grpPost && grpPost[1]) return grpPost[1];
  const commercePost = rawUrl.match(/\\/(?:commerce\\/listing|marketplace\\/item)\\/([^/?&#]+)/i);
  if (commercePost && commercePost[1]) return commercePost[1];
  const pagePost = rawUrl.match(/\\/(?:posts|videos|reel|watch)\\/([^/?&#]+)/i);
  if (pagePost && pagePost[1]) return pagePost[1];
  const sharePost = rawUrl.match(/\\/share\\/(?:p|r|v)\\/([^/?&#]+)/i);
  if (sharePost && sharePost[1]) return sharePost[1];
  const qMatch = rawUrl.match(/[?&](?:story_fbid|multi_permalinks|fbid|v)=([^&#]+)/i);
  if (qMatch && qMatch[1]) return qMatch[1];
  const setMatch = rawUrl.match(/[?&]set=(?:pcb|gm|a)\\.([^&#]+)/i);
  if (setMatch && setMatch[1]) return setMatch[1];
  return '';
}

function buildGroupKeySet(group, knownGroups) {
  const keys = new Set();
  if (group && group.groupId) keys.add(String(group.groupId).trim().toLowerCase());
  if (group && group.url) {
    const ident = extractTargetIdentityFromUrl(group.url);
    if (ident.targetId) keys.add(ident.targetId.toLowerCase());
  }
  const forbidden = new Set();
  for (const g of knownGroups || []) {
    if (!g) continue;
    const gIdLower = String(g.groupId || '').trim().toLowerCase();
    const uIdent = extractTargetIdentityFromUrl(g.url || '');
    const uLower = (uIdent.targetId || '').toLowerCase();
    const isSameGroup = (gIdLower && keys.has(gIdLower)) || (uLower && keys.has(uLower));
    if (isSameGroup) {
      if (gIdLower) keys.add(gIdLower);
      if (uLower) keys.add(uLower);
    } else {
      if (gIdLower) forbidden.add(gIdLower);
      if (uLower) forbidden.add(uLower);
    }
  }
  return { allowedKeys: keys, forbiddenKeys: forbidden };
}

function urlMatchesNavigationTarget(curUrl, prevUrl, targetUrl, expectedIds, forbiddenIds, sawLoading) {
  if (!curUrl || !curUrl.includes('facebook.com/') || curUrl.startsWith('about:')) return false;

  const isTargetSinglePost = isDeepFetchablePostUrl(targetUrl);
  if (isTargetSinglePost) {
    const targetPid = extractPostIdFromUrl(targetUrl);
    const curPid = extractPostIdFromUrl(curUrl);
    const expList = Array.isArray(expectedIds) ? expectedIds.filter(Boolean).map(String) : [];
    if (!sawLoading && prevUrl && curUrl === prevUrl) return false;
    if (targetPid && (curPid === targetPid || curUrl.includes(targetPid))) return true;
    if (expList.some((eid) => curUrl.includes(eid))) return true;
    // Never treat a redirect to a different post ID as a valid navigation to the target post
    if (targetPid && curPid && curPid !== targetPid) {
      const bothNum = /^\\d{6,}$/.test(targetPid) && /^\\d{6,}$/.test(curPid);
      const bothPfbid = /^pfbid/i.test(targetPid) && /^pfbid/i.test(curPid);
      if (bothNum || bothPfbid) return false;
    }
    return Boolean(!targetPid && sawLoading && curUrl !== prevUrl && isDeepFetchablePostUrl(curUrl));
  }

  const targetIdent = extractTargetIdentityFromUrl(targetUrl);
  const curIdent = extractTargetIdentityFromUrl(curUrl);
  const prevIdent = extractTargetIdentityFromUrl(prevUrl);

  const expectedSet = new Set(
    (expectedIds || []).map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
  );
  if (targetIdent.targetId) expectedSet.add(targetIdent.targetId.toLowerCase());
  const forbiddenSet = new Set(
    (forbiddenIds || []).map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
  );

  const curIdLower = (curIdent.targetId || '').toLowerCase();
  const prevIdLower = (prevIdent.targetId || '').toLowerCase();

  if (targetIdent.kind === 'group') {
    if (curIdent.kind !== 'group' || !curIdLower) return false;
    if (!sawLoading && prevUrl && curUrl === prevUrl) return false;
    if (expectedSet.has(curIdLower)) return true;
    if (forbiddenSet.has(curIdLower)) return false;
    if (prevIdLower && curIdLower === prevIdLower && !expectedSet.has(curIdLower)) return false;
    return Boolean(sawLoading && curUrl !== prevUrl);
  }

  if (targetIdent.kind === 'page') {
    if (curIdent.kind === 'group') return false;
    if (!sawLoading && prevUrl && curUrl === prevUrl) return false;
    if (curIdLower && expectedSet.has(curIdLower)) return true;
    if (curIdLower && forbiddenSet.has(curIdLower)) return false;
    if (prevIdLower && curIdLower === prevIdLower && !expectedSet.has(curIdLower)) return false;
    return Boolean(sawLoading && curUrl !== prevUrl && curIdent.kind === 'page');
  }

  return Boolean(sawLoading || curUrl !== prevUrl);
}

async function navigateTabAndWait(tabId, targetUrl, timeoutMs = 24000, navOpts = null, shouldAbort = null) {
  throwIfAborted(shouldAbort);
  let prevUrl = '';
  try {
    const existingTab = await chrome.tabs.get(tabId);
    prevUrl = (existingTab && existingTab.url) || '';
  } catch (_e) {
    throw new Error('No tab with id: ' + tabId);
  }

  const expectedIds = (navOpts && navOpts.expectedIds) || [];
  const forbiddenIds = (navOpts && navOpts.forbiddenIds) || [];
  const sameExactUrl = prevUrl && targetUrl && prevUrl === targetUrl;
  const navStartedAt = Date.now();
  let sawLoading = false;

  await new Promise((resolve) => {
    let resolved = false;
    let pollTimer = null;
    let hardTimer = null;

    const cleanup = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      if (pollTimer) clearInterval(pollTimer);
      if (hardTimer) clearTimeout(hardTimer);
    };

    const done = () => {
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve();
      }
    };

    const checkTabReady = async () => {
      if (shouldAbort && shouldAbort()) {
        done();
        return;
      }
      try {
        const t = await chrome.tabs.get(tabId);
        const curUrl = (t && t.url) || '';
        const elapsed = Date.now() - navStartedAt;
        if (t.status === 'loading') sawLoading = true;
        // Require either observed loading, URL change, or 2s safety dwell before accepting reused tab URL
        const navigationObserved = sawLoading || (curUrl && curUrl !== prevUrl) || elapsed >= 2200;
        if (
          navigationObserved &&
          t.status === 'complete' &&
          urlMatchesNavigationTarget(curUrl, prevUrl, targetUrl, expectedIds, forbiddenIds, sawLoading || elapsed >= 2200)
        ) {
          done();
        }
      } catch (_e) {
        done();
      }
    };

    const listener = (updatedTabId, info, tab) => {
      if (updatedTabId !== tabId) return;
      if (shouldAbort && shouldAbort()) {
        done();
        return;
      }
      if (info.status === 'loading' || (info.url && info.url !== prevUrl)) {
        sawLoading = true;
      }
      if (info.status === 'complete') {
        const curUrl = (tab && tab.url) || info.url || '';
        const elapsed = Date.now() - navStartedAt;
        if (
          (sawLoading || (curUrl && curUrl !== prevUrl) || elapsed >= 2200) &&
          urlMatchesNavigationTarget(curUrl, prevUrl, targetUrl, expectedIds, forbiddenIds, sawLoading || elapsed >= 2200)
        ) {
          done();
        }
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
    if (sameExactUrl) {
      chrome.tabs.reload(tabId).catch(() => done());
    } else {
      chrome.tabs.update(tabId, { url: targetUrl }).catch(() => done());
    }
    pollTimer = setInterval(checkTabReady, 220);
    hardTimer = setTimeout(done, timeoutMs);
  });

  throwIfAborted(shouldAbort);
  await new Promise((r) => setTimeout(r, 120));
  throwIfAborted(shouldAbort);
  const finalTab = await chrome.tabs.get(tabId).catch(() => null);
  const finalUrl = (finalTab && finalTab.url) || '';
  if (!urlMatchesNavigationTarget(finalUrl, prevUrl, targetUrl, expectedIds, forbiddenIds, true)) {
    throw new Error('ไม่สามารถเปลี่ยนหน้าไปยังเป้าหมายที่ถูกต้องได้ (' + (finalUrl || 'unknown URL') + ')');
  }
}

function isDeepFetchablePostUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return (
    /^https:\\/\\/(?:www\\.|web\\.|m\\.)?facebook\\.com\\/(?:.*\\/)?(?:posts\\/|permalink\\/|permalink\\.php|story\\.php|videos\\/|reel\\/|watch\\/|share\\/(?:p|r|v)\\/|photo(?:\\.php)?(?:[/?#]|$)|commerce\\/listing\\/|marketplace\\/item\\/)/i.test(
      url
    ) ||
    /^https:\\/\\/(?:www\\.|web\\.|m\\.)?facebook\\.com\\/.*[?&](?:story_fbid|multi_permalinks|fbid|v)=|^https:\\/\\/(?:www\\.|web\\.|m\\.)?facebook\\.com\\/.*[?&]set=(?:pcb|gm|a)\\./i.test(
      url
    )
  );
}

function reconcilePostAndCommentTimestamps(post) {
  const comments = Array.isArray(post.comments) ? [...post.comments].sort(compareCommentsTimelineDesc) : [];
  let postedAt = post.postedAt;
  const postMs = Date.parse(postedAt);
  const postPrec = Number(post.timestampPrecision) || (post.hasParsedTimestamp ? 2 : 0);

  // If post only had a coarse relative hour ("7 ชั่วโมง") while earliest exact comment is <65m before it, clamp post before its first comment
  // (Never shift postedAt when preservePostMeta is set for manual comment-only refreshes.)
  if (!post.preservePostMeta && postPrec === 1 && !Number.isNaN(postMs) && comments.length > 0) {
    const exactCommentTimes = comments
      .filter((c) => (Number(c.timestampPrecision) || 0) >= 2)
      .map((c) => Date.parse(c.createdAt))
      .filter((t) => !Number.isNaN(t));
    if (exactCommentTimes.length > 0) {
      const earliestCmt = Math.min(...exactCommentTimes);
      if (earliestCmt < postMs && postMs - earliestCmt <= 3900000) {
        postedAt = new Date(earliestCmt - 60000).toISOString();
      }
    }
  }

  return {
    ...post,
    postedAt,
    comments,
    engagementMetrics: {
      ...(post.engagementMetrics || { likes: 0, comments: 0, shares: 0 }),
      comments: Math.max((post.engagementMetrics && post.engagementMetrics.comments) || 0, comments.length)
    }
  };
}

const lastDeepPostDiagnostics = new Map();

function recordDeepPostDiagnostic(postId, diag) {
  const key = String(postId || '').trim();
  if (!key || !diag) return;
  if (lastDeepPostDiagnostics.size >= 50) {
    const firstKey = lastDeepPostDiagnostics.keys().next().value;
    if (firstKey !== undefined) lastDeepPostDiagnostics.delete(firstKey);
  }
  lastDeepPostDiagnostics.set(key, diag);
}

function formatDeepPostDiagnostic(diag) {
  if (!diag) return '';
  const cap = Number(diag.capturedCount) || 0;
  const exp = Number(diag.expectedCount) || 0;
  const domCnt = Number(diag.domCommentsCount) || 0;
  const remBtn = Number(diag.remainingExpandButtons) || 0;
  const base = exp > 0 ? 'ดึงได้ ' + cap + '/' + exp + ' คอมเมนต์' : 'ดึงได้ ' + cap + ' คอมเมนต์';
  if (exp > 0 && cap >= exp && remBtn === 0 && !diag.activeNonAllFilter) {
    return base + ' · ครบถ้วน';
  }
  if (diag.activeNonAllFilter) {
    const filterName = diag.activeFilterLabel || 'ไม่ใช่ความคิดเห็นทั้งหมด';
    return base + ' · ตัวกรองยังเป็น "' + filterName + '"';
  }
  if (remBtn > 0) {
    return base + ' · พบปุ่มขยายคอมเมนต์/การตอบกลับค้าง ' + remBtn + ' ปุ่ม';
  }
  if (exp > cap && domCnt > cap) {
    return base + ' · พบในหน้าโพสต์ ' + domCnt + ' รายการแต่ซ้ำ/อ่านไม่ครบ ' + (domCnt - cap) + ' รายการ';
  }
  if (exp > cap) {
    return (
      base +
      ' · Facebook แสดงในหน้าโพสต์จริงเพียง ' +
      domCnt +
      ' รายการ (ส่วนที่เหลืออาจเป็นสแปม/ถูกซ่อน/ลบ/รออนุมัติ)'
    );
  }
  return base;
}

const lastDeepPostErrors = new Map();

function recordDeepPostError(postId, reason) {
  const key = String(postId || '').trim();
  if (!key) return;
  if (lastDeepPostErrors.size >= 50) {
    const firstKey = lastDeepPostErrors.keys().next().value;
    if (firstKey !== undefined) lastDeepPostErrors.delete(firstKey);
  }
  if (reason) {
    lastDeepPostErrors.set(key, String(reason));
  } else {
    lastDeepPostErrors.delete(key);
  }
}

async function fetchPostDeepComments(tabId, post, shouldAbort = null) {
  throwIfAborted(shouldAbort);
  if (!isDeepFetchablePostUrl(post.postUrl)) return null;
  let targetNavUrl = post.postUrl;
  // Prefer full Group post permalink over single-photo theater when set=gm.<id> identifies the owning post
  const gmMatch = String(post.postUrl || '').match(/[?&]set=gm\\.(\\d{6,})/i);
  if (gmMatch && gmMatch[1] && post.groupId && /^[A-Za-z0-9._-]+$/.test(String(post.groupId)) && /\\/photo(?:\\.php)?/i.test(String(post.postUrl || ''))) {
    targetNavUrl = 'https://www.facebook.com/groups/' + post.groupId + '/posts/' + gmMatch[1] + '/';
  }
  await navigateTabAndWait(
    tabId,
    targetNavUrl,
    22000,
    {
      expectedIds: [post.postId, gmMatch && gmMatch[1]].filter(Boolean)
    },
    shouldAbort
  );
  await waitInitialFeed(tabId, true, shouldAbort);
  await ensureContentScript(tabId);

  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      window.__gplusIncremental = false;
      window.__gplusSnapshots = {};
    }
  });

  const bestCommentsMap = new Map();
  for (const c of post.comments || []) bestCommentsMap.set(c.commentId, c);
  let bestPost = {
    ...post,
    groupId: post.groupId,
    groupName: post.groupName
  };
  let deepLikes = null;
  let deepComments = null;
  let deepShares = null;
  let noNewScrollSteps = 0;
  let latestStillHasExpandable = false;
  let jiggleRetryCount = 0;
  let matchedExactPost = false;
  const preservePostMeta = Boolean(post && post.preservePostMeta);
  const rawContentSig = cleanSnippetForMatch(post.postContent || '');
  const contentSig = rawContentSig === '(โพสต์รูปภาพ/สื่อ)' ? '' : rawContentSig;

  function cleanSnippetForMatch(s) {
    return String(s || '')
      .replace(/\\s+/g, ' ')
      .trim()
      .slice(0, 36);
  }

  const isIdConflict = (idA, idB) => {
    const a = String(idA || '').trim();
    const b = String(idB || '').trim();
    if (!a || !b || a.startsWith('fb_') || b.startsWith('fb_')) return false;
    if (a === b) return false;
    if (/^\\d{6,}$/.test(a) && /^\\d{6,}$/.test(b)) return true;
    if (/^pfbid/i.test(a) && /^pfbid/i.test(b)) return true;
    return false;
  };
  const pickVerifiedTargetPost = (extPosts, tPid, isRightPageUrl, pageUrl = '') => {
    if (!Array.isArray(extPosts) || extPosts.length === 0) return null;
    const rawPostId = String(post.postId || '').trim();
    const realTargetPid = tPid && !String(tPid).startsWith('fb_') ? String(tPid).trim() : '';
    const pageUrlPid = extractPostIdFromUrl(pageUrl || '');
    const urlMatchesTarget = Boolean(
      isRightPageUrl &&
        realTargetPid &&
        (String(pageUrl || '').includes(realTargetPid) ||
          (pageUrlPid && !isIdConflict(pageUrlPid, realTargetPid)))
    );

    const hasNoConflictingId = (cand) => {
      const xPid = String((cand && cand.postId) || '').trim();
      const xUrlPid = extractPostIdFromUrl((cand && cand.postUrl) || '');
      if (rawPostId && !rawPostId.startsWith('fb_') && (isIdConflict(xPid, rawPostId) || isIdConflict(xUrlPid, rawPostId))) {
        return false;
      }
      if (realTargetPid && (isIdConflict(xPid, realTargetPid) || isIdConflict(xUrlPid, realTargetPid))) {
        return false;
      }
      return true;
    };

    const matchesTextStrong = (cand) => {
      if (contentSig.length < 16) return false;
      const xSig = cleanSnippetForMatch((cand && cand.postContent) || '');
      if (xSig.length < 12 || xSig === '(โพสต์รูปภาพ/สื่อ)') return false;
      return (
        xSig.startsWith(contentSig.slice(0, 20)) ||
        contentSig.startsWith(xSig.slice(0, 20)) ||
        xSig.includes(contentSig.slice(0, 20)) ||
        contentSig.includes(xSig.slice(0, 20))
      );
    };

    // 1. Strict ID match on postId or explicit permalink postId/URL
    const byId = extPosts.find((x) => {
      const xPid = String((x && x.postId) || '').trim();
      const xUrl = String((x && x.postUrl) || '');
      let xDecodedUrl = xUrl;
      try {
        if (xUrl.includes('%2F') || xUrl.includes('%3D')) xDecodedUrl = decodeURIComponent(xUrl);
      } catch (_e) {}
      const xUrlPid = extractPostIdFromUrl(xDecodedUrl);
      if (
        rawPostId &&
        !rawPostId.startsWith('fb_') &&
        (xPid === rawPostId || xUrlPid === rawPostId || xDecodedUrl.includes(rawPostId))
      ) {
        return true;
      }
      if (realTargetPid && (xPid === realTargetPid || xUrlPid === realTargetPid || xDecodedUrl.includes(realTargetPid))) {
        return true;
      }
      if (pageUrlPid && urlMatchesTarget && (xPid === pageUrlPid || xUrlPid === pageUrlPid) && hasNoConflictingId(x)) {
        return true;
      }
      return false;
    });
    if (byId) return byId;

    // 2. Strong content match ONLY if candidate has NO conflicting real postId
    if (contentSig.length >= 16) {
      const byText = extPosts.find((x) => hasNoConflictingId(x) && matchesTextStrong(x));
      if (byText) return byText;
    }

    // 3. Single-container match on a verified single-post page with ZERO conflicting same-kind ID AND no conflicting text
    if (isRightPageUrl && extPosts.length === 1) {
      const sole = extPosts[0];
      if (!hasNoConflictingId(sole)) {
        return null;
      }
      if (contentSig.length >= 12) {
        const soleSig = cleanSnippetForMatch((sole && sole.postContent) || '');
        if (
          soleSig &&
          soleSig !== '(โพสต์รูปภาพ/สื่อ)' &&
          !soleSig.includes(contentSig.slice(0, 12)) &&
          !contentSig.includes(soleSig.slice(0, 12))
        ) {
          return null;
        }
      }
      return sole;
    }

    // 4. On a verified single-post page with multiple cards (e.g. related/suggested posts below), accept the first card only if its text matches (8+ chars) and it has no conflicting ID
    if (urlMatchesTarget && extPosts.length > 1 && contentSig.length >= 8) {
      const primary = extPosts[0];
      const pSig = cleanSnippetForMatch((primary && primary.postContent) || '');
      if (
        hasNoConflictingId(primary) &&
        pSig &&
        pSig !== '(โพสต์รูปภาพ/สื่อ)' &&
        (pSig.includes(contentSig.slice(0, 10)) || contentSig.includes(pSig.slice(0, 10)))
      ) {
        return primary;
      }
    }

    // NEVER blindly fall back to extPosts[0] when multiple posts exist or ID/text don't match
    return null;
  };
  let verifiedMediaSet = new Set();
  let verifiedStickerSet = new Set();
  let verifiedStickerLabelSet = new Set();
  const verifiedCommentsMap = new Map();

  const targetPidForPage = (gmMatch && gmMatch[1]) || extractPostIdFromUrl(post.postUrl) || post.postId || '';

  let consecutiveNoMatchSteps = 0;
  for (let scrollStep = 0; scrollStep < 220; scrollStep++) {
    throwIfAborted(shouldAbort);
    const preDismissRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (window.__gplusDismissBlockingDialogs ? window.__gplusDismissBlockingDialogs() : 0)
    }).catch(() => null);
    const preDismissed = Number(preDismissRes && preDismissRes[0] && preDismissRes[0].result) || 0;
    if (preDismissed > 0) {
      await new Promise((r) => setTimeout(r, 320));
    }

    const expandClicked = await runExpandRounds(tabId, 160, true, true, shouldAbort);

    const hoverRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (window.__gplusHoverHydrate ? window.__gplusHoverHydrate() : 0)
    });
    const hoveredCount = Number(hoverRes && hoverRes[0] && hoverRes[0].result) || 0;
    if (hoveredCount > 0) {
      await new Promise((r) => setTimeout(r, 150));
    }

    const prevCmtSize = bestCommentsMap.size;
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (tPid) => {
        return {
          url: window.location.href,
          posts: window.__gplusExtractGroupPosts ? window.__gplusExtractGroupPosts(tPid, true) : []
        };
      },
      args: [targetPidForPage]
    });

    const extracted = (results && results[0] && results[0].result) || { url: '', posts: [] };
    const extPosts = extracted.posts || [];
    const targetPid = (gmMatch && gmMatch[1]) || extractPostIdFromUrl(post.postUrl) || post.postId;
    const isRightPage = urlMatchesNavigationTarget(
      extracted.url || '',
      '',
      targetNavUrl,
      [post.postId, gmMatch && gmMatch[1]].filter(Boolean),
      [],
      true
    );
    const found = pickVerifiedTargetPost(extPosts, targetPid, isRightPage, extracted.url || '');
    if (found) {
      matchedExactPost = true;
      consecutiveNoMatchSteps = 0;
    } else {
      consecutiveNoMatchSteps++;
    }

    if (found) {
      for (const c of found.comments || []) {
        const merged = mergeScrapedComments([bestCommentsMap.get(c.commentId)].filter(Boolean), [c]);
        if (merged[0]) bestCommentsMap.set(c.commentId, merged[0]);
        const vMerged = mergeScrapedComments([verifiedCommentsMap.get(c.commentId)].filter(Boolean), [c]);
        if (vMerged[0]) verifiedCommentsMap.set(c.commentId, vMerged[0]);
      }
      for (const mu of found.mediaUrls || []) verifiedMediaSet.add(mu);
      for (const su of found.stickerUrls || []) verifiedStickerSet.add(su);
      for (const sl of found.stickerLabels || []) verifiedStickerLabelSet.add(sl);

      if (found.engagementMetrics) {
        const fLikes = Number(found.engagementMetrics.likes) || 0;
        const fComments = Number(found.engagementMetrics.comments) || 0;
        const fShares = Number(found.engagementMetrics.shares) || 0;
        deepLikes = deepLikes === null ? fLikes : Math.max(deepLikes, fLikes);
        // Ignore transient 0 comment count on initial unhydrated steps so feed-known comment counts aren't wiped prematurely
        if (fComments > 0 || scrollStep >= 2) {
          deepComments = deepComments === null ? fComments : Math.max(deepComments, fComments);
        }
        deepShares = deepShares === null ? fShares : Math.max(deepShares, fShares);
      }

      const prevPrec = Number(bestPost.timestampPrecision) || (bestPost.hasParsedTimestamp ? 2 : 0);
      const nextPrec = Number(found.timestampPrecision) || (found.hasParsedTimestamp ? 2 : 0);
      const prevMs = Date.parse(bestPost.postedAt);
      const foundMs = Date.parse(found.postedAt);
      const tsJumpOk =
        !prevMs ||
        Number.isNaN(prevMs) ||
        prevPrec === 0 ||
        (!Number.isNaN(foundMs) && Math.abs(foundMs - prevMs) <= 30 * 86400 * 1000);
      const useFoundTs =
        !preservePostMeta &&
        Boolean(found) &&
        tsJumpOk &&
        ((found.hasParsedTimestamp && !bestPost.hasParsedTimestamp) ||
          nextPrec > prevPrec ||
          (nextPrec === prevPrec && found.hasParsedTimestamp && nextPrec >= 2));

      const fallbackKnownCmt = bestPost.engagementMetrics ? Number(bestPost.engagementMetrics.comments) || 0 : 0;
      bestPost = {
        ...bestPost,
        postId: post.postId,
        groupId: post.groupId,
        groupName: post.groupName,
        postContent:
          found.postContent && found.postContent.length > (bestPost.postContent || '').length
            ? found.postContent
            : bestPost.postContent,
        authorName: !isPlaceholderAuthor(found.authorName) ? found.authorName : bestPost.authorName,
        authorUrl: found.authorUrl || bestPost.authorUrl,
        postedAt: useFoundTs ? found.postedAt : bestPost.postedAt,
        hasParsedTimestamp: useFoundTs ? Boolean(found.hasParsedTimestamp || bestPost.hasParsedTimestamp) : bestPost.hasParsedTimestamp,
        timestampPrecision: useFoundTs ? Math.max(prevPrec, nextPrec) : bestPost.timestampPrecision,
        mediaUrls: Array.from(verifiedMediaSet).slice(0, 30),
        stickerUrls: Array.from(verifiedStickerSet).slice(0, 12),
        stickerLabels: Array.from(verifiedStickerLabelSet).slice(0, 12),
        metricsVerified: true,
        engagementMetrics: {
          likes: deepLikes !== null ? deepLikes : (bestPost.engagementMetrics?.likes || 0),
          comments: Math.max(
            deepComments !== null ? deepComments : fallbackKnownCmt,
            verifiedCommentsMap.size
          ),
          shares: deepShares !== null ? deepShares : (bestPost.engagementMetrics?.shares || 0)
        }
      };
    }

    const addedComments = bestCommentsMap.size - prevCmtSize;
    if (addedComments === 0 && expandClicked === 0) {
      noNewScrollSteps++;
    } else {
      noNewScrollSteps = 0;
      jiggleRetryCount = 0;
    }

    const expectedTotal = bestPost.engagementMetrics ? Number(bestPost.engagementMetrics.comments) || 0 : 0;
    if (found) {
      latestStillHasExpandable = Boolean(found.hasUnexpandedComments);
    }
    const missingComments = expectedTotal > 0 && bestCommentsMap.size < expectedTotal;

    // Avoid hanging for minutes when the target post cannot be matched (e.g. blocked/deleted/wrong page), while allowing slow-hydrating pages time to mount
    if (!found && !matchedExactPost && consecutiveNoMatchSteps >= 10) {
      break;
    }

    // Only early-break when expectedTotal is strictly known (>0) AND captured >= expected AND no expandable buttons remain
    if (
      !latestStillHasExpandable &&
      expandClicked === 0 &&
      expectedTotal > 0 &&
      bestCommentsMap.size >= expectedTotal
    ) {
      break;
    }

    const shouldTryJiggle =
      (missingComments && noNewScrollSteps >= 2 && jiggleRetryCount < 8) ||
      (!missingComments && expectedTotal === 0 && noNewScrollSteps >= 2 && jiggleRetryCount < 3);
    if (shouldTryJiggle) jiggleRetryCount++;

    const scrollRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (stalled) => (window.__gplusScrollStep ? window.__gplusScrollStep(true, stalled) : { moved: false, hasBusy: false }),
      args: [shouldTryJiggle]
    });
    const scrollResult = (scrollRes && scrollRes[0] && scrollRes[0].result) || {};
    const moved = Boolean(scrollResult.moved);
    const scrollBusy = Boolean(scrollResult.hasBusy);
    const jiggled = Boolean(scrollResult.jiggled);

    // NEVER exit on the very step that jiggled — wait and inspect on next round first!
    if (
      !jiggled &&
      !moved &&
      !scrollBusy &&
      !latestStillHasExpandable &&
      expandClicked === 0 &&
      (!missingComments ? noNewScrollSteps >= 5 : jiggleRetryCount >= 8 && noNewScrollSteps >= 12)
    ) {
      break;
    }
    if (
      !jiggled &&
      !scrollBusy &&
      !latestStillHasExpandable &&
      expandClicked === 0 &&
      (!missingComments ? noNewScrollSteps >= 6 : jiggleRetryCount >= 8 && noNewScrollSteps >= 14)
    ) {
      break;
    }
    await new Promise((r) =>
      setTimeout(
        r,
        jiggled
          ? 1100
          : scrollBusy
            ? 1200
            : moved
              ? (missingComments ? 800 : 420)
              : (missingComments ? 700 : 420)
      )
    );
  }

  // Verification & Recovery sweep: check for collapsed buttons, active "Most relevant" filter, or comment gaps and do a top-to-bottom recovery sweep if incomplete
  let recoveryAttempted = false;
  let verifyInfo = null;
  try {
    const preExpTotal = bestPost.engagementMetrics ? Number(bestPost.engagementMetrics.comments) || 0 : 0;
    const preVerifyRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (expCnt, capCnt) =>
        window.__gplusVerifyPostComments ? window.__gplusVerifyPostComments(expCnt, capCnt) : null,
      args: [preExpTotal, bestCommentsMap.size]
    });
    verifyInfo = preVerifyRes && preVerifyRes[0] && preVerifyRes[0].result;

    const needsRecovery =
      latestStillHasExpandable ||
      (verifyInfo && !verifyInfo.complete) ||
      (preExpTotal > 0 && bestCommentsMap.size < preExpTotal);

    if (needsRecovery) {
      recoveryAttempted = true;
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          try {
            window.__gplusSnapshots = {};
            window.scrollTo(0, 0);
            const resetSelectors = document.querySelectorAll('[role="dialog"], [role="complementary"], [role="main"]');
            for (const container of resetSelectors) {
              if (container.scrollHeight > container.clientHeight + 20) {
                container.scrollTop = 0;
              }
              const innerScrolls = container.querySelectorAll('div');
              let resetCount = 0;
              for (const el of innerScrolls) {
                if (resetCount >= 12) break;
                if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight + 20) {
                  el.scrollTop = 0;
                  resetCount++;
                }
              }
            }
            for (const el of document.querySelectorAll('[data-gplus-filter-clicks]')) {
              if (el.dataset) delete el.dataset.gplusFilterClicks;
            }
            for (const el of document.querySelectorAll('[data-gplus-expand-clicks]')) {
              if (el.dataset && Number(el.dataset.gplusExpandClicks || '0') < 350) {
                delete el.dataset.gplusExpandClicks;
              }
            }
            for (const el of document.querySelectorAll('[data-gplus-toggle-comments]')) {
              if (el.dataset) delete el.dataset.gplusToggleComments;
            }
          } catch (_e) {}
        }
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 550));

      for (let recPass = 0; recPass < 16; recPass++) {
        throwIfAborted(shouldAbort);
        const recExp = await runExpandRounds(tabId, 90, true, true, shouldAbort);
        await chrome.scripting.executeScript({
          target: { tabId },
          func: () => (window.__gplusHoverHydrate ? window.__gplusHoverHydrate() : 0)
        }).catch(() => {});
        await new Promise((r) => setTimeout(r, 260));

        const recExtract = await chrome.scripting.executeScript({
          target: { tabId },
          func: (tPid) => ({
            url: window.location.href,
            posts: window.__gplusExtractGroupPosts ? window.__gplusExtractGroupPosts(tPid, true) : []
          }),
          args: [targetPidForPage]
        });
        const recPayload = (recExtract && recExtract[0] && recExtract[0].result) || { url: '', posts: [] };
        const recPosts = recPayload.posts || [];
        const isRightPageRec = urlMatchesNavigationTarget(
          recPayload.url || '',
          '',
          targetNavUrl,
          [post.postId, gmMatch && gmMatch[1]].filter(Boolean),
          [],
          true
        );
        const targetPid2 = (gmMatch && gmMatch[1]) || extractPostIdFromUrl(post.postUrl) || post.postId;
        const recFound = pickVerifiedTargetPost(recPosts, targetPid2, isRightPageRec, recPayload.url || '');
        if (recFound) matchedExactPost = true;
        if (recFound) {
          for (const c of recFound.comments || []) {
            const merged = mergeScrapedComments([bestCommentsMap.get(c.commentId)].filter(Boolean), [c]);
            if (merged[0]) bestCommentsMap.set(c.commentId, merged[0]);
            const vMerged = mergeScrapedComments([verifiedCommentsMap.get(c.commentId)].filter(Boolean), [c]);
            if (vMerged[0]) verifiedCommentsMap.set(c.commentId, vMerged[0]);
          }
          for (const mu of recFound.mediaUrls || []) verifiedMediaSet.add(mu);
          for (const su of recFound.stickerUrls || []) verifiedStickerSet.add(su);
          for (const sl of recFound.stickerLabels || []) verifiedStickerLabelSet.add(sl);
          if (recFound.engagementMetrics) {
            const rl = Number(recFound.engagementMetrics.likes) || 0;
            const rc = Number(recFound.engagementMetrics.comments) || 0;
            const rs = Number(recFound.engagementMetrics.shares) || 0;
            deepLikes = deepLikes === null ? rl : Math.max(deepLikes, rl);
            deepComments = deepComments === null ? rc : Math.max(deepComments, rc);
            deepShares = deepShares === null ? rs : Math.max(deepShares, rs);
          }
          const prevPrec = Number(bestPost.timestampPrecision) || (bestPost.hasParsedTimestamp ? 2 : 0);
          const nextPrec = Number(recFound.timestampPrecision) || (recFound.hasParsedTimestamp ? 2 : 0);
          const prevMs = Date.parse(bestPost.postedAt);
          const recMs = Date.parse(recFound.postedAt);
          const recTsJumpOk =
            !prevMs ||
            Number.isNaN(prevMs) ||
            prevPrec === 0 ||
            (!Number.isNaN(recMs) && Math.abs(recMs - prevMs) <= 30 * 86400 * 1000);
          const useRecTs =
            !preservePostMeta &&
            Boolean(recFound) &&
            recTsJumpOk &&
            ((recFound.hasParsedTimestamp && !bestPost.hasParsedTimestamp) ||
              nextPrec > prevPrec ||
              (nextPrec === prevPrec && recFound.hasParsedTimestamp && nextPrec >= 2));
          bestPost = {
            ...bestPost,
            postId: post.postId,
            groupId: post.groupId,
            groupName: post.groupName,
            postContent:
              recFound.postContent && recFound.postContent.length > (bestPost.postContent || '').length
                ? recFound.postContent
                : bestPost.postContent,
            authorName: !isPlaceholderAuthor(recFound.authorName) ? recFound.authorName : bestPost.authorName,
            authorUrl: recFound.authorUrl || bestPost.authorUrl,
            postedAt: useRecTs ? recFound.postedAt : bestPost.postedAt,
            hasParsedTimestamp: useRecTs ? Boolean(recFound.hasParsedTimestamp || bestPost.hasParsedTimestamp) : bestPost.hasParsedTimestamp,
            timestampPrecision: useRecTs ? Math.max(prevPrec, nextPrec) : bestPost.timestampPrecision,
            mediaUrls: Array.from(verifiedMediaSet).slice(0, 30),
            stickerUrls: Array.from(verifiedStickerSet).slice(0, 12),
            stickerLabels: Array.from(verifiedStickerLabelSet).slice(0, 12),
            engagementMetrics: {
              likes: deepLikes !== null ? deepLikes : (bestPost.engagementMetrics?.likes || 0),
              comments: Math.max(deepComments !== null ? deepComments : 0, verifiedCommentsMap.size),
              shares: deepShares !== null ? deepShares : (bestPost.engagementMetrics?.shares || 0)
            }
          };
          latestStillHasExpandable = Boolean(recFound.hasUnexpandedComments);
        }

        const recCurExp = Math.max(
          bestPost.engagementMetrics ? Number(bestPost.engagementMetrics.comments) || 0 : 0,
          deepComments || 0,
          bestCommentsMap.size
        );
        const postVerifyRes = await chrome.scripting.executeScript({
          target: { tabId },
          func: (expCnt, capCnt) =>
            window.__gplusVerifyPostComments ? window.__gplusVerifyPostComments(expCnt, capCnt) : null,
          args: [recCurExp, bestCommentsMap.size]
        });
        verifyInfo = postVerifyRes && postVerifyRes[0] && postVerifyRes[0].result;
        if (verifyInfo && verifyInfo.complete && bestCommentsMap.size >= recCurExp) {
          latestStillHasExpandable = false;
          break;
        }

        const recScroll = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => (window.__gplusScrollStep ? window.__gplusScrollStep(true, true) : { moved: false })
        });
        const recMoved = Boolean(recScroll && recScroll[0] && recScroll[0].result && recScroll[0].result.moved);
        await new Promise((r) => setTimeout(r, recExp > 0 || recMoved ? 750 : 450));
        if (
          !recMoved &&
          recExp === 0 &&
          (!verifyInfo || (verifyInfo.remainingExpandButtons === 0 && !verifyInfo.activeNonAllFilter))
        ) {
          break;
        }
      }
    }
  } catch (verErr) {
    if (verErr && verErr.isSyncAborted) throw verErr;
  }

  const finalExpected = Math.max(
    bestPost.engagementMetrics ? Number(bestPost.engagementMetrics.comments) || 0 : 0,
    deepComments || 0,
    bestCommentsMap.size
  );
  const stillHasUnexpanded = Boolean(
    latestStillHasExpandable ||
      (verifyInfo && (verifyInfo.remainingExpandButtons > 0 || verifyInfo.activeNonAllFilter))
  );
  const isExhausted =
    !stillHasUnexpanded &&
    ((finalExpected > 0 && bestCommentsMap.size >= finalExpected) ||
      (finalExpected === 0 && bestCommentsMap.size === 0 && noNewScrollSteps >= 2) ||
      (finalExpected === 0 && bestCommentsMap.size > 0 && noNewScrollSteps >= 3));

  recordDeepPostDiagnostic(post.postId, {
    expectedCount: finalExpected,
    capturedCount: bestCommentsMap.size,
    domCommentsCount: verifyInfo ? Number(verifyInfo.domCommentsCount) || 0 : bestCommentsMap.size,
    remainingExpandButtons: verifyInfo ? Number(verifyInfo.remainingExpandButtons) || 0 : 0,
    activeNonAllFilter: Boolean(verifyInfo && verifyInfo.activeNonAllFilter),
    activeFilterLabel: verifyInfo && verifyInfo.activeFilterLabel ? String(verifyInfo.activeFilterLabel) : ''
  });

  if (!matchedExactPost) {
    // Never overwrite or contaminate a post if we could not strictly verify the target post on Facebook!
    recordDeepPostError(post.postId, 'ไม่พบโพสต์เป้าหมายที่ตรงกันบนหน้า Facebook (โพสต์อาจถูกลบ ต้องเป็นสมาชิก หรือหน้ายังโหลดไม่เสร็จ)');
    return null;
  }
  recordDeepPostError(post.postId, '');

  const finalCommentsList = Array.from(verifiedCommentsMap.values());
  const finalVerifiedExpected = Math.max(
    deepComments !== null ? deepComments : 0,
    finalCommentsList.length
  );
  const finalReturnedExpected = matchedExactPost && deepComments !== null ? finalVerifiedExpected : finalExpected;
  const finalIsExhausted =
    !stillHasUnexpanded &&
    ((finalReturnedExpected > 0 && finalCommentsList.length >= finalReturnedExpected) ||
      (finalReturnedExpected === 0 && finalCommentsList.length === 0 && noNewScrollSteps >= 2) ||
      (finalReturnedExpected === 0 && finalCommentsList.length > 0 && noNewScrollSteps >= 3));

  return reconcilePostAndCommentTimestamps({
    ...bestPost,
    postId: post.postId,
    groupId: post.groupId,
    groupName: post.groupName,
    preservePostMeta,
    replaceAssets:
      matchedExactPost &&
      (verifiedMediaSet.size > 0 || verifiedStickerSet.size > 0),
    replaceComments:
      matchedExactPost &&
      (finalCommentsList.length > 0 || (finalReturnedExpected === 0 && !stillHasUnexpanded)),
    replaceMediaVerified: matchedExactPost && verifiedMediaSet.size > 0,
    hasUnexpandedComments: stillHasUnexpanded || (finalReturnedExpected > 0 && finalCommentsList.length < finalReturnedExpected),
    deepSyncedVersion: finalIsExhausted ? '2.2.21' : null,
    deepSyncedCommentCount: finalIsExhausted ? finalReturnedExpected : null,
    metricsVerified: true,
    engagementMetrics: {
      ...(bestPost.engagementMetrics || { likes: 0, comments: 0, shares: 0 }),
      comments: finalReturnedExpected
    },
    comments: finalCommentsList
  });
}

async function ensureGroupNewestSort(tabId, isGroupTarget) {
  if (!isGroupTarget) return false;
  let switched = false;
  try {
    const urlCheck = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => window.location.href || ''
    });
    const curHref = (urlCheck && urlCheck[0] && urlCheck[0].result) || '';
    if (isDeepFetchablePostUrl(curHref)) return false;

    for (let attempt = 0; attempt < 6; attempt++) {
      const sortRes = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => (window.__gplusEnsureNewestFeedSort ? window.__gplusEnsureNewestFeedSort() : false)
      });
      const clicked = Boolean(sortRes && sortRes[0] && sortRes[0].result);
      if (!clicked) {
        // On throttled background windows the sort dropdown portal can take >800ms to mount after the initial button click
        if (switched && attempt < 4) {
          await new Promise((r) => setTimeout(r, 650));
          continue;
        }
        break;
      }
      switched = true;
      await new Promise((r) => setTimeout(r, attempt === 0 ? 900 : 1100));
    }
  } catch (_e) {}
  return switched;
}

async function fetchGroupSyncState(cfg, groupId) {
  if (!groupId) return {};
  try {
    const res = await apiFetch(
      cfg,
      '/api/extension/group-sync-state?groupId=' + encodeURIComponent(groupId),
      { method: 'GET' }
    );
    return (res && res.posts && typeof res.posts === 'object') ? res.posts : {};
  } catch (_e) {
    return {};
  }
}

async function ingestPostsInChunks(cfg, groupId, groupName, posts, completenessAudit = null, extraOptions = null) {
  let insertedTotal = 0;
  let updatedTotal = 0;
  const MAX_CHUNK_POSTS = 25;
  const MAX_CHUNK_BYTES = 950000;
  const skipGroupScrapedTimestamp = Boolean(extraOptions && extraOptions.skipGroupScrapedTimestamp);

  let i = 0;
  let chunkIdx = 0;
  while (i < posts.length) {
    const chunk = [];
    let approxBytes = 256;
    while (i < posts.length && chunk.length < MAX_CHUNK_POSTS) {
      const candidate = posts[i];
      const itemBytes = JSON.stringify(candidate).length + 2;
      if (chunk.length > 0 && approxBytes + itemBytes > MAX_CHUNK_BYTES) {
        break;
      }
      chunk.push(candidate);
      approxBytes += itemBytes;
      i++;
    }

    const isLastChunk = i >= posts.length;
    const payloadBody = {
      source: 'chrome_extension',
      groupId,
      groupName,
      posts: chunk
    };
    if (skipGroupScrapedTimestamp) {
      payloadBody.skipGroupScrapedTimestamp = true;
    }
    if (isLastChunk && completenessAudit) {
      payloadBody.completenessAudit = completenessAudit;
    }

    const res = await fetchWithRetry(cfg, '/api/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadBody)
    }, 4);
    insertedTotal += Number(res && res.inserted) || 0;
    updatedTotal += Number(res && res.updated) || 0;
    chunkIdx++;
  }
  return { inserted: insertedTotal, updated: updatedTotal };
}

async function scrapeTabHistory(
  cfg,
  tabId,
  fallbackGroupId,
  fallbackGroupName,
  syncWindowOrDays,
  progressPrefix,
  allowDeepPostNav = false,
  sourceKind = 'group',
  extraTabIds = [],
  onProgress = null,
  knownGroups = [],
  deferDeepPass = false,
  shouldAbort = null
) {
  throwIfAborted(shouldAbort);
  const reportProgress = async (text) => {
    if (shouldAbort && shouldAbort()) return;
    if (typeof onProgress === 'function') {
      await onProgress(text);
    } else {
      await chrome.storage.local.set({ syncProgress: text });
    }
  };

  await waitInitialFeed(tabId, false, shouldAbort);
  await ensureContentScript(tabId);
  const switchedSort = await ensureGroupNewestSort(tabId, sourceKind !== 'page');
  if (switchedSort) {
    await new Promise((r) => setTimeout(r, 1800));
    await waitInitialFeed(tabId, false, shouldAbort);
    await ensureContentScript(tabId);
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      window.__gplusIncremental = true;
      window.__gplusSnapshots = {};
    }
  });

  const syncWindow =
    syncWindowOrDays && typeof syncWindowOrDays === 'object'
      ? normalizeSyncWindow(syncWindowOrDays, cfg.historyDays || 15)
      : normalizeSyncWindow(null, Number(syncWindowOrDays) || cfg.historyDays || 15);
  const cutoffMs = Number(syncWindow.cutoffMs) || 0;
  const untilMs = Number(syncWindow.untilMs) || 0;
  const isShortWindow =
    cutoffMs > 0 &&
    (syncWindow.range === 'today' || syncWindow.range === '24h' || (Number(syncWindow.days) || 15) <= 2);
  const maxScrollSteps =
    cutoffMs === 0
      ? 1200
      : isShortWindow
        ? 60
        : Math.min(1200, Math.max(120, (Number(syncWindow.days) || 15) * 18));
  const isPostInSyncWindow = (p) => {
    if (cutoffMs === 0 && untilMs === 0) return true;
    if (!p || !p.hasParsedTimestamp) {
      return (Number(p && p.arrivalOrder) || 0) < 10 && untilMs === 0;
    }
    const ts = Date.parse(p.postedAt);
    if (Number.isNaN(ts)) return false;
    const prec = Number(p.timestampPrecision) || 0;
    const lowerTol =
      syncWindow.range === 'today'
        ? 5 * 60 * 1000
        : prec >= 2
          ? 15 * 60 * 1000
          : isShortWindow
            ? 2 * 3600 * 1000
            : 12 * 3600 * 1000;
    const upperTol = prec >= 2 ? 15 * 60 * 1000 : 2 * 3600 * 1000;
    const withinLower = cutoffMs === 0 || ts >= cutoffMs - lowerTol;
    const withinUpper = untilMs === 0 || ts <= untilMs + upperTol;
    return withinLower && withinUpper;
  };

  let resolvedGroupId = fallbackGroupId;
  let resolvedGroupName = fallbackGroupName;
  let liveTabTargetId = '';
  try {
    const inspectRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (window.__gplusInspectPage ? window.__gplusInspectPage() : null)
    });
    const liveUrl = inspectRes && inspectRes[0] && inspectRes[0].result && inspectRes[0].result.url;
    if (liveUrl) {
      const liveIdent = extractTargetIdentityFromUrl(liveUrl);
      liveTabTargetId = liveIdent.targetId || '';
      if (!resolvedGroupId && liveTabTargetId) {
        resolvedGroupId = liveTabTargetId;
      }
    }
  } catch (_e) {}

  // Match canonical group from G-PLUS knownGroups so manual tab sync or slug aliases always resolve to the exact G-PLUS group name
  const matchedKnownGroup = (knownGroups || []).find((g) => {
    if (!g) return false;
    const gIdLower = String(g.groupId || '').trim().toLowerCase();
    const uIdent = extractTargetIdentityFromUrl(g.url || '');
    const uLower = (uIdent.targetId || '').toLowerCase();
    const rLower = String(resolvedGroupId || '').trim().toLowerCase();
    const lLower = String(liveTabTargetId || '').trim().toLowerCase();
    return Boolean(
      (rLower && (gIdLower === rLower || uLower === rLower)) ||
        (lLower && (gIdLower === lLower || uLower === lLower))
    );
  });
  if (matchedKnownGroup) {
    resolvedGroupId = matchedKnownGroup.groupId;
    resolvedGroupName = matchedKnownGroup.name;
  }

  const { allowedKeys, forbiddenKeys } = buildGroupKeySet(
    matchedKnownGroup || { groupId: resolvedGroupId, url: '' },
    knownGroups
  );
  if (resolvedGroupId) allowedKeys.add(String(resolvedGroupId).trim().toLowerCase());
  if (liveTabTargetId && !forbiddenKeys.has(liveTabTargetId.toLowerCase())) {
    allowedKeys.add(liveTabTargetId.toLowerCase());
  }

  if (fallbackGroupId && liveTabTargetId && forbiddenKeys.has(liveTabTargetId.toLowerCase())) {
    throw new Error(
      'แท็บ Facebook กำลังเปิดกลุ่มอื่น (' +
        liveTabTargetId +
        ') ไม่ตรงกับเป้าหมาย "' +
        (resolvedGroupName || fallbackGroupId) +
        '"'
    );
  }

  const isPostOwnedByTargetGroup = (post) => {
    const ownerKey = extractPostOwnerGroupKeyFromUrl(post && post.postUrl);
    if (!ownerKey) return true;
    const ownerLower = ownerKey.toLowerCase();
    if (forbiddenKeys.has(ownerLower)) return false;
    if (allowedKeys.size > 0 && allowedKeys.has(ownerLower)) return true;
    if (/^\\d{6,}$/.test(ownerKey) && /^\\d{6,}$/.test(String(resolvedGroupId || ''))) {
      return ownerKey === String(resolvedGroupId);
    }
    return true;
  };

  const serverPostState = await fetchGroupSyncState(cfg, resolvedGroupId);

  const collectedMap = new Map();
  const seenPosinsets = new Set();
  let lastPostAudit = null;
  let nextArrivalOrder = 0;
  let lastScrollHeight = 0;
  let noDataWithMove = 0;
  let noDataNoMove = 0;
  let triedEmptyRecovery = false;
  let triedReloadRecovery = false;
  let consecutiveCutoffSteps = 0;

  for (let step = 0; step < maxScrollSteps; step++) {
    throwIfAborted(shouldAbort);
    if (allowDeepPostNav) {
      const bodyExp = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const clicked = window.__gplusExpandPostBodies ? window.__gplusExpandPostBodies() : 0;
          const hovered = window.__gplusHoverHydrate ? window.__gplusHoverHydrate() : 0;
          return { clicked, hovered };
        }
      });
      const resBody = (bodyExp && bodyExp[0] && bodyExp[0].result) || { clicked: 0, hovered: 0 };
      if ((Number(resBody.clicked) || 0) > 0 || (Number(resBody.hovered) || 0) > 0) {
        await new Promise((r) => setTimeout(r, 120));
      }
    } else {
      const dialogRes = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => document.querySelectorAll('[role="dialog"]').length > 0
      });
      const hasAnyDialog = Boolean(dialogRes && dialogRes[0] && dialogRes[0].result);
      await runExpandRounds(tabId, 28, hasAnyDialog, false, shouldAbort);
      const hov = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => (window.__gplusHoverHydrate ? window.__gplusHoverHydrate() : 0)
      });
      if (Number(hov && hov[0] && hov[0].result) > 0) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    const extractPass = async (capturedKeysSnapshot) => {
      const resPass = await chrome.scripting.executeScript({
        target: { tabId },
        func: (capKeys) => {
          const contentReady = typeof window.__gplusExtractGroupPosts === 'function';
          const posts = contentReady ? window.__gplusExtractGroupPosts() : [];
          const inspect = window.__gplusInspectPage ? window.__gplusInspectPage() : null;
          const allCapKeys = Array.from(
            new Set([
              ...(Array.isArray(capKeys) ? capKeys : []),
              ...posts.map((p) => p && p.postId).filter(Boolean),
              ...posts.map((p) => p && p.postUrl).filter(Boolean)
            ])
          );
          const audit = window.__gplusAuditPostCompleteness ? window.__gplusAuditPostCompleteness(allCapKeys) : null;
          return {
            contentReady,
            posts,
            inspect,
            audit,
            scrollHeight: document.body ? document.body.scrollHeight : 0
          };
        },
        args: [capturedKeysSnapshot]
      });
      return (resPass && resPass[0] && resPass[0].result) || {
        contentReady: false,
        posts: [],
        inspect: null,
        audit: null,
        scrollHeight: 0
      };
    };

    let extracted = await extractPass(Array.from(collectedMap.keys()));
    if (!extracted.contentReady) {
      await ensureContentScript(tabId).catch(() => {});
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          window.__gplusIncremental = true;
          window.__gplusSnapshots = window.__gplusSnapshots || {};
        }
      }).catch(() => {});
      extracted = await extractPass(Array.from(collectedMap.keys()));
    }
    let batch = extracted.posts || [];
    let inspect = extracted.inspect;
    if (extracted.audit) {
      lastPostAudit = extracted.audit;
      for (const pi of extracted.audit.posinsets || []) seenPosinsets.add(pi);
    }

    // Immediate visible-card completeness check: if visible DOM cards exist that were NOT yet extracted, expand & re-scan before scrolling past them!
    if (
      extracted.audit &&
      Number(extracted.audit.uncapturedCards) > 0
    ) {
      const prevUncaptured = Number(extracted.audit.uncapturedCards) || 0;
      const prevBatchComments = batch.reduce(
        (sum, p) => sum + (Array.isArray(p && p.comments) ? p.comments.length : 0),
        0
      );
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          try {
            window.__gplusSnapshots = {};
            if (window.__gplusExpandPostBodies) window.__gplusExpandPostBodies();
            if (window.__gplusHoverHydrate) window.__gplusHoverHydrate();
          } catch (_e) {}
        }
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 340));
      const retryExtract = await extractPass(Array.from(collectedMap.keys()));
      const retryPosts = retryExtract.posts || [];
      const retryUncaptured = retryExtract.audit
        ? Number(retryExtract.audit.uncapturedCards) || 0
        : prevUncaptured;
      const retryComments = retryPosts.reduce(
        (sum, p) => sum + (Array.isArray(p && p.comments) ? p.comments.length : 0),
        0
      );
      if (
        retryPosts.length > batch.length ||
        retryUncaptured < prevUncaptured ||
        retryComments > prevBatchComments
      ) {
        extracted = retryExtract;
        batch = retryPosts;
        inspect = retryExtract.inspect || inspect;
        if (retryExtract.audit) {
          lastPostAudit = retryExtract.audit;
          for (const pi of retryExtract.audit.posinsets || []) seenPosinsets.add(pi);
        }
      }
    }

    if (step === 0 && batch.length === 0 && inspect && inspect.isLoginWall) {
      throw new Error('กรุณาล็อกอินบัญชี Facebook ใน Chrome โปรไฟล์นี้ก่อนดึงข้อมูล');
    }

    const prevSize = collectedMap.size;
    const inWindowBefore =
      cutoffMs > 0 || untilMs > 0
        ? Array.from(collectedMap.values()).filter(isPostInSyncWindow).length
        : prevSize;
    let updatedExistingCount = 0;
    const batchOrdered = [...batch].sort((a, b) => (Number(a.feedOrder) || 0) - (Number(b.feedOrder) || 0));

    for (let idx = 0; idx < batchOrdered.length; idx++) {
      const p = batchOrdered[idx];
      if (!isPostOwnedByTargetGroup(p)) {
        continue;
      }
      if (!resolvedGroupId && p.groupId) resolvedGroupId = p.groupId;
      if (!resolvedGroupName && p.groupName) resolvedGroupName = p.groupName;

      if (
        resolvedGroupId &&
        p.postId &&
        /^(?:\\d{8,}|pfbid[A-Za-z0-9]+)$/i.test(String(p.postId)) &&
        !isDeepFetchablePostUrl(p.postUrl)
      ) {
        if (sourceKind === 'page') {
          p.postUrl = /^\\d+$/.test(String(resolvedGroupId))
            ? 'https://www.facebook.com/permalink.php?story_fbid=' + p.postId + '&id=' + resolvedGroupId
            : 'https://www.facebook.com/' + resolvedGroupId + '/posts/' + p.postId + '/';
        } else {
          p.postUrl = 'https://www.facebook.com/groups/' + resolvedGroupId + '/posts/' + p.postId + '/';
        }
      }

      if (p.postId && !String(p.postId).startsWith('fb_') && !collectedMap.has(p.postId)) {
        const pContentHead = String(p.postContent || '').trim().slice(0, 80);
        const pFirstMedia = (p.mediaUrls && p.mediaUrls[0]) || '';
        const isRealText = pContentHead.length >= 16 && pContentHead !== '(โพสต์รูปภาพ/สื่อ)';
        for (const [k, v] of collectedMap.entries()) {
          if (!String(k).startsWith('fb_')) continue;
          const vContentHead = String(v.postContent || '').trim().slice(0, 80);
          const vFirstMedia = (v.mediaUrls && v.mediaUrls[0]) || '';
          const matchedByText = isRealText && vContentHead === pContentHead;
          const matchedByMedia = !isRealText && pFirstMedia && vFirstMedia === pFirstMedia && v.authorName === p.authorName;
          if (matchedByText || matchedByMedia) {
            collectedMap.delete(k);
            collectedMap.set(p.postId, { ...v, postId: p.postId, postUrl: p.postUrl || v.postUrl });
            break;
          }
        }
      }

      const existing = collectedMap.get(p.postId);
      if (!existing) {
        collectedMap.set(p.postId, {
          ...p,
          arrivalOrder: nextArrivalOrder++
        });
      } else {
        const prevCommentsLen = Array.isArray(existing.comments) ? existing.comments.length : 0;
        const prevMediaLen = Array.isArray(existing.mediaUrls) ? existing.mediaUrls.length : 0;
        const prevStickersLen = Array.isArray(existing.stickerUrls) ? existing.stickerUrls.length : 0;
        const prevContentLen = (existing.postContent || '').length;
        const prevLikes = existing.engagementMetrics?.likes || 0;
        const prevCmtMetric = existing.engagementMetrics?.comments || 0;
        const prevShares = existing.engagementMetrics?.shares || 0;

        const mergedComments = mergeScrapedComments(existing.comments || [], p.comments || []);
        const mergedMedia = Array.from(new Set([...(existing.mediaUrls || []), ...(p.mediaUrls || [])])).slice(0, 30);
        const mergedStickers = Array.from(new Set([...(existing.stickerUrls || []), ...(p.stickerUrls || [])])).slice(0, 12);
        const mergedStickerLabels = Array.from(
          new Set([...(existing.stickerLabels || []), ...(p.stickerLabels || [])])
        ).slice(0, 12);

        const prevPrec = Number(existing.timestampPrecision) || (existing.hasParsedTimestamp ? 2 : 0);
        const nextPrec = Number(p.timestampPrecision) || (p.hasParsedTimestamp ? 2 : 0);
        const useNewTs =
          (p.hasParsedTimestamp && !existing.hasParsedTimestamp) ||
          nextPrec > prevPrec ||
          (nextPrec === prevPrec && p.hasParsedTimestamp && nextPrec >= 2);
        const nextContent =
          p.postContent && p.postContent.length >= prevContentLen
            ? p.postContent
            : existing.postContent;
        const nextAuthor = !isPlaceholderAuthor(p.authorName) ? p.authorName : existing.authorName;
        const nextLikes = Math.max(prevLikes, p.engagementMetrics?.likes || 0);
        const nextCmtMetric = Math.max(
          prevCmtMetric,
          p.engagementMetrics?.comments || 0,
          mergedComments.length
        );
        const nextShares = Math.max(prevShares, p.engagementMetrics?.shares || 0);

        const actuallyImproved =
          mergedComments.length > prevCommentsLen ||
          mergedMedia.length > prevMediaLen ||
          mergedStickers.length > prevStickersLen ||
          (nextContent || '').length > prevContentLen ||
          nextPrec > prevPrec ||
          nextLikes > prevLikes ||
          nextCmtMetric > prevCmtMetric ||
          nextShares > prevShares ||
          (isPlaceholderAuthor(existing.authorName) && !isPlaceholderAuthor(nextAuthor));
        if (actuallyImproved) {
          updatedExistingCount++;
        }

        collectedMap.set(p.postId, {
          ...existing,
          ...p,
          arrivalOrder: existing.arrivalOrder,
          authorName: nextAuthor,
          authorUrl: p.authorUrl || existing.authorUrl,
          postContent: nextContent,
          postedAt: useNewTs ? p.postedAt : existing.postedAt,
          hasParsedTimestamp: Boolean(p.hasParsedTimestamp || existing.hasParsedTimestamp),
          timestampPrecision: Math.max(prevPrec, nextPrec),
          hasUnexpandedComments: Boolean(p.hasUnexpandedComments || existing.hasUnexpandedComments),
          comments: mergedComments,
          mediaUrls: mergedMedia,
          stickerUrls: mergedStickers,
          stickerLabels: mergedStickerLabels,
          engagementMetrics: {
            likes: nextLikes,
            comments: nextCmtMetric,
            shares: nextShares
          }
        });
      }
    }

    const domOrderedNonPinned = Array.from(collectedMap.values())
      .filter((p) => p.hasParsedTimestamp && !p.isPinned)
      .sort((a, b) => (a.arrivalOrder || 0) - (b.arrivalOrder || 0));

    const inWindowAfter =
      cutoffMs > 0 || untilMs > 0
        ? Array.from(collectedMap.values()).filter(isPostInSyncWindow).length
        : collectedMap.size;
    const tailWindowSize = isShortWindow
      ? (sourceKind === 'page' || switchedSort ? 6 : 10)
      : (sourceKind === 'page' || switchedSort ? 10 : 14);
    let bottomOldestMs = null;
    const tailSlice = domOrderedNonPinned.slice(-tailWindowSize);
    if (tailSlice.length > 0) {
      const times = tailSlice.map((p) => Date.parse(p.postedAt)).filter((t) => !Number.isNaN(t));
      if (times.length > 0) {
        bottomOldestMs = Math.min(...times);
      }
    }

    if (progressPrefix) {
      const dateNote =
        bottomOldestMs && !Number.isNaN(bottomOldestMs)
          ? ' (ย้อนถึง ' + new Date(bottomOldestMs).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) + ')'
          : '';
      const countLabel =
        cutoffMs > 0 || untilMs > 0
          ? 'ในช่วง ' + inWindowAfter + ' / สแกน ' + collectedMap.size + ' โพสต์'
          : 'พบ ' + collectedMap.size + ' โพสต์';
      await reportProgress(progressPrefix + ' · ' + countLabel + dateNote);
    }

    const discoveredNewPosts = collectedMap.size > prevSize;
    const discoveredInWindow = inWindowAfter > inWindowBefore;
    const cutoffGraceHours = isShortWindow
      ? (sourceKind === 'page' || switchedSort ? 3 : 12)
      : (sourceKind === 'page' || switchedSort ? 12 : 24);
    const cutoffGraceMs = cutoffMs > 0 ? Math.max(0, cutoffMs - cutoffGraceHours * 3600 * 1000) : 0;
    const minStepsForCutoff = isShortWindow ? 4 : 6;
    const requiredCutoffSteps = isShortWindow ? 2 : 3;
    const stepMeetsCutoff =
      cutoffGraceMs > 0 &&
      !discoveredInWindow &&
      step >= minStepsForCutoff &&
      domOrderedNonPinned.length >= tailWindowSize &&
      tailSlice.length >= tailWindowSize &&
      tailSlice.every((p) => {
        const t = Date.parse(p.postedAt);
        return !Number.isNaN(t) && t < cutoffGraceMs;
      });
    const deepPastCutoff =
      cutoffGraceMs > 0 &&
      !discoveredInWindow &&
      bottomOldestMs !== null &&
      bottomOldestMs < cutoffMs - (isShortWindow ? 48 : 168) * 3600 * 1000 &&
      domOrderedNonPinned.length >= tailWindowSize &&
      tailSlice.every((p) => {
        const t = Date.parse(p.postedAt);
        return !Number.isNaN(t) && t < cutoffGraceMs;
      });
    if (stepMeetsCutoff || deepPastCutoff) {
      consecutiveCutoffSteps++;
    } else {
      consecutiveCutoffSteps = 0;
    }
    if (consecutiveCutoffSteps >= requiredCutoffSteps) {
      break;
    }

    const scrollRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (isStalled) => {
        if (window.__gplusScrollStep) {
          return window.__gplusScrollStep(true, isStalled);
        }
        const jump = Math.max(440, Math.min(640, Math.round((window.innerHeight || 850) * 0.6)));
        const before = window.scrollY || 0;
        window.scrollBy({ top: jump, behavior: 'auto' });
        window.dispatchEvent(new Event('scroll'));
        return { moved: (window.scrollY || 0) > before + 5, mode: 'window', scrollHeight: document.body ? document.body.scrollHeight : 0 };
      },
      args: [noDataWithMove >= 2 || noDataNoMove >= 1]
    });
    const scrollInfo = (scrollRes && scrollRes[0] && scrollRes[0].result) || { moved: false, hasBusy: false };
    const curHeight = Math.max(Number(extracted.scrollHeight) || 0, Number(scrollInfo.scrollHeight) || 0);
    const scrollBusy = Boolean(scrollInfo.hasBusy);
    const scrollJiggled = Boolean(scrollInfo.jiggled);
    const madeDataProgress = discoveredNewPosts || updatedExistingCount > 0 || curHeight > lastScrollHeight + 20;
    lastScrollHeight = Math.max(lastScrollHeight, curHeight);

    if (madeDataProgress) {
      noDataWithMove = 0;
      noDataNoMove = 0;
    } else if (scrollInfo.moved) {
      noDataNoMove = 0;
      noDataWithMove++;
    } else {
      noDataNoMove++;
    }

    // Zero-post recovery step 1: scroll reset + waitInitialFeed
    if (collectedMap.size === 0 && !triedEmptyRecovery && (noDataNoMove >= 4 || noDataWithMove >= 5)) {
      triedEmptyRecovery = true;
      noDataNoMove = 0;
      noDataWithMove = 0;
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          try {
            window.__gplusSnapshots = {};
            window.scrollTo(0, 0);
          } catch (_e) {}
        }
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 1200));
      await waitInitialFeed(tabId, false, shouldAbort);
      await ensureContentScript(tabId).catch(() => {});
      continue;
    }

    // Zero-post recovery step 2: if still 0 after soft reset AND DOM has feed/cards/time, reload tab once to recover stale React hydration
    if (collectedMap.size === 0 && triedEmptyRecovery && !triedReloadRecovery && (noDataNoMove >= 5 || noDataWithMove >= 6)) {
      triedReloadRecovery = true;
      noDataNoMove = 0;
      noDataWithMove = 0;
      await chrome.tabs.reload(tabId).catch(() => {});
      await new Promise((r) => setTimeout(r, 2200));
      await waitInitialFeed(tabId, false, shouldAbort);
      await ensureContentScript(tabId);
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          window.__gplusIncremental = true;
          window.__gplusSnapshots = {};
        }
      }).catch(() => {});
      continue;
    }

    const zeroPostMode = collectedMap.size === 0;
    const sparseNeedMorePatience =
      collectedMap.size <= 3 &&
      (cutoffMs === 0 || !bottomOldestMs || bottomOldestMs > cutoffMs - (isShortWindow ? 3 : 12) * 3600 * 1000);
    const maxNoMoveSteps = zeroPostMode ? 20 : sparseNeedMorePatience ? 14 : 10;
    const maxMoveNoDataSteps = zeroPostMode ? 22 : sparseNeedMorePatience ? 16 : 12;
    if (!scrollBusy && (noDataNoMove >= maxNoMoveSteps || noDataWithMove >= maxMoveNoDataSteps)) {
      break;
    }

    await new Promise((r) =>
      setTimeout(r, scrollBusy || scrollJiggled || noDataWithMove > 0 || noDataNoMove > 0 ? 900 : 480)
    );
  }

  const scannedTotalCount = collectedMap.size;
  let allPosts = Array.from(collectedMap.values())
    .filter(isPostOwnedByTargetGroup)
    .map((p) => {
      const reconciled = reconcilePostAndCommentTimestamps({
        ...p,
        groupId: resolvedGroupId || p.groupId,
        groupName: resolvedGroupName || p.groupName
      });
      const expected = Number(reconciled.engagementMetrics?.comments) || 0;
      const captured = Array.isArray(reconciled.comments) ? reconciled.comments.length : 0;
      // Only trust feed-level completion on small (<=3) posts where no expand buttons/filters remain AND all comments have real commentIds
      const allRealIds =
        Array.isArray(reconciled.comments) &&
        reconciled.comments.every((c) => {
          const cid = String((c && c.commentId) || '');
          if (!cid || cid.startsWith('cmt_')) return false;
          if (/^r_[a-z0-9]+$/i.test(cid) && !/^r_\\d+$/i.test(cid)) return false;
          return true;
        });
      if (expected > 0 && expected <= 3 && captured >= expected && !reconciled.hasUnexpandedComments && allRealIds) {
        reconciled.deepSyncedVersion = '2.2.21';
        reconciled.deepSyncedCommentCount = expected;
      } else if (expected > 0 || reconciled.hasUnexpandedComments || !allRealIds) {
        reconciled.deepSyncedVersion = null;
        reconciled.deepSyncedCommentCount = null;
      }
      return reconciled;
    })
    .filter(isPostInSyncWindow)
    .sort(comparePostsTimelineDesc);

  const isServerPostAlreadyDeepSynced = (srv, srvCommentsCount, srvCaptured, feedHasUnexpanded = false) => {
    if (!srv || feedHasUnexpanded || srv.hasUnexpandedComments) return false;
    const ver = srv.deepSyncedVersion;
    if (ver === '2.2.21') {
      if (srvCaptured >= srvCommentsCount) return true;
      if (
        srvCaptured > 0 &&
        typeof srv.deepSyncedCommentCount === 'number' &&
        srvCommentsCount <= srv.deepSyncedCommentCount
      ) {
        return true;
      }
      return false;
    }
    return false;
  };

  const buildBacklogDeepTargets = () => {
    if (!allowDeepPostNav || !serverPostState || typeof serverPostState !== 'object') return [];
    const inWindowTargets = [];
    const olderBacklogTargets = [];
    const allowOlderBacklog = syncWindow.range !== 'today' && syncWindow.range !== '24h';

    for (const [srvPostId, srv] of Object.entries(serverPostState)) {
      if (!srv || !srv.postUrl || !isDeepFetchablePostUrl(srv.postUrl)) continue;
      if (!isPostOwnedByTargetGroup({ postUrl: srv.postUrl })) continue;
      const srvCommentsCount = Number(srv.commentsCount) || 0;
      const srvCaptured = Number(srv.capturedComments) || 0;
      if (srvCommentsCount <= 0) continue;

      if (isServerPostAlreadyDeepSynced(srv, srvCommentsCount, srvCaptured, false)) continue;

      const ts = Date.parse(srv.postedAt || '');
      const tolMs = 86400000;
      const withinLower = cutoffMs === 0 || Number.isNaN(ts) || ts >= cutoffMs - tolMs;
      const withinUpper = untilMs === 0 || Number.isNaN(ts) || ts <= untilMs + tolMs;

      const stubPost = {
        postId: srvPostId,
        groupId: resolvedGroupId,
        groupName: resolvedGroupName,
        authorName: srv.authorName || 'สมาชิกกลุ่ม/เพจ Facebook',
        authorUrl: srv.postUrl,
        postContent: srv.postContent || '',
        mediaUrls: [],
        stickerUrls: [],
        stickerLabels: [],
        comments: [],
        postUrl: srv.postUrl,
        postedAt: srv.postedAt || new Date().toISOString(),
        hasParsedTimestamp: Boolean(srv.postedAt),
        timestampPrecision: Number(srv.timestampPrecision) || 0,
        hasUnexpandedComments: true,
        engagementMetrics: {
          likes: Number(srv.likes) || 0,
          comments: srvCommentsCount,
          shares: Number(srv.shares) || 0
        },
        _missingGap: Math.max(1, srvCommentsCount - srvCaptured),
        _isOlderBacklog: !(withinLower && withinUpper)
      };

      if (withinLower && withinUpper) {
        inWindowTargets.push(stubPost);
      } else if (allowOlderBacklog && (untilMs === 0 || Number.isNaN(ts) || ts <= untilMs + tolMs)) {
        olderBacklogTargets.push(stubPost);
      }
    }

    const sortBacklog = (a, b) => {
      if (b._missingGap !== a._missingGap) return b._missingGap - a._missingGap;
      return comparePostsTimelineDesc(a, b);
    };
    inWindowTargets.sort(sortBacklog);
    olderBacklogTargets.sort(sortBacklog);

    return [...inWindowTargets, ...olderBacklogTargets.slice(0, 60)].map(({ _missingGap, ...rest }) => rest);
  };

  // Final DOM post-completeness inspection when 0 posts were extracted
  let finalInspect = null;
  let finalAudit = lastPostAudit;
  try {
    const finRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (capKeys) => ({
        inspect: window.__gplusInspectPage ? window.__gplusInspectPage() : null,
        audit: window.__gplusAuditPostCompleteness ? window.__gplusAuditPostCompleteness(capKeys || []) : null
      }),
      args: [Array.from(collectedMap.keys())]
    });
    if (finRes && finRes[0] && finRes[0].result) {
      finalInspect = finRes[0].result.inspect;
      if (finRes[0].result.audit) finalAudit = finRes[0].result.audit;
    }
  } catch (_e) {}

  if (allPosts.length === 0) {
    if (scannedTotalCount === 0) {
      if (!finalInspect) {
        throw new Error(
          'ไม่สามารถอ่านหน้า Facebook ได้ (Content script ไม่ตอบสนอง) กรุณารีโหลด Extension v2.2.21 และลองใหม่'
        );
      }
      if (finalInspect.isLoginWall) {
        throw new Error('กรุณาล็อกอินบัญชี Facebook ใน Chrome โปรไฟล์นี้ก่อนดึงข้อมูล');
      }
      const visibleDomPosts = Math.max(
        Number(finalInspect && finalInspect.posinsetCount) || 0,
        Number(finalInspect && finalInspect.containersFound) || 0,
        Number(finalAudit && finalAudit.domCards) || 0
      );
      if (visibleDomPosts > 0) {
        throw new Error(
          'ตรวจพบโพสต์บนหน้า Facebook (' +
            visibleDomPosts +
            ' รายการ) แต่ระบบดึงโพสต์ไม่สำเร็จ กรุณารีโหลด Extension v2.2.21 และลองใหม่'
        );
      }
      if (!finalInspect.hasFeed) {
        throw new Error(
          'ไม่พบหน้าฟีดโพสต์บนหน้า Facebook นี้ (อาจโหลดไม่เสร็จหรือถูกจำกัดสิทธิ์การเข้าถึง)'
        );
      }
    }

    const emptyRes = await fetchWithRetry(cfg, '/api/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'chrome_extension',
        groupId: resolvedGroupId,
        groupName: resolvedGroupName,
        allowEmpty: true,
        skipGroupScrapedTimestamp: scannedTotalCount === 0,
        posts: [],
        completenessAudit: {
          postsExpectedDom: 0,
          uncapturedDomCards: 0,
          incompleteCommentsCount: 0,
          note:
            scannedTotalCount > 0
              ? 'สแกน ' + scannedTotalCount + ' โพสต์ แต่ไม่พบโพสต์ในช่วง ' + (syncWindow.label || 'ที่เลือก')
              : 'ไม่พบโพสต์ใหม่ในหน้าฟีด (รอตรวจสอบซ้ำรอบถัดไป)'
        }
      })
    });
    const backlogDeep = buildBacklogDeepTargets();
    if (deferDeepPass) {
      return {
        inserted: Number(emptyRes && emptyRes.inserted) || 0,
        updated: Number(emptyRes && emptyRes.updated) || 0,
        totalFound: 0,
        resolvedGroupId,
        resolvedGroupName,
        deepTargets: backlogDeep
      };
    }
    if (backlogDeep.length === 0) {
      return emptyRes;
    }
  }

  let insertedTotal = 0;
  let updatedTotal = 0;

  const expectedDomTotal = Math.max(
    allPosts.length,
    seenPosinsets.size,
    Number(finalAudit && finalAudit.domCards) || 0
  );
  const uncapturedDomCount = Number(finalAudit && finalAudit.uncapturedCards) || 0;
  const incompleteCmtsCount = allPosts.filter((p) => {
    const exp = Number(p.engagementMetrics?.comments) || 0;
    const cap = Array.isArray(p.comments) ? p.comments.length : 0;
    return Boolean(p.hasUnexpandedComments || (exp > 0 && cap < exp));
  }).length;

  // Flush discovered feed posts immediately so data shows up while deep comment pass runs
  if (allPosts.length > 0) {
    const initialFlush = await ingestPostsInChunks(cfg, resolvedGroupId, resolvedGroupName, allPosts, {
      postsExpectedDom: expectedDomTotal,
      uncapturedDomCards: uncapturedDomCount,
      incompleteCommentsCount: incompleteCmtsCount,
      note:
        uncapturedDomCount > 0 || incompleteCmtsCount > 0
          ? 'พบการ์ดตกหล่น ' + uncapturedDomCount + ' · รอเจาะคอมเมนต์ ' + incompleteCmtsCount + ' โพสต์'
          : 'ดึงโพสต์ครบจากหน้าฟีด'
    });
    insertedTotal += initialFlush.inserted;
    updatedTotal += initialFlush.updated;
  }

  let deepTargets = [];
  if (allowDeepPostNav) {
    const feedCompleteIds = new Set();
    const feedDeepTargets = allPosts
      .filter((p) => {
        const ts = Date.parse(p.postedAt);
        const tolMs = (Number(p.timestampPrecision) || 0) >= 2 ? 3600000 : 86400000;
        const withinLower = cutoffMs === 0 || Number.isNaN(ts) || ts >= cutoffMs - tolMs;
        const withinUpper = untilMs === 0 || Number.isNaN(ts) || ts <= untilMs + tolMs;
        if (!withinLower || !withinUpper) return false;

        const srv = serverPostState[p.postId];
        const expected = Math.max(
          p.engagementMetrics ? Number(p.engagementMetrics.comments) || 0 : 0,
          srv ? Number(srv.commentsCount) || 0 : 0,
          srv ? Number(srv.capturedComments) || 0 : 0
        );
        const capturedFeed = Array.isArray(p.comments) ? p.comments.length : 0;
        const hasAnyComments =
          expected > 0 || capturedFeed > 0 || Boolean(p.hasUnexpandedComments);
        if (!hasAnyComments || !isDeepFetchablePostUrl(p.postUrl)) {
          if (!hasAnyComments) feedCompleteIds.add(p.postId);
          return false;
        }

        const allFeedRealIds =
          Array.isArray(p.comments) &&
          p.comments.every((c) => {
            const cid = String((c && c.commentId) || '');
            if (!cid || cid.startsWith('cmt_')) return false;
            if (/^r_[a-z0-9]+$/i.test(cid) && !/^r_\\d+$/i.test(cid)) return false;
            return true;
          });
        if (
          expected > 0 &&
          expected <= 3 &&
          capturedFeed >= expected &&
          !p.hasUnexpandedComments &&
          allFeedRealIds
        ) {
          feedCompleteIds.add(p.postId);
          return false;
        }
        if (isServerPostAlreadyDeepSynced(srv, expected, Number(srv && srv.capturedComments) || 0, Boolean(p.hasUnexpandedComments))) {
          feedCompleteIds.add(p.postId);
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const gapA = Math.max(0, (a.engagementMetrics?.comments || 0) - (a.comments?.length || 0));
        const gapB = Math.max(0, (b.engagementMetrics?.comments || 0) - (b.comments?.length || 0));
        if (gapB !== gapA) return gapB - gapA;
        return comparePostsTimelineDesc(a, b);
      });

    const feedDeepIds = new Set(feedDeepTargets.map((p) => p.postId));
    const backlogTargets = buildBacklogDeepTargets().filter(
      (bp) => !feedDeepIds.has(bp.postId) && !feedCompleteIds.has(bp.postId)
    );
    deepTargets = [...feedDeepTargets, ...backlogTargets];
  }

  if (deferDeepPass) {
    return {
      inserted: insertedTotal,
      updated: updatedTotal,
      totalFound: allPosts.length,
      resolvedGroupId,
      resolvedGroupName,
      deepTargets
    };
  }

  // Standalone single-tab deep pass (e.g. "ดึงหน้านี้ทันที" manual sync)
  if (deepTargets.length > 0) {
    const deepTabPool = [tabId];
    for (const extraId of extraTabIds || []) {
      if (extraId && !deepTabPool.includes(extraId) && (await isTabAlive(extraId))) {
        deepTabPool.push(extraId);
      }
    }
    const deepWorkerCount = Math.min(deepTabPool.length, deepTargets.length);
    let nextTargetIdx = 0;
    let completedDeep = 0;
    let deepUpdatedBuffer = [];

    const runDeepWorker = async (workerTabId) => {
      while (nextTargetIdx < deepTargets.length) {
        throwIfAborted(shouldAbort);
        const idx = nextTargetIdx++;
        const target = deepTargets[idx];
        for (let deepTry = 0; deepTry < 2; deepTry++) {
          throwIfAborted(shouldAbort);
          try {
            const enriched = await fetchPostDeepComments(workerTabId, target, shouldAbort);
            if (enriched) {
              const reconciled = reconcilePostAndCommentTimestamps({
                ...enriched,
                groupId: resolvedGroupId || target.groupId,
                groupName: resolvedGroupName || target.groupName
              });
              allPosts = allPosts.map((p) => (p.postId === target.postId ? reconciled : p));
              deepUpdatedBuffer.push(reconciled);
            }
            break;
          } catch (deepErr) {
            if (deepErr && deepErr.isSyncAborted) throw deepErr;
            const msg = (deepErr && deepErr.message) || '';
            if (msg.includes('No tab with id')) {
              return;
            }
            if (deepTry === 0) {
              await new Promise((r) => setTimeout(r, 450));
            }
          }
        }
        completedDeep++;
        if (progressPrefix) {
          await reportProgress(
            progressPrefix + ' · เจาะคอมเมนต์ (' + completedDeep + '/' + deepTargets.length + ')'
          );
        }

        if (deepUpdatedBuffer.length >= 8) {
          const batch = deepUpdatedBuffer.splice(0, deepUpdatedBuffer.length);
          const flush = await ingestPostsInChunks(cfg, resolvedGroupId, resolvedGroupName, batch);
          insertedTotal += flush.inserted;
          updatedTotal += flush.updated;
        }
        await new Promise((r) => setTimeout(r, 140));
      }
    };

    await Promise.all(deepTabPool.slice(0, deepWorkerCount).map((wTabId) => runDeepWorker(wTabId)));

    if (deepUpdatedBuffer.length > 0) {
      const batch = deepUpdatedBuffer.splice(0, deepUpdatedBuffer.length);
      const flush = await ingestPostsInChunks(cfg, resolvedGroupId, resolvedGroupName, batch);
      insertedTotal += flush.inserted;
      updatedTotal += flush.updated;
    }
  }

  return { inserted: insertedTotal, updated: updatedTotal, totalFound: allPosts.length };
}

async function createScraperTabSession(
  initialUrl = 'https://www.facebook.com/',
  shouldAbort = null,
  maxWindows = 3,
  options = {}
) {
  const isManualLane = Boolean(options && options.manualLane);
  const shouldCleanupExisting = !isManualLane && (!options || options.cleanupExisting !== false);
  const windowOffsetIndex =
    options && typeof options.windowOffsetIndex === 'number' ? Math.max(0, options.windowOffsetIndex) : 0;
  const registerHandles = (winIds, tabIds) =>
    isManualLane
      ? registerManualScraperHandles(winIds, tabIds)
      : registerOwnedScraperHandles(winIds, tabIds);
  const untrackHandle = (wid, tid) => {
    if (isManualLane) {
      if (wid) manualCommentWindowIds.delete(wid);
      if (tid) manualCommentTabIds.delete(tid);
    } else {
      if (wid) ownedSessionWindowIds.delete(wid);
      if (tid) ownedSessionTabIds.delete(tid);
    }
  };
  if (shouldCleanupExisting) {
    await cleanupAllOwnedScraperSessions();
  }
  throwIfAborted(shouldAbort);

  const MAX_SCRAPER_WINDOWS = normalizeScraperWindowCount(maxWindows, DEFAULT_CONFIG.scraperWindowCount || 3);
  const slots = []; // { windowId: number | null, tabId: number }
  const ownedWindowIds = [];
  const allTabIds = [];
  let tabOpLock = Promise.resolve();

  const runSerialized = (fn) => {
    const next = tabOpLock.then(fn, fn);
    tabOpLock = next.catch(() => {});
    return next;
  };

  const resolveFirstTabInWindow = async (win) => {
    if (!win || !win.id) return null;
    if (win.tabs && win.tabs[0] && win.tabs[0].id) return win.tabs[0];
    if (chrome.tabs && chrome.tabs.query) {
      try {
        const tabs = await chrome.tabs.query({ windowId: win.id });
        if (tabs && tabs[0] && tabs[0].id) return tabs[0];
      } catch (_e) {}
    }
    return null;
  };

  const spawnBackgroundWindowSlot = async (slotIdx, url, deferRegister = false) => {
    throwIfAborted(shouldAbort);
    const safeIdx = Math.max(0, slotIdx);
    const baseLeft = isManualLane ? 460 + (windowOffsetIndex % 4) * 44 : 24;
    const baseTop = isManualLane ? 64 + (windowOffsetIndex % 4) * 38 : 24;
    const cascadeX = (safeIdx % 5) * 28;
    const cascadeY = (Math.floor(safeIdx / 5) % 3) * 28;
    const targetUrl = url || 'about:blank';

    if (chrome.windows && chrome.windows.create) {
      const windowConfigs = [
        {
          url: targetUrl,
          focused: false,
          width: isManualLane ? 920 : 960,
          height: isManualLane ? 680 : 700,
          left: baseLeft + cascadeX,
          top: baseTop + cascadeY,
          type: 'popup'
        },
        {
          url: targetUrl,
          focused: false,
          width: isManualLane ? 920 : 960,
          height: isManualLane ? 680 : 700,
          type: 'popup'
        },
        {
          url: targetUrl,
          focused: false,
          type: 'normal'
        }
      ];

      for (const winCfg of windowConfigs) {
        try {
          const win = await chrome.windows.create(winCfg);
          const tab = await resolveFirstTabInWindow(win);
          if (win && win.id && tab && tab.id) {
            if (shouldAbort && shouldAbort()) {
              await chrome.windows.remove(win.id).catch(() => {});
              await chrome.tabs.remove(tab.id).catch(() => {});
              throwIfAborted(shouldAbort);
            }
            ownedWindowIds.push(win.id);
            allTabIds.push(tab.id);
            if (!deferRegister) {
              await registerHandles([win.id], [tab.id]);
            }
            if (shouldAbort && shouldAbort()) {
              await chrome.windows.remove(win.id).catch(() => {});
              await chrome.tabs.remove(tab.id).catch(() => {});
              untrackHandle(win.id, tab.id);
              throwIfAborted(shouldAbort);
            }
            return { windowId: win.id, tabId: tab.id };
          }
          if (win && win.id) {
            await chrome.windows.remove(win.id).catch(() => {});
          }
        } catch (e) {
          if (e && e.isSyncAborted) throw e;
        }
      }
    }

    try {
      const fallbackTab = await chrome.tabs.create({ url: targetUrl, active: false });
      if (fallbackTab && fallbackTab.id) {
        if (shouldAbort && shouldAbort()) {
          await chrome.tabs.remove(fallbackTab.id).catch(() => {});
          throwIfAborted(shouldAbort);
        }
        allTabIds.push(fallbackTab.id);
        if (!deferRegister) {
          await registerHandles([], [fallbackTab.id]);
        }
        if (shouldAbort && shouldAbort()) {
          await chrome.tabs.remove(fallbackTab.id).catch(() => {});
          untrackHandle(null, fallbackTab.id);
          throwIfAborted(shouldAbort);
        }
        return { windowId: fallbackTab.windowId || null, tabId: fallbackTab.id };
      }
    } catch (e) {
      if (e && e.isSyncAborted) throw e;
    }
    return null;
  };

  const firstSlot = await spawnBackgroundWindowSlot(0, initialUrl, false);
  if (firstSlot) {
    slots.push(firstSlot);
  } else {
    throw new Error('ไม่สามารถเปิดหน้าต่างเบื้องหลังสำหรับดึงข้อมูลได้');
  }

  const ensureTabs = (desiredCount) =>
    runSerialized(async () => {
      throwIfAborted(shouldAbort);
      const targetCount = Math.max(1, Math.min(MAX_SCRAPER_WINDOWS, Number(desiredCount) || 1));
      const aliveStatuses = await Promise.all(
        slots.map(async (s) => (s && s.tabId ? await isTabAlive(s.tabId) : false))
      );
      const alive = [];
      const missingIndices = [];
      for (let i = 0; i < MAX_SCRAPER_WINDOWS; i++) {
        const s = slots[i];
        if (s && s.tabId && aliveStatuses[i] && !alive.includes(s.tabId)) {
          alive.push(s.tabId);
        } else {
          if (i < slots.length) slots[i] = null;
          missingIndices.push(i);
        }
      }

      const newWinIds = [];
      const newTabIds = [];
      for (let pass = 0; pass < 2 && alive.length < targetCount; pass++) {
        const needed = targetCount - alive.length;
        const candidateSlots = missingIndices
          .filter((idx) => !slots[idx])
          .slice(0, needed);
        if (candidateSlots.length === 0) break;

        for (let b = 0; b < candidateSlots.length && alive.length < targetCount; b += 3) {
          throwIfAborted(shouldAbort);
          const batchIndices = candidateSlots.slice(b, b + 3);
          const createdList = await Promise.all(
            batchIndices.map((idx) => spawnBackgroundWindowSlot(idx, 'about:blank', true))
          );
          for (let j = 0; j < batchIndices.length; j++) {
            const idx = batchIndices[j];
            const created = createdList[j];
            if (created && created.tabId) {
              slots[idx] = created;
              if (!alive.includes(created.tabId)) alive.push(created.tabId);
              if (created.windowId) newWinIds.push(created.windowId);
              newTabIds.push(created.tabId);
            }
          }
          if (b + 3 < candidateSlots.length && alive.length < targetCount) {
            await new Promise((r) => setTimeout(r, 90));
          }
        }
        if (alive.length < targetCount && pass === 0) {
          await new Promise((r) => setTimeout(r, 160));
        }
      }

      if (newWinIds.length > 0 || newTabIds.length > 0) {
        await registerHandles(newWinIds, newTabIds);
      }
      return alive;
    });

  const replaceDeadTab = (deadTabId) =>
    runSerialized(async () => {
      throwIfAborted(shouldAbort);
      let slotIdx = slots.findIndex((s) => s && s.tabId === deadTabId);
      let deadWinId = null;
      if (slotIdx !== -1) {
        deadWinId = slots[slotIdx] && slots[slotIdx].windowId;
        slots[slotIdx] = null;
        if (deadWinId) await chrome.windows.remove(deadWinId).catch(() => {});
      } else {
        slotIdx = slots.findIndex((s) => !s);
        if (slotIdx === -1) slotIdx = Math.min(MAX_SCRAPER_WINDOWS - 1, slots.length);
      }
      if (deadTabId) {
        await chrome.tabs.remove(deadTabId).catch(() => {});
      }
      untrackHandle(deadWinId, deadTabId);
      if (isManualLane) {
        await persistManualScraperHandles();
      } else {
        await persistOwnedScraperHandles();
      }
      const created = await spawnBackgroundWindowSlot(slotIdx, 'about:blank', false);
      if (created) {
        slots[slotIdx] = created;
        return created.tabId;
      }
      return null;
    });

  return {
    tabId: firstSlot.tabId,
    windowId: firstSlot.windowId,
    ensureTabs,
    replaceDeadTab,
    cleanup: async () => {
      if (isManualLane) {
        await cleanupManualScraperHandles(ownedWindowIds, allTabIds);
      } else {
        await cleanupAllOwnedScraperSessions(ownedWindowIds, allTabIds, shouldCleanupExisting);
      }
    }
  };
}

async function scrapeTabAndIngest(
  cfg,
  group,
  syncWindow,
  progressPrefix,
  reusableTabId = null,
  extraTabIds = [],
  onProgress = null,
  knownGroups = [],
  deferDeepPass = false,
  shouldAbort = null
) {
  throwIfAborted(shouldAbort);
  let targetUrl = group.url;
  if (group.sourceKind !== 'page' && targetUrl.includes('/groups/')) {
    if (/sorting_setting=[^&#]+/i.test(targetUrl)) {
      targetUrl = targetUrl.replace(/sorting_setting=[^&#]+/i, 'sorting_setting=CHRONOLOGICAL');
    } else {
      targetUrl = targetUrl.includes('?')
        ? targetUrl + '&sorting_setting=CHRONOLOGICAL'
        : targetUrl.replace(/\\/?$/, '/') + '?sorting_setting=CHRONOLOGICAL';
    }
  }

  let ownedSession = null;
  let tabId = reusableTabId;
  if (!tabId || !(await isTabAlive(tabId))) {
    ownedSession = await createScraperTabSession(targetUrl, shouldAbort, 1, { cleanupExisting: false });
    tabId = ownedSession.tabId;
  }

  const { allowedKeys, forbiddenKeys } = buildGroupKeySet(group, knownGroups);

  try {
    await navigateTabAndWait(
      tabId,
      targetUrl,
      20000,
      {
        expectedIds: Array.from(allowedKeys),
        forbiddenIds: Array.from(forbiddenKeys)
      },
      shouldAbort
    );
    return await scrapeTabHistory(
      cfg,
      tabId,
      group.groupId,
      group.name,
      syncWindow,
      progressPrefix,
      true,
      group.sourceKind || 'group',
      extraTabIds,
      onProgress,
      knownGroups,
      deferDeepPass,
      shouldAbort
    );
  } finally {
    if (ownedSession) {
      await ownedSession.cleanup();
    }
  }
}

function withTimeout(promise, ms, timeoutMessage) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function runDeepCommentPool(
  cfg,
  deepTasks,
  scraperSession,
  shouldAbort = null,
  maxWindows = null,
  poolOptions = null
) {
  if (!Array.isArray(deepTasks) || deepTasks.length === 0) {
    return { inserted: 0, updated: 0, verifiedCompleteCount: 0, incompleteCount: 0, failedCount: 0 };
  }
  const targetLimit = normalizeScraperWindowCount(maxWindows, cfg.scraperWindowCount || 3);
  const deepWorkerCount = Math.max(1, Math.min(targetLimit, deepTasks.length));
  let liveDeepTabs = await scraperSession.ensureTabs(deepWorkerCount);
  if (liveDeepTabs.length < deepWorkerCount) {
    await new Promise((r) => setTimeout(r, 150));
    liveDeepTabs = await scraperSession.ensureTabs(deepWorkerCount);
  }
  let nextTaskIdx = 0;
  let completedDeepTasks = 0;
  let lastDeepProgressMs = 0;
  let inserted = 0;
  let updated = 0;
  let verifiedCompleteCount = 0;
  let incompleteCount = 0;
  const failedRetryQueue = [];
  const flushErrors = [];
  const groupBuffers = new Map();
  let flushChain = Promise.resolve();

  const enqueueGroupFlush = (groupIdKey, forceAllBuf = false) => {
    const entry = groupBuffers.get(groupIdKey);
    if (!entry || entry.posts.length === 0) return;
    const staleMs = entry.lastFlushAt ? Date.now() - entry.lastFlushAt : 0;
    if (!forceAllBuf && entry.posts.length < 4 && staleMs < 10000) return;
    const batch = entry.posts.splice(0, entry.posts.length);
    entry.lastFlushAt = Date.now();
    flushChain = flushChain.then(async () => {
      try {
        const audit = forceAllBuf
          ? {
              deepSyncVerifiedCount: entry.verifiedCount || 0,
              incompleteCommentsCount: entry.incompleteCount || 0,
              note:
                (entry.incompleteCount || 0) > 0
                  ? 'เจาะคอมเมนต์ยืนยันครบ ' + (entry.verifiedCount || 0) + ' โพสต์ · ยังขาด ' + (entry.incompleteCount || 0) + ' โพสต์'
                  : 'เจาะคอมเมนต์ยืนยันครบถ้วน ' + (entry.verifiedCount || 0) + ' โพสต์'
            }
          : null;
        const flush = await ingestPostsInChunks(cfg, entry.groupId, entry.groupName, batch, audit, {
          skipGroupScrapedTimestamp: true
        });
        inserted += flush.inserted;
        updated += flush.updated;
      } catch (flushErr) {
        flushErrors.push((flushErr && flushErr.message) || 'Ingest deep flush error');
      }
    });
  };

  const processSingleDeepTask = async (wTabId, task, allowQueueRetry) => {
    let curTabId = wTabId;
    let succeeded = false;
    let lastTaskErr = null;
    for (let deepTry = 0; deepTry < 2; deepTry++) {
      throwIfAborted(shouldAbort);
      try {
        const enriched = await withTimeout(
          fetchPostDeepComments(curTabId, task.post, shouldAbort),
          420000,
          'Deep comment timeout'
        );
        if (enriched) {
          const reconciled = reconcilePostAndCommentTimestamps({
            ...enriched,
            groupId: task.groupId,
            groupName: task.groupName
          });
          const bufKey = String(task.groupId || '').toLowerCase();
          if (!groupBuffers.has(bufKey)) {
            groupBuffers.set(bufKey, {
              groupId: task.groupId,
              groupName: task.groupName,
              lastFlushAt: Date.now(),
              verifiedCount: 0,
              incompleteCount: 0,
              posts: []
            });
          }
          const entry = groupBuffers.get(bufKey);
          if (reconciled.deepSyncedVersion === '2.2.21' && !reconciled.hasUnexpandedComments) {
            verifiedCompleteCount++;
            entry.verifiedCount++;
          } else {
            incompleteCount++;
            entry.incompleteCount++;
          }
          entry.posts.push(reconciled);
          enqueueGroupFlush(bufKey, false);
          succeeded = true;
        }
        break;
      } catch (deepErr) {
        if (deepErr && deepErr.isSyncAborted) throw deepErr;
        lastTaskErr = deepErr;
        const msg = (deepErr && deepErr.message) || '';
        if (msg.includes('No tab with id')) {
          curTabId = await scraperSession.replaceDeadTab(curTabId);
          if (!curTabId) break;
        }
        if (deepTry === 0) {
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    }
    if (!succeeded && allowQueueRetry) {
      failedRetryQueue.push({ task, error: (lastTaskErr && lastTaskErr.message) || 'Deep fetch failed' });
    }
    return { tabId: curTabId, succeeded, error: lastTaskErr ? lastTaskErr.message : '' };
  };

  const runDeepWorker = async (workerIdx, initialTabId) => {
    if (workerIdx > 0) {
      await new Promise((r) => setTimeout(r, Math.min(workerIdx * 180, 2000)));
    }
    let wTabId = initialTabId;
    while (!(shouldAbort && shouldAbort()) && nextTaskIdx < deepTasks.length) {
      const tIdx = nextTaskIdx++;
      const task = deepTasks[tIdx];

      if (!wTabId || !(await isTabAlive(wTabId))) {
        wTabId = await scraperSession.replaceDeadTab(wTabId);
        if (!wTabId) break;
      }

      const res = await processSingleDeepTask(wTabId, task, true);
      wTabId = res.tabId;

      completedDeepTasks++;
      const nowP = Date.now();
      if (!(shouldAbort && shouldAbort()) && (nowP - lastDeepProgressMs >= 750 || completedDeepTasks === deepTasks.length)) {
        lastDeepProgressMs = nowP;
        const progressText =
          poolOptions && typeof poolOptions.formatProgress === 'function'
            ? poolOptions.formatProgress(completedDeepTasks, deepTasks.length, task)
            : 'เจาะคอมเมนต์ & ตรวจสอบครบถ้วน (' +
              liveDeepTabs.length +
              ' จอ · ' +
              completedDeepTasks +
              '/' +
              deepTasks.length +
              ' โพสต์)' +
              (task.groupName ? ' · ' + task.groupName : '');
        if (!poolOptions || !poolOptions.skipDefaultProgressWrite) {
          if (!poolOptions || !poolOptions.progressKey || poolOptions.progressKey === 'syncProgress') {
            syncStartedAtMs = Date.now();
          }
          await chrome.storage.local.set({
            [poolOptions && poolOptions.progressKey ? poolOptions.progressKey : 'syncProgress']: progressText
          });
        }
        if (poolOptions && typeof poolOptions.onProgress === 'function') {
          await poolOptions.onProgress(progressText, completedDeepTasks, deepTasks.length, task);
        }
      }
      if (!(shouldAbort && shouldAbort()) && nextTaskIdx < deepTasks.length) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  };

  await Promise.all(
    liveDeepTabs.slice(0, deepWorkerCount).map((wTabId, idx) => runDeepWorker(idx, wTabId))
  );

  // Recovery retry pass for any failed deep tasks
  let permanentFailCount = 0;
  if (!(shouldAbort && shouldAbort()) && failedRetryQueue.length > 0) {
    const recoveryTabs = await scraperSession.ensureTabs(1);
    let recTabId = recoveryTabs && recoveryTabs[0];
    for (const item of failedRetryQueue) {
      if (shouldAbort && shouldAbort()) break;
      if (!recTabId || !(await isTabAlive(recTabId))) {
        recTabId = await scraperSession.replaceDeadTab(recTabId);
        if (!recTabId) {
          permanentFailCount++;
          continue;
        }
      }
      const retryRes = await processSingleDeepTask(recTabId, item.task, false);
      recTabId = retryRes.tabId;
      if (!retryRes.succeeded) {
        permanentFailCount++;
        await reportFailure(
          cfg,
          item.task.groupId,
          item.task.groupName,
          'เจาะคอมเมนต์โพสต์ ' + (item.task.post?.postId || '') + ' ไม่สำเร็จ: ' + (retryRes.error || item.error)
        ).catch(() => {});
      }
    }
  }

  for (const bufKey of Array.from(groupBuffers.keys())) {
    enqueueGroupFlush(bufKey, true);
  }
  await flushChain;
  if (flushErrors.length > 0) {
    throw new Error('ส่งข้อมูลคอมเมนต์ที่เจาะมาเข้าเซิร์ฟเวอร์ไม่สำเร็จ: ' + flushErrors[0]);
  }
  return { inserted, updated, verifiedCompleteCount, incompleteCount, failedCount: permanentFailCount };
}

async function executeScheduledSyncRun(myRunId, forceAll = false, targetGroupId = null, overrideWindow = null, overrideWindowCount = null) {
  const shouldAbort = () => isRunAborted(myRunId);
  const cfg = await getConfig();
  let totalInserted = 0;
  let totalUpdated = 0;
  let syncedCount = 0;
  let firstError = '';
  let scraperSession = null;

  try {
    throwIfAborted(shouldAbort);
    await cleanupAllOwnedScraperSessions();
    throwIfAborted(shouldAbort);

    await chrome.storage.local.set({
      syncState: 'running',
      syncProgress: 'กำลังตรวจสอบรายการกลุ่ม/เพจและช่วงเวลาที่กรอง...',
      lastError: ''
    });

    const data = await fetchWithRetry(cfg, '/api/extension/groups', { method: 'GET' });
    throwIfAborted(shouldAbort);
    if (data.settings && data.settings.globalFrequencyMinutes) {
      cfg.frequencyMinutes = Number(data.settings.globalFrequencyMinutes) || cfg.frequencyMinutes;
    }
    const historyDays = Math.max(
      1,
      Math.min(3650, Number(data.settings && data.settings.historyDays) || cfg.historyDays || 15)
    );
    const scraperWindowCount = normalizeScraperWindowCount(
      overrideWindowCount || (data.settings && data.settings.scraperWindowCount),
      cfg.scraperWindowCount || 3
    );
    cfg.scraperWindowCount = scraperWindowCount;
    await chrome.storage.local.set({
      frequencyMinutes: cfg.frequencyMinutes,
      historyDays,
      scraperWindowCount
    });

    const nowMs = Date.now();
    const syncAllReqMs =
      data.settings && data.settings.syncAllRequestedAt
        ? Date.parse(data.settings.syncAllRequestedAt)
        : 0;
    const serverWin = data.settings && data.settings.activeSyncWindow;
    const hasPastOrGroupRestriction = Boolean(
      serverWin && ((Number(serverWin.untilMs) || 0) > 0 || serverWin.groupId)
    );
    const useServerWin = Boolean(
      !overrideWindow &&
        !targetGroupId &&
        serverWin &&
        !hasPastOrGroupRestriction &&
        syncAllReqMs &&
        nowMs - syncAllReqMs <= 2 * 3600 * 1000
    );
    const effectiveWindow = normalizeSyncWindow(
      overrideWindow || (useServerWin ? serverWin : null),
      historyDays
    );
    const effectiveTargetGroupId =
      targetGroupId ||
      (overrideWindow && overrideWindow.groupId) ||
      null;

    const allGroups = data.groups || [];
    const activeGroups = allGroups.filter((g) => g.status === 'active');

    const rawDueGroups = effectiveTargetGroupId
      ? allGroups.filter((g) => g.groupId === effectiveTargetGroupId || g.id === effectiveTargetGroupId)
      : activeGroups.filter((g) => {
          if (forceAll) return true;
          if (!g.lastScrapedAt) return true;
          const lastMs = Date.parse(g.lastScrapedAt);
          if (Number.isNaN(lastMs)) return true;
          if (syncAllReqMs && syncAllReqMs > lastMs) return true;
          if (g.forceSyncRequestedAt && Date.parse(g.forceSyncRequestedAt) > lastMs) return true;
          const freqMs = (Number(g.frequencyMinutes) || cfg.frequencyMinutes || 15) * 60 * 1000;
          return nowMs - lastMs >= freqMs - 30000;
        });

    const seenDueKeys = new Set();
    const dueGroups = [...rawDueGroups]
      .sort((a, b) => {
        const ta = a.lastScrapedAt ? Date.parse(a.lastScrapedAt) : 0;
        const tb = b.lastScrapedAt ? Date.parse(b.lastScrapedAt) : 0;
        return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb);
      })
      .filter((g) => {
        if (!g) return false;
        const idKey = String(g.groupId || '').trim().toLowerCase();
        const urlIdent = extractTargetIdentityFromUrl(g.url || '');
        const urlKey = (urlIdent.targetId || '').toLowerCase();
        if ((idKey && seenDueKeys.has(idKey)) || (urlKey && seenDueKeys.has(urlKey))) {
          return false;
        }
        if (idKey) seenDueKeys.add(idKey);
        if (urlKey) seenDueKeys.add(urlKey);
        return true;
      });

    const computeNextScheduledSyncAt = (groupsList, fallbackMinutes) => {
      const now = Date.now();
      let earliest = 0;
      for (const grp of groupsList || []) {
        if (!grp) continue;
        const freqMs = (Number(grp.frequencyMinutes) || Number(fallbackMinutes) || 15) * 60 * 1000;
        const lastMs = grp.lastScrapedAt ? Date.parse(grp.lastScrapedAt) : 0;
        const dueMs = lastMs && !Number.isNaN(lastMs) ? lastMs + freqMs : now + 60 * 1000;
        if (!earliest || dueMs < earliest) earliest = dueMs;
      }
      if (!earliest) earliest = now + (Number(fallbackMinutes) || 15) * 60 * 1000;
      return new Date(Math.max(now + 60 * 1000, earliest)).toISOString();
    };

    if (dueGroups.length === 0) {
      if (!shouldAbort()) {
        await chrome.storage.local.set({
          syncState: 'idle',
          syncProgress: '',
          nextSyncAt: computeNextScheduledSyncAt(activeGroups, cfg.frequencyMinutes)
        });
      }
      return { ok: true, syncedCount: 0, inserted: 0, updated: 0 };
    }

    const feedWorkerCount = Math.max(1, Math.min(scraperWindowCount, dueGroups.length));
    scraperSession = await createScraperTabSession('https://www.facebook.com/', shouldAbort, scraperWindowCount);
    let workerTabs = await scraperSession.ensureTabs(feedWorkerCount);
    if (workerTabs.length < feedWorkerCount) {
      await new Promise((r) => setTimeout(r, 150));
      workerTabs = await scraperSession.ensureTabs(feedWorkerCount);
    }

    let nextGroupIdx = 0;
    let finishedGroups = 0;
    let abortAllLogin = false;
    const workerStatuses = new Map();
    const succeededGroupIds = new Set();
    const failedGroupsMap = new Map();
    let lastProgressWriteMs = 0;
    const rawDeepTasks = [];
    const perGroupTimeoutMs =
      effectiveWindow.range === 'all' || (Number(effectiveWindow.days) || 0) > 30
        ? 10 * 60 * 1000
        : 5 * 60 * 1000;

    const publishWorkerProgress = async (workerIdx, text, force = false) => {
      if (shouldAbort()) return;
      syncStartedAtMs = Date.now();
      if (text) {
        workerStatuses.set(workerIdx, text);
      } else {
        workerStatuses.delete(workerIdx);
      }
      const nowTick = Date.now();
      if (!force && nowTick - lastProgressWriteMs < 750) return;
      lastProgressWriteMs = nowTick;
      const activeList = Array.from(workerStatuses.values()).slice(0, 3);
      const retryNote =
        failedGroupsMap.size > 0 ? ' (รอซ้ำ ' + failedGroupsMap.size + ')' : '';
      const summary =
        dueGroups.length === 1
          ? activeList[0] || ''
          : 'ดึงฟีด (' +
            workerTabs.length +
            ' จอ) ' +
            succeededGroupIds.size +
            '/' +
            dueGroups.length +
            retryNote +
            ' [' +
            effectiveWindow.label +
            ']' +
            (activeList.length > 0 ? ' · ' + activeList.join(' | ') : '');
      await chrome.storage.local.set({ syncProgress: summary });
    };

    const runSingleGroupAttempt = async (group, workerIdx, currentTabId, attemptLabel = '') => {
      const basePrefix =
        dueGroups.length === 1 ? group.name + ' [' + effectiveWindow.label + ']' : group.name;
      const prefix = attemptLabel ? basePrefix + ' ' + attemptLabel : basePrefix;
      await publishWorkerProgress(workerIdx, prefix, true);

      let tabId = currentTabId;
      for (let tabRetry = 0; tabRetry < 2; tabRetry++) {
        throwIfAborted(shouldAbort);
        if (!tabId || !(await isTabAlive(tabId))) {
          tabId = await scraperSession.replaceDeadTab(tabId);
          if (!tabId) {
            return { ok: false, tabId, error: 'ไม่สามารถเปิดแท็บดึงข้อมูลกลุ่ม ' + group.name + ' ได้' };
          }
        }
        try {
          const res = await withTimeout(
            scrapeTabAndIngest(
              cfg,
              group,
              effectiveWindow,
              prefix,
              tabId,
              [],
              (msgText) => publishWorkerProgress(workerIdx, msgText, false),
              allGroups,
              true,
              shouldAbort
            ),
            perGroupTimeoutMs,
            'หมดเวลาในการดึงฟีดกลุ่ม ' + group.name
          );
          totalInserted += Number(res && res.inserted) || 0;
          totalUpdated += Number(res && res.updated) || 0;
          const gId = (res && res.resolvedGroupId) || group.groupId;
          const gName = (res && res.resolvedGroupName) || group.name;
          const dTargets = Array.isArray(res && res.deepTargets) ? res.deepTargets : [];
          for (const post of dTargets) {
            rawDeepTasks.push({ groupId: gId, groupName: gName, post });
          }
          return { ok: true, tabId };
        } catch (err) {
          if (err && err.isSyncAborted) throw err;
          const msg = (err && err.message) || 'Scrape failed';
          if (msg.includes('ล็อกอิน')) {
            return { ok: false, tabId, error: msg, isLoginWall: true };
          }
          if (tabRetry === 0 && (msg.includes('No tab with id') || msg.includes('Target closed'))) {
            tabId = await scraperSession.replaceDeadTab(tabId);
            continue;
          }
          return { ok: false, tabId, error: msg };
        }
      }
      return { ok: false, tabId, error: 'ดึงข้อมูลกลุ่ม ' + group.name + ' ไม่สำเร็จ' };
    };

    // Phase 1: Parallel background feed scan with staggered launch (up to 15 concurrent windows)
    const runFeedWorker = async (workerIdx, initialTabId) => {
      if (workerIdx > 0) {
        await new Promise((r) => setTimeout(r, Math.min(workerIdx * 180, 2000)));
      }
      let currentTabId = initialTabId;
      while (!abortAllLogin && !shouldAbort() && nextGroupIdx < dueGroups.length) {
        const i = nextGroupIdx++;
        const group = dueGroups[i];
        const outcome = await runSingleGroupAttempt(group, workerIdx, currentTabId, '');
        currentTabId = outcome.tabId;
        if (outcome.ok) {
          syncedCount++;
          succeededGroupIds.add(group.id || group.groupId);
          failedGroupsMap.delete(group.id || group.groupId);
        } else {
          if (!firstError) firstError = outcome.error;
          failedGroupsMap.set(group.id || group.groupId, { group, error: outcome.error });
          if (outcome.isLoginWall) {
            if (!shouldAbort()) {
              await chrome.storage.local.set({ lastError: outcome.error });
            }
            abortAllLogin = true;
          }
        }
        finishedGroups++;
        await publishWorkerProgress(workerIdx, '', true);
        if (!shouldAbort() && nextGroupIdx < dueGroups.length) {
          await new Promise((r) => setTimeout(r, 200));
        }
      }
    };

    await Promise.all(
      workerTabs.slice(0, feedWorkerCount).map((wTabId, idx) => runFeedWorker(idx, wTabId))
    );
    throwIfAborted(shouldAbort);

    // Phase 1.5: Gentle automatic retry passes (max 2 concurrent windows) for any failed/throttled groups
    for (let retryRound = 1; retryRound <= 2 && !abortAllLogin && !shouldAbort() && failedGroupsMap.size > 0; retryRound++) {
      const retryList = Array.from(failedGroupsMap.values()).map((entry) => entry.group);
      await chrome.storage.local.set({
        syncProgress:
          'ดึงซ้ำอัตโนมัติรอบ ' +
          retryRound +
          ' สำหรับ ' +
          retryList.length +
          ' กลุ่มที่ยังไม่ครบ...'
      });
      await new Promise((r) => setTimeout(r, 2500));
      throwIfAborted(shouldAbort);

      const retryWorkerCount = Math.max(1, Math.min(2, retryList.length));
      const retryTabs = await scraperSession.ensureTabs(retryWorkerCount);
      let retryIdx = 0;

      const runRetryWorker = async (wIdx, initialTabId) => {
        let curTabId = initialTabId;
        while (!abortAllLogin && !shouldAbort() && retryIdx < retryList.length) {
          const grp = retryList[retryIdx++];
          const key = grp.id || grp.groupId;
          // Use a fresh tab on retry round 2 if round 1 still struggled
          if (retryRound >= 2 && curTabId) {
            curTabId = await scraperSession.replaceDeadTab(curTabId);
          }
          const outcome = await runSingleGroupAttempt(
            grp,
            wIdx,
            curTabId,
            '(ลองซ้ำ ' + retryRound + ')'
          );
          curTabId = outcome.tabId;
          if (outcome.ok) {
            syncedCount++;
            succeededGroupIds.add(key);
            failedGroupsMap.delete(key);
          } else {
            failedGroupsMap.set(key, { group: grp, error: outcome.error });
            if (outcome.isLoginWall) {
              abortAllLogin = true;
              firstError = outcome.error;
              if (!shouldAbort()) {
                await chrome.storage.local.set({ lastError: outcome.error });
              }
            }
          }
          await publishWorkerProgress(wIdx, '', true);
          if (!shouldAbort() && retryIdx < retryList.length) {
            await new Promise((r) => setTimeout(r, 800));
          }
        }
      };

      await Promise.all(
        retryTabs.slice(0, retryWorkerCount).map((tId, idx) => runRetryWorker(idx, tId))
      );
    }

    // Report only permanently failed groups (after automatic retries) so UI stays truthful without false alarms
    for (const entry of failedGroupsMap.values()) {
      await reportFailure(cfg, entry.group.groupId, entry.group.name, entry.error);
    }
    throwIfAborted(shouldAbort);

    // Prioritize 100% of IN-WINDOW deep tasks first, plus up to 100/50 newest/highest-gap out-of-window repairs
    const inWinDeepTasks = rawDeepTasks.filter((t) => !(t.post && t.post._isOlderBacklog));
    const olderDeepTasks = rawDeepTasks
      .filter((t) => Boolean(t.post && t.post._isOlderBacklog))
      .sort((a, b) => comparePostsTimelineDesc(a.post, b.post))
      .slice(0, dueGroups.length > 1 ? 100 : 50);
    const allDeepTasks = [...inWinDeepTasks, ...olderDeepTasks].map((t) => {
      if (t.post && '_isOlderBacklog' in t.post) {
        const { _isOlderBacklog, ...cleanPost } = t.post;
        return { ...t, post: cleanPost };
      }
      return t;
    });

    // Phase 2: Run up to configured number of separate background windows concurrently for deep comment & media extraction
    if (!abortAllLogin && !shouldAbort() && allDeepTasks.length > 0) {
      syncStartedAtMs = Date.now();
      const deepRes = await runDeepCommentPool(cfg, allDeepTasks, scraperSession, shouldAbort, scraperWindowCount);
      totalInserted += deepRes.inserted;
      totalUpdated += deepRes.updated;
    }

    throwIfAborted(shouldAbort);
    const remainingFailed = Array.from(failedGroupsMap.values());
    const missingNames = remainingFailed
      .map((f) => f.group.name)
      .slice(0, 5)
      .join(', ');
    const moreMissingText =
      remainingFailed.length > 5 ? ' และอีก ' + (remainingFailed.length - 5) + ' กลุ่ม' : '';
    const summaryText =
      remainingFailed.length > 0
        ? 'ซิงค์สำเร็จ ' +
          syncedCount +
          '/' +
          dueGroups.length +
          ' กลุ่ม (' +
          effectiveWindow.label +
          ': +ใหม่ ' +
          totalInserted +
          ' / อัปเดต ' +
          totalUpdated +
          ') · ค้าง ' +
          remainingFailed.length +
          ' กลุ่ม: ' +
          missingNames +
          moreMissingText +
          ' (ระบบจะลองดึงซ้ำรอบถัดไปอัตโนมัติ)'
        : 'ซิงค์ครบ ' +
          syncedCount +
          '/' +
          dueGroups.length +
          ' กลุ่ม (' +
          effectiveWindow.label +
          ': +ใหม่ ' +
          totalInserted +
          ' / อัปเดต ' +
          totalUpdated +
          ')';

    await chrome.storage.local.set({
      syncState: 'idle',
      syncProgress: '',
      lastSyncAt: new Date().toISOString(),
      lastSyncSummary: summaryText,
      lastError:
        syncedCount === 0 && firstError
          ? firstError
          : remainingFailed.length > 0 && abortAllLogin
            ? firstError
            : '',
      nextSyncAt: computeNextScheduledSyncAt(activeGroups, cfg.frequencyMinutes)
    });
    return {
      ok: syncedCount > 0 || remainingFailed.length === 0,
      syncedCount,
      totalGroups: dueGroups.length,
      failedCount: remainingFailed.length,
      inserted: totalInserted,
      updated: totalUpdated,
      error: remainingFailed.length > 0 ? firstError || summaryText : undefined
    };
  } catch (err) {
    if (err && err.isSyncAborted) {
      return { ok: false, aborted: true };
    }
    if (!shouldAbort()) {
      await chrome.storage.local.set({
        syncState: 'idle',
        syncProgress: '',
        lastError: (err && err.message) || 'Sync error'
      });
    }
    return { ok: false, error: (err && err.message) || 'Sync error' };
  } finally {
    if (myRunId === activeSyncRunId) {
      if (scraperSession) {
        await scraperSession.cleanup();
      } else {
        await cleanupAllOwnedScraperSessions();
      }
      isSyncRunning = false;
      syncStartedAtMs = 0;
    }
  }
}

async function runScheduledSync(forceAll = false, targetGroupId = null, overrideWindow = null, replaceExisting = false, overrideWindowCount = null) {
  if (!replaceExisting && isSyncRunning) {
    if (syncStartedAtMs && Date.now() - syncStartedAtMs <= SYNC_STALE_MS) {
      return { skipped: true };
    }
    isSyncRunning = false;
  }

  const prevPromise = activeSyncPromise;
  const myRunId = ++activeSyncRunId;
  isSyncRunning = true;
  syncStartedAtMs = Date.now();

  const runPromise = (async () => {
    if (replaceExisting) {
      await cleanupAllOwnedScraperSessions();
      await Promise.race([
        prevPromise.catch(() => {}),
        new Promise((r) => setTimeout(r, 900))
      ]);
      if (myRunId !== activeSyncRunId) {
        return { ok: false, aborted: true };
      }
    }
    return await executeScheduledSyncRun(myRunId, forceAll, targetGroupId, overrideWindow, overrideWindowCount);
  })();

  activeSyncPromise = runPromise.catch(() => ({ ok: false }));
  return await runPromise;
}

async function runWatchlistSync(forceAll = false, targetPostId = null, overrideWindowCount = null, replaceExisting = false, includeAny = false) {
  if (!replaceExisting && isSyncRunning) {
    if (syncStartedAtMs && Date.now() - syncStartedAtMs <= SYNC_STALE_MS) {
      return { skipped: true };
    }
    isSyncRunning = false;
  }

  const prevPromise = activeSyncPromise;
  const myRunId = ++activeSyncRunId;
  isSyncRunning = true;
  syncStartedAtMs = Date.now();

  const runPromise = (async () => {
    const shouldAbort = () => isRunAborted(myRunId);
    let scraperSession = null;
    try {
      if (replaceExisting) {
        await cleanupAllOwnedScraperSessions();
        await Promise.race([
          prevPromise.catch(() => {}),
          new Promise((r) => setTimeout(r, 900))
        ]);
        if (shouldAbort()) return { ok: false, aborted: true };
      }

      const cfg = await getConfig();
      const queryParams = [];
      if (!forceAll) queryParams.push('dueOnly=1');
      if (targetPostId) queryParams.push('postId=' + encodeURIComponent(String(targetPostId)));
      if (includeAny && targetPostId) queryParams.push('includeAny=1');
      const apiPath = '/api/extension/watchlist' + (queryParams.length > 0 ? '?' + queryParams.join('&') : '');
      const data = await fetchWithRetry(cfg, apiPath, { method: 'GET' });
      throwIfAborted(shouldAbort);

      const watchPosts = Array.isArray(data && data.posts) ? data.posts : [];
      if (watchPosts.length === 0) {
        return { ok: true, skipped: true, syncedCount: 0 };
      }

      const rawWinCount = normalizeScraperWindowCount(
        overrideWindowCount || (data && data.scraperWindowCount),
        cfg.scraperWindowCount || 3
      );
      const winCount = watchPosts.length === 1 ? 1 : rawWinCount;
      cfg.scraperWindowCount = rawWinCount;
      await chrome.storage.local.set({
        syncState: 'running',
        syncProgress:
          includeAny && watchPosts.length === 1
            ? 'กำลังดึงคอมเมนต์และยอดโพสต์ "' + (watchPosts[0].groupName || 'Facebook') + '"...'
            : 'กำลังติดตามโพสต์ร้อนแรง (' + watchPosts.length + ' โพสต์)...',
        lastError: ''
      });

      scraperSession = await createScraperTabSession('https://www.facebook.com/', shouldAbort, winCount);
      const tasks = watchPosts.map((p) => ({
        groupId: p.groupId || '',
        groupName: p.groupName || '',
        post: {
          postId: p.postId,
          groupId: p.groupId || '',
          groupName: p.groupName || '',
          authorName: p.authorName || 'สมาชิกกลุ่ม/เพจ Facebook',
          postContent: p.postContent || '',
          postUrl: p.postUrl,
          postedAt: p.postedAt || new Date().toISOString(),
          hasParsedTimestamp: Boolean(p.postedAt),
          timestampPrecision: Number(p.timestampPrecision) || 0,
          hasUnexpandedComments: true,
          comments: [],
          mediaUrls: [],
          stickerUrls: [],
          stickerLabels: [],
          engagementMetrics: p.engagementMetrics || { likes: 0, comments: 0, shares: 0 }
        }
      }));

      const poolRes = await runDeepCommentPool(cfg, tasks, scraperSession, shouldAbort, winCount);
      throwIfAborted(shouldAbort);
      const singleDiag =
        watchPosts.length === 1 ? lastDeepPostDiagnostics.get(String(watchPosts[0].postId || '').trim()) || null : null;
      const singleDiagText = singleDiag ? formatDeepPostDiagnostic(singleDiag) : '';
      const summaryText =
        watchPosts.length === 1 && singleDiagText
          ? 'อัปเดตโพสต์ ' + (watchPosts[0].groupName || 'Facebook') + ' · ' + singleDiagText
          : 'อัปเดตโพสต์ที่ติดตาม ' +
            watchPosts.length +
            ' โพสต์ (อัปเดต ' +
            (poolRes.updated || 0) +
            ' / +ใหม่ ' +
            (poolRes.inserted || 0) +
            ')';
      await chrome.storage.local.set({
        syncState: 'idle',
        syncProgress: '',
        lastSyncAt: new Date().toISOString(),
        lastSyncSummary: summaryText,
        lastError: ''
      });
      return {
        ok: true,
        syncedCount: watchPosts.length,
        inserted: poolRes.inserted || 0,
        updated: poolRes.updated || 0,
        diagnostic: singleDiagText || undefined
      };
    } catch (err) {
      if (err && err.isSyncAborted) {
        return { ok: false, aborted: true };
      }
      if (!shouldAbort()) {
        await chrome.storage.local.set({
          syncState: 'idle',
          syncProgress: '',
          lastError: (err && err.message) || 'Watchlist sync error'
        });
      }
      return { ok: false, error: (err && err.message) || 'Watchlist sync error' };
    } finally {
      if (myRunId === activeSyncRunId) {
        if (scraperSession) {
          await scraperSession.cleanup();
        } else {
          await cleanupAllOwnedScraperSessions();
        }
        isSyncRunning = false;
        syncStartedAtMs = 0;
      }
    }
  })();

  activeSyncPromise = runPromise.catch(() => ({ ok: false }));
  return await runPromise;
}

async function runDedicatedSinglePostCommentSync(targetPostId) {
  const postKey = String(targetPostId || '').trim();
  if (!postKey) {
    return { ok: false, error: 'ไม่พบรหัสโพสต์ที่ต้องการดึงคอมเมนต์' };
  }
  if (activeManualPostTasks.has(postKey)) {
    return { ok: true, started: true, alreadyRunning: true };
  }

  const windowOffsetIndex = activeManualPostTasks.size;
  const taskState = {
    postId: postKey,
    label: 'Facebook',
    progress: 'กำลังเปิดหน้าต่างแยกเพื่อดึงคอมเมนต์...',
    startedAt: Date.now()
  };
  activeManualPostTasks.set(postKey, taskState);
  const startUpdates = {
    manualCommentActiveCount: activeManualPostTasks.size,
    manualCommentProgress: buildManualCommentProgressText()
  };
  if (activeManualPostTasks.size === 1) {
    startUpdates.lastManualCommentError = '';
  }
  await chrome.storage.local.set(startUpdates);

  let scraperSession = null;
  try {
    const cfg = await getConfig();
    const apiPath = '/api/extension/watchlist?postId=' + encodeURIComponent(postKey) + '&includeAny=1';
    const data = await fetchWithRetry(cfg, apiPath, { method: 'GET' });
    const watchPosts = Array.isArray(data && data.posts) ? data.posts : [];
    if (watchPosts.length === 0) {
      const doneAt = new Date().toISOString();
      await chrome.storage.local.set({
        lastManualCommentAt: doneAt,
        lastManualCommentSummary: 'ไม่พบข้อมูลโพสต์ที่ต้องการดึงคอมเมนต์',
        lastManualCommentError: ''
      });
      return { ok: true, skipped: true, syncedCount: 0 };
    }

    const postItem = watchPosts[0];
    taskState.label = postItem.groupName || 'Facebook';
    taskState.progress = 'แยกจอดึงคอมเมนต์ "' + taskState.label + '"...';
    await chrome.storage.local.set({
      manualCommentActiveCount: activeManualPostTasks.size,
      manualCommentProgress: buildManualCommentProgressText()
    });

    scraperSession = await createScraperTabSession('https://www.facebook.com/', null, 1, {
      cleanupExisting: false,
      manualLane: true,
      windowOffsetIndex
    });

    const tasks = [
      {
        groupId: postItem.groupId || '',
        groupName: postItem.groupName || '',
        post: {
          postId: postItem.postId,
          groupId: postItem.groupId || '',
          groupName: postItem.groupName || '',
          authorName: postItem.authorName || 'สมาชิกกลุ่ม/เพจ Facebook',
          postContent: postItem.postContent || '',
          postUrl: postItem.postUrl,
          postedAt: postItem.postedAt || new Date().toISOString(),
          hasParsedTimestamp: Boolean(postItem.postedAt),
          timestampPrecision: Number(postItem.timestampPrecision) || 0,
          preservePostMeta: true,
          hasUnexpandedComments: true,
          comments: [],
          mediaUrls: [],
          stickerUrls: [],
          stickerLabels: [],
          engagementMetrics: postItem.engagementMetrics || { likes: 0, comments: 0, shares: 0 }
        }
      }
    ];

    const poolRes = await runDeepCommentPool(cfg, tasks, scraperSession, null, 1, {
      skipDefaultProgressWrite: true,
      formatProgress: (done, total, task) =>
        'แยกจอดึงคอมเมนต์ "' +
        ((task && task.groupName) || taskState.label) +
        '" (' +
        done +
        '/' +
        total +
        ')',
      onProgress: async (text) => {
        taskState.progress = text;
        await chrome.storage.local.set({
          manualCommentActiveCount: activeManualPostTasks.size,
          manualCommentProgress: buildManualCommentProgressText()
        });
      }
    });

    const singleDiag = lastDeepPostDiagnostics.get(String(postItem.postId || '').trim()) || null;
    const singleDiagErr = lastDeepPostErrors.get(String(postItem.postId || '').trim()) || '';
    const singleDiagText = singleDiag ? formatDeepPostDiagnostic(singleDiag) : '';
    const failedCount = Number(poolRes && poolRes.failedCount) || 0;
    const doneAt = new Date().toISOString();
    if (failedCount > 0) {
      const failMsg =
        singleDiagErr ||
        ('เปิดหน้าโพสต์ ' + (postItem.groupName || 'Facebook') + ' เพื่อดึงคอมเมนต์ไม่สำเร็จ กรุณาลองกดใหม่อีกครั้ง');
      await chrome.storage.local.set({
        lastManualCommentAt: doneAt,
        lastManualCommentError: failMsg
      });
      return { ok: false, error: failMsg, failedCount };
    }
    const summaryText = singleDiagText
      ? 'แยกจอดึงคอมเมนต์ ' + (postItem.groupName || 'Facebook') + ' · ' + singleDiagText
      : 'แยกจอดึงคอมเมนต์ ' + (postItem.groupName || 'Facebook') + ' สำเร็จ';
    const updates = {
      lastManualCommentAt: doneAt,
      lastManualCommentSummary: summaryText
    };
    if (activeManualPostTasks.size <= 1) {
      updates.lastManualCommentError = '';
    }
    if (!isSyncRunning) {
      updates.lastSyncAt = doneAt;
      updates.lastSyncSummary = summaryText;
    }
    await chrome.storage.local.set(updates);
    return {
      ok: true,
      syncedCount: 1,
      inserted: poolRes.inserted || 0,
      updated: poolRes.updated || 0,
      diagnostic: singleDiagText || undefined
    };
  } catch (err) {
    const errMsg = (err && err.message) || 'Separate comment window sync error';
    await chrome.storage.local.set({
      lastManualCommentAt: new Date().toISOString(),
      lastManualCommentError: errMsg
    });
    return { ok: false, error: errMsg };
  } finally {
    if (scraperSession) {
      await scraperSession.cleanup().catch(() => {});
    }
    activeManualPostTasks.delete(postKey);
    await chrome.storage.local.set({
      manualCommentActiveCount: activeManualPostTasks.size,
      manualCommentProgress: buildManualCommentProgressText()
    });
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (
    (msg.type === 'BRIDGE_SYNC_ORIGIN' || msg.type === 'BRIDGE_SYNC_CONFIG') &&
    isValidServerOrigin(msg.serverUrl)
  ) {
    const liveOrigin = new URL(msg.serverUrl).origin.replace(/\\/+$/, '');
    const liveToken =
      msg.extensionToken && typeof msg.extensionToken === 'string'
        ? msg.extensionToken.trim()
        : '';
    const liveWindowCount =
      msg.scraperWindowCount !== undefined && msg.scraperWindowCount !== null
        ? normalizeScraperWindowCount(msg.scraperWindowCount, DEFAULT_CONFIG.scraperWindowCount || 3)
        : null;
    const tabId = sender && sender.tab && sender.tab.id ? sender.tab.id : null;
    const frameId = sender && typeof sender.frameId === 'number' ? sender.frameId : null;
    lastBridgeAtMs = Date.now();
    void ensureAlarmRunning();
    chrome.storage.local
      .get(['serverUrl', 'extensionToken', 'scraperWindowCount', 'bridgeTabId', 'bridgeFrameId'])
      .then((stored) => {
        const updates = {};
        if (tabId && stored.bridgeTabId !== tabId) updates.bridgeTabId = tabId;
        if (frameId !== null && stored.bridgeFrameId !== frameId) updates.bridgeFrameId = frameId;
        if (liveOrigin && stored.serverUrl !== liveOrigin) {
          updates.serverUrl = liveOrigin;
        }
        if (liveToken && stored.extensionToken !== liveToken) {
          updates.extensionToken = liveToken;
        }
        if (liveWindowCount !== null && stored.scraperWindowCount !== liveWindowCount) {
          updates.scraperWindowCount = liveWindowCount;
        }
        if (Object.keys(updates).length === 0) {
          return;
        }
        return chrome.storage.local.set(updates);
      })
      .then(() => sendResponse({ ok: true, serverUrl: liveOrigin, lastBridgeAt: lastBridgeAtMs }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'UPDATE_CONFIG') {
    const nextCfg = { ...(msg.config || {}) };
    if (nextCfg.scraperWindowCount !== undefined) {
      nextCfg.scraperWindowCount = normalizeScraperWindowCount(nextCfg.scraperWindowCount, DEFAULT_CONFIG.scraperWindowCount || 3);
    }
    chrome.storage.local.set(nextCfg).then(() => {
      setupAlarm(Boolean(nextCfg.autoEnabled));
      if (nextCfg.autoEnabled) {
        setTimeout(() => {
          runScheduledSync(false).catch(() => {});
        }, 2500);
      }
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg.type === 'START_SYNC_NOW') {
    const overrideWin = msg.syncWindow || (msg.syncRange && msg.syncRange !== 'server' ? { range: msg.syncRange } : null);
    const targetGrp = msg.targetGroupId ? String(msg.targetGroupId) : null;
    const winCount = msg.scraperWindowCount ? normalizeScraperWindowCount(msg.scraperWindowCount) : null;
    runScheduledSync(true, targetGrp, overrideWin, true, winCount).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'START_SYNC_GROUP' && msg.groupId) {
    const overrideWin = msg.syncWindow || null;
    const winCount = msg.scraperWindowCount ? normalizeScraperWindowCount(msg.scraperWindowCount) : null;
    runScheduledSync(true, String(msg.groupId), overrideWin, true, winCount).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'START_SYNC_WATCHLIST') {
    const targetPostId = msg.postId ? String(msg.postId) : null;
    const winCount = msg.scraperWindowCount ? normalizeScraperWindowCount(msg.scraperWindowCount) : null;
    const includeAny = Boolean(msg.includeAny && targetPostId);
    if (includeAny && targetPostId) {
      const alreadyRunning = activeManualPostTasks.has(targetPostId);
      runDedicatedSinglePostCommentSync(targetPostId).catch(() => {});
      sendResponse({ ok: true, started: true, parallel: true, alreadyRunning });
      return false;
    }
    runWatchlistSync(true, targetPostId, winCount, true, false).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'CLEAR_LAST_ERROR') {
    chrome.storage.local
      .set({ lastError: '', lastManualCommentError: '' })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'START_SYNC_TAB' && msg.tabId) {
    const prevPromise = activeSyncPromise;
    const myRunId = ++activeSyncRunId;
    const shouldAbort = () => isRunAborted(myRunId);
    isSyncRunning = true;
    syncStartedAtMs = Date.now();
    activeSyncPromise = (async () => {
      await cleanupAllOwnedScraperSessions();
      await Promise.race([
        prevPromise.catch(() => {}),
        new Promise((r) => setTimeout(r, 900))
      ]);
      if (shouldAbort()) return;

      const cfg = await getConfig();
      let days = Math.max(1, Math.min(3650, Number(cfg.historyDays) || 15));
      let scraperWindowCount = normalizeScraperWindowCount(
        msg.scraperWindowCount,
        cfg.scraperWindowCount || 3
      );
      let serverWin = null;
      let knownGroups = [];
      try {
        try {
          const settingsRes = await apiFetch(cfg, '/api/extension/groups', { method: 'GET' });
          if (settingsRes && Array.isArray(settingsRes.groups)) {
            knownGroups = settingsRes.groups;
          }
          if (settingsRes && settingsRes.settings) {
            if (settingsRes.settings.historyDays) {
              days = Math.max(1, Math.min(3650, Number(settingsRes.settings.historyDays) || days));
              await chrome.storage.local.set({ historyDays: days });
            }
            if (!msg.scraperWindowCount && settingsRes.settings.scraperWindowCount) {
              scraperWindowCount = normalizeScraperWindowCount(
                settingsRes.settings.scraperWindowCount,
                scraperWindowCount
              );
              await chrome.storage.local.set({ scraperWindowCount });
            }
            if (settingsRes.settings.activeSyncWindow) {
              serverWin = settingsRes.settings.activeSyncWindow;
            }
          }
        } catch (_e) {}
        cfg.scraperWindowCount = scraperWindowCount;
        throwIfAborted(shouldAbort);

        const safeServerWin =
          serverWin && !serverWin.groupId && !(Number(serverWin.untilMs) > 0)
            ? serverWin
            : null;
        const explicitWin =
          msg.syncRange && msg.syncRange !== 'server'
            ? { range: msg.syncRange }
            : safeServerWin;
        const syncWindow = normalizeSyncWindow(explicitWin, days);

        const tabInfo = await chrome.tabs.get(msg.tabId).catch(() => null);
        const tabUrl = (tabInfo && tabInfo.url) || '';
        const kind = tabUrl.includes('/groups/') ? 'group' : 'page';

        await chrome.storage.local.set({
          syncState: 'running',
          syncProgress: 'กำลังดึงโพสต์และเจาะคอมเมนต์ทุกโพสต์ (' + syncWindow.label + ') จากหน้านี้...',
          lastError: ''
        });
        let deepScraperSession = null;
        try {
          const res = await scrapeTabHistory(
            cfg,
            msg.tabId,
            '',
            '',
            syncWindow,
            'กำลังดึงหน้าปัจจุบัน (' + syncWindow.label + ')',
            true,
            kind,
            [],
            null,
            knownGroups,
            true,
            shouldAbort
          );
          let insertedCount = Number(res && res.inserted) || 0;
          let updatedCount = Number(res && res.updated) || 0;
          const dTargets = Array.isArray(res && res.deepTargets) ? res.deepTargets : [];
          if (!shouldAbort() && dTargets.length > 0) {
            deepScraperSession = await createScraperTabSession('https://www.facebook.com/', shouldAbort, scraperWindowCount);
            const neededDeepTabs = Math.max(1, Math.min(scraperWindowCount, dTargets.length));
            await deepScraperSession.ensureTabs(neededDeepTabs);
            const deepTasks = dTargets.map((post) => ({
              groupId: (res && res.resolvedGroupId) || '',
              groupName: (res && res.resolvedGroupName) || '',
              post
            }));
            const deepRes = await runDeepCommentPool(cfg, deepTasks, deepScraperSession, shouldAbort, scraperWindowCount);
            insertedCount += deepRes.inserted;
            updatedCount += deepRes.updated;
          }
          if (!shouldAbort()) {
            await chrome.storage.local.set({
              syncState: 'idle',
              syncProgress: '',
              lastSyncAt: new Date().toISOString(),
              lastSyncSummary:
                'ดึงหน้านี้สำเร็จ (' +
                syncWindow.label +
                ': +ใหม่ ' +
                insertedCount +
                ' / อัปเดต ' +
                updatedCount +
                ' จาก ' +
                ((res && res.totalFound) || 0) +
                ' โพสต์)'
            });
          }
        } finally {
          if (deepScraperSession) {
            await deepScraperSession.cleanup();
          }
        }
      } catch (err) {
        if (!(err && err.isSyncAborted) && !shouldAbort()) {
          await chrome.storage.local.set({
            syncState: 'idle',
            syncProgress: '',
            lastError: (err && err.message) || 'ดึงข้อมูลหน้านี้ไม่สำเร็จ'
          });
        }
      } finally {
        if (myRunId === activeSyncRunId) {
          await cleanupAllOwnedScraperSessions();
          isSyncRunning = false;
          syncStartedAtMs = 0;
        }
      }
    })();
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'RUN_SYNC_NOW') {
    runScheduledSync(true, null, null, true)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'RESET_DEFAULT_CONFIG') {
    chrome.storage.local
      .set({
        serverUrl: DEFAULT_CONFIG.serverUrl,
        extensionToken: DEFAULT_CONFIG.extensionToken,
        frequencyMinutes: DEFAULT_CONFIG.frequencyMinutes,
        scraperWindowCount: DEFAULT_CONFIG.scraperWindowCount,
        autoEnabled: true,
        lastError: ''
      })
      .then(() => {
        setupAlarm(true);
        sendResponse({ ok: true, config: DEFAULT_CONFIG });
      });
    return true;
  }
  if (msg.type === 'GET_CONNECTION_DIAGNOSTICS') {
    (async () => {
      try {
        const cfg = await getConfig();
        const stored = await chrome.storage.local.get([
          'syncState',
          'syncProgress',
          'lastSyncAt',
          'lastSyncSummary',
          'lastError',
          'manualCommentActiveCount',
          'manualCommentProgress',
          'lastManualCommentAt',
          'lastManualCommentSummary',
          'lastManualCommentError',
          'autoEnabled',
          'frequencyMinutes',
          'scraperWindowCount'
        ]);
        const tokenStr = String(cfg.extensionToken || '').trim();
        let tokenFingerprint = '';
        if (tokenStr) {
          try {
            const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tokenStr));
            tokenFingerprint = Array.from(new Uint8Array(buf))
              .map((b) => b.toString(16).padStart(2, '0'))
              .join('')
              .slice(0, 12);
          } catch (_e) {}
        }
        const tokenTail = tokenStr ? tokenStr.slice(-4) : '';
        let serverVerifiedOk = null;
        let serverVerifyError = null;

        if (msg.verifyServer) {
          if (!tokenStr) {
            serverVerifiedOk = false;
            serverVerifyError = 'ยังไม่ได้กำหนด Extension Token';
          } else {
            try {
              const verifyRes = await apiFetch(cfg, '/api/extension/verify', { method: 'GET' });
              serverVerifiedOk = Boolean(verifyRes && verifyRes.ok);
              if (!serverVerifiedOk) {
                serverVerifyError = 'เซิร์ฟเวอร์ตอบกลับไม่สมบูรณ์';
              }
            } catch (err) {
              serverVerifiedOk = false;
              serverVerifyError = (err && err.message) || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้';
            }
          }
        }

        sendResponse({
          ok: true,
          version: '2.2.21',
          serverUrl: cfg.serverUrl || '',
          hasToken: Boolean(tokenStr),
          tokenTail,
          tokenFingerprint,
          serverVerifiedOk,
          serverVerifyError,
          syncState: stored.syncState || 'idle',
          syncProgress: stored.syncProgress || '',
          lastSyncAt: stored.lastSyncAt || null,
          lastSyncSummary: stored.lastSyncSummary || null,
          lastError: stored.lastError || null,
          manualCommentActiveCount: activeManualPostTasks.size,
          manualCommentProgress: buildManualCommentProgressText() || stored.manualCommentProgress || '',
          lastManualCommentAt: stored.lastManualCommentAt || null,
          lastManualCommentSummary: stored.lastManualCommentSummary || null,
          lastManualCommentError: stored.lastManualCommentError || null,
          autoEnabled: stored.autoEnabled !== false,
          frequencyMinutes: Number(stored.frequencyMinutes) || 15,
          scraperWindowCount: normalizeScraperWindowCount(stored.scraperWindowCount, cfg.scraperWindowCount || 3)
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: (err && err.message) || 'Diagnostics failed'
        });
      }
    })();
    return true;
  }
  if (msg.type === 'INGEST_POSTS') {
    getConfig()
      .then((cfg) =>
        fetchWithRetry(cfg, '/api/ingest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(msg.payload)
        })
      )
      .then((res) => sendResponse({ ok: true, result: res }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});
`;

  const contentJs = `// G-PLUS Facebook Group & Page DOM Extractor v2.2.21
(function () {
  function hashId(str) {
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  function parseNumericFbId(rawId) {
    if (!rawId || typeof rawId !== 'string') return null;
    const clean = rawId.replace(/^r_/, '').trim();
    if (!/^\\d{6,25}$/.test(clean)) return null;
    try {
      return BigInt(clean);
    } catch (_e) {
      return null;
    }
  }

  function compareNumericIdsDesc(idA, idB) {
    const a = parseNumericFbId(idA);
    const b = parseNumericFbId(idB);
    if (a !== null && b !== null && a !== b) {
      return b > a ? 1 : -1;
    }
    return 0;
  }

  function parseCount(text) {
    if (!text) return 0;
    const clean = String(text).replace(/,/g, '').trim();
    const match = clean.match(/([0-9]+(?:\\.[0-9]+)?)(?:([KkMm])(?![A-Za-z])|\\s*(พัน|หมื่น|แสน|ล้าน))?/);
    if (!match) return 0;
    let val = parseFloat(match[1]);
    if (Number.isNaN(val)) return 0;
    const unit = match[2] || match[3];
    if (unit === 'K' || unit === 'k' || unit === 'พัน') val *= 1000;
    if (unit === 'หมื่น') val *= 10000;
    if (unit === 'แสน') val *= 100000;
    if (unit === 'M' || unit === 'm' || unit === 'ล้าน') val *= 1000000;
    return Math.round(val);
  }

  const THAI_MONTHS = {
    'มกราคม': 0, 'ม.ค.': 0, 'มค': 0,
    'กุมภาพันธ์': 1, 'ก.พ.': 1, 'กพ': 1,
    'มีนาคม': 2, 'มี.ค.': 2, 'มีค': 2,
    'เมษายน': 3, 'เม.ย.': 3, 'เมย': 3,
    'พฤษภาคม': 4, 'พ.ค.': 4, 'พค': 4,
    'มิถุนายน': 5, 'มิ.ย.': 5, 'มิย': 5,
    'กรกฎาคม': 6, 'ก.ค.': 6, 'กค': 6,
    'สิงหาคม': 7, 'ส.ค.': 7, 'สค': 7,
    'กันยายน': 8, 'ก.ย.': 8, 'กย': 8,
    'ตุลาคม': 9, 'ต.ค.': 9, 'ตค': 9,
    'พฤศจิกายน': 10, 'พ.ย.': 10, 'พย': 10,
    'ธันวาคม': 11, 'ธ.ค.': 11, 'ธค': 11
  };

  const EN_MONTHS = {
    jan: 0, january: 0,
    feb: 1, february: 1,
    mar: 2, march: 2,
    apr: 3, april: 3,
    may: 4,
    jun: 5, june: 5,
    jul: 6, july: 6,
    aug: 7, august: 7,
    sep: 8, sept: 8, september: 8,
    oct: 9, october: 9,
    nov: 10, november: 10,
    dec: 11, december: 11
  };

  function parseTimePart(str) {
    const colonMatch = str.match(/(\\d{1,2}):(\\d{2})(?:\\s*(AM|PM))?/i);
    const dotMatch = str.match(/(?:เวลา\\s*)(\\d{1,2})\\.(\\d{2})(?:\\s*(AM|PM|น\\.?))?|(\\d{1,2})\\.(\\d{2})\\s*(?:น\\.?|AM|PM)/i);
    const m = colonMatch || dotMatch;
    if (!m) return { h: 12, min: 0, found: false };
    let h = parseInt(m[1] || m[4], 10);
    const min = parseInt(m[2] || m[5], 10);
    const ap = (m[3] || '').toUpperCase();
    if (ap === 'PM' && h < 12) h += 12;
    if (ap === 'AM' && h === 12) h = 0;
    if (Number.isNaN(h) || Number.isNaN(min) || h > 23 || min > 59) return { h: 12, min: 0, found: false };
    return { h, min, found: true };
  }

  function cleanTimeText(raw) {
    return String(raw || '')
      .replace(/[\\u200B-\\u200D\\uFEFF\\u00A0]/g, ' ')
      .replace(/\\s+/g, ' ')
      .trim();
  }

  // Returns { iso, precision } where precision: 3 = exact date+time, 2 = exact min/sec or date, 1 = coarse hour/day/week
  function parseFacebookTimestampDetailed(rawText) {
    if (!rawText) return null;
    const cleaned = cleanTimeText(rawText);
    if (!cleaned || cleaned.length > 120) return null;
    const rawNoPrefix = cleaned
      .replace(/^(?:เมื่อ|ประมาณ|โพสต์เมื่อ|แสดงความคิดเห็นเมื่อ|ตอบกลับเมื่อ|แก้ไขล่าสุด|posted\\s+on|commented\\s+on)\\s+/i, '')
      .trim();
    // Strip trailing audience / separator suffix (e.g. "2 ชม. ·", "2 ชม. · สาธารณะ", "45 นาที · กลุ่มสาธารณะ")
    // while keeping time segments like "24 ธ.ค. · 08:15" or "24 ธ.ค. · 08:15 · สาธารณะ".
    const sepParts = rawNoPrefix.split(/\\s*[·•|]\\s*/).filter(Boolean);
    const keptParts = [];
    for (let i = 0; i < sepParts.length; i++) {
      if (i === 0 || /^\\d{1,2}[:.]\\d{2}(?:\\s*(?:AM|PM|น\\.?))?$/i.test(sepParts[i])) {
        keptParts.push(sepParts[i]);
      } else {
        break;
      }
    }
    const text = keptParts.join(' ').trim();
    if (!text) return null;
    const now = Date.now();

    if (/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}/.test(text)) {
      const isoMs = Date.parse(text);
      if (!Number.isNaN(isoMs)) return { iso: new Date(isoMs).toISOString(), precision: 3 };
    }

    if (/^(?:เมื่อสักครู่|เมื่อครู่|สักครู่|just now|now)$/i.test(text)) {
      return { iso: new Date(now).toISOString(), precision: 2 };
    }

    const secMatch = text.match(/^(\\d+)\\s*(?:วินาที|วินาทีที่แล้ว|secs?|seconds?|s)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (secMatch) {
      return { iso: new Date(now - parseInt(secMatch[1], 10) * 1000).toISOString(), precision: 2 };
    }

    const minMatch = text.match(/^(\\d+)\\s*(?:นาที|น\\.|mins?|minutes?|m)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (minMatch) {
      return { iso: new Date(now - parseInt(minMatch[1], 10) * 60 * 1000).toISOString(), precision: 2 };
    }

    const hrMatch = text.match(/^(\\d+)\\s*(?:ชม\\.?|ชั่วโมง|hrs?|hours?|h)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (hrMatch) {
      return { iso: new Date(now - parseInt(hrMatch[1], 10) * 3600 * 1000).toISOString(), precision: 1 };
    }

    const dayRelMatch = text.match(/^(\\d+)\\s*(?:วัน|days?|d)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (dayRelMatch) {
      return { iso: new Date(now - parseInt(dayRelMatch[1], 10) * 86400 * 1000).toISOString(), precision: 1 };
    }

    const wkRelMatch = text.match(/^(\\d+)\\s*(?:สัปดาห์|อาทิตย์|wks?|weeks?|w)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (wkRelMatch) {
      return { iso: new Date(now - parseInt(wkRelMatch[1], 10) * 7 * 86400 * 1000).toISOString(), precision: 1 };
    }

    const yrRelMatch = text.match(/^(\\d+)\\s*(?:ปี|yrs?|years?|y)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (yrRelMatch) {
      return { iso: new Date(now - parseInt(yrRelMatch[1], 10) * 365 * 86400 * 1000).toISOString(), precision: 1 };
    }

    if (/^(?:วันนี้|today)/i.test(text)) {
      const t = parseTimePart(text);
      if (/^วันนี้/.test(text) && t.found) {
        const bkkNow = new Date(now + 7 * 3600 * 1000);
        return {
          iso: new Date(Date.UTC(bkkNow.getUTCFullYear(), bkkNow.getUTCMonth(), bkkNow.getUTCDate(), t.h - 7, t.min, 0, 0)).toISOString(),
          precision: 3
        };
      }
      const d = new Date(now);
      if (t.found) d.setHours(t.h, t.min, 0, 0);
      return { iso: d.toISOString(), precision: t.found ? 3 : 1 };
    }

    if (/^(?:เมื่อวาน(?:นี้)?|yesterday)/i.test(text)) {
      const t = parseTimePart(text);
      if (/^เมื่อวาน/.test(text) && t.found) {
        const bkkYesterday = new Date(now - 86400 * 1000 + 7 * 3600 * 1000);
        return {
          iso: new Date(Date.UTC(bkkYesterday.getUTCFullYear(), bkkYesterday.getUTCMonth(), bkkYesterday.getUTCDate(), t.h - 7, t.min, 0, 0)).toISOString(),
          precision: 3
        };
      }
      const d = new Date(now - 86400 * 1000);
      if (t.found) d.setHours(t.h, t.min, 0, 0);
      return { iso: d.toISOString(), precision: t.found ? 3 : 2 };
    }

    const thDateMatch = text.match(
      /(\\d{1,2})\\s+(มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม|ม\\.ค\\.|ก\\.พ\\.|มี\\.ค\\.|เม\\.ย\\.|พ\\.ค\\.|มิ\\.ย\\.|ก\\.ค\\.|ส\\.ค\\.|ก\\.ย\\.|ต\\.ค\\.|พ\\.ย\\.|ธ\\.ค\\.|มค|กพ|มีค|เมย|พค|มิย|กค|สค|กย|ตค|พย|ธค)(?:\\s*(?:ค\\.ศ\\.|พ\\.ศ\\.)?\\s*(\\d{2,4})(?!\\s*[:.]\\d{2}))?/
    );
    if (thDateMatch) {
      const day = parseInt(thDateMatch[1], 10);
      const month = THAI_MONTHS[thDateMatch[2]];
      const nowBkkYear = new Date(now + 7 * 3600 * 1000).getUTCFullYear();
      let year = nowBkkYear;
      if (thDateMatch[3]) {
        year = parseInt(thDateMatch[3], 10);
        if (year < 100) year += 2500;
        if (year >= 2400) year -= 543;
      }
      const t = parseTimePart(text);
      // Explicit Thai Facebook dates (e.g. "10 ธันวาคม เวลา 19:09 น.") are interpreted in Asia/Bangkok (UTC+7)
      const candidate = new Date(Date.UTC(year, month, day, t.h - 7, t.min, 0, 0));
      if (!thDateMatch[3] && candidate.getTime() > now + 2 * 86400 * 1000) {
        candidate.setUTCFullYear(year - 1);
      }
      if (!Number.isNaN(candidate.getTime())) {
        return { iso: candidate.toISOString(), precision: t.found ? 3 : 2 };
      }
    }

    const enMatch2 = text.match(
      /\\b(\\d{1,2})\\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:,?\\s+(\\d{4}))?(?!\\d)/i
    );
    const enMatch1 = enMatch2
      ? null
      : text.match(
          /\\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\s+(\\d{1,2})(?!\\d)(?:,?\\s+(\\d{4}))?/i
        );
    if (enMatch2 || enMatch1) {
      const mName = (enMatch2 ? enMatch2[2] : enMatch1[1]).toLowerCase();
      const day = parseInt(enMatch2 ? enMatch2[1] : enMatch1[2], 10);
      const yrStr = enMatch2 ? enMatch2[3] : enMatch1[3];
      const year = yrStr ? parseInt(yrStr, 10) : new Date().getFullYear();
      const month = EN_MONTHS[mName];
      if (month !== undefined) {
        const t = parseTimePart(text);
        const candidate = new Date(year, month, day, t.h, t.min, 0, 0);
        if (!yrStr && candidate.getTime() > now + 2 * 86400 * 1000) {
          candidate.setFullYear(year - 1);
        }
        if (!Number.isNaN(candidate.getTime())) {
          return { iso: candidate.toISOString(), precision: t.found ? 3 : 2 };
        }
      }
    }

    const slashMatch = text.match(/(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})/);
    if (slashMatch) {
      const day = parseInt(slashMatch[1], 10);
      const month = parseInt(slashMatch[2], 10) - 1;
      let year = parseInt(slashMatch[3], 10);
      if (year >= 2400) year -= 543;
      const t = parseTimePart(text);
      const candidate = new Date(year, month, day, t.h, t.min, 0, 0);
      if (!Number.isNaN(candidate.getTime())) {
        return { iso: candidate.toISOString(), precision: t.found ? 3 : 2 };
      }
    }

    return null;
  }

  function parseFacebookTimestamp(rawText) {
    const d = parseFacebookTimestampDetailed(rawText);
    return d ? d.iso : null;
  }

  function collectNodeTimeStrings(el) {
    const out = [];
    if (!el) return out;
    const push = (v) => {
      const c = cleanTimeText(v);
      if (c && out.indexOf(c) === -1) out.push(c);
    };
    const describedBy = el.getAttribute && el.getAttribute('aria-describedby');
    if (describedBy) {
      for (const tipId of describedBy.split(/\\s+/)) {
        const tipEl = tipId ? document.getElementById(tipId) : null;
        if (tipEl) push(tipEl.innerText || tipEl.textContent);
      }
    }
    push(el.getAttribute && el.getAttribute('title'));
    push(el.getAttribute && el.getAttribute('data-tooltip-content'));
    push(el.getAttribute && el.getAttribute('aria-label'));
    if (el.querySelectorAll) {
      const labeled = el.querySelectorAll('[title], [data-tooltip-content], [aria-label], abbr, time');
      for (const child of labeled) {
        const childDesc = child.getAttribute('aria-describedby');
        if (childDesc) {
          for (const tipId of childDesc.split(/\\s+/)) {
            const tipEl = tipId ? document.getElementById(tipId) : null;
            if (tipEl) push(tipEl.innerText || tipEl.textContent);
          }
        }
        push(child.getAttribute('title'));
        push(child.getAttribute('data-tooltip-content'));
        push(child.getAttribute('aria-label'));
        push(child.innerText || child.textContent);
      }
    }
    push(el.innerText || el.textContent);
    return out;
  }

  function dispatchReactHover(el) {
    if (!el || !el.dispatchEvent) return;
    try {
      const opts = { bubbles: true, cancelable: true, view: window };
      el.dispatchEvent(new MouseEvent('pointerover', opts));
      el.dispatchEvent(new MouseEvent('mouseover', opts));
    } catch (_e) {}
  }

  function hoverHydrateMetadata() {
    const scope =
      getOpenPostDialogs().slice(-1)[0] ||
      document.querySelector('[role="main"]') ||
      document.body;
    if (!scope || !scope.querySelectorAll) return 0;
    let touched = 0;
    const rawCandidates = Array.from(
      scope.querySelectorAll(
        'a[href="#"], a[href*="reply_comment_id="], a[href*="reply_comment_id%3D"], a[href*="comment_id="], a[href*="comment_id%3D"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], a[role="link"][tabindex="0"], span[role="link"][tabindex="0"]'
      )
    );
    // Prioritize unhydrated '#' links and comment links first before spending quota on already-resolved links
    const priorityCandidates = rawCandidates.sort((a, b) => {
      const ha = (a.getAttribute('href') || '').trim();
      const hb = (b.getAttribute('href') || '').trim();
      const pa = ha === '#' ? 0 : (ha.includes('comment_id') || ha.includes('reply_comment_id')) ? 1 : 2;
      const pb = hb === '#' ? 0 : (hb.includes('comment_id') || hb.includes('reply_comment_id')) ? 1 : 2;
      return pa - pb;
    });
    const seenHover = new Set();
    const isDeepSingle = isSinglePostPageUrl() || getOpenPostDialogs().length > 0;
    const maxTouch = isDeepSingle ? 140 : 80;
    for (const a of priorityCandidates) {
      if (seenHover.has(a)) continue;
      seenHover.add(a);
      if (touched >= maxTouch) break;
      if (a.dataset && a.dataset.gplusHovered === '1') continue;
      if (a.closest && a.closest('[role="tablist"], [role="toolbar"]')) continue;
      const aDlg = a.closest ? a.closest('[role="dialog"]') : null;
      if (aDlg && isNonPostBlockingDialog(aDlg)) continue;
      const aAria = String((a.getAttribute && a.getAttribute('aria-label')) || '');
      if (/ความรู้สึก|ดูว่าใคร|who reacted|reactions?|ถูกใจ\\s*[:：]/i.test(aAria)) continue;
      const href = (a.getAttribute('href') || '').trim();
      const hasRealPermalink =
        href !== '' &&
        href !== '#' &&
        (href.includes('/posts/') ||
          href.includes('/permalink/') ||
          href.includes('story_fbid=') ||
          href.includes('comment_id=') ||
          href.includes('reply_comment_id=') ||
          href.includes('comment_id%3D') ||
          href.includes('reply_comment_id%3D') ||
          href.includes('/commerce/listing/') ||
          href.includes('/marketplace/item/'));
      const hasTooltipMeta = Boolean(
        a.getAttribute('title') ||
        a.getAttribute('data-tooltip-content') ||
        a.getAttribute('aria-describedby')
      );
      if (hasTooltipMeta && hasRealPermalink) {
        if (a.dataset) a.dataset.gplusHovered = '1';
        continue;
      }
      const txt = cleanTimeText(a.textContent || '');
      const looksLikeTimeLink =
        href === '#' ||
        href.includes('/posts/') ||
        href.includes('/permalink/') ||
        href.includes('/commerce/listing/') ||
        href.includes('/marketplace/item/') ||
        href.includes('comment_id=') ||
        href.includes('reply_comment_id=') ||
        href.includes('comment_id%3D') ||
        href.includes('reply_comment_id%3D') ||
        /^(\\d+\\s*(?:นาที|ชม\\.?|ชั่วโมง|วัน|สัปดาห์|เดือน|ปี|วินาที|วินาทีที่แล้ว|[smhdwy])|เมื่อสักครู่|วันนี้|เมื่อวาน)/i.test(txt);
      if (!looksLikeTimeLink) continue;
      if (a.dataset) a.dataset.gplusHovered = '1';
      dispatchReactHover(a);
      touched++;
    }
    return touched;
  }

  function findSharedPostSubtrees(postRoot, commentRoots) {
    const subtrees = [];
    if (!postRoot || !postRoot.querySelectorAll) return subtrees;
    const articles = Array.from(postRoot.querySelectorAll('[role="article"]')).filter(
      (art) => art !== postRoot && !isNodeInsideComment(art, commentRoots) && !isCommentElement(art)
    );
    if (postRoot.getAttribute && postRoot.getAttribute('role') === 'article') {
      for (const art of articles) subtrees.push(art);
    } else if (articles.length >= 2) {
      for (let i = 1; i < articles.length; i++) subtrees.push(articles[i]);
    } else if (articles.length === 1) {
      const art = articles[0];
      const outerMarkers = Array.from(
        postRoot.querySelectorAll(
          '[data-ad-rendering-role="profile_name"], [data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], h2 a[href], h3 a[href]'
        )
      ).filter((n) => !art.contains(n) && !isNodeInsideComment(n, commentRoots));
      if (outerMarkers.length > 0) {
        subtrees.push(art);
      }
    }
    return subtrees;
  }

  function isNodeInsideSharedPost(node, sharedSubtrees) {
    if (!node || !sharedSubtrees || sharedSubtrees.length === 0) return false;
    for (const sp of sharedSubtrees) {
      if (sp === node || sp.contains(node)) return true;
    }
    return false;
  }

  function pickBestTimestampFromNodes(nodes) {
    let best = null;
    for (const el of nodes) {
      for (const raw of collectNodeTimeStrings(el)) {
        const parsed = parseFacebookTimestampDetailed(raw);
        if (parsed && (!best || parsed.precision > best.precision)) {
          best = parsed;
          if (best.precision === 3) return best;
        }
      }
    }
    return best;
  }

  function extractPostTimestamp(postRoot, commentRoots) {
    const sharedSubtrees = findSharedPostSubtrees(postRoot, commentRoots);
    const isOuterNode = (el) => !isNodeInsideComment(el, commentRoots) && !isNodeInsideSharedPost(el, sharedSubtrees);

    const utimeEl = Array.from(postRoot.querySelectorAll('[data-utime]')).find(isOuterNode);
    if (utimeEl) {
      const sec = parseInt(utimeEl.getAttribute('data-utime') || '', 10);
      if (!Number.isNaN(sec) && sec > 1000000000) {
        return { iso: new Date(sec * 1000).toISOString(), parsed: true, precision: 3 };
      }
    }

    const timeEl = Array.from(postRoot.querySelectorAll('time[datetime]')).find(isOuterNode);
    if (timeEl) {
      const dt = Date.parse(timeEl.getAttribute('datetime') || '');
      if (!Number.isNaN(dt)) {
        return { iso: new Date(dt).toISOString(), parsed: true, precision: 3 };
      }
    }

    const permalinkCandidates = Array.from(
      postRoot.querySelectorAll(
        'a[href*="/posts/"], a[href*="/permalink/"], a[href*="permalink.php"], a[href*="story_fbid="], a[href*="multi_permalinks="], a[href*="/videos/"], a[href*="/reel/"], a[href*="/share/"], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]'
      )
    ).filter(isOuterNode);

    const headerFallbackCandidates = Array.from(
      postRoot.querySelectorAll('abbr, a[role="link"], span[id], a[href*="/photo"], span[aria-label], div[aria-label]')
    ).filter(
      (el) =>
        isOuterNode(el) &&
        !el.closest('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')
    );

    const bestPrimary = pickBestTimestampFromNodes(permalinkCandidates);
    if (bestPrimary && bestPrimary.precision >= 2) {
      return { iso: bestPrimary.iso, parsed: true, precision: bestPrimary.precision };
    }

    const bestFallback = pickBestTimestampFromNodes(headerFallbackCandidates);
    const chosen =
      bestPrimary && bestFallback
        ? bestFallback.precision > bestPrimary.precision
          ? bestFallback
          : bestPrimary
        : bestPrimary || bestFallback;
    if (chosen) {
      return { iso: chosen.iso, parsed: true, precision: chosen.precision };
    }

    return { iso: new Date().toISOString(), parsed: false, precision: 0 };
  }

  function extractCommentTimestamp(commentEl, commentRootSet) {
    const isOwnNode = (node) => !commentRootSet || !isInsideNestedComment(node, commentEl, commentRootSet);
    const utimeEl = Array.from(commentEl.querySelectorAll('[data-utime]')).find(isOwnNode);
    if (utimeEl) {
      const sec = parseInt(utimeEl.getAttribute('data-utime') || '', 10);
      if (!Number.isNaN(sec) && sec > 1000000000) {
        return { iso: new Date(sec * 1000).toISOString(), parsed: true, precision: 3 };
      }
    }

    const timeEl = Array.from(commentEl.querySelectorAll('time[datetime]')).find(isOwnNode);
    if (timeEl) {
      const dt = Date.parse(timeEl.getAttribute('datetime') || '');
      if (!Number.isNaN(dt)) {
        return { iso: new Date(dt).toISOString(), parsed: true, precision: 3 };
      }
    }

    const primaryNodes = Array.from(
      commentEl.querySelectorAll(
        'a[href*="reply_comment_id="], a[href*="comment_id="], a[href*="/posts/"], abbr, time, [aria-label][role="link"], ul li a, a[role="link"]'
      )
    ).filter((el) => {
      if (!isOwnNode(el)) return false;
      if (el.tagName === 'A') {
        const href = el.getAttribute('href') || '';
        if (isProfileHref(href) && !href.includes('comment_id=') && !href.includes('/posts/')) {
          return false;
        }
      }
      return true;
    });

    const bestPrimary = pickBestTimestampFromNodes(primaryNodes);
    if (bestPrimary && bestPrimary.precision >= 2) {
      return { iso: bestPrimary.iso, parsed: true, precision: bestPrimary.precision };
    }

    const metaSpans = Array.from(commentEl.querySelectorAll('span[aria-label], span[title], span')).filter(isOwnNode);
    let bestSpan = bestPrimary;
    for (const el of metaSpans) {
      const txt = cleanTimeText(el.getAttribute('title') || el.getAttribute('aria-label') || el.innerText || el.textContent);
      if (!txt || txt.length > 80) continue;
      const parsed = parseFacebookTimestampDetailed(txt);
      if (parsed && (!bestSpan || parsed.precision > bestSpan.precision)) {
        bestSpan = parsed;
        if (bestSpan.precision === 3) break;
      }
    }

    if (bestSpan) {
      return { iso: bestSpan.iso, parsed: true, precision: bestSpan.precision };
    }

    return { iso: new Date().toISOString(), parsed: false, precision: 0 };
  }

  function extractTargetIdFromLocation() {
    const grpMatch = window.location.pathname.match(/\\/groups\\/([^/?#]+)/);
    if (grpMatch) return grpMatch[1];
    const params = new URLSearchParams(window.location.search);
    if (window.location.pathname.includes('/profile.php') && params.get('id')) {
      return params.get('id');
    }
    const peopleMatch = window.location.pathname.match(/^\\/people\\/[^/?#]+\\/(\\d+)(?:\\/|$)/i);
    if (peopleMatch && peopleMatch[1]) return peopleMatch[1];
    const pageMatch = window.location.pathname.match(/^\\/([^/?#]+)/);
    return pageMatch ? pageMatch[1] : 'unknown-target';
  }

  function isLoginWall() {
    const hasPass = Boolean(document.querySelector('form[action*="login"], input[name="pass"], #login_form'));
    const hasFeedItems = Boolean(
      document.querySelector(
        '[aria-posinset], [role="feed"] [role="article"], [role="dialog"] [role="article"], [data-pagelet^="TimelineFeedUnit_"], [data-pagelet^="FeedUnit_"], [data-ad-rendering-role="story_message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="/commerce/listing/"]'
      )
    );
    return hasPass && !hasFeedItems;
  }

  function isCommentElement(el) {
    if (!el || !el.getAttribute) return false;
    const role = el.getAttribute('role') || '';
    if (role === 'button' || role === 'menuitem' || role === 'menuitemradio' || role === 'option' || el.tagName === 'BUTTON' || el.tagName === 'A') {
      return false;
    }
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (
      aria &&
      /^(?:ความคิดเห็น(?:จาก|ของ|โดย)|ความเห็น(?:จาก|ของ|โดย)|คอมเมนต์(?:จาก|ของ|โดย)|คำตอบ(?:จาก|ของ|โดย|ต่อ)|แสดงความคิดเห็น(?:โดย|จาก)|แสดงความเห็น(?:โดย|จาก)|การตอบกลับ(?:จาก|ของ|โดย|ต่อ)|ความเห็นตอบกลับ|ข้อความตอบกลับ(?:จาก|ของ|โดย|ต่อ)|รายการตอบกลับ(?:จาก|ของ|โดย|ต่อ)|ตอบกลับ(?:จาก|ของ|โดย|ต่อ|ความคิดเห็น)|Comment by|Comment from|Reply by|Reply from|Reply to)|(?:ความคิดเห็นจาก|ความคิดเห็นของ|ความคิดเห็นโดย|ความเห็นจาก|ความเห็นของ|ความเห็นโดย|คอมเมนต์ของ|คอมเมนต์จาก|คอมเมนต์โดย|คำตอบจาก|คำตอบของ|คำตอบโดย|การตอบกลับจาก|การตอบกลับของ|การตอบกลับโดย|ความเห็นตอบกลับ|ข้อความตอบกลับจาก|ข้อความตอบกลับของ|ข้อความตอบกลับโดย|รายการตอบกลับจาก|รายการตอบกลับของ|รายการตอบกลับโดย|ตอบกลับของ|ตอบกลับจาก|ตอบกลับโดย|ตอบกลับต่อ|ตอบกลับความคิดเห็น|ได้ตอบกลับ|Comment by|Reply by|Reply to)/i.test(
        aria
      )
    ) {
      const hasStoryMsg = Boolean(el.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'));
      const hasPostCardIdentity =
        el.hasAttribute('aria-posinset') ||
        Boolean(el.querySelector('[data-ad-rendering-role="profile_name"], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]'));
      const labelTxt = cleanTimeText(el.innerText || el.textContent || '');
      const isPureExpandControl =
        labelTxt.length <= 180 &&
        EXPAND_CONTROL_RE.test(labelTxt) &&
        !el.querySelector('a[href*="comment_id="], a[href*="reply_comment_id="]');
      if (!hasStoryMsg && !hasPostCardIdentity && !isPureExpandControl) return true;
    }
    if (role === 'article' || role === 'listitem') {
      const hasStoryMsg = Boolean(el.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'));
      if (hasStoryMsg) return false;
      if (el.closest && el.closest('nav, [role="navigation"]')) return false;

      const parentArt = el.parentElement ? el.parentElement.closest('[role="article"]') : null;
      const inCommentList = Boolean(
        el.closest &&
          (el.closest('ul') ||
            (el.closest('[role="list"]') && el.closest('[aria-posinset], [role="article"], [role="dialog"], [role="complementary"]')))
      );
      const hasPurePostPermalink = Array.from(
        el.querySelectorAll(
          'a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="multi_permalinks="], a[href*="/videos/"], a[href*="/reel/"], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], a[href*="/share/p/"], a[href*="/share/r/"], a[href*="/share/v/"], a[href*="/photo"]'
        )
      ).some((a) => {
        const h = a.getAttribute('href') || '';
        return !h.includes('comment_id=') && !h.includes('reply_comment_id=') && !h.includes('comment_id%3D') && !h.includes('reply_comment_id%3D');
      });
      const hasPostCardHeader = Boolean(
        el.querySelector(
          '[data-ad-rendering-role="profile_name"], h2 a[href], h3 a[href], h4 a[href], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], a[href*="/share/p/"], a[href*="/share/r/"], a[href*="/share/v/"]'
        )
      );
      const hasShareAction = Array.from(el.querySelectorAll('[role="button"], button')).some((b) =>
        /^(?:แชร์|Share)$/i.test(cleanTimeText(b.textContent || ''))
      );
      if (el.hasAttribute('aria-posinset') || hasShareAction) {
        return false;
      }
      // Private Group photo/video/Buy-Sell posts often omit the Share button AND story_message while still rendering inline comments inside
      if (!inCommentList && !parentArt && (hasPurePostPermalink || hasPostCardHeader)) {
        return false;
      }

      let hasReplyAction = false;
      let hasLikeAction = false;
      for (const b of el.querySelectorAll('[role="button"], button')) {
        const bt = cleanTimeText(b.textContent || '');
        if (/^(?:ตอบกลับ|Reply)$/i.test(bt)) hasReplyAction = true;
        if (/^(?:ถูกใจ|ถูกใจแล้ว|ลบการถูกใจ|รักเลย|ห่วงใย|ฮ่าๆ|ว้าว|เศร้า|โกรธ|Like|Unlike|Remove Like|Love|Care|Haha|Wow|Sad|Angry)$/i.test(bt)) hasLikeAction = true;
        if (hasReplyAction && hasLikeAction) break;
      }

      const hasCommentHref = Boolean(
        el.querySelector('a[href*="comment_id="], a[href*="reply_comment_id="], a[href*="comment_id%3D"], a[href*="reply_comment_id%3D"]')
      );
      if (hasCommentHref) {
        if (inCommentList || parentArt) return true;
        if (countDistinctCommentLinkIds(el) <= 1) return true;
      }
      if (hasReplyAction && hasLikeAction) {
        return true;
      }
      // Nested reply inside a parent comment or comment list even before hover hydrates comment_id href
      if (role === 'article' && (parentArt || inCommentList || (!hasPurePostPermalink && el.closest && el.closest('[role="list"]')))) {
        return true;
      }
    }
    return false;
  }

  function extractBackgroundImageUrl(el) {
    if (!el) return null;
    const inlineBg = (el.style && el.style.backgroundImage) || '';
    if (inlineBg) {
      const mInline = inlineBg.match(/url\\(["']?(https?:\\/\\/[^"')]+)["']?\\)/i);
      if (mInline && mInline[1]) return mInline[1];
    }
    const compBg = window.getComputedStyle ? (window.getComputedStyle(el).backgroundImage || '') : '';
    if (compBg && compBg !== 'none') {
      const mComp = compBg.match(/url\\(["']?(https?:\\/\\/[^"')]+)["']?\\)/i);
      if (mComp && mComp[1]) return mComp[1];
    }
    return null;
  }

  const STICKER_PICKER_PROMPT_RE =
    /แสดงความคิดเห็นด้วยสติกเกอร์|ส่งสติกเกอร์|เลือกสติกเกอร์|แทรกสติกเกอร์|ค้นหาสติกเกอร์|โพสต์สติกเกอร์|Comment with a sticker|Post a sticker|Send a sticker|Choose a sticker|Insert a sticker|Search stickers|Pick a sticker/i;

  function isJunkFacebookUrl(url) {
    const u = String(url || '').toLowerCase().trim();
    if (!u || !u.startsWith('http')) return true;
    if (u.includes('/rsrc.php/')) return true;
    if (u.includes('emoji.php') || u.includes('/images/emoji')) return true;
    if (u.includes('/reaction/') || u.includes('/reactions/')) return true;
    if (!u.includes('/t39.1997-6/') && !u.includes('/stickers/')) {
      if (/(?:^|[/_?&])(?:p|s)(?:16|20|24|28|32|36|40|48|50|56|60)x(?:16|20|24|28|32|36|40|48|50|56|60)(?:[/_&.?]|$)/i.test(u)) {
        return true;
      }
      if (/\\/c\\d+\\.\\d+\\.(?:24|28|32|36|40|48|50|56|60)\\.\\d+\\//i.test(u)) {
        return true;
      }
    }
    return false;
  }

  function decorateSpriteStickerUrl(el, bgUrl) {
    if (!el || !bgUrl || isJunkFacebookUrl(bgUrl)) return bgUrl;
    try {
      const cleanUrl = String(bgUrl).split('#')[0];
      const comp = window.getComputedStyle ? window.getComputedStyle(el) : null;
      const rawSize = ((comp && comp.backgroundSize) || (el.style && el.style.backgroundSize) || '').trim();
      if (!rawSize || rawSize === 'auto' || rawSize === 'contain' || rawSize === 'cover') return cleanUrl;
      const parts = rawSize.split(/\\s+/);
      const sx = parts[0] || '';
      const sy = parts[1] || sx;
      let cols = 1;
      let rows = 1;
      if (sx.endsWith('%') && sy.endsWith('%')) {
        const px = parseFloat(sx);
        const py = parseFloat(sy);
        if (px >= 160 && py >= 100) {
          cols = Math.max(1, Math.min(12, Math.round(px / 100)));
          rows = Math.max(1, Math.min(12, Math.round(py / 100)));
        }
      } else if (sx.endsWith('px') && sy.endsWith('px')) {
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
        const bw = Number(rect.width) || 0;
        const bh = Number(rect.height) || bw;
        const px = parseFloat(sx);
        const py = parseFloat(sy);
        if (bw >= 24 && bh >= 24 && px >= bw * 1.6 && py >= bh * 0.9) {
          cols = Math.max(1, Math.min(12, Math.round(px / bw)));
          rows = Math.max(1, Math.min(12, Math.round(py / bh)));
        }
      }
      if (cols >= 2 || rows >= 2) {
        return cleanUrl + '#gplus_frame=' + cols + 'x' + rows;
      }
      return cleanUrl;
    } catch (_e) {
      return bgUrl;
    }
  }

  function isStickerAttrString(raw) {
    const s = String(raw || '').toLowerCase();
    return s.includes('sticker') || s.includes('สติกเกอร์') || s.includes('สติ๊กเกอร์');
  }

  function isStickerUrlPattern(url) {
    const u = String(url || '').toLowerCase();
    if (isJunkFacebookUrl(u)) return false;
    if (u.includes('giphy') || u.includes('tenor') || /\\.gif(?:[?#]|$)/i.test(u)) return false;
    return (
      u.includes('/t39.1997-6/') ||
      u.includes('/stickers/') ||
      /[/_-]stickers?[/_.-]/i.test(u)
    );
  }

  function getStickerContextInfo(el, boundaryRoot) {
    let cur = el;
    let isSticker = false;
    let isBlockedPrompt = false;
    let label = '';
    for (let depth = 0; cur && depth < 3; depth++) {
      const aria = (cur.getAttribute && cur.getAttribute('aria-label')) || '';
      const alt = (cur.getAttribute && cur.getAttribute('alt')) || '';
      const title = (cur.getAttribute && cur.getAttribute('title')) || '';
      if (
        STICKER_PICKER_PROMPT_RE.test(aria) ||
        STICKER_PICKER_PROMPT_RE.test(alt) ||
        STICKER_PICKER_PROMPT_RE.test(title)
      ) {
        return { isSticker: false, isBlockedPrompt: true, label: '' };
      }
      if (isStickerAttrString(aria) || isStickerAttrString(alt) || isStickerAttrString(title)) {
        isSticker = true;
        if (!label) label = (aria || alt || title || '').trim();
      }
      if (cur === boundaryRoot || cur === document.body) break;
      cur = cur.parentElement;
    }
    const src = (el && el.getAttribute && (el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('xlink:href'))) || '';
    if (!isBlockedPrompt && isStickerUrlPattern(src)) {
      isSticker = true;
      if (!label && el && el.getAttribute) {
        label = (el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim();
      }
    }
    return { isSticker, isBlockedPrompt, label };
  }

  function isStickerElement(el) {
    return getStickerContextInfo(el, null).isSticker;
  }

  function isMediaHostUrl(url) {
    const u = String(url || '').toLowerCase();
    return (
      u.includes('scontent') ||
      u.includes('fbcdn') ||
      u.includes('fbsbx') ||
      u.includes('fbexternal') ||
      u.includes('akamaihd') ||
      u.includes('giphy') ||
      u.includes('tenor')
    );
  }

  function extractRawCommentIdsFromLinks(container) {
    let replyId = '';
    let cid = '';
    const links = Array.from(container.querySelectorAll('a[href]'));
    for (const a of links) {
      const rawHref = a.href || '';
      let decoded = rawHref;
      try {
        if (rawHref.includes('%3D') || rawHref.includes('%26')) decoded = decodeURIComponent(rawHref);
      } catch (_e) {}
      const rMatch = decoded.match(/[?&]reply_comment_id=([^&#]+)/);
      const cMatch = decoded.match(/[?&]comment_id=([^&#]+)/);
      if (rMatch && !replyId) replyId = 'r_' + rMatch[1];
      if (cMatch && !cid) cid = cMatch[1];
    }
    return { replyId, cid, primaryId: replyId || cid };
  }

  function countDistinctCommentLinkIds(container) {
    const ids = new Set();
    const anchors = container.querySelectorAll(
      'a[href*="reply_comment_id="], a[href*="reply_comment_id%3D"], a[href*="comment_id="], a[href*="comment_id%3D"]'
    );
    for (const a of anchors) {
      let decoded = a.href || '';
      try {
        if (decoded.includes('%3D')) decoded = decodeURIComponent(decoded);
      } catch (_e) {}
      const rm = decoded.match(/[?&]reply_comment_id=([^&#]+)/);
      const cm = decoded.match(/[?&]comment_id=([^&#]+)/);
      if (rm) ids.add('r_' + rm[1]);
      else if (cm) ids.add('c_' + cm[1]);
    }
    return ids.size;
  }

  function getCommentRoots(postRoot) {
    const roots = [];
    const seen = new Set();
    const candidates = Array.from(
      postRoot.querySelectorAll(
        '[role="article"], [role="listitem"], [aria-label*="ความคิดเห็น"], [aria-label*="ความเห็น"], [aria-label*="คอมเมนต์"], [aria-label*="คำตอบจาก"], [aria-label*="คำตอบของ"], [aria-label*="คำตอบโดย"], [aria-label*="การตอบกลับ"], [aria-label*="ข้อความตอบกลับ"], [aria-label*="รายการตอบกลับ"], [aria-label*="ตอบกลับ"], [aria-label*="Comment by"], [aria-label*="Comment from"], [aria-label*="Reply by"], [aria-label*="Reply to"], [aria-label*="Reply from"]'
      )
    );
    for (const el of candidates) {
      if (el === postRoot || seen.has(el)) continue;
      if (isCommentElement(el)) {
        seen.add(el);
        roots.push(el);
      }
    }

    // Fallback pass: ensure nested replies ("คอมเม้นในคอมเม้น" level 2 & level 3) and sticker/photo-only comments rendered in plain wrappers are NEVER missed
    const commentLinks = Array.from(
      postRoot.querySelectorAll(
        'a[href*="reply_comment_id="], a[href*="reply_comment_id%3D"], a[href*="comment_id="], a[href*="comment_id%3D"]'
      )
    );
    for (const cl of commentLinks) {
      let decoded = cl.href || '';
      try {
        if (decoded.includes('%3D')) decoded = decodeURIComponent(decoded);
      } catch (_e) {}
      const rm = decoded.match(/[?&]reply_comment_id=([^&#]+)/);
      const cm = decoded.match(/[?&]comment_id=([^&#]+)/);
      const targetKey = rm ? 'r_' + rm[1] : cm ? cm[1] : '';
      if (!targetKey) continue;

      const enclosingRoots = roots.filter((r) => r.contains(cl));
      const innermostRoot = enclosingRoots.length > 0 ? enclosingRoots[enclosingRoots.length - 1] : null;
      if (innermostRoot) {
        const innermostAria = (innermostRoot.getAttribute && innermostRoot.getAttribute('aria-label')) || '';
        const isTopLevelAria =
          /^(?:ความคิดเห็น(?:จาก|ของ|โดย)|ความเห็น(?:จาก|ของ|โดย)|คอมเมนต์(?:จาก|ของ|โดย)|Comment by|Comment from)/i.test(innermostAria) &&
          !/ตอบกลับ|Reply/i.test(innermostAria);
        const clClosestList = cl.closest ? cl.closest('ul, [role="list"]') : null;
        const innerClosestList = innermostRoot.closest ? innermostRoot.closest('ul, [role="list"]') : null;
        const clInsideNestedList = Boolean(
          clClosestList && innermostRoot.contains(clClosestList) && clClosestList !== innerClosestList
        );
        const parentSwallowingReply = targetKey.startsWith('r_') && (isTopLevelAria || clInsideNestedList);
        if (!parentSwallowingReply) {
          const distinctInInnermost = countDistinctCommentLinkIds(innermostRoot);
          if (distinctInInnermost <= 1) {
            const innermostIds = extractRawCommentIdsFromLinks(innermostRoot);
            if (innermostIds.primaryId === targetKey) continue;
          }
        }
      }

      let bestWrapper = null;
      let bestFallbackWrapper = null;
      let cur = cl.parentElement;
      for (let depth = 0; cur && cur !== postRoot && cur !== innermostRoot && depth < 18; depth++) {
        if (cur.contains(postRoot) || roots.some((r) => cur.contains(r) && cur !== r)) break;
        if (seen.has(cur)) break;
        if (cur.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')) break;
        const distinctCount = countDistinctCommentLinkIds(cur);
        if (distinctCount > 1) break;
        const hasBodyOrMedia = Boolean(
          cur.querySelector('div[dir="auto"], span[dir="auto"], img:not([alt*="โปรไฟล์"]), video, [style*="background-image"], [aria-label*="สติกเกอร์"], [aria-label*="sticker" i]')
        );
        const hasAnyLink = Boolean(cur.querySelector('a[href]'));
        if (distinctCount <= 1 && hasBodyOrMedia) {
          bestWrapper = cur;
        } else if (distinctCount <= 1 && hasAnyLink) {
          bestFallbackWrapper = cur;
        }
        cur = cur.parentElement;
      }
      const chosenWrapper = bestWrapper || bestFallbackWrapper;
      if (chosenWrapper && !seen.has(chosenWrapper)) {
        seen.add(chosenWrapper);
        roots.push(chosenWrapper);
      }
    }

    // Pass 3: Recover unhydrated nested replies ("การตอบกลับ" inside parent comments/lists before hover hydrates reply_comment_id hrefs)
    const countReplyActionButtons = (node) =>
      Array.from(node.querySelectorAll('[role="button"], button')).filter((b) =>
        /^(?:ตอบกลับ|Reply)$/i.test(cleanTimeText(b.textContent || ''))
      ).length;
    const allReplyBtns = Array.from(postRoot.querySelectorAll('[role="button"], button')).filter((b) =>
      /^(?:ตอบกลับ|Reply)$/i.test(cleanTimeText(b.textContent || ''))
    );
    for (const rBtn of allReplyBtns) {
      if (rBtn.closest('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], nav, [role="navigation"]')) continue;
      const enclosingRoots = roots.filter((r) => r.contains(rBtn));
      const innermostRoot = enclosingRoots.length > 0 ? enclosingRoots[enclosingRoots.length - 1] : null;
      if (innermostRoot && countReplyActionButtons(innermostRoot) <= 1) {
        continue;
      }
      if (!innermostRoot) {
        const nearShareBar =
          rBtn.parentElement &&
          Array.from(rBtn.parentElement.querySelectorAll('[role="button"], button')).some((sb) =>
            /^(?:แชร์|Share)$/i.test(cleanTimeText(sb.textContent || ''))
          );
        const inCommentContainer = Boolean(
          rBtn.closest('ul, [role="list"], [role="dialog"], [role="complementary"]') ||
            rBtn.closest('[aria-label*="ความคิดเห็น"], [aria-label*="Comment"]') ||
            (isSinglePostPageUrl() && rBtn.closest('[role="main"]'))
        );
        if (nearShareBar || !inCommentContainer) {
          continue;
        }
      }

      let bestReplyWrapper = null;
      let cur = rBtn.parentElement;
      for (let depth = 0; cur && cur !== postRoot && cur !== innermostRoot && depth < 12; depth++) {
        if (cur.contains(postRoot) || roots.some((r) => cur.contains(r) && cur !== r)) break;
        if (seen.has(cur)) break;
        if (cur.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')) break;
        if (countReplyActionButtons(cur) > 1) break;
        const hasLikeSibling = Array.from(cur.querySelectorAll('[role="button"], button')).some((lb) =>
          /^(?:ถูกใจ|ถูกใจแล้ว|ลบการถูกใจ|รักเลย|ห่วงใย|ฮ่าๆ|ว้าว|เศร้า|โกรธ|Like|Unlike|Remove Like|Love|Care|Haha|Wow|Sad|Angry)$/i.test(cleanTimeText(lb.textContent || ''))
        );
        const hasBodyOrMedia = Boolean(
          cur.querySelector('div[dir="auto"], span[dir="auto"], img:not([alt*="โปรไฟล์"]), video, [style*="background-image"], [aria-label*="สติกเกอร์"], [aria-label*="sticker" i]')
        );
        const hasAuthorSignal = Boolean(
          cur.querySelector('a[href]:not([href="#"]), h3, h4, strong, span[dir="auto"]')
        );
        if (hasLikeSibling && hasBodyOrMedia && hasAuthorSignal) {
          bestReplyWrapper = cur;
        }
        cur = cur.parentElement;
      }
      if (bestReplyWrapper && !seen.has(bestReplyWrapper)) {
        seen.add(bestReplyWrapper);
        roots.push(bestReplyWrapper);
      }
    }

    roots.sort((a, b) => {
      if (a === b) return 0;
      const pos = a.compareDocumentPosition(b);
      return pos & 4 ? -1 : pos & 2 ? 1 : 0;
    });
    return roots;
  }

  function isNodeInsideComment(node, commentRoots) {
    if (!commentRoots || commentRoots.length === 0) return false;
    for (const cr of commentRoots) {
      if (cr === node || cr.contains(node)) return true;
    }
    return false;
  }

  function collectMediaAndStickers(container, commentRoots) {
    const mediaSet = new Set();
    const stickerSet = new Set();
    const stickerLabelSet = new Set();

    const pickFirstHttpAttr = (el, attrs) => {
      for (const attr of attrs) {
        const v = attr === 'currentSrc' ? el.currentSrc : (el.getAttribute && el.getAttribute(attr));
        if (typeof v === 'string' && /^https?:\\/\\//i.test(v.trim())) {
          return v.trim();
        }
      }
      return '';
    };

    const isInsideComposerOrUi = (el) =>
      Boolean(
        el.closest &&
          el.closest(
            'form, [role="textbox"], [contenteditable="true"], [role="toolbar"], [role="menu"], [role="menubar"], [role="navigation"], [role="banner"], [aria-label*="ความรู้สึก"], [aria-label*="Who reacted"], [aria-label*="reactions" i], [aria-label*="เขียนความคิดเห็น"], [aria-label*="Write a comment" i], [data-ad-rendering-role="profile_name"], h1, h2, h3, h4'
          )
      );

    const hasMediaAttachmentCue = (el) =>
      Boolean(
        el.closest &&
          el.closest(
            'a[href*="/photo"], a[href*="fbid="], [data-visualcompletion="media-vc-image"], [aria-label*="รูปภาพ" i], [aria-label*="photo" i], [aria-label*="GIF" i], [aria-label*="วิดีโอ" i], [aria-label*="video" i]'
          )
      );

    const getRenderedBoxSize = (el) => {
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
      const rw = Number(rect.width) || 0;
      const rh = Number(rect.height) || 0;
      const attrW = el.getAttribute ? Number(el.getAttribute('width') || '0') || 0 : 0;
      const attrH = el.getAttribute ? Number(el.getAttribute('height') || '0') || 0 : 0;
      const nw = Number(el.naturalWidth) || 0;
      const nh = Number(el.naturalHeight) || 0;
      return {
        rw,
        rh,
        w: rw > 0 ? rw : (attrW > 0 ? attrW : nw),
        h: rh > 0 ? rh : (attrH > 0 ? attrH : nh)
      };
    };

    const isAvatarLikeNode = (el, src, w, h, hasMediaCue) => {
      if (isInsideComposerOrUi(el)) return true;
      const altText = ((el.getAttribute && (el.getAttribute('alt') || el.getAttribute('aria-label'))) || '').toLowerCase();
      if (/รูปโปรไฟล์|profile\\s*picture|profile\\s*photo|\\bavatar\\b/i.test(altText)) return true;
      if (hasMediaCue) return false;
      const srcLower = String(src || '').toLowerCase();
      if (/t39\\.1997-6|\\.gif(?:[?#]|$)/i.test(srcLower)) return false;
      const a = el.closest && el.closest('a[href]');
      if (a) {
        const ah = a.getAttribute('href') || '';
        if (isProfileHref(ah) && !ah.includes('/photo') && !ah.includes('fbid=')) {
          return true;
        }
      }
      if (w > 0 && w <= 54 && h > 0 && h <= 54) return true;
      return false;
    };

    const mediaNodes = Array.from(container.querySelectorAll('img, video'));
    for (const el of mediaNodes) {
      if (commentRoots && isNodeInsideComment(el, commentRoots)) continue;
      if (isInsideComposerOrUi(el)) continue;
      const isVideo = el.tagName.toLowerCase() === 'video';
      const src = isVideo
        ? pickFirstHttpAttr(el, ['poster', 'src', 'currentSrc', 'data-src'])
        : pickFirstHttpAttr(el, ['src', 'currentSrc', 'data-src']);
      if (!src || isJunkFacebookUrl(src)) continue;

      const box = getRenderedBoxSize(el);
      const stickerCtx = getStickerContextInfo(el, container);
      if (stickerCtx.isBlockedPrompt) continue;

      if (stickerCtx.isSticker || isStickerUrlPattern(src)) {
        if (box.w > 0 && box.w < 38 && box.h > 0 && box.h < 38) continue;
        stickerSet.add(src);
        if (stickerCtx.label) stickerLabelSet.add(stickerCtx.label);
        continue;
      }

      const mediaCue = hasMediaAttachmentCue(el);
      if (isAvatarLikeNode(el, src, box.w, box.h, mediaCue)) continue;

      if (isVideo || mediaCue || isMediaHostUrl(src)) {
        mediaSet.add(src);
      }
    }

    // Collect CSS background-image stickers & nested sticker wrappers (never UI /rsrc.php/ sprites or composer pickers)
    const bgNodes = Array.from(
      container.querySelectorAll(
        '[style*="background-image"], [aria-label*="sticker" i], [aria-label*="สติกเกอร์"], [aria-label*="สติ๊กเกอร์"], [role="img"]'
      )
    );
    for (const node of bgNodes) {
      if (commentRoots && isNodeInsideComment(node, commentRoots)) continue;
      if (isInsideComposerOrUi(node)) continue;

      const stickerCtx = getStickerContextInfo(node, container);
      if (stickerCtx.isBlockedPrompt) continue;

      const urlsToCheck = [];
      const ownBg = extractBackgroundImageUrl(node);
      if (ownBg) urlsToCheck.push({ el: node, url: ownBg });

      if (stickerCtx.isSticker && urlsToCheck.length === 0 && node.querySelectorAll) {
        for (const kid of node.querySelectorAll('div, span, i')) {
          if (isInsideComposerOrUi(kid)) continue;
          const kidBg = extractBackgroundImageUrl(kid);
          if (kidBg) urlsToCheck.push({ el: kid, url: kidBg });
        }
      }

      for (const entry of urlsToCheck) {
        const bgUrl = entry.url;
        if (!bgUrl || isJunkFacebookUrl(bgUrl)) continue;
        const entryCtx = getStickerContextInfo(entry.el, container);
        if (entryCtx.isBlockedPrompt) continue;
        const box = getRenderedBoxSize(entry.el);

        if (stickerCtx.isSticker || entryCtx.isSticker || isStickerUrlPattern(bgUrl)) {
          if (box.w > 0 && box.w < 38 && box.h > 0 && box.h < 38) continue;
          const decoratedUrl = decorateSpriteStickerUrl(entry.el, bgUrl);
          stickerSet.add(decoratedUrl);
          const lbl = entryCtx.label || stickerCtx.label;
          if (lbl) stickerLabelSet.add(lbl);
          continue;
        }

        const mediaCue = hasMediaAttachmentCue(entry.el);
        if (!isAvatarLikeNode(entry.el, bgUrl, box.w, box.h, mediaCue) && isMediaHostUrl(bgUrl)) {
          mediaSet.add(bgUrl);
        }
      }
    }

    // Also inspect SVG <image> ONLY for explicit stickers or media attachments (never profile avatars)
    const svgImages = Array.from(container.querySelectorAll('svg image'));
    for (const sImg of svgImages) {
      if (commentRoots && isNodeInsideComment(sImg, commentRoots)) continue;
      if (isInsideComposerOrUi(sImg)) continue;
      const href = pickFirstHttpAttr(sImg, ['href', 'xlink:href']);
      if (!href || isJunkFacebookUrl(href)) continue;
      const stickerCtx = getStickerContextInfo(sImg, container);
      if (stickerCtx.isBlockedPrompt) continue;
      const box = getRenderedBoxSize(sImg);
      const mediaCue = hasMediaAttachmentCue(sImg);
      if (stickerCtx.isSticker || isStickerUrlPattern(href)) {
        if (box.w > 0 && box.w < 38 && box.h > 0 && box.h < 38) continue;
        stickerSet.add(href);
        if (stickerCtx.label) stickerLabelSet.add(stickerCtx.label);
      } else if (mediaCue && !isAvatarLikeNode(sImg, href, box.w, box.h, true) && isMediaHostUrl(href)) {
        mediaSet.add(href);
      }
    }

    return {
      mediaUrls: Array.from(mediaSet).slice(0, 30),
      stickerUrls: Array.from(stickerSet).slice(0, 12),
      stickerLabels: Array.from(stickerLabelSet).slice(0, 12)
    };
  }

  const NOISE_RE = /^(ถูกใจ|แสดงความคิดเห็น|แชร์|ส่ง|ดูเพิ่มเติม|ติดตาม|ติดตามกลับ|ติดตามแล้ว|กำลังติดตาม|เข้าร่วม|ได้รับการสนับสนุน|ผู้มีส่วนร่วมยอดนิยม|ผู้มีส่วนร่วมดาวเด่น|ผู้มีส่วนร่วมหน้าใหม่|แฟนตัวยง|ผู้เขียน|ผู้ดูแล|ผู้ดูแลกลุ่ม|ผู้คุมกฎ|แก้ไขแล้ว|ตัวบ่งชี้สถานะออนไลน์|ตัวบ่งชี้สถานะออนไลน์กำลังใช้งาน|กำลังใช้งาน|Active status|Active status indicator|Like|Comment|Share|Send|See more|Follow|Follow back|Following|Join|Sponsored|Top fan|Top contributor|Rising contributor|New contributor|Author|Admin|Moderator|Edited|Reply|ตอบกลับ|\\d+\\s*(?:นาที|ชม\\.|ชั่วโมง|วัน|สัปดาห์|m|h|d|w)|เมื่อสักครู่|Just now)$/i;

  function stripNoiseTokens(raw) {
    if (!raw) return '';
    let s = String(raw).replace(/[\\u200B-\\u200D\\uFEFF]/g, '').trim();
    const badgeGroup =
      '(?:ตัวบ่งชี้สถานะออนไลน์กำลังใช้งาน|ตัวบ่งชี้สถานะออนไลน์|กำลังใช้งาน|Active status indicator|Active status|ติดตามกลับ|ติดตามแล้ว|กำลังติดตาม|Follow back|Following|ผู้มีส่วนร่วมดาวเด่น|ผู้มีส่วนร่วมยอดนิยม|ผู้มีส่วนร่วมหน้าใหม่|แฟนตัวยง|ผู้เขียน|ผู้ดูแลกลุ่ม|ผู้ดูแล|ผู้คุมกฎ|Top contributor|Rising contributor|New contributor|Top fan|Author|Admin|Moderator)';
    const leadRe = new RegExp('^(?:' + badgeGroup + '\\\\s*[·•]?\\\\s*)+', 'i');
    const trailRe = new RegExp('(?:\\\\s*[·•]?\\\\s*' + badgeGroup + ')+$', 'i');
    s = s.replace(leadRe, '').replace(trailRe, '');
    return s.trim();
  }

  function isCleanAuthorCandidate(txt) {
    const t = stripNoiseTokens(txt);
    if (!t || t.length < 2 || t.length >= 80) return false;
    if (NOISE_RE.test(t)) return false;
    if (/ตัวบ่งชี้สถานะออนไลน์|Active status indicator/i.test(t)) return false;
    return true;
  }

  function readTextWithEmojis(node) {
    if (!node) return '';
    if (!node.querySelector || !node.querySelector('img[alt], [aria-hidden="true"]')) {
      return stripNoiseTokens(node.innerText || node.textContent || '');
    }
    const clone = node.cloneNode(true);
    const hiddenNoise = clone.querySelectorAll('[aria-hidden="true"]');
    for (const hn of hiddenNoise) {
      if (hn.tagName !== 'IMG') hn.remove();
    }
    const imgs = clone.querySelectorAll('img[alt]');
    for (const img of imgs) {
      const alt = (img.getAttribute('alt') || '').trim();
      const src = (img.getAttribute('src') || '').toLowerCase();
      if (alt && (src.includes('emoji') || src.includes('/rsrc.php/') || alt.length <= 4)) {
        img.replaceWith(document.createTextNode(alt));
      }
    }
    return stripNoiseTokens(clone.innerText || clone.textContent || '');
  }

  function isInsideNestedComment(node, currentCommentEl, commentRootSet) {
    let cur = node && node.parentElement;
    while (cur && cur !== currentCommentEl) {
      if (commentRootSet.has(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function extractOwningPostIdFromHref(rawHref) {
    let href = String(rawHref || '');
    try {
      if (href.includes('%2F') || href.includes('%3D') || href.includes('%26')) {
        href = decodeURIComponent(href);
      }
    } catch (_e) {}
    const grpM = href.match(/\\/groups\\/[^/]+\\/(?:posts|permalink)\\/(\\d{6,}|pfbid[A-Za-z0-9]+)/i);
    if (grpM && grpM[1]) return grpM[1];
    const pageM = href.match(/\\/(?:posts|videos|reel)\\/(\\d{6,}|pfbid[A-Za-z0-9]+)/i);
    if (pageM && pageM[1]) return pageM[1];
    const storyM = href.match(/[?&](?:story_fbid|multi_permalinks|fbid|v)=(\\d{6,}|pfbid[A-Za-z0-9]+)/i);
    if (storyM && storyM[1]) return storyM[1];
    const setM = href.match(/[?&]set=(?:pcb|gm)\\.(\\d{6,})/i);
    if (setM && setM[1]) return setM[1];
    return '';
  }

  function isConflictingPostId(idA, idB) {
    const a = String(idA || '').trim();
    const b = String(idB || '').trim();
    if (!a || !b || a.startsWith('fb_') || b.startsWith('fb_') || a === b) return false;
    if (/^\\d{6,}$/.test(a) && /^\\d{6,}$/.test(b)) return true;
    if (/^pfbid/i.test(a) && /^pfbid/i.test(b)) return true;
    return false;
  }

  function extractCommentsFromPost(postRoot, groupId, commentRoots, expectedPostId = '') {
    const seenRecords = new Map();
    const comments = [];
    const commentRootSet = new Set(commentRoots);
    const rootPrimaryIdMap = new Map();
    const expectedOwnerId = String(expectedPostId || '').trim();

    for (let domOrder = 0; domOrder < commentRoots.length; domOrder++) {
      const commentEl = commentRoots[domOrder];
      const nestedRoots = commentRoots.filter((cr) => cr !== commentEl && commentEl.contains(cr));
      const ancestorRoots = commentRoots.filter((cr) => cr !== commentEl && cr.contains(commentEl));
      const isNestedReply = ancestorRoots.length > 0;

      const links = Array.from(commentEl.querySelectorAll('a[href]')).filter(
        (a) => !isInsideNestedComment(a, commentEl, commentRootSet)
      );
      let commentId = '';
      let authorName = '';
      let authorUrl = '';
      let belongsToOtherPost = false;

      // Pass 1: find commentId + replyId across all links, reject comments explicitly owned by another post ID, and pick clean profile link
      let fallbackAuthorCandidate = null;
      for (const a of links) {
        let href = a.href || '';
        try {
          if (href.includes('%3D') || href.includes('%26')) href = decodeURIComponent(href);
        } catch (_e) {}
        if (expectedOwnerId && !expectedOwnerId.startsWith('fb_') && (href.includes('comment_id=') || href.includes('reply_comment_id='))) {
          const ownerPid = extractOwningPostIdFromHref(href);
          if (ownerPid && isConflictingPostId(ownerPid, expectedOwnerId)) {
            belongsToOtherPost = true;
            break;
          }
        }
        const replyMatch = href.match(/[?&]reply_comment_id=([^&#]+)/);
        const cidMatch = href.match(/[?&]comment_id=([^&#]+)/);
        if (replyMatch && (!commentId || !commentId.startsWith('r_'))) {
          commentId = 'r_' + replyMatch[1];
        } else if (cidMatch && !commentId) {
          commentId = cidMatch[1];
        }
        if (
          !authorName &&
          a.getAttribute('aria-hidden') !== 'true' &&
          !a.closest('[aria-hidden="true"]')
        ) {
          const rawHref = a.href || '';
          const cleanName = stripNoiseTokens(a.textContent || '');
          const isTimeTxt = Boolean(parseFacebookTimestampDetailed(cleanName));
          const isExplicitProfile =
            isProfileHref(rawHref) ||
            href.includes('/user/') ||
            href.includes('/people/') ||
            href.includes('profile.php') ||
            a.querySelector('span[dir="auto"]') ||
            a.getAttribute('role') === 'link';
          if (isExplicitProfile && !isTimeTxt && isCleanAuthorCandidate(cleanName)) {
            authorName = cleanName;
            authorUrl = rawHref.split('&__cft__')[0].split('?__cft__')[0];
          } else if (
            !fallbackAuthorCandidate &&
            !isTimeTxt &&
            !href.includes('comment_id=') &&
            !href.includes('reply_comment_id=') &&
            !href.includes('/hashtag/') &&
            !href.includes('l.facebook.com') &&
            isCleanAuthorCandidate(cleanName)
          ) {
            fallbackAuthorCandidate = {
              name: cleanName,
              url: rawHref.split('&__cft__')[0].split('?__cft__')[0]
            };
          }
        }
      }
      if (belongsToOtherPost) {
        continue;
      }

      if (!authorName && fallbackAuthorCandidate) {
        authorName = fallbackAuthorCandidate.name;
        authorUrl = fallbackAuthorCandidate.url;
      }

      // Never allow a nested reply without its own reply_comment_id to inherit and collide with its parent's commentId
      if (isNestedReply && commentId) {
        const collidesWithAncestor = ancestorRoots.some((anc) => rootPrimaryIdMap.get(anc) === commentId);
        if (collidesWithAncestor) {
          commentId = '';
        }
      }

      // Extract leaf text blocks, skipping action buttons ("ติดตามกลับ", "ถูกใจ", "ตอบกลับ") and author header links
      const rawTextBlocks = Array.from(commentEl.querySelectorAll('div[dir="auto"], span[dir="auto"]')).filter((blk) => {
        if (isInsideNestedComment(blk, commentEl, commentRootSet)) return false;
        if (blk.closest('[role="button"]') && NOISE_RE.test((blk.textContent || '').trim())) return false;
        if (blk.closest('a[href]') && stripNoiseTokens(blk.textContent || '') === authorName) return false;
        if (blk.tagName === 'DIV' && blk.querySelector('div[dir="auto"]')) return false;
        return true;
      });
      const textBlocks = rawTextBlocks.filter(
        (blk) => !rawTextBlocks.some((other) => other !== blk && other.contains(blk))
      );

      const textParts = [];
      for (const blk of textBlocks) {
        const t = readTextWithEmojis(blk);
        if (
          t &&
          t !== authorName &&
          t.length >= 1 &&
          !NOISE_RE.test(t) &&
          !textParts.some((u) => u === t)
        ) {
          textParts.push(t);
        }
      }
      const content = stripNoiseTokens(textParts.join(' '));
      const assets = collectMediaAndStickers(commentEl, nestedRoots);

      if (!content && assets.mediaUrls.length === 0 && assets.stickerUrls.length === 0) {
        continue;
      }

      const normAuthor = authorName || 'ผู้แสดงความคิดเห็น';
      const buildFallbackHashId = () => {
        const rawKey = [
          groupId,
          isNestedReply ? 'reply' : 'cmt',
          normAuthor,
          content.slice(0, 80),
          assets.mediaUrls[0] || assets.stickerUrls[0] || ''
        ].join(':');
        return (isNestedReply ? 'r_' : 'cmt_') + hashId(rawKey);
      };

      const hasExplicitId = Boolean(commentId);
      if (!commentId) {
        commentId = buildFallbackHashId();
      }

      if (seenRecords.has(commentId)) {
        const prevRec = seenRecords.get(commentId);
        // Only treat as DOM duplicate if it actually matches the same author & content; otherwise preserve reply/sibling via deterministic hash!
        if (hasExplicitId && prevRec && prevRec.author === normAuthor && prevRec.content === content) {
          continue;
        }
        commentId = hasExplicitId ? buildFallbackHashId() : commentId;
        let dupIdx = 2;
        while (seenRecords.has(commentId)) {
          commentId = buildFallbackHashId() + '_' + dupIdx;
          dupIdx++;
        }
      }
      rootPrimaryIdMap.set(commentEl, commentId);
      seenRecords.set(commentId, { author: normAuthor, content });

      const commentTs = extractCommentTimestamp(commentEl, commentRootSet);
      comments.push({
        commentId,
        authorName: authorName || 'ผู้แสดงความคิดเห็น',
        authorUrl: authorUrl || window.location.href.split('?')[0],
        content,
        mediaUrls: assets.mediaUrls,
        stickerUrls: assets.stickerUrls,
        stickerLabels: assets.stickerLabels,
        createdAt: commentTs.iso,
        hasParsedTimestamp: commentTs.parsed,
        timestampPrecision: commentTs.precision,
        domOrder
      });
    }

    comments.sort((a, b) => {
      const ta = Date.parse(a.createdAt) || 0;
      const tb = Date.parse(b.createdAt) || 0;
      if ((a.timestampPrecision || 0) <= 1 && (b.timestampPrecision || 0) <= 1 && Math.abs(tb - ta) <= 120000) {
        const idCmp = compareNumericIdsDesc(a.commentId, b.commentId);
        if (idCmp !== 0) return idCmp;
      }
      if (tb !== ta) return tb - ta;
      const idCmp = compareNumericIdsDesc(a.commentId, b.commentId);
      if (idCmp !== 0) return idCmp;
      return (b.domOrder || 0) - (a.domOrder || 0);
    });
    return comments.slice(0, 2000);
  }

  function pickBestFeedScope() {
    const primaryFeeds = Array.from(
      document.querySelectorAll('[role="feed"], [data-pagelet="GroupFeed"], [data-pagelet="ProfileTimeline"]')
    );
    const cardQ =
      '[aria-posinset], [data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [data-ad-rendering-role="story_message"], [data-ad-comet-preview="message"], [role="article"], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]';
    let bestPrimary = null;
    let bestPrimaryScore = 0;
    for (const sc of primaryFeeds) {
      if (!sc || !sc.querySelectorAll) continue;
      const score = sc.querySelectorAll(cardQ).length;
      if (score >= bestPrimaryScore && score > 0) {
        bestPrimaryScore = score;
        bestPrimary = sc;
      }
    }
    const mainEl = document.querySelector('[role="main"]');
    if (mainEl && mainEl.querySelectorAll) {
      const mainScore = mainEl.querySelectorAll(cardQ).length;
      if (!bestPrimary || mainScore > bestPrimaryScore + 1) {
        return mainEl;
      }
    }
    if (bestPrimary) return bestPrimary;
    if (mainEl) return mainEl;
    return document.body || document;
  }

  function isNonPostBlockingDialog(dlg) {
    if (!dlg || !dlg.querySelector) return false;
    if (dlg.closest && dlg.closest('nav, [role="navigation"]')) return false;
    const dAria = String((dlg.getAttribute && dlg.getAttribute('aria-label')) || '');
    if (/การแจ้งเตือน|Notifications?|แชท|Chats?|Messenger/i.test(dAria)) return true;

    const hasPostOrCommentContent = Boolean(
      dlg.querySelector(
        '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="comment_id="], a[href*="reply_comment_id="], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], a[href*="/photo"], video, [contenteditable="true"][role="textbox"], [aria-label*="ความคิดเห็นจาก"], [aria-label*="ความคิดเห็นของ"], [aria-label*="เขียนความคิดเห็น"], [aria-label*="แสดงความคิดเห็น"], [aria-label*="Comment by"], [aria-label*="Write a comment"]'
      )
    );
    if (hasPostOrCommentContent) return false;
    if (/^(?:โพสต์ของ|รูปภาพ|วิดีโอ|Post by|Photo|Video)/i.test(dAria.trim())) return false;

    // Explicit non-post dialog labels (Reactions, Who reacted, People list, Share, Follow)
    if (
      /คนที่แสดงความรู้สึก|ผู้ที่แสดงความรู้สึก|แสดงความรู้สึก|ความรู้สึก|Reactions?|Who reacted|People who reacted|ผู้ที่กดถูกใจ|คนที่ถูกใจ|ผู้ที่แชร์|คนที่แชร์|People who shared|ผู้ติดตาม|กำลังติดตาม|Followers?|Following|แชร์โพสต์|Share/i.test(
        dAria
      )
    ) {
      return true;
    }

    // Ignore real small comment-filter / sort dropdown popovers
    const isFilterOrSortMenu = Boolean(
      dlg.querySelector('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]')
    );
    if (isFilterOrSortMenu) return false;

    // Structural detection: Facebook Reactions / Who-reacted modal often has NO aria-label (just 👍 1 tab + user list + ติดตาม/Follow + close X)
    const hasTablist = Boolean(dlg.querySelector('[role="tablist"], [role="tab"]'));
    const hasCloseBtn = Boolean(
      dlg.querySelector(
        'button[aria-label="ปิด"], button[aria-label="Close"], [role="button"][aria-label="ปิด"], [role="button"][aria-label="Close"]'
      )
    );
    if (hasTablist && hasCloseBtn) {
      const tabText = Array.from(dlg.querySelectorAll('[role="tab"]'))
        .map((t) => cleanTimeText(String(t.textContent || '') + ' ' + String((t.getAttribute && t.getAttribute('aria-label')) || '')))
        .join(' ');
      const hasReactionIndicatorInDlg = Boolean(
        dlg.querySelector(
          'img[src*="reaction"], svg[aria-label*="ถูกใจ"], svg[aria-label*="Like"], [aria-label*="ความรู้สึก"], [aria-label*="ถูกใจ"], [aria-label*="รักเลย"], [aria-label*="ฮ่าๆ"], [aria-label*="ว้าว"], [aria-label*="เศร้า"], [aria-label*="โกรธ"]'
        )
      );
      if (
        hasReactionIndicatorInDlg ||
        /^(?:ทั้งหมด|All|\\d+)/i.test(tabText.trim()) ||
        /ถูกใจ|รักเลย|ห่วงใย|ฮ่าๆ|ว้าว|เศร้า|โกรธ|Like|Love|Care|Haha|Wow|Sad|Angry|Reaction/i.test(tabText)
      ) {
        return true;
      }
    }

    if (hasCloseBtn) {
      const btns = Array.from(dlg.querySelectorAll('[role="button"], button'));
      const followBtnCount = btns.filter((b) =>
        /^(?:ติดตาม|กำลังติดตาม|เพิ่มเพื่อน|Follow|Following|Add friend|Request sent|ส่งคำขอแล้ว)$/i.test(
          cleanTimeText(b.textContent || '')
        )
      ).length;
      const rect = dlg.getBoundingClientRect ? dlg.getBoundingClientRect() : { width: 0, height: 0 };
      const isCompactPopup = (rect.width > 0 && rect.width < 680) || (rect.height > 0 && rect.height < 640);
      const hasReactionHint = Boolean(
        dlg.querySelector('img[src*="reaction"], [aria-label*="ความรู้สึก"], [aria-label*="reaction" i], svg[aria-label*="ถูกใจ"], svg[aria-label*="Like"]')
      );
      if (followBtnCount >= 2 || (followBtnCount >= 1 && (isCompactPopup || hasReactionHint))) {
        return true;
      }
    }

    return false;
  }

  function dismissBlockingDialogs() {
    let dismissed = 0;
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter((dlg) => {
      if (!isElementVisible(dlg)) return false;
      return isNonPostBlockingDialog(dlg);
    });
    for (const dlg of dialogs) {
      const closeBtn = dlg.querySelector(
        'button[aria-label="ปิด"], button[aria-label="Close"], [role="button"][aria-label="ปิด"], [role="button"][aria-label="Close"]'
      );
      if (closeBtn && isElementVisible(closeBtn)) {
        dispatchReactClick(closeBtn, true);
        dismissed++;
      }
    }
    if (dialogs.length > 0 && dismissed === 0) {
      try {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true })
        );
        dismissed++;
      } catch (_e) {}
    }
    return dismissed;
  }

  function getOpenPostDialogs() {
    return Array.from(document.querySelectorAll('[role="dialog"]')).filter((dlg) => {
      if (dlg.closest && dlg.closest('nav, [role="navigation"]')) return false;
      if (isNonPostBlockingDialog(dlg)) return false;
      const dAria = String((dlg.getAttribute && dlg.getAttribute('aria-label')) || '');
      if (/การแจ้งเตือน|Notifications?|แชท|Chats?|Messenger/i.test(dAria)) return false;
      const rect = dlg.getBoundingClientRect ? dlg.getBoundingClientRect() : { height: 0, width: 0 };
      if (rect.height < 320 || rect.width < 420) return false;
      return Boolean(
        dlg.querySelector(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="comment_id="], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], [aria-label*="ความคิดเห็น"], [aria-label*="Comment by"]'
        )
      );
    });
  }

  function isSinglePostPageUrl() {
    return /(?:\\/posts\\/|\\/permalink\\/|permalink\\.php|story\\.php|story_fbid=|multi_permalinks=|\\/photo(?:\\.php)?|fbid=|\\/videos\\/|\\/reel\\/|\\/watch\\/|\\/share\\/(?:p|r|v)\\/|\\/commerce\\/listing\\/|\\/marketplace\\/item\\/)/i.test(
      window.location.href
    );
  }

  function pickSinglePostScope() {
    const isMediaTheaterUrl = /\\/(?:photo(?:\\.php)?|watch\\/|reel\\/)|[?&]fbid=/i.test(window.location.href);
    const mainEl = document.querySelector('[role="main"]');
    const compEl = document.querySelector('[role="complementary"]');
    const compHasContent = Boolean(
      compEl &&
        compEl.querySelector(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label*="ความคิดเห็นจาก"], [aria-label*="ความคิดเห็นของ"], [aria-label*="Comment by"]'
        )
    );
    if (isMediaTheaterUrl && compHasContent) return compEl;
    const hasMainComments = Boolean(
      mainEl &&
        mainEl.querySelector(
          'a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label*="ความคิดเห็นจาก"], [aria-label*="การตอบกลับ"], [aria-label*="Comment by"]'
        )
    );
    if (compHasContent && !hasMainComments) return compEl;
    return mainEl || compEl || pickBestFeedScope();
  }

  function findPostContainers() {
    const openDialogs = getOpenPostDialogs();
    const containers = [];
    const seenEl = new Set();
    const addCandidate = (el, preserveDirectCard) => {
      if (!el || seenEl.has(el)) return;
      if (isCommentElement(el)) return;
      const txt = (el.innerText || '').slice(0, 120);
      if (
        /^(คุณคิดอะไรอยู่|Write something|สร้างโพสต์|Create post)/i.test(txt.trim()) &&
        !el.querySelector(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="multi_permalinks="], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]'
        )
      ) {
        return;
      }
      let target = el;
      const pagelet = el.getAttribute('data-pagelet') || '';
      const isDirectPostCard =
        Boolean(preserveDirectCard) ||
        el.hasAttribute('aria-posinset') ||
        pagelet.startsWith('FeedUnit_') ||
        pagelet.startsWith('TimelineFeedUnit_') ||
        pagelet.includes('FeedUnit');
      if (!isDirectPostCard && el.getAttribute('role') !== 'article') {
        const innerArticle = el.querySelector('[role="article"]');
        if (innerArticle && !isCommentElement(innerArticle)) {
          target = innerArticle;
        }
      }
      if (seenEl.has(target)) return;
      for (const existing of containers) {
        if (existing.contains(target) || target.contains(existing)) return;
      }
      seenEl.add(target);
      containers.push(target);
    };

    // Priority 1: active single-post modal dialog (e.g. "โพสต์ของ ...")
    if (openDialogs.length > 0) {
      const topDlg = openDialogs[openDialogs.length - 1];
      const dlgArticles = Array.from(topDlg.querySelectorAll('[role="article"]')).filter(
        (art) =>
          !isCommentElement(art) &&
          !(
            art.parentElement &&
            art.parentElement.closest('[role="article"]') &&
            !isCommentElement(art.parentElement.closest('[role="article"]'))
          )
      );
      const dlgHasCommentsOutsidePrimary =
        dlgArticles.length >= 1 &&
        Array.from(
          topDlg.querySelectorAll('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label*="ความคิดเห็นจาก"], [aria-label*="Comment by"]')
        ).some((node) => !dlgArticles[0].contains(node));

      if (dlgArticles.length > 0 && !dlgHasCommentsOutsidePrimary) {
        dlgArticles.forEach((a) => addCandidate(a, true));
      } else {
        seenEl.add(topDlg);
        containers.push(topDlg);
      }
      if (containers.length > 0) return containers;
    }

    const singlePostPage = isSinglePostPageUrl();
    const scope = singlePostPage ? pickSinglePostScope() : pickBestFeedScope();
    if (!scope || !scope.querySelectorAll) return [];

    // Strategy 1: Comet [aria-posinset] feed cards
    Array.from(scope.querySelectorAll('[aria-posinset]')).forEach((el) => addCandidate(el, true));

    // Strategy 2: Comet FeedUnit & TimelineFeedUnit pagelets (Pages & Groups)
    Array.from(
      scope.querySelectorAll('[data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [data-pagelet*="FeedUnit"]')
    ).forEach((el) => addCandidate(el, true));

    const countDistinctTopArticles = (rootEl) => {
      const arts = Array.from(rootEl.querySelectorAll('[role="article"]')).filter((a) => !isCommentElement(a));
      return arts.filter((a) => {
        const p = a.parentElement ? a.parentElement.closest('[role="article"]') : null;
        return !p || !rootEl.contains(p) || isCommentElement(p);
      }).length;
    };

    const countNonCommentLikeButtons = (rootEl) => {
      return Array.from(rootEl.querySelectorAll('[role="button"], button')).filter((b) => {
        const bt = cleanTimeText(b.textContent || '');
        if (!/^(?:ถูกใจ|Like)$/i.test(bt)) return false;
        const enclosingArt = b.closest('[role="article"], [role="listitem"]');
        if (enclosingArt && isCommentElement(enclosingArt)) return false;
        return true;
      }).length;
    };

    // Strategy 4 (runs BEFORE Strategy 3 so outer post wrappers holding an inner shared [role="article"] are preserved intact):
    // Direct children of [role="feed"], [data-pagelet="GroupFeed"], or [data-pagelet="ProfileTimeline"] up to depth 8
    const feedEls = !singlePostPage
      ? Array.from(
          new Set([
            ...Array.from(document.querySelectorAll('[role="feed"], [data-pagelet="GroupFeed"], [data-pagelet="ProfileTimeline"]')),
            ...(scope.matches && scope.matches('[role="feed"], [data-pagelet="GroupFeed"], [data-pagelet="ProfileTimeline"]') ? [scope] : [])
          ])
        )
      : [];

    if (!singlePostPage) {
      const inspectFeedChild = (node, depth = 0) => {
        if (!node || depth > 8) return;
        const commerceCount = node.querySelectorAll('a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]').length;
        const topArtCount = countDistinctTopArticles(node);
        const nonCommentLikeBtnCount = countNonCommentLikeButtons(node);
        const childPostWrapperCount =
          node.children && node.children.length >= 2
            ? Array.from(node.children).filter((ch) =>
                Boolean(
                  ch.querySelector &&
                    ch.querySelector(
                      '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="profile_name"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="multi_permalinks="], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], a[href*="/photo"], [role="article"]'
                    )
                )
              ).length
            : 0;
        const isMultiPostWrapper =
          node.children &&
          node.children.length >= 2 &&
          (topArtCount >= 2 ||
            commerceCount >= 2 ||
            nonCommentLikeBtnCount >= 2 ||
            (childPostWrapperCount >= 2 && nonCommentLikeBtnCount !== 1));
        if (isMultiPostWrapper) {
          for (const sub of Array.from(node.children)) {
            inspectFeedChild(sub, depth + 1);
          }
          return;
        }
        if (
          node.querySelector(
            '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="profile_name"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="multi_permalinks="], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], a[href*="/share/"], a[href*="/photo"], a[href*="/videos/"], a[href*="/reel/"], [aria-label*="ความคิดเห็น"], [aria-label*="ถูกใจ"]'
          )
        ) {
          addCandidate(node, true);
        }
      };
      for (const feedEl of feedEls) {
        for (const child of Array.from(feedEl.children)) {
          inspectFeedChild(child, 0);
        }
      }

      // Strategy 4b: Explicit Buy/Sell & Marketplace card recovery (even when nested deeply or in multi-column grids)
      const listingAnchors = Array.from(
        scope.querySelectorAll('a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]')
      );
      for (const la of listingAnchors) {
        if (containers.some((c) => c === la || c.contains(la))) continue;
        let bestCard = la;
        let cur = la.parentElement;
        for (let up = 0; cur && cur !== document.body && cur !== scope && up < 10; up++) {
          if (feedEls.indexOf(cur) !== -1) break;
          if (containers.some((c) => c.contains(cur) || cur.contains(c))) break;
          const cCount = cur.querySelectorAll('a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]').length;
          const aCount = countDistinctTopArticles(cur);
          const lCount = countNonCommentLikeButtons(cur);
          if (cCount > 1 || aCount > 1 || lCount > 1) break;
          bestCard = cur;
          cur = cur.parentElement;
        }
        addCandidate(bestCard, true);
      }
    }

    // Strategy 3: Top-level non-comment [role="article"] (with outer post wrapper recovery if article is an embedded shared post)
    const allArticles = Array.from(scope.querySelectorAll('[role="article"]'));
    for (const art of allArticles) {
      if (isCommentElement(art)) continue;
      if (containers.some((c) => c === art || c.contains(art))) continue;
      const parentArt = art.parentElement ? art.parentElement.closest('[role="article"]') : null;
      if (parentArt && !isCommentElement(parentArt)) continue;

      let candidateEl = art;
      if (!singlePostPage) {
        let cur = art.parentElement;
        for (let up = 0; cur && cur !== document.body && cur !== scope && up < 8; up++) {
          if (feedEls.indexOf(cur) !== -1) break;
          if (containers.some((c) => c.contains(cur) || cur.contains(c))) break;
          if (countDistinctTopArticles(cur) > 1 || countNonCommentLikeButtons(cur) > 1) break;
          const commerceCnt = cur.querySelectorAll('a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]').length;
          if (commerceCnt > 1) break;
          const hasOuterSignal = Array.from(
            cur.querySelectorAll(
              '[data-ad-rendering-role="profile_name"], [data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="/commerce/listing/"]'
            )
          ).some((node) => !art.contains(node));
          if (hasOuterSignal) {
            candidateEl = cur;
          }
          cur = cur.parentElement;
        }
      }
      addCandidate(candidateEl, true);
    }

    // Guard on single-post permalink pages: ensure primary container ALSO wraps sibling comment tree WITHOUT ever swallowing suggested posts or wiping containers
    if (singlePostPage && containers.length >= 1) {
      const primary = containers[0];
      const otherStoryContainers = containers.slice(1);
      const externalCommentNodes = Array.from(
        scope.querySelectorAll(
          'a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label^="ความคิดเห็นจาก"], [aria-label^="ความคิดเห็นของ"], [aria-label^="การตอบกลับ"], [aria-label^="ข้อความตอบกลับ"], [aria-label^="Comment by"], [aria-label^="Reply by"]'
        )
      ).filter(
        (n) =>
          !primary.contains(n) &&
          !otherStoryContainers.some((other) => other.contains(n))
      );

      if (externalCommentNodes.length > 0) {
        const distinctOtherStories = Array.from(
          scope.querySelectorAll('[data-ad-rendering-role="story_message"], [data-ad-preview="message"]')
        ).filter((n) => !primary.contains(n));

        let lca = primary.parentElement;
        let expandedPrimary = null;
        while (lca && lca !== document.body && scope.contains(lca)) {
          if (lca === scope) break;
          const swallowsOtherPost = otherStoryContainers.some((other) => lca.contains(other));
          const swallowsDistinctStory = distinctOtherStories.some((sNode) => lca.contains(sNode));
          const tooManyLikes = countNonCommentLikeButtons(lca) > 1;
          if (swallowsOtherPost || swallowsDistinctStory || tooManyLikes) break;
          const coversAllExternal = externalCommentNodes.every((n) => lca.contains(n));
          if (coversAllExternal) {
            expandedPrimary = lca;
            break;
          }
          lca = lca.parentElement;
        }
        if (expandedPrimary) {
          containers[0] = expandedPrimary;
        }
      }
    }

    // Strategy 5: Single-post / Photo Theater permalink page fallback (when URL is a direct post/photo/video)
    if (containers.length === 0 && singlePostPage) {
      if (scope) {
        seenEl.add(scope);
        containers.push(scope);
      }
    }

    // Strategy 5b: Catch any orphan visible post body blocks on non-single-post feeds missed by earlier strategies
    if (!singlePostPage) {
      const msgNodes = Array.from(
        scope.querySelectorAll(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'
        )
      );
      for (const msg of msgNodes) {
        if (containers.some((c) => c === msg || c.contains(msg) || msg.contains(c))) continue;
        let bestCard = msg;
        let cur = msg.parentElement;
        for (let up = 0; cur && cur !== document.body && cur !== scope && up < 9; up++) {
          if (feedEls.indexOf(cur) !== -1) break;
          if (containers.some((c) => c.contains(cur) || cur.contains(c))) break;
          const aCount = countDistinctTopArticles(cur);
          const cCount = cur.querySelectorAll('a[href*="/commerce/listing/"], a[href*="/marketplace/item/"]').length;
          const lCount = countNonCommentLikeButtons(cur);
          if (aCount > 1 || cCount > 1 || lCount > 1) break;
          bestCard = cur;
          cur = cur.parentElement;
        }
        addCandidate(bestCard, true);
      }
    }

    return containers;
  }

  function hasPageLoadingIndicator() {
    return Boolean(
      document.querySelector(
        '[role="feed"] [role="progressbar"], [role="main"] [role="progressbar"], [role="complementary"] [role="progressbar"], [role="dialog"] [role="progressbar"], [data-visualcompletion="loading-state"], [aria-busy="true"]'
      )
    );
  }

  function collectScrollAncestorCandidates(roots, boundary) {
    const out = [];
    const seen = new Set();
    const pushEl = (el) => {
      if (!el || seen.has(el) || el === document.body || el === document.documentElement) return;
      if (el.closest && el.closest('nav, [role="navigation"]')) return;
      seen.add(el);
      out.push(el);
    };
    for (const root of roots) {
      if (!root) continue;
      pushEl(root);
      const anchors = root.querySelectorAll
        ? [
            root.querySelector('a[href*="comment_id="]'),
            root.querySelector('a[href*="reply_comment_id="]'),
            root.querySelector('[aria-label^="ความคิดเห็นจาก"], [aria-label^="Comment by"]'),
            root.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"]')
          ].filter(Boolean)
        : [];
      for (const anch of anchors) {
        let cur = anch.parentElement;
        for (let up = 0; cur && up < 16 && cur !== document.body; up++) {
          pushEl(cur);
          if (cur === root || (boundary && cur === boundary)) break;
          cur = cur.parentElement;
        }
      }
      if (root.querySelectorAll) {
        const divs = root.querySelectorAll('div');
        const scanCap = Math.min(divs.length, 2500);
        for (let di = 0; di < scanCap; di++) {
          const d = divs[di];
          if (d && d.scrollHeight > d.clientHeight + 24) pushEl(d);
        }
      }
    }
    return out;
  }

  async function scrollStepInPage(allowDialogScroll, isStalled) {
    const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
    const singlePostPage = isSinglePostPageUrl();
    const openDialogs = getOpenPostDialogs();

    if (allowDialogScroll) {
      if (openDialogs.length > 0) {
        const dlg = openDialogs[openDialogs.length - 1];
        const scrollables = collectScrollAncestorCandidates([dlg], dlg)
          .filter((el) => {
            if (el.scrollHeight <= el.clientHeight + 24) return false;
            const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
            return Boolean(style && /(auto|scroll|overlay)/.test(style.overflowY || ''));
          })
          .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));

        for (const sc of scrollables) {
          const atBottom = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 12;
          if (!atBottom || isStalled) {
            const before = sc.scrollTop;
            let didJiggle = false;
            if (isStalled && sc.scrollTop > 20) {
              sc.scrollTop = Math.max(0, sc.scrollTop - 240);
              sc.dispatchEvent(new Event('scroll'));
              didJiggle = true;
              await waitMs(110);
            }
            sc.scrollTop = atBottom
              ? sc.scrollHeight
              : sc.scrollTop + Math.max(540, Math.round(sc.clientHeight * 0.92));
            sc.dispatchEvent(new Event('scroll'));
            if (didJiggle) await waitMs(50);
            if (sc.scrollTop > before + 5 || didJiggle) {
              return {
                moved: sc.scrollTop > before + 5,
                jiggled: didJiggle,
                mode: 'dialog',
                scrollTop: sc.scrollTop,
                scrollHeight: sc.scrollHeight,
                hasBusy: hasPageLoadingIndicator()
              };
            }
          }
        }
      }

      if (singlePostPage || openDialogs.length > 0) {
        const paneRoots = [
          document.querySelector('[role="complementary"]'),
          document.querySelector('[role="main"]')
        ].filter(Boolean);
        const commentPaneScrollables = collectScrollAncestorCandidates(paneRoots, null)
          .filter((el) => {
            if (el.clientWidth < 200 || el.clientHeight < 120 || el.scrollHeight <= el.clientHeight + 24) return false;
            const st = window.getComputedStyle ? window.getComputedStyle(el) : null;
            return Boolean(
              st &&
                /(auto|scroll|overlay)/.test(st.overflowY || '') &&
                el.querySelector(
                  'a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label^="ความคิดเห็นจาก"], [aria-label^="ความคิดเห็นของ"], [aria-label^="การตอบกลับ"], [aria-label^="Comment by"], [aria-label^="Reply by"], [data-ad-rendering-role="story_message"], [role="article"], ul, [role="list"]'
                )
            );
          })
          .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));

        for (const pane of commentPaneScrollables) {
          const atBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 12;
          if (!atBottom || isStalled) {
            const before = pane.scrollTop;
            let didJiggle = false;
            if (isStalled && pane.scrollTop > 20) {
              pane.scrollTop = Math.max(0, pane.scrollTop - 240);
              pane.dispatchEvent(new Event('scroll'));
              didJiggle = true;
              await waitMs(110);
            }
            pane.scrollTop = atBottom
              ? pane.scrollHeight
              : pane.scrollTop + Math.max(540, Math.round(pane.clientHeight * 0.92));
            pane.dispatchEvent(new Event('scroll'));
            if (didJiggle) await waitMs(50);
            if (pane.scrollTop > before + 5 || didJiggle) {
              return {
                moved: pane.scrollTop > before + 5,
                jiggled: didJiggle,
                mode: 'pane',
                scrollTop: pane.scrollTop,
                scrollHeight: pane.scrollHeight,
                hasBusy: hasPageLoadingIndicator()
              };
            }
          }
        }
      }
    }

    const beforeWin =
      window.scrollY ||
      (document.scrollingElement && document.scrollingElement.scrollTop) ||
      document.documentElement.scrollTop ||
      0;
    const isDeepViewMode = singlePostPage || openDialogs.length > 0;
    const stepPx = isDeepViewMode
      ? Math.max(850, Math.min(1250, Math.round((window.innerHeight || 850) * 0.96)))
      : Math.max(440, Math.min(640, Math.round((window.innerHeight || 850) * 0.6)));
    let didWinJiggle = false;
    if (isStalled && beforeWin > 20) {
      window.scrollBy(0, -260);
      window.dispatchEvent(new Event('scroll'));
      didWinJiggle = true;
      await waitMs(110);
      const targetY = Math.min(
        document.body ? document.body.scrollHeight : beforeWin + stepPx,
        beforeWin + stepPx + 240
      );
      window.scrollTo({ top: targetY, behavior: 'auto' });
      window.dispatchEvent(new Event('scroll'));
      await waitMs(50);
    } else {
      window.scrollBy({ top: stepPx, behavior: 'auto' });
      window.dispatchEvent(new Event('scroll'));
    }
    const afterWin =
      window.scrollY ||
      (document.scrollingElement && document.scrollingElement.scrollTop) ||
      document.documentElement.scrollTop ||
      0;
    if (afterWin > beforeWin + 8) {
      return {
        moved: true,
        jiggled: didWinJiggle,
        mode: 'window',
        scrollTop: afterWin,
        scrollHeight: document.body ? document.body.scrollHeight : 0,
        hasBusy: hasPageLoadingIndicator()
      };
    }

    // Fallback: scroll inner Comet feed pane
    const feedNode = document.querySelector('[role="feed"], [data-pagelet="GroupFeed"], [data-pagelet="ProfileTimeline"], [role="main"]');
    let cur = feedNode;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const st = window.getComputedStyle ? window.getComputedStyle(cur) : null;
      if (st && /(auto|scroll|overlay)/.test(st.overflowY || '') && cur.scrollHeight > cur.clientHeight + 80) {
        const prevTop = cur.scrollTop;
        let didContainerJiggle = false;
        if (isStalled && cur.scrollTop > 20) {
          cur.scrollTop = Math.max(0, cur.scrollTop - 240);
          cur.dispatchEvent(new Event('scroll'));
          didContainerJiggle = true;
          await waitMs(110);
        }
        cur.scrollTop += stepPx;
        cur.dispatchEvent(new Event('scroll'));
        if (didContainerJiggle) await waitMs(50);
        if (cur.scrollTop > prevTop + 8 || didContainerJiggle) {
          return {
            moved: cur.scrollTop > prevTop + 8,
            jiggled: didContainerJiggle,
            mode: 'container',
            scrollTop: cur.scrollTop,
            scrollHeight: cur.scrollHeight,
            hasBusy: hasPageLoadingIndicator()
          };
        }
      }
      cur = cur.parentElement;
    }

    return {
      moved: false,
      jiggled: didWinJiggle,
      mode: 'window',
      scrollTop: afterWin,
      scrollHeight: document.body ? document.body.scrollHeight : 0,
      hasBusy: hasPageLoadingIndicator()
    };
  }

  function dispatchReactClick(el, skipScroll = false) {
    if (!el) return;
    if (!skipScroll) {
      try {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
      } catch (_e) {}
    }
    try {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, view: window }));
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
      el.click();
    } catch (_e) {
      try {
        el.click();
      } catch (_e2) {}
    }
  }

  function isElementVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    if (el.hidden) return false;
    if (typeof el.checkVisibility === 'function') {
      try {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
          return false;
        }
      } catch (_e) {}
    } else {
      try {
        const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
          return false;
        }
      } catch (_e) {}
    }
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
    if (el.getClientRects && el.getClientRects().length > 0) return true;
    if (el.children && el.children.length > 0) {
      const limit = Math.min(el.children.length, 4);
      for (let i = 0; i < limit; i++) {
        const ch = el.children[i];
        if (!ch || !ch.getBoundingClientRect) continue;
        const cr = ch.getBoundingClientRect();
        if (cr.width > 0 && cr.height > 0) return true;
      }
    }
    return false;
  }

  function isElementInViewport(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const vh = window.innerHeight || 900;
    return r.bottom >= 20 && r.top <= vh - 20;
  }

  function ensureNewestFeedSort() {
    if (isSinglePostPageUrl()) return false;
    // 1. If a feed-sort menu or small popover is open, choose "โพสต์ใหม่" / "New posts" / "Recent posts"
    const smallPopoverDlgs = Array.from(document.querySelectorAll('[role="dialog"]')).filter((dlg) => {
      if (!dlg.getBoundingClientRect || isNonPostBlockingDialog(dlg)) return false;
      const r = dlg.getBoundingClientRect();
      return r.height > 20 && r.height < 760 && r.width < 800;
    });
    const popoverItems = [];
    for (const dlg of smallPopoverDlgs) {
      popoverItems.push(
        ...Array.from(
          dlg.querySelectorAll('[role="button"], [role="radio"], [role="menuitem"], [role="menuitemradio"], [role="option"], [tabindex="0"]')
        )
      );
    }
    const menuItems = Array.from(
      new Set([
        ...Array.from(
          document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"], [role="menu"] [role="button"], [role="menuitemradio"], [role="option"]')
        ),
        ...popoverItems
      ])
    );
    for (const mi of menuItems) {
      if (mi.closest && mi.closest('nav, [role="navigation"], [role="banner"], [role="article"]')) continue;
      const txt = readSpacedDomText(mi);
      if (!/^(?:(?:แสดง|เลือก)\\s*)?(?:โพสต์ใหม่(?:ล่าสุด)?|โพสต์ล่าสุด|ใหม่ล่าสุด|ล่าสุด|เรียงตามเวลา|เรียงจากใหม่ไปเก่า|New posts|Newest(?:\\s+posts)?|Recent posts|Most recent|Chronological)(?:\\s|$)/i.test(txt)) continue;
      if (mi.dataset && mi.dataset.gplusFeedSorted === '1') return false;
      if (!isElementVisible(mi)) continue;
      const alreadyChecked =
        mi.getAttribute('aria-checked') === 'true' || mi.getAttribute('aria-selected') === 'true';
      if (mi.dataset) mi.dataset.gplusFeedSorted = '1';
      if (alreadyChecked) {
        try {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        } catch (_e) {}
        return false;
      }
      dispatchReactClick(mi, true);
      return true;
    }

    // 2. Otherwise look for Group feed sort button showing "เกี่ยวข้องมากที่สุด" / "กิจกรรมล่าสุด" / "Most relevant" / "Recent activity"
    const main = document.querySelector('[role="main"]') || document.body;
    if (!main) return false;
    const rawCandidates = Array.from(main.querySelectorAll('[role="button"], [aria-haspopup="menu"], button, [tabindex="0"]'));
    // Prefer explicit menu-trigger buttons so we never click an unrelated link or tab
    const candidates = [
      ...rawCandidates.filter((el) => el.getAttribute && (el.getAttribute('aria-haspopup') === 'menu' || el.hasAttribute('aria-expanded'))),
      ...rawCandidates.filter((el) => !el.getAttribute || (el.getAttribute('aria-haspopup') !== 'menu' && !el.hasAttribute('aria-expanded')))
    ];
    for (const btn of candidates) {
      if (btn.closest && btn.closest('nav, [role="navigation"], [role="banner"], [role="article"], [aria-posinset], [data-pagelet^="FeedUnit_"], [role="dialog"]')) continue;
      if (btn.tagName === 'A' && btn.getAttribute) {
        const href = String(btn.getAttribute('href') || '').trim();
        if (href && href !== '#' && btn.getAttribute('aria-haspopup') !== 'menu') continue;
      }
      if (btn.dataset && btn.dataset.gplusFeedSortBtn === '1') continue;
      const txt = readSpacedDomText(btn) || cleanTimeText(btn.getAttribute('aria-label') || '');
      if (
        !txt ||
        txt.length > 100 ||
        !/(?:^|\\s)(?:(?:จัดเรียงตาม|เรียงลำดับตาม|เรียงตาม|จัดเรียง|Sort\\s+by)\\s*[:：]?\\s*)?(?:โพสต์ที่เกี่ยวข้องมากที่สุด|ที่เกี่ยวข้องมากที่สุด|เกี่ยวข้องมากที่สุด|ความเคลื่อนไหวล่าสุด|กิจกรรมล่าสุด|กิจกรรมใหม่|โพสต์ล่าสุดที่มีกิจกรรม|คอมเมนต์ล่าสุด|โพสต์ยอดนิยม|โพสต์เด่น|Most relevant(?:\\s+comments)?|Recent activity|Most recent activity|New activity|Top posts|Featured|Relevant)(?:\\s*[▾▼])?(?:\\s*(?:ค่าเริ่มต้น|แสดง.*))?$/i.test(
          txt
        )
      ) {
        continue;
      }
      if (!isElementVisible(btn)) continue;
      if (btn.dataset) btn.dataset.gplusFeedSortBtn = '1';
      dispatchReactClick(btn, true);
      return true;
    }
    return false;
  }

  const REPLY_ONLY_NOUN =
    '(?:รายการตอบกลับ|การตอบกลับ|ข้อความตอบกลับ|ความเห็นตอบกลับ|ความคิดเห็นตอบกลับ|คำตอบ|ตอบกลับ|repl(?:y|ies))';
  const COMMENT_ONLY_NOUN =
    '(?:ความคิดเห็น|ความเห็น|คอมเมนต์|comments?)';
  const COMMENT_EXPANDER_SUFFIX =
    '(?:ก่อนหน้า(?:นี้)?|เพิ่มเติม|อื่น(?:\\\\s*ๆ)?(?:\\\\s*อีก)?(?:\\\\s*\\\\d+(?:\\\\s*(?:รายการ|ข้อความ|ครั้ง))?)?|ทั้งหมด|ทั้ง\\\\s*\\\\d+|ที่ซ่อนอยู่|ที่ถูกซ่อน|ที่เหลือ|ที่อาจเป็นสแปม|ที่น่าจะเป็นสแปม|อาจเป็นสแปม|ที่เกี่ยวข้องน้อยที่สุด|ที่ถูกกรอง(?:ออก)?|ที่ถูกจำกัด|ของ\\\\s+.+|จาก\\\\s+.+|อีก\\\\s*\\\\d*(?:\\\\s*(?:รายการ|ข้อความ|ครั้ง))?|\\\\(\\\\d+\\\\))';

  const EXPAND_CONTROL_RE = new RegExp(
    '(?:' +
      '(?:ดู|แสดง|โหลด)\\\\s*(?:อีก\\\\s*)?\\\\d*\\\\s*(?:รายการ|ข้อความ|ครั้ง|ทั้งหมด|ทั้ง)?\\\\s*' + REPLY_ONLY_NOUN + '(?:\\\\s*(?:ก่อนหน้า(?:นี้)?|เพิ่มเติม|อื่น(?:\\\\s*ๆ)?|ทั้งหมด|ทั้ง|ของ|จาก|อีก|รายการ|ข้อความ|ครั้ง|ที่ซ่อนอยู่|ที่ถูกซ่อน|\\\\d+|\\\\(\\\\d+\\\\)))*' +
      '|' +
      '(?:ดู|แสดง|โหลด)\\\\s*(?:อีก\\\\s*)?\\\\d+\\\\s*(?:รายการ|ข้อความ|ครั้ง)?\\\\s*' + COMMENT_ONLY_NOUN + '(?:\\\\s*' + COMMENT_EXPANDER_SUFFIX + ')*' +
      '|' +
      '(?:ดู|แสดง|โหลด)\\\\s*(?:อีก\\\\s*)?(?:ทั้งหมด\\\\s*)?' + COMMENT_ONLY_NOUN + '(?:\\\\s*(?:อีก|อื่น(?:\\\\s*ๆ)?|ทั้งหมด|ทั้ง))*\\\\s*\\\\d+\\\\s*(?:รายการ|ข้อความ|ครั้ง|\\\\(\\\\d+\\\\))?' +
      '|' +
      '(?:ดู|แสดง|โหลด)\\\\s*(?:อีก\\\\s*)?(?:ทั้งหมด|ทั้ง)\\\\s*\\\\d*\\\\s*(?:รายการ|ข้อความ)?\\\\s*' + COMMENT_ONLY_NOUN +
      '|' +
      '(?:ดู|แสดง|โหลด)\\\\s*(?:ทั้งหมด|ทั้ง)\\\\s*(?:\\\\(\\\\d+\\\\)|\\\\d+\\\\s*(?:รายการ|ข้อความ|ครั้ง))' +
      '|' +
      '(?:ดู|แสดง|โหลด)\\\\s*(?:อีก\\\\s*)?\\\\d*\\\\s*(?:ทั้งหมด\\\\s*\\\\d*\\\\s*|ทั้ง\\\\s*\\\\d*\\\\s*)?' + COMMENT_ONLY_NOUN + '(?:\\\\s*' + COMMENT_EXPANDER_SUFFIX + ')+' +
      '|' +
      '\\\\d+\\\\s*(?:รายการ|ข้อความ)?\\\\s*' + COMMENT_ONLY_NOUN + '\\\\s*(?:ก่อนหน้า(?:นี้)?|เพิ่มเติม|อื่น(?:\\\\s*ๆ)?(?:\\\\s*อีก)?|ที่ถูกซ่อน|ที่ซ่อนอยู่|ที่เหลือ|ที่อาจเป็นสแปม|ที่น่าจะเป็นสแปม|ที่ถูกกรอง(?:ออก)?|ที่เกี่ยวข้องน้อยที่สุด)' +
      '|' +
      '(?:ดู|แสดง)\\\\s*(?:อีก\\\\s*)?\\\\d+\\\\s*(?:รายการ|ข้อความ|ครั้ง)?(?!(?:\\\\s*)(?:ความรู้สึก|การแสดงความรู้สึก|คน|ไลก์|ถูกใจ|แชร์|likes?|reactions?|people|shares?|friends?|followers?))(?:\\\\s*(?:ก่อนหน้า(?:นี้)?|เพิ่มเติม|อื่น(?:\\\\s*ๆ)?|ทั้งหมด))?' +
      '|' +
      '\\\\d+\\\\s*(?:รายการตอบกลับ|การตอบกลับ|ข้อความตอบกลับ|คำตอบ|ตอบกลับ|more\\\\s+comments?|other\\\\s+comments?|more\\\\s+repl(?:y|ies)|other\\\\s+repl(?:y|ies)|repl(?:y|ies))(?:\\\\s*(?:ก่อนหน้า(?:นี้)?|เพิ่มเติม|อื่น(?:\\\\s*ๆ)?|ทั้งหมด))?' +
      '|' +
      '(?:ตอบกลับ|ได้ตอบกลับ)(?:แล้ว|ความคิดเห็นนี้)?\\\\s*(?:[·•]\\\\s*)?(?:\\\\d+\\\\s*(?:รายการตอบกลับ|การตอบกลับ|ข้อความตอบกลับ|คำตอบ|ข้อความ|รายการ|ตอบกลับ)|(?:ดู|แสดง)\\\\s*(?:รายการตอบกลับ|การตอบกลับ|ข้อความตอบกลับ|คำตอบ|ตอบกลับ))' +
      '|' +
      '.+\\\\s+(?:ได้ตอบกลับ|ตอบกลับแล้ว)(?:\\\\s*[·•]\\\\s*\\\\d+.*)?$' +
      '|' +
      '(?:(?:ความคิดเห็น|ความเห็น|คอมเมนต์)(?:ก่อนหน้า(?:นี้)?|เพิ่มเติม|อื่น(?:\\\\s*ๆ)?(?:\\\\s*อีก)?|ที่ถูกซ่อน|ที่ซ่อนอยู่|ที่อาจเป็นสแปม|ที่น่าจะเป็นสแปม|ที่ถูกกรอง(?:ออก)?|ที่เกี่ยวข้องน้อยที่สุด)(?:\\\\s*\\\\d+(?:\\\\s*รายการ)?)?|(?:การตอบกลับ|รายการตอบกลับ|ข้อความตอบกลับ|คำตอบ)(?:ก่อนหน้า(?:นี้)?|เพิ่มเติม|อื่น(?:\\\\s*ๆ)?(?:\\\\s*อีก)?|ทั้งหมด|ที่ถูกซ่อน|ที่ซ่อนอยู่|ที่อาจเป็นสแปม|ที่น่าจะเป็นสแปม)(?:\\\\s*\\\\d+(?:\\\\s*รายการ)?)?)' +
      '|' +
      '(?:View|See|Show|Load)\\\\s+(?:(?:previous|all(?:\\\\s+\\\\d+)?|more|other|hidden|filtered|potentially\\\\s+spam|spam|\\\\d+(?:\\\\s+(?:more|other|previous|hidden|of\\\\s+\\\\d+))?)\\\\s*)?(?:(?:more|other)\\\\s+)?(?:comments?|repl(?:y|ies))(?:\\\\s+to\\\\s+.+|\\\\s*\\\\(\\\\d+\\\\))?' +
      '|' +
      '(?:\\\\d+\\\\s+)?(?:More|Other|Previous|Hidden|Filtered|Spam|Potentially\\\\s+spam)\\\\s+(?:comments?|repl(?:y|ies))' +
      '|' +
      '(?:คลิกเพื่อดู|กดดู)\\\\s*(?:ความคิดเห็น|ความเห็น|คอมเมนต์|การตอบกลับ|รายการตอบกลับ|คำตอบ).*?' +
      '|' +
      'replied\\\\s*(?:[·•]\\\\s*)?(?:\\\\d+\\\\s*(?:more\\\\s+)?repl(?:y|ies)|(?:view|see|show)\\\\s+repl(?:y|ies))' +
    ')',
    'i'
  );

  // Strictly match collapse/reply-composer/bare-action buttons WITHOUT matching "ตอบกลับแล้ว · 2 รายการตอบกลับ" or "แสดงความคิดเห็นเพิ่มเติม"!
  const HIDE_CONTROL_RE =
    /^(?:ซ่อน(?:ความคิดเห็น|การตอบกลับ|รายการตอบกลับ|ข้อความตอบกลับ|คำตอบ)?|ตอบกลับ|แสดงความคิดเห็น|เขียนความคิดเห็น|เขียนตอบกลับ|Reply|Comment|Write a comment|Write a reply|Hide\\s+(?:comments?|repl(?:y|ies)))$/i;

  const COMMENT_FILTER_BTN_RE =
    /^(?:(?:เรียง(?:ลำดับ)?ตาม|คัดกรองตาม|ตัวเลือกการเรียงลำดับความคิดเห็น|เรียงลำดับความคิดเห็น|Sort\\s+(?:by|comments)|Change\\s+comment\\s+sorting)\\s*[:：]?\\s*)?(?:เกี่ยวข้องมากที่สุด|เกี่ยวข้องที่สุด|ความเกี่ยวข้องสูงสุด|แสดงตามความเกี่ยวข้อง|ที่เกี่ยวข้องมากที่สุด|ที่เกี่ยวข้องที่สุด|ที่เกี่ยวข้อง|แสดงความคิดเห็นที่เกี่ยวข้อง(?:มากที่สุด|ที่สุด)?|ความคิดเห็นที่เกี่ยวข้องมากที่สุด|ความเห็นที่เกี่ยวข้องมากที่สุด|คอมเมนต์ที่เกี่ยวข้องมากที่สุด|ความคิดเห็นที่มีความเกี่ยวข้องมากที่สุด|ความคิดเห็นที่เกี่ยวข้องที่สุด|ความเห็นที่เกี่ยวข้องที่สุด|ความคิดเห็นที่เกี่ยวข้อง|แสดงความคิดเห็นยอดนิยม|ความคิดเห็นยอดนิยม|ความเห็นยอดนิยม|ความคิดเห็นเด่น|ความเห็นเด่น|ความคิดเห็นที่มีส่วนร่วมมากที่สุด|ยอดนิยม|ดีที่สุด|Most relevant(?:\\s+comments)?|Top comments|Top|Relevant)(?:\\s*[▾▼])?(?:\\s*(?:แสดง|ระบบ|ค่าเริ่มต้น|โดย|Including).*)?$/i;

  const ACTIVE_FILTER_LABEL_RE =
    /^(?:(?:แสดง|เลือก)\\s*)?(?:ความคิดเห็นทั้งหมด|ความเห็นทั้งหมด|All comments|ใหม่ล่าสุด|Newest|Most recent)(?:\\s*[▾▼]|\\s*(?:ค่าเริ่มต้น|ระบบ|รวมทั้ง|Including).*)?$/i;

  function isActiveFilterDropdownControl(btn, txt, aria) {
    const label = txt || aria || '';
    if (!ACTIVE_FILTER_LABEL_RE.test(label)) return false;
    const isMenuBtn = Boolean(
      (btn && btn.getAttribute && btn.getAttribute('aria-haspopup') === 'menu') ||
        /[▾▼]|ค่าเริ่มต้น|ระบบ|รวมทั้ง|Including/i.test(label) ||
        /^(?:ใหม่ล่าสุด|Newest|Most recent)$/i.test(label)
    );
    return isMenuBtn;
  }

  const SEE_MORE_BTN_RE =
    /^(?:[….·•\\u00A0\\u200B-\\u200F\\s]*)(?:ดูเพิ่มเติม|ดูข้อความเพิ่มเติม|ดูข้อความทั้งหมด|อ่านเพิ่มเติม|อ่านต่อ|แสดงเพิ่มเติม|See more|Read more|View more|Show more)(?:[….·•\\u00A0\\u200B-\\u200F\\s]*)$/i;

  function buildExpandProgressSignature(scope) {
    const cmtCount = scope.querySelectorAll(
      '[role="article"], [role="listitem"], [aria-label*="ความคิดเห็น"], [aria-label*="การตอบกลับ"], [aria-label*="รายการตอบกลับ"], [aria-label*="ข้อความตอบกลับ"], a[href*="reply_comment_id="], a[href*="comment_id="]'
    ).length;
    const textLen = (scope.textContent || '').length;
    return cmtCount + ':' + Math.round(textLen / 20);
  }

  function hasActiveCommentLoader(scope) {
    if (!scope || !scope.querySelector) return false;
    return Boolean(
      scope.querySelector('[role="progressbar"], [aria-busy="true"], [data-visualcompletion="loading-state"]')
    );
  }

  function safeTriggerInlineExpand(btn, skipScroll = false) {
    if (!btn) return;
    const anchor = btn.tagName === 'A' ? btn : btn.closest ? btn.closest('a[href]') : null;
    if (anchor) {
      const ah = (anchor.getAttribute('href') || '').trim();
      if (ah && ah !== '#' && !ah.startsWith('javascript:')) {
        // Use BUBBLE phase on window so React root delegated handler runs BEFORE we cancel browser navigation
        const stopNav = (e) => {
          if (e && typeof e.preventDefault === 'function') e.preventDefault();
        };
        try {
          window.addEventListener('click', stopNav, { capture: false, once: true });
          dispatchReactClick(btn, skipScroll);
          setTimeout(() => {
            try { window.removeEventListener('click', stopNav, { capture: false }); } catch (_e) {}
          }, 80);
          return;
        } catch (_e) {}
      }
    }
    dispatchReactClick(btn, skipScroll);
  }

  function isReactionOrNonCommentControl(el, txt, aria) {
    if (!el) return true;
    const label = String(txt || '').trim();
    const ariaLabel = String(aria || '').trim();
    const combined = (label + ' ' + ariaLabel).trim();

    if (el.getAttribute && el.getAttribute('role') === 'tab') return true;
    if (el.closest && el.closest('[role="tablist"], [role="toolbar"]')) return true;
    const parentDlg = el.closest ? el.closest('[role="dialog"]') : null;
    if (parentDlg && isNonPostBlockingDialog(parentDlg)) return true;

    const hasCmtOrReplyNoun = /ความคิดเห็น|ความเห็น|คอมเมนต์|การตอบกลับ|รายการตอบกลับ|ข้อความตอบกลับ|คำตอบ|comments?|repl(?:y|ies)/i.test(
      label + ' ' + ariaLabel
    );
    if (
      !hasCmtOrReplyNoun &&
      /ความรู้สึก|การแสดงความรู้สึก|ดูว่าใคร|คนที่แสดง|ผู้ที่แสดง|ถูกใจ\\s*[:：]?\\s*\\d|รักเลย\\s*[:：]?\\s*\\d|ห่วงใย\\s*[:：]?\\s*\\d|ฮ่าๆ\\s*[:：]?\\s*\\d|ว้าว\\s*[:：]?\\s*\\d|เศร้า\\s*[:：]?\\s*\\d|โกรธ\\s*[:：]?\\s*\\d|who reacted|see who|all reactions|reactions?\\b|likes?\\s*[:：]?\\s*\\d|คนอื่นๆ\\s*อีก|others?\\s*reacted/i.test(
        combined
      )
    ) {
      return true;
    }
    if (
      /^(?:ติดตาม|กำลังติดตาม|เพิ่มเพื่อน|ส่งข้อความ|แชร์|ส่ง|คัดลอกลิงก์|บันทึก|ถูกใจ|รักเลย|ห่วงใย|ฮ่าๆ|ว้าว|เศร้า|โกรธ|ปิด|Follow|Following|Add friend|Message|Share|Send|Copy link|Save|Like|Love|Care|Haha|Wow|Sad|Angry|Close)$/i.test(
        label || ariaLabel
      )
    ) {
      return true;
    }

    // Reject buttons wrapping reaction counters/icons unless explicitly labeled as comment/reply expanders
    if (
      !hasCmtOrReplyNoun &&
      el.querySelector &&
      el.querySelector(
        '[aria-label*="ความรู้สึก"], [aria-label*="who reacted" i], [aria-label*="reactions" i], img[src*="reaction"], [aria-label^="ถูกใจ:"], [aria-label^="Like:"], [role="toolbar"]'
      )
    ) {
      return true;
    }
    return false;
  }

  function expandComments(allowModalToggle = false, scrollToButtons = false, skipFilterTriggers = false) {
    let clicked = 0;
    let clickedExpand = 0;
    let clickedSeeMore = 0;
    let switchedFilter = false;
    let openedFilterMenu = false;
    const dismissedDialogs = dismissBlockingDialogs();
    const skipScroll = !scrollToButtons;

    const singleMain = isSinglePostPageUrl() ? document.querySelector('[role="main"]') : null;
    const singleComp = isSinglePostPageUrl() ? document.querySelector('[role="complementary"]') : null;
    const isMediaTheater = /\\/(?:photo(?:\\.php)?|watch\\/|reel\\/)|[?&]fbid=/i.test(window.location.href);
    const compHasComments = Boolean(
      singleComp &&
        singleComp.querySelector(
          'a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label*="ความคิดเห็นจาก"], [aria-label*="ความคิดเห็นของ"], [aria-label*="Comment by"], [data-ad-rendering-role="story_message"]'
        )
    );
    const mainHasComments = Boolean(
      singleMain &&
        singleMain.querySelector(
          'a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label*="ความคิดเห็นจาก"], [aria-label*="Comment by"]'
        )
    );
    const singleScope =
      isMediaTheater && compHasComments
        ? singleComp
        : compHasComments && !mainHasComments
          ? singleComp
          : singleMain || singleComp;

    const expandScope =
      getOpenPostDialogs().slice(-1)[0] ||
      singleScope ||
      pickBestFeedScope() ||
      document.body ||
      document;

    // 1. If a comment filter menu ("ความคิดเห็นทั้งหมด" / "All comments" / "ใหม่ล่าสุด") is currently open, select it WITHOUT scrollIntoView so popover stays open
    const smallPopoverDlgs = Array.from(document.querySelectorAll('[role="dialog"]')).filter((dlg) => {
      if (!dlg.getBoundingClientRect || isNonPostBlockingDialog(dlg)) return false;
      const r = dlg.getBoundingClientRect();
      return r.height > 30 && r.height < 760 && r.width < 800;
    });
    const smallPopoverButtons = [];
    for (const dlg of smallPopoverDlgs) {
      smallPopoverButtons.push(
        ...Array.from(
          dlg.querySelectorAll(
            '[role="button"], [role="radio"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [tabindex="0"]'
          )
        )
      );
    }
    const menuItems = Array.from(
      new Set([
        ...Array.from(
          document.querySelectorAll(
            '[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"], [role="menu"] [role="menuitemcheckbox"], [role="menu"] [role="button"], [role="menu"] [role="radio"], [role="menu"] [tabindex="0"], [role="listbox"] [role="option"], [role="listbox"] [role="radio"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]'
          )
        ),
        ...smallPopoverButtons
      ])
    ).filter(isElementVisible);

    const markOpenFilterButtonsDone = () => {
      // Do NOT lock gplusFilterClicks permanently before verifying the filter label actually changed away from "เกี่ยวข้องมากที่สุด"
      if (window.__gplusLastFilterBtn && window.__gplusLastFilterBtn.dataset) {
        const cur = Number(window.__gplusLastFilterBtn.dataset.gplusFilterClicks || '0');
        window.__gplusLastFilterBtn.dataset.gplusFilterClicks = String(Math.max(cur, 1));
      }
    };
    const isMenuItemAlreadyChecked = (mi) =>
      mi.getAttribute('aria-checked') === 'true' || mi.getAttribute('aria-selected') === 'true';

    const nowMs = Date.now();
    for (const mi of menuItems) {
      if (mi.closest && mi.closest('[role="tablist"], [role="toolbar"]')) continue;
      if (mi.getAttribute && mi.getAttribute('role') === 'tab') continue;
      const lastExpAt = mi.dataset ? Number(mi.dataset.gplusExpandedAt || '0') : 0;
      if (lastExpAt > 0 && nowMs - lastExpAt < 900) continue;
      const txt = readSpacedDomText(mi);
      const isAllCommentsOption =
        /^(?:(?:แสดง|เลือก)\\s*)?(?:ความคิดเห็นทั้งหมด|ความเห็นทั้งหมด|ดูความคิดเห็นทั้งหมด|All comments)(?:\\s|$)/i.test(txt);
      const isBareAllInMenu =
        /^ทั้งหมด$/i.test(txt) && Boolean(mi.closest && mi.closest('[role="menu"], [role="listbox"]'));
      if (isAllCommentsOption || isBareAllInMenu) {
        if (isMenuItemAlreadyChecked(mi)) {
          if (mi.dataset) mi.dataset.gplusExpandedAt = String(nowMs);
          markOpenFilterButtonsDone();
          try {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          } catch (_e) {}
          continue;
        }
        if (mi.dataset) mi.dataset.gplusExpandedAt = String(nowMs);
        markOpenFilterButtonsDone();
        dispatchReactClick(mi, true);
        clicked++;
        clickedExpand++;
        switchedFilter = true;
        return {
          clicked,
          clickedExpand,
          clickedSeeMore,
          switchedFilter,
          openedFilterMenu: false,
          dismissedDialogs,
          sig: buildExpandProgressSignature(expandScope),
          hasBusy: hasActiveCommentLoader(expandScope)
        };
      }
    }
    for (const mi of menuItems) {
      const lastExpAt = mi.dataset ? Number(mi.dataset.gplusExpandedAt || '0') : 0;
      if (lastExpAt > 0 && nowMs - lastExpAt < 900) continue;
      if (isMenuItemAlreadyChecked(mi)) {
        if (mi.dataset) mi.dataset.gplusExpandedAt = String(nowMs);
        continue;
      }
      const txt = readSpacedDomText(mi);
      if (/^(?:(?:แสดง|เลือก)\\s*)?(?:ใหม่ล่าสุด|ล่าสุด|Newest|Most recent)(?:\\s|$)/i.test(txt)) {
        if (mi.dataset) mi.dataset.gplusExpandedAt = String(nowMs);
        markOpenFilterButtonsDone();
        dispatchReactClick(mi, true);
        clicked++;
        clickedExpand++;
        switchedFilter = true;
        return {
          clicked,
          clickedExpand,
          clickedSeeMore,
          switchedFilter,
          openedFilterMenu: false,
          dismissedDialogs,
          sig: buildExpandProgressSignature(expandScope),
          hasBusy: hasActiveCommentLoader(expandScope)
        };
      }
    }

    // 2. Switch "เกี่ยวข้องมากที่สุด" / "Most relevant" / "ใหม่ล่าสุด" dropdown ONLY when not currently waiting on an open menu
    if (skipFilterTriggers) {
      return {
        clicked: 0,
        clickedExpand: 0,
        clickedSeeMore: 0,
        switchedFilter: false,
        openedFilterMenu: false,
        dismissedDialogs,
        sig: buildExpandProgressSignature(expandScope),
        hasBusy: hasActiveCommentLoader(expandScope)
      };
    }

    const filterCandidates = Array.from(
      expandScope.querySelectorAll('[role="button"], span[role="button"], [aria-haspopup="menu"], button, [tabindex="0"]')
    );
    for (const btn of filterCandidates) {
      if (btn.getAttribute && btn.getAttribute('aria-expanded') === 'true') continue;
      const tries = btn.dataset ? Number(btn.dataset.gplusFilterClicks || '0') : 0;
      if (tries >= 4) continue;
      const rawTxt = readSpacedDomText(btn) || cleanTimeText(btn.getAttribute('aria-label') || '');
      if (!rawTxt || rawTxt.length > 160) continue;
      const isNewestInCommentBox =
        /^(?:ใหม่ล่าสุด|ล่าสุด|Newest|Most recent)(?:\\s*[▾▼])?(?:\\s*(?:แสดง|ระบบ|ค่าเริ่มต้น|โดย|Including).*)?$/i.test(rawTxt) &&
        Boolean(btn.closest('[role="article"], [role="dialog"], [role="complementary"], [aria-posinset], [data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"]'));
      if (!COMMENT_FILTER_BTN_RE.test(rawTxt) && !isNewestInCommentBox) continue;
      if (isReactionOrNonCommentControl(btn, rawTxt, btn.getAttribute('aria-label') || '')) continue;
      if (!isElementVisible(btn)) continue;
      if (btn.dataset) btn.dataset.gplusFilterClicks = String(tries + 1);
      window.__gplusLastFilterBtn = btn;
      // Avoid scrolling when opening dropdown popover so Facebook doesn't immediately dismiss the portal on scroll
      safeTriggerInlineExpand(btn, true);
      clicked++;
      clickedExpand++;
      openedFilterMenu = true;
      return {
        clicked,
        clickedExpand,
        clickedSeeMore,
        switchedFilter: false,
        openedFilterMenu,
        sig: buildExpandProgressSignature(expandScope),
        hasBusy: hasActiveCommentLoader(expandScope)
      };
    }

    // 3. Zero-reflow pre-filtered expansion for replies, comments & See more
    const controlSpecificity = (el) => {
      if (!el || !el.getAttribute) return 0;
      const r = el.getAttribute('role') || '';
      if (r === 'button' || r === 'link' || el.tagName === 'BUTTON' || el.tagName === 'A') return 2;
      return 1;
    };

    const rawControls = Array.from(
      expandScope.querySelectorAll('[role="button"], [role="link"], button, a[href], [tabindex="0"]')
    );
    const matchingControls = [];
    for (const btn of rawControls) {
      if (btn.getAttribute && btn.getAttribute('aria-haspopup') === 'menu') continue;
      const txt = readSpacedDomText(btn);
      const aria = cleanTimeText(btn.getAttribute('aria-label') || '');
      const effLabel = txt || aria;
      if (!effLabel || effLabel.length > 200) continue;
      if (isActiveFilterDropdownControl(btn, txt, aria)) continue;
      const isSeeMore = SEE_MORE_BTN_RE.test(txt) || (!txt && aria && SEE_MORE_BTN_RE.test(aria));
      const isExp = EXPAND_CONTROL_RE.test(txt) || (aria && EXPAND_CONTROL_RE.test(aria));
      if (!isSeeMore && !isExp) continue;
      if (!isExp && !isSeeMore && (HIDE_CONTROL_RE.test(txt) || HIDE_CONTROL_RE.test(aria))) continue;
      if (HIDE_CONTROL_RE.test(txt) && (!aria || !EXPAND_CONTROL_RE.test(aria))) continue;
      if (isReactionOrNonCommentControl(btn, txt, aria)) continue;
      if (!isElementVisible(btn)) continue;
      matchingControls.push({ el: btn, txt, aria, effLabel, spec: controlSpecificity(btn), isSeeMore, isExp });
    }

    const buttons = matchingControls.filter((item) => {
      const shadowedByAncestor = matchingControls.some(
        (other) => other !== item && other.el.contains(item.el) && other.spec >= item.spec && other.effLabel === item.effLabel
      );
      if (shadowedByAncestor) return false;
      const wrapsHigherSpecChild = matchingControls.some(
        (child) => child !== item && item.el.contains(child.el) && child.spec > item.spec && child.effLabel === item.effLabel
      );
      return !wrapsHigherSpecChild;
    });

    // Prioritize comment/reply pagination expanders before "See more" text expanders
    buttons.sort((a, b) => (a.isExp === b.isExp ? 0 : a.isExp ? -1 : 1));
    let scrolledThisRound = false;
    const roundClickLimit = scrollToButtons ? 40 : 100;
    for (const item of buttons) {
      if (clicked >= roundClickLimit) break;
      const btn = item.el;
      if (btn.tagName === 'A') {
        const hrefVal = btn.getAttribute('href') || '';
        if (
          isProfileHref(hrefVal) &&
          !hrefVal.includes('comment_id=') &&
          !hrefVal.includes('reply_comment_id=') &&
          !item.isExp
        ) {
          continue;
        }
        if (!item.isExp && !item.isSeeMore) {
          continue;
        }
      }

      const inView = isElementInViewport(btn);
      const shouldSkipThisScroll = skipScroll || inView || scrolledThisRound;
      if (!shouldSkipThisScroll) scrolledThisRound = true;

      const expandClicks = btn.dataset ? Number(btn.dataset.gplusExpandClicks || '0') : 0;
      if (item.isSeeMore) {
        const isPostOrCommentBtn = Boolean(
          btn.closest('[role="article"], [aria-posinset], [data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [role="dialog"], [role="main"], [role="complementary"]')
        );
        if (!isPostOrCommentBtn || expandClicks >= 4 || clickedSeeMore >= 100) continue;
        if (btn.dataset) {
          btn.dataset.gplusExpandClicks = String(expandClicks + 1);
        }
        safeTriggerInlineExpand(btn, shouldSkipThisScroll);
        clickedSeeMore++;
        clicked++;
        continue;
      }

      if (item.isExp) {
        if (expandClicks >= 350) continue;
        if (btn.dataset) {
          btn.dataset.gplusExpandClicks = String(expandClicks + 1);
        }
        safeTriggerInlineExpand(btn, shouldSkipThisScroll);
        clickedExpand++;
        clicked++;
      }
    }

    // 4. In single-post / modal view, click comment counter toggle if comments aren't rendered yet or clearly fewer than summary
    if (allowModalToggle && clicked === 0) {
      const postContainers = findPostContainers();
      for (const postRoot of postContainers) {
        if (clicked >= 10) break;
        const cRoots = getCommentRoots(postRoot);
        const mInfo = extractEngagementCounts(postRoot, cRoots);
        if (cRoots.length > 0 && mInfo.comments > 0 && cRoots.length >= mInfo.comments) continue;
        const toggles = Array.from(postRoot.querySelectorAll('[role="button"], span[role="button"], button'));
        for (const btn of toggles) {
          if (btn.dataset && btn.dataset.gplusToggleComments === '1') continue;
          if (btn.closest('a[href]') && !btn.closest('[role="dialog"]')) continue;
          // Never click a wrapper that contains nested buttons/toolbars (e.g. combined stats row with 👍 1 reaction button)
          if (btn.querySelector && btn.querySelector('[role="button"], button, [role="toolbar"]')) continue;
          const txt = readSpacedDomText(btn);
          const ownAria = cleanTimeText(btn.getAttribute('aria-label') || '');
          let aria = ownAria;
          if (!aria && btn.querySelectorAll) {
            for (const ch of btn.querySelectorAll('[aria-label]')) {
              const ca = cleanTimeText(ch.getAttribute('aria-label') || '');
              if (/(?:ความคิดเห็น|ความเห็น|comments?|แสดงความคิดเห็น|ฝากความคิดเห็น)/i.test(ca)) {
                aria = ca;
                break;
              }
            }
          }
          if (isReactionOrNonCommentControl(btn, txt, ownAria || aria)) continue;
          if (
            !(
              /^\\d+(?:[.,]\\d+)?(?:[KkMm](?![A-Za-z])|\\s*(?:พัน|หมื่น|แสน|ล้าน))?\\s*(?:ความคิดเห็น|ความเห็น|Comments?)$/i.test(txt) ||
              /^(?:ดู|แสดง)?\\s*\\d+(?:[.,]\\d+)?(?:[KkMm](?![A-Za-z])|\\s*(?:พัน|หมื่น|แสน|ล้าน))?\\s*(?:ความคิดเห็น|ความเห็น|Comments?)$/i.test(txt) ||
              /^(?:ความคิดเห็น|ความเห็น|Comments?)\\s*\\(?\\d+(?:[.,]\\d+)?(?:[KkMm](?![A-Za-z])|\\s*(?:พัน|หมื่น|แสน|ล้าน))?\\)?$/i.test(txt) ||
              /^(?:แสดงความคิดเห็น|ดูความคิดเห็น|ดูความคิดเห็นทั้งหมด|ความคิดเห็น|Comments?)$|^\\d+(?:[.,]\\d+)?(?:[KkMm](?![A-Za-z])|\\s*(?:พัน|หมื่น|แสน|ล้าน))?\\s*(?:ความคิดเห็น|Comments?)/i.test(aria) ||
              (/(?:ความคิดเห็น|ความเห็น|comments?|แสดงความคิดเห็น|ฝากความคิดเห็น)/i.test(aria) &&
                /^\\d+(?:[.,]\\d+)?(?:[KkMm](?![A-Za-z])|\\s*(?:พัน|หมื่น|แสน|ล้าน))?$/.test(txt))
            )
          ) {
            continue;
          }
          if (!isElementVisible(btn)) continue;
          if (btn.dataset) btn.dataset.gplusToggleComments = '1';
          safeTriggerInlineExpand(btn, false);
          clickedExpand++;
          clicked++;
          break;
        }
      }
    }

    return {
      clicked,
      clickedExpand,
      clickedSeeMore,
      switchedFilter,
      openedFilterMenu,
      dismissedDialogs,
      sig: buildExpandProgressSignature(expandScope),
      hasBusy: hasActiveCommentLoader(expandScope)
    };
  }

  function expandPostBodiesOnly() {
    const scope =
      getOpenPostDialogs().slice(-1)[0] ||
      pickBestFeedScope() ||
      document.body ||
      document;
    let clicked = 0;
    const buttons = Array.from(scope.querySelectorAll('[role="button"], span[role="button"]'));
    for (const btn of buttons) {
      if (clicked >= 25) break;
      if (!isElementVisible(btn)) continue;
      if (btn.dataset && btn.dataset.gplusBodyExpanded === '1') continue;
      const txt = cleanTimeText(btn.innerText || btn.textContent || '');
      if (!/^(?:ดูเพิ่มเติม|ดูข้อความทั้งหมด|See more)$/i.test(txt)) continue;
      if (
        !btn.closest(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'
        )
      ) {
        continue;
      }
      if (btn.dataset) btn.dataset.gplusBodyExpanded = '1';
      dispatchReactClick(btn);
      clicked++;
    }
    return clicked;
  }

  function isProfileHref(href) {
    try {
      const u = new URL(href, window.location.origin);
      if (!u.hostname.endsWith('facebook.com')) return false;
      if (u.pathname === '/profile.php') return Boolean(u.searchParams.get('id'));
      if (/^\\/people\\/[^/]+\\/\\d+\\/?$/.test(u.pathname)) return true;
      if (/^\\/groups\\/[^/]+\\/user\\/\\d+\\/?$/.test(u.pathname)) return true;
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length !== 1) return false;
      const reserved = [
        'groups', 'posts', 'photo.php', 'photo', 'watch', 'reel', 'video', 'share',
        'hashtag', 'search', 'events', 'marketplace', 'gaming', 'stories',
        'permalink.php', 'plugins', 'login', 'help', 'policies', 'privacy', 'people'
      ];
      if (reserved.indexOf(parts[0]) !== -1) return false;
      return /^[A-Za-z0-9._-]+$/.test(parts[0]);
    } catch (e) {
      return false;
    }
  }

  // Safely read visible text from a live or detached DOM subtree WITH spaces between separate nodes
  // (Prevents detached clone.innerText from falling back to textContent and merging "12" + "5 ความคิดเห็น" -> "125")
  function readSpacedDomText(node) {
    if (!node) return '';
    const chunks = [];
    const doc = node.ownerDocument || document;
    const walker = doc.createTreeWalker(node, 4 /* NodeFilter.SHOW_TEXT */);
    let textNode;
    while ((textNode = walker.nextNode())) {
      const parent = textNode.parentElement;
      if (parent && parent.closest('script, style, noscript, svg')) continue;
      const val = cleanTimeText(textNode.nodeValue || '');
      if (val) chunks.push(val);
    }
    return chunks.join(' ');
  }

  function extractEngagementCounts(postRoot, commentRoots) {
    const isInsidePostBody = (el) =>
      Boolean(
        el &&
          el.closest &&
          el.closest('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')
      );

    // Identify nested embedded shared posts so their metrics never pollute the outer post
    const sharedPostRoots = findSharedPostSubtrees(postRoot, commentRoots);
    const isInsideSharedPost = (el) => isNodeInsideSharedPost(el, sharedPostRoots);

    const isExcludedEl = (el) =>
      isNodeInsideComment(el, commentRoots) || isInsidePostBody(el) || isInsideSharedPost(el);

    const nonCommentControls = Array.from(
      postRoot.querySelectorAll('[role="button"], [role="link"], [role="toolbar"], button, a, [aria-label]')
    ).filter((el) => !isExcludedEl(el));

    const numPat = '(?:\\\\d{1,3}(?:,\\\\d{3})+|\\\\d+)(?:\\\\.\\\\d+)?(?:(?:[KkMm])(?![A-Za-z])|\\\\s*(?:พัน|หมื่น|แสน|ล้าน))?';
    const numLead = '(?<![A-Za-z0-9ก-๛.,_])(' + numPat + ')';
    const numSoloRe = new RegExp('^(' + numPat + ')$');
    const RELATIVE_TIME_HINT_RE =
      /\\d+\\s*(?:วินาที|นาที|ชั่วโมง|ชม\\.?|วัน|สัปดาห์|เดือน|ปี|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|weeks?|months?|years?)(?:\\s*ที่แล้ว|\\s*ago)?/i;
    const ACTION_ONLY_LABEL_RE =
      /^(?:ถูกใจ|แสดงความคิดเห็น|เขียนความคิดเห็น|แชร์|ส่ง|ส่งให้เพื่อน|Like|Comment|Write a comment|Leave a comment|Share|Send)$/i;

    // Clone postRoot WITHOUT cloning comment subtrees or shared posts (avoids cloning thousands of comment nodes on every scroll step!)
    const excludedSet = new Set([...(commentRoots || []), ...sharedPostRoots]);
    const cloneWithoutExcluded = (srcNode) => {
      if (!srcNode || excludedSet.has(srcNode)) return null;
      const cloned = srcNode.cloneNode(false);
      if (srcNode.nodeType === 1 && srcNode.childNodes && srcNode.childNodes.length > 0) {
        for (let ci = 0; ci < srcNode.childNodes.length; ci++) {
          const kid = srcNode.childNodes[ci];
          if (excludedSet.has(kid)) continue;
          const clonedKid = cloneWithoutExcluded(kid);
          if (clonedKid) cloned.appendChild(clonedKid);
        }
      }
      return cloned;
    };
    const clone = cloneWithoutExcluded(postRoot) || postRoot.cloneNode(false);

    const stripNodes = clone.querySelectorAll(
      '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="profile_name"], h1, h2, h3, h4, header, ul, time, abbr, [data-utime], [aria-label^="ความคิดเห็นจาก"], [aria-label^="ความคิดเห็นของ"], [aria-label^="การตอบกลับ"], [aria-label^="ข้อความตอบกลับ"], [aria-label^="รายการตอบกลับ"], [aria-label^="ตอบกลับ"], [aria-label^="Comment by"], [aria-label^="Reply by"], [aria-label^="Reply to"]'
    );
    for (const sn of stripNodes) {
      if (sn.remove) sn.remove();
    }

    // Remove pure UFI Action Bar buttons, comment filter dropdowns, and composer prompts BEFORE text regexes
    const cloneBtns = Array.from(clone.querySelectorAll('[role="button"], button, a, span, div'));
    for (const cb of cloneBtns) {
      if (!cb.isConnected && !clone.contains(cb)) continue;
      const isCtrl = cb.tagName === 'BUTTON' || cb.tagName === 'A' || cb.getAttribute('role') === 'button';
      const cbTxt = readSpacedDomText(cb);
      const cbAria = cleanTimeText(cb.getAttribute('aria-label') || '');
      if (
        isCtrl &&
        (ACTION_ONLY_LABEL_RE.test(cbTxt) || COMMENT_FILTER_BTN_RE.test(cbTxt) || /^(?:ความคิดเห็นทั้งหมด|ความเห็นทั้งหมด|All comments|ใหม่ล่าสุด|Newest)$/i.test(cbTxt)) &&
        (!cbAria || !/\\d/.test(cbAria))
      ) {
        if (cb.remove) cb.remove();
        continue;
      }
      if (
        cb.tagName === 'A' &&
        (isProfileHref(cb.getAttribute('href') || '') || /\\/photo|\\/(?:posts|permalink|videos)\\//.test(cb.getAttribute('href') || '')) &&
        !/ความคิดเห็น|แชร์|ความรู้สึก|ถูกใจ|comment|share|react|like/i.test(cbTxt + ' ' + cbAria)
      ) {
        if (cb.remove) cb.remove();
        continue;
      }
      if (!isCtrl && cb.children.length === 0 && /^(?:เขียนความคิดเห็น|แสดงความคิดเห็นในฐานะ|Write a comment)/i.test(cbTxt)) {
        if (cb.remove) cb.remove();
      }
    }
    for (const sp of Array.from(clone.querySelectorAll('span, div'))) {
      const st = cleanTimeText(sp.innerText || sp.textContent || '');
      if (sp.children.length === 0 && (/^\\+\\d+$/.test(st) || /^\\d+:\\d{2}(?::\\d{2})?$/.test(st))) {
        if (sp.remove) sp.remove();
      }
    }

    // Build clean spaced text from stripped clone (safe on detached nodes!)
    const cleanText = readSpacedDomText(clone);

    // Canonical reaction key mapping so Thai + English or duplicate elements never double-count
    const canonicalReactionKey = (raw) => {
      const k = String(raw || '').toLowerCase();
      if (k === 'ถูกใจ' || k === 'like') return 'like';
      if (k === 'รักเลย' || k === 'love') return 'love';
      if (k === 'ห่วงใย' || k === 'care') return 'care';
      if (k === 'ฮ่าๆ' || k === 'haha') return 'haha';
      if (k === 'ว้าว' || k === 'wow') return 'wow';
      if (k === 'เศร้า' || k === 'sad') return 'sad';
      if (k === 'โกรธ' || k === 'angry') return 'angry';
      return k;
    };

    const hasReactionHint = (str) =>
      /ความรู้สึกทั้งหมด|All reactions|ดูว่าใครแสดงความรู้สึก|See who reacted|Reactions?/i.test(str);

    // --- 0. Dedicated UFI Summary Row Parser (handles icon-only counters & 0-like posts accurately) ---
    let ufiRowLikes = 0;
    let ufiRowComments = 0;
    let ufiRowShares = 0;

    const inspectSummaryRowContainer = (rowContainer, isNearActionBar = false) => {
      if (!rowContainer || isExcludedEl(rowContainer)) return false;
      const items = Array.from(rowContainer.querySelectorAll('[role="button"], [role="toolbar"], button, span, a')).filter((el) => {
        if (isExcludedEl(el)) return false;
        const r = el.getAttribute && el.getAttribute('role');
        if (r === 'button' || r === 'toolbar' || el.tagName === 'BUTTON') return true;
        // Include leaf spans holding standalone count right next to reaction toolbar or icon
        if (el.tagName === 'SPAN' && !el.closest('[role="button"], [role="toolbar"], button')) {
          const t = readSpacedDomText(el);
          return Boolean(t && (numSoloRe.test(t) || /และคนอื่นๆ|others?|ความรู้สึก|ความคิดเห็น|แชร์/i.test(t)));
        }
        return false;
      });
      // Keep top-level controls inside the summary row (avoid double-visiting nested spans inside a button)
      const topItems = items.filter(
        (el) => !items.some((other) => other !== el && other.contains(el))
      );

      let foundReactionSignal = false;
      let rowLike = 0;
      let rowComment = 0;
      let rowShare = 0;
      const unlabeledItems = [];

      const extractOthersInline = (str) => {
        const re = new RegExp('(?:และคนอื่นๆ\\\\s*อีก|and)\\\\s+(' + numPat + ')\\\\s*(?:คน|others?)', 'ig');
        let best = 0;
        let m;
        while ((m = re.exec(str || '')) !== null) {
          const base = parseCount(m[1]);
          if (base > 0) {
            const prefix = str.slice(Math.max(0, m.index - 80), m.index);
            const named = /,|และ|and/i.test(prefix) ? 2 : 1;
            best = Math.max(best, base + named);
          }
        }
        return best;
      };

      const isLikeActionAria = (str) =>
        Boolean(
          str &&
            !RELATIVE_TIME_HINT_RE.test(str) &&
            !/ความคิดเห็น|ความเห็น|แชร์|comments?|shares?/i.test(str) &&
            /^(?:ถูกใจ|Like|เอาความรู้สึก.*ออก|Remove .*reaction)(?:$|\\s*[:\\d]|\\s+โพสต์|\\s+post|\\s+คน)/i.test(str)
        );
      const isCommentHintAria = (str) =>
        Boolean(str && /ความคิดเห็น|ความเห็น|comments?|ฝากความคิดเห็น|แสดงความคิดเห็น/i.test(str));
      const isShareHintAria = (str) =>
        Boolean(str && /การแชร์|แชร์|shares?|ส่งให้เพื่อน/i.test(str));

      const checkDescendantsForHint = (el, re) => {
        if (!el) return '';
        const ownAria = cleanTimeText((el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || '');
        if (re.test(ownAria)) return ownAria;
        if (el.querySelectorAll) {
          for (const child of el.querySelectorAll('[aria-label], [title]')) {
            const ca = cleanTimeText(child.getAttribute('aria-label') || child.getAttribute('title') || '');
            if (re.test(ca)) return ca;
          }
        }
        return '';
      };

      const isReactionItem = (el, aria, txt, hasCmtOrShareHint) => {
        if (hasReactionHint(aria)) return true;
        if (isLikeActionAria(aria)) return true;
        if (/^(?:ถูกใจ|รักเลย|ห่วงใย|ฮ่าๆ|ว้าว|เศร้า|โกรธ|Like|Love|Care|Haha|Wow|Sad|Angry)\\s*[:\\d]/i.test(aria) && !RELATIVE_TIME_HINT_RE.test(aria)) return true;
        if (el.getAttribute && el.getAttribute('role') === 'toolbar') return true;
        const looksLikeCommentOrShare =
          Boolean(hasCmtOrShareHint) || isCommentHintAria(aria) || isShareHintAria(aria) || /ความคิดเห็น|ความเห็น|แชร์|comments?|shares?/i.test(aria + ' ' + txt);
        if (el.querySelector) {
          if (
            el.querySelector(
              '[aria-label*="ความรู้สึก"], [aria-label*="who reacted"], [aria-label*="reactions" i], img[src*="reaction"], [aria-label^="ถูกใจ:"], [aria-label^="Like:"]'
            )
          ) {
            return true;
          }
          if (!looksLikeCommentOrShare && el.querySelector('img[src^="data:image/svg"]')) {
            return true;
          }
        }
        if (/และคนอื่นๆ\\s*อีก|others?\\s*reacted/i.test(txt)) return true;
        return false;
      };

      let toolbarIdx = -1;
      let commentIdx = -1;
      for (let ti = 0; ti < topItems.length; ti++) {
        const tel = topItems[ti];
        const ta = cleanTimeText((tel.getAttribute && (tel.getAttribute('aria-label') || tel.getAttribute('title'))) || '');
        if (
          (tel.getAttribute && tel.getAttribute('role') === 'toolbar') ||
          (hasReactionHint(ta) && !numSoloRe.test(readSpacedDomText(tel)))
        ) {
          toolbarIdx = ti;
        }
      }

      for (let ti = 0; ti < topItems.length; ti++) {
        const el = topItems[ti];
        const ownAria = cleanTimeText((el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || '');
        const parentBtn = !ownAria && el.closest ? el.closest('[role="button"], [role="link"], button, a') : null;
        const parentAria =
          parentBtn && rowContainer.contains(parentBtn)
            ? cleanTimeText(parentBtn.getAttribute('aria-label') || parentBtn.getAttribute('title') || '')
            : '';
        const aria = ownAria || parentAria;
        const txt = readSpacedDomText(el);
        if (ACTION_ONLY_LABEL_RE.test(txt) && (!aria || !/\\d/.test(aria))) continue;
        if (/^\\+\\d+$/.test(txt) || /^\\d+:\\d{2}$/.test(txt)) continue;

        const cmtHintAria =
          checkDescendantsForHint(el, /ความคิดเห็น|ความเห็น|comments?|ฝากความคิดเห็น|แสดงความคิดเห็น/i) ||
          (isCommentHintAria(parentAria) ? parentAria : '');
        const shrHintAria =
          checkDescendantsForHint(el, /การแชร์|แชร์|shares?|ส่งให้เพื่อน/i) ||
          (isShareHintAria(parentAria) ? parentAria : '');

        if (isReactionItem(el, aria, txt, cmtHintAria || shrHintAria)) {
          foundReactionSignal = true;
          const cleanAria = aria.replace(RELATIVE_TIME_HINT_RE, ' ');
          const mA = cleanAria.match(new RegExp(numLead));
          if (mA) rowLike = Math.max(rowLike, parseCount(mA[1]));
          rowLike = Math.max(rowLike, extractOthersInline(cleanAria));
          const mSolo = txt.match(numSoloRe);
          if (mSolo) rowLike = Math.max(rowLike, parseCount(mSolo[1]));
          const mLikeTxt = txt.match(new RegExp('^(?:ถูกใจ|Like)\\\\s+' + numLead + '$', 'i'));
          if (mLikeTxt) rowLike = Math.max(rowLike, parseCount(mLikeTxt[1]));
          rowLike = Math.max(rowLike, extractOthersInline(txt));
          continue;
        }

        if (isCommentHintAria(cmtHintAria) || /ความคิดเห็น|ความเห็น|comments?/i.test(txt)) {
          if (commentIdx === -1) commentIdx = ti;
          const combined = (txt + ' ' + cmtHintAria).replace(RELATIVE_TIME_HINT_RE, ' ');
          const mC1 = combined.match(new RegExp(numLead + '\\\\s*(?:ความคิดเห็น|ความเห็น|comments?)', 'i'));
          const mC2 = combined.match(new RegExp('(?:ความคิดเห็นทั้งหมด|ความคิดเห็น|ความเห็น|comments?)\\\\s*[:\\\\s]+?' + numLead, 'i'));
          const mSolo = txt.match(numSoloRe);
          if (mC1) rowComment = Math.max(rowComment, parseCount(mC1[1]));
          else if (mC2) rowComment = Math.max(rowComment, parseCount(mC2[1]));
          else if (mSolo && cmtHintAria) rowComment = Math.max(rowComment, parseCount(mSolo[1]));
          continue;
        }

        if (isShareHintAria(shrHintAria) || /การแชร์|แชร์|shares?/i.test(txt)) {
          const combined = (txt + ' ' + shrHintAria).replace(RELATIVE_TIME_HINT_RE, ' ');
          const mS1 = combined.match(new RegExp(numLead + '\\\\s*(?:การแชร์|แชร์|shares?)', 'i'));
          const mS2 = combined.match(new RegExp('(?:การแชร์|แชร์|shares?)\\\\s*[:\\\\s]*' + numLead + '\\\\s*(?:ครั้ง)?', 'i'));
          const mSolo = txt.match(numSoloRe);
          if (mS1) rowShare = Math.max(rowShare, parseCount(mS1[1]));
          else if (mS2 && (/ครั้ง|:|การแชร์|shares?/i.test(combined))) rowShare = Math.max(rowShare, parseCount(mS2[1]));
          else if (mSolo && shrHintAria) rowShare = Math.max(rowShare, parseCount(mSolo[1]));
          continue;
        }

        // Pure numeric counter inside the engagement row (e.g. Facebook 2025/2026 compact bar: [❤️👍 5.6 พัน] [💬 296] [↗ 147] ... [👍😂❤️])
        const mSolo = txt.match(numSoloRe);
        if (mSolo) {
          const n = parseCount(mSolo[1]);
          unlabeledItems.push({
            value: n,
            idx: ti,
            beforeToolbar: toolbarIdx !== -1 && ti < toolbarIdx
          });
        }
      }

      // Positional mapping for unlabeled engagement counters in strict left-to-right order (Likes -> Comments -> Shares)
      if (unlabeledItems.length >= 3 && rowLike === 0 && rowComment === 0 && rowShare === 0) {
        rowLike = unlabeledItems[0].value;
        rowComment = unlabeledItems[1].value;
        rowShare = unlabeledItems[2].value;
      } else if (unlabeledItems.length === 2) {
        if (rowLike === 0 && rowComment === 0 && rowShare > 0) {
          rowLike = unlabeledItems[0].value;
          rowComment = unlabeledItems[1].value;
        } else if (rowLike === 0 && rowComment > 0 && rowShare === 0) {
          rowLike = unlabeledItems[0].value;
          rowShare = unlabeledItems[1].value;
        } else if (rowLike > 0 && rowComment === 0 && rowShare === 0) {
          rowComment = unlabeledItems[0].value;
          rowShare = unlabeledItems[1].value;
        } else if (rowLike === 0 && rowComment === 0 && rowShare === 0) {
          if (toolbarIdx !== -1 && unlabeledItems[0].beforeToolbar && unlabeledItems[1].beforeToolbar) {
            rowLike = unlabeledItems[0].value;
            rowComment = unlabeledItems[1].value;
          } else {
            rowComment = unlabeledItems[0].value;
            rowShare = unlabeledItems[1].value;
          }
        }
      } else if (unlabeledItems.length > 2) {
        const vals = unlabeledItems.map((it) => it.value);
        if (rowLike === 0 && toolbarIdx !== -1 && unlabeledItems[0].beforeToolbar) {
          rowLike = vals.shift();
        }
        if (rowComment === 0 && vals.length > 0) rowComment = vals.shift();
        if (rowShare === 0 && vals.length > 0) rowShare = vals.shift();
      } else if (unlabeledItems.length === 1) {
        const only = unlabeledItems[0];
        if (rowLike === 0 && (only.beforeToolbar || (rowComment > 0 && commentIdx !== -1 && only.idx < commentIdx))) {
          rowLike = only.value;
        } else if (rowLike === 0 && rowComment > 0 && rowShare > 0) {
          rowLike = only.value;
        } else if (rowComment > 0 && rowShare === 0) {
          rowShare = only.value;
        } else if (rowShare > 0 && rowComment === 0) {
          rowComment = only.value;
        } else if (rowLike > 0 && rowComment === 0) {
          rowComment = only.value;
        } else if (rowComment === 0 && rowShare === 0 && (isNearActionBar || (commentRoots && commentRoots.length > 0))) {
          rowComment = only.value;
        } else if (foundReactionSignal && rowLike === 0) {
          rowLike = only.value;
        }
      }

      if (foundReactionSignal || rowLike > 0 || rowComment > 0 || rowShare > 0) {
        ufiRowLikes = Math.max(ufiRowLikes, rowLike);
        ufiRowComments = Math.max(ufiRowComments, rowComment);
        ufiRowShares = Math.max(ufiRowShares, rowShare);
        return true;
      }
      return false;
    };

    const isUnsafeUfiAncestor = (cur) => {
      if (!cur || cur === postRoot || isExcludedEl(cur)) return true;
      if (
        cur.querySelector &&
        cur.querySelector(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="profile_name"], h1, h2, h3, h4, ul, form, [contenteditable="true"], [role="article"]'
        )
      ) {
        return true;
      }
      if ((commentRoots || []).some((cr) => cur.contains && cur.contains(cr))) return true;
      const hasActionBar =
        Array.from(cur.querySelectorAll('[role="button"], button')).filter((b) =>
          ACTION_ONLY_LABEL_RE.test(readSpacedDomText(b))
        ).length >= 2;
      return hasActionBar;
    };

    // Climb each UFI anchor to its highest valid full engagement row (so wrapped right-hand reaction toolbars do not truncate the left counters)
    const ufiRowCandidates = new Set();
    for (const el of nonCommentControls) {
      const aria = cleanTimeText((el.getAttribute('aria-label') || el.getAttribute('title') || ''));
      const txt = readSpacedDomText(el);
      const isUfiAnchor =
        hasReactionHint(aria) ||
        el.getAttribute('role') === 'toolbar' ||
        /\\d+(?:[.,]\\d+)?(?:[KkMm](?![A-Za-z])|\\s*(?:พัน|หมื่น|แสน|ล้าน))?\\s*(?:ความคิดเห็น|ความเห็น|comments?|การแชร์|แชร์|shares?)|(?:ความคิดเห็น|ความเห็น|แชร์|comments?|shares?).*\\d+/i.test(aria + ' ' + txt) ||
        (/(?:ความคิดเห็น|ความเห็น|comments?|การแชร์|แชร์|shares?|แสดงความคิดเห็น|ฝากความคิดเห็น|ส่งให้เพื่อน)/i.test(aria) && /\\d/.test(txt));
      if (!isUfiAnchor) continue;
      let bestRow = null;
      let cur = el.parentElement;
      for (let up = 0; cur && cur !== postRoot && up < 4; up++) {
        if (isUnsafeUfiAncestor(cur)) break;
        bestRow = cur;
        cur = cur.parentElement;
      }
      if (bestRow) ufiRowCandidates.add(bestRow);
    }
    for (const row of ufiRowCandidates) {
      inspectSummaryRowContainer(row, false);
    }

    // Fallback for 0-like posts with icon-only comment/share numbers right above the Like/Comment/Share action bar
    if (ufiRowComments === 0 && ufiRowShares === 0) {
      const actionContainers = new Set();
      for (const b of nonCommentControls) {
        if (!ACTION_ONLY_LABEL_RE.test(readSpacedDomText(b))) continue;
        let p = b.parentElement;
        for (let up = 0; p && p !== postRoot && up < 4; up++) {
          if (isExcludedEl(p)) break;
          const barBtns = Array.from(p.querySelectorAll('[role="button"], button')).filter((kb) =>
            ACTION_ONLY_LABEL_RE.test(readSpacedDomText(kb))
          );
          if (barBtns.length >= 2 && p.parentElement && !isExcludedEl(p.parentElement)) {
            actionContainers.add(p);
            break;
          }
          p = p.parentElement;
        }
      }
      for (const bar of actionContainers) {
        const candidates = [];
        const pushPrevNonEmpty = (el) => {
          if (!el || !el.parentElement) return;
          let prev = el.previousElementSibling;
          if (!prev && el.parentElement.children) {
            const sibs = Array.from(el.parentElement.children);
            const idx = sibs.indexOf(el);
            if (idx > 0) prev = sibs[idx - 1];
          }
          for (let back = 0; prev && back < 3; back++) {
            if (isExcludedEl(prev)) break;
            if (readSpacedDomText(prev)) {
              candidates.push(prev);
              break;
            }
            prev = prev.previousElementSibling;
          }
        };
        pushPrevNonEmpty(bar);
        if (bar.parentElement && bar.parentElement !== postRoot) {
          pushPrevNonEmpty(bar.parentElement);
        }
        for (const prev of candidates) {
          const hasStory = Boolean(
            prev.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="profile_name"], h2, h3, h4')
          );
          if (!hasStory && inspectSummaryRowContainer(prev, true)) break;
        }
      }
    }

    // --- 1. Likes / Reactions ---
    let likeSummaryMax = ufiRowLikes;
    const reactionTypeMax = new Map();

    const extractOtherLikesFromStr = (str) => {
      if (!str) return;
      const otherLikesRe = new RegExp('(?:และคนอื่นๆ\\\\s*อีก|and)\\\\s+(' + numPat + ')\\\\s*(?:คน|others?)', 'ig');
      let om;
      while ((om = otherLikesRe.exec(str)) !== null) {
        const baseOthers = parseCount(om[1]);
        if (baseOthers > 0) {
          const prefix = str.slice(Math.max(0, om.index - 80), om.index);
          const namedCount = /,|และ|and/i.test(prefix) ? 2 : 1;
          likeSummaryMax = Math.max(likeSummaryMax, baseOthers + namedCount);
        }
      }
    };

    for (const el of nonCommentControls) {
      const aria = cleanTimeText(el.getAttribute('aria-label') || '');
      const cleanAria = aria.replace(RELATIVE_TIME_HINT_RE, ' ');
      const txt = readSpacedDomText(el);

      // Individual reaction icon breakdown: "ถูกใจ: 18 คน", "รักเลย: 7 คน", "Like: 18"
      const rxMatch = cleanAria.match(
        new RegExp('^(ถูกใจ|รักเลย|ห่วงใย|ฮ่าๆ|ว้าว|เศร้า|โกรธ|Like|Love|Care|Haha|Wow|Sad|Angry)\\\\s*[:\\\\s]+' + numLead + '(?:\\\\s*คน)?', 'i')
      );
      if (rxMatch) {
        const rxKey = canonicalReactionKey(rxMatch[1]);
        const rxVal = parseCount(rxMatch[2]);
        reactionTypeMax.set(rxKey, Math.max(reactionTypeMax.get(rxKey) || 0, rxVal));
        continue;
      }

      // Reaction summary widget (either on element itself or its child icon inside a reaction button)
      const isSummaryControl =
        hasReactionHint(aria) ||
        Boolean(
          el.getAttribute('role') === 'button' &&
            el.querySelector &&
            el.querySelector('[aria-label*="ความรู้สึก"], [aria-label*="who reacted"], [aria-label*="reactions" i]') &&
            !/ความคิดเห็น|ความเห็น|แชร์|Comments?|Shares?/i.test(txt)
        );

      if (isSummaryControl) {
        const mAria = cleanAria.match(new RegExp(numLead));
        if (mAria) likeSummaryMax = Math.max(likeSummaryMax, parseCount(mAria[1]));
        extractOtherLikesFromStr(cleanAria);
        if (txt.length <= 120 && !/ความคิดเห็น|ความเห็น|แชร์|Comments?|Shares?/i.test(txt)) {
          const mSolo = txt.match(numSoloRe);
          if (mSolo) likeSummaryMax = Math.max(likeSummaryMax, parseCount(mSolo[1]));
          const mNamed = txt.match(new RegExp('^' + numLead + '(?:\\\\s*(?:คน|ถูกใจ|Likes?|Reactions?))?$', 'i'));
          if (mNamed) {
            likeSummaryMax = Math.max(likeSummaryMax, parseCount(mNamed[1]));
          }
          extractOtherLikesFromStr(txt);
        }
        continue;
      }

      // Compact Like action button showing total count directly inside button (e.g. aria-label="ถูกใจ" and txt="24" or "ถูกใจ 24")
      if (
        !RELATIVE_TIME_HINT_RE.test(aria) &&
        !/ความคิดเห็น|ความเห็น|แชร์|comments?|shares?/i.test(aria) &&
        (/^ถูกใจ$|^Like$/i.test(aria) || /ถูกใจ.*คน|people reacted/i.test(aria))
      ) {
        const mAria = cleanAria.match(new RegExp(numLead));
        if (mAria) likeSummaryMax = Math.max(likeSummaryMax, parseCount(mAria[1]));
        if (txt.length <= 40) {
          const mTxt = txt.match(numSoloRe);
          if (mTxt) likeSummaryMax = Math.max(likeSummaryMax, parseCount(mTxt[1]));
          const mBtn = txt.match(new RegExp('^(?:ถูกใจ|Like)\\\\s+' + numLead + '$', 'i'));
          if (mBtn) likeSummaryMax = Math.max(likeSummaryMax, parseCount(mBtn[1]));
        }
      }
    }

    let breakdownSum = 0;
    for (const v of reactionTypeMax.values()) breakdownSum += v;

    if (ufiRowLikes === 0 && likeSummaryMax === 0 && breakdownSum === 0) {
      const likeTextPatterns = [
        new RegExp(numLead + '\\\\s*(?:ถูกใจ|Likes?|ความรู้สึกทั้งหมด|ความรู้สึก|Reactions?)(?!\\\\s*(?:เพจ|page))', 'ig'),
        new RegExp('(?:ความรู้สึกทั้งหมด|All reactions|Reactions?)\\\\s*[:\\\\s]+' + numLead + '(?:\\\\s*คน)?', 'ig'),
        new RegExp('(?<!เพจ\\\\s*)ถูกใจ\\\\s*[:\\\\s]+' + numLead + '\\\\s*คน', 'ig')
      ];
      for (const re of likeTextPatterns) {
        let m;
        while ((m = re.exec(cleanText)) !== null) {
          likeSummaryMax = Math.max(likeSummaryMax, parseCount(m[1]));
        }
      }
    }

    if (likeSummaryMax === 0 && breakdownSum === 0) {
      for (const el of nonCommentControls) {
        const aria = cleanTimeText(el.getAttribute('aria-label') || '');
        if (!hasReactionHint(aria)) continue;
        let cur = el.parentElement;
        for (let up = 0; cur && cur !== postRoot && up < 2; up++) {
          if (isExcludedEl(cur)) break;
          const curTxt = readSpacedDomText(cur);
          if (/ความคิดเห็น|ความเห็น|แชร์|Comments?|Shares?/i.test(curTxt)) break;
          const candChildren = Array.from(cur.querySelectorAll('[role="button"], button, a, span')).filter((ch) => {
            if (isExcludedEl(ch)) return false;
            const chTxt = readSpacedDomText(ch);
            return Boolean(chTxt && numSoloRe.test(chTxt));
          });
          // Stop if multiple distinct numeric badges exist in this row (ambiguous comment/share numbers)
          const uniqueNums = new Set(candChildren.map((ch) => parseCount(readSpacedDomText(ch))));
          if (uniqueNums.size > 1) break;
          for (const ch of candChildren) {
            const chAria = cleanTimeText(ch.getAttribute('aria-label') || '');
            if (/ความคิดเห็น|ความเห็น|แชร์|Comments?|Shares?/i.test(chAria)) continue;
            const chTxt = readSpacedDomText(ch);
            const mSolo = chTxt.match(numSoloRe);
            if (mSolo) {
              likeSummaryMax = Math.max(likeSummaryMax, parseCount(mSolo[1]));
              break;
            }
          }
          if (likeSummaryMax > 0) break;
          cur = cur.parentElement;
        }
        if (likeSummaryMax > 0) break;
      }
    }

    const likeCount = ufiRowLikes > 0 ? ufiRowLikes : Math.max(likeSummaryMax, breakdownSum);

    // --- 2. Comments (trust verified UFI row count when > 0 so stray labels never overwrite it) ---
    let commentCount = ufiRowComments;
    if (ufiRowComments === 0) {
      for (const el of nonCommentControls) {
        const aria = cleanTimeText(el.getAttribute('aria-label') || '');
        const cleanAria = aria.replace(RELATIVE_TIME_HINT_RE, ' ');
        const txt = readSpacedDomText(el);
        if (txt.length > 80) continue;

        if (/(?:ความคิดเห็น|ความเห็น|comments?|แสดงความคิดเห็น|ฝากความคิดเห็น)/i.test(aria) || /(?:ความคิดเห็น|ความเห็น|comments?)/i.test(txt)) {
          const mAria = cleanAria.match(new RegExp(numLead + '\\\\s*(?:รายการความคิดเห็น|ความคิดเห็น|ความเห็น|comments?)(?!\\\\s*(?:ที่เกี่ยวข้อง|ทั้งหมด|ล่าสุด|ใหม่ล่าสุด))', 'i'));
          if (mAria) commentCount = Math.max(commentCount, parseCount(mAria[1]));
          const mAriaRev = cleanAria.match(new RegExp('^(?:(?:แสดง|ดู)?(?:ความคิดเห็นทั้งหมด|ความคิดเห็น|ความเห็น)|comments?)\\\\s*[:\\\\s]+' + numLead, 'i'));
          if (mAriaRev) commentCount = Math.max(commentCount, parseCount(mAriaRev[1]));

          const mTxt = txt.match(new RegExp('^' + numLead + '\\\\s*(?:รายการความคิดเห็น|ความคิดเห็น|ความเห็น|comments?)$', 'i'));
          if (mTxt) commentCount = Math.max(commentCount, parseCount(mTxt[1]));
          const mTxtRev = txt.match(new RegExp('^(?:(?:แสดง|ดู)?(?:ความคิดเห็นทั้งหมด|ความคิดเห็น|ความเห็น)|comments?)\\\\s*[:\\\\s]+' + numLead + '(?:\\\\s*รายการ)?$', 'i'));
          if (mTxtRev) commentCount = Math.max(commentCount, parseCount(mTxtRev[1]));

          // Compact Facebook comment action button (e.g. aria="แสดงความคิดเห็น" / "ฝากความคิดเห็น" / "Comment" with txt="12")
          if (
            /(?:ความคิดเห็น|ความเห็น|comments?|แสดงความคิดเห็น|ฝากความคิดเห็น)/i.test(aria) &&
            !RELATIVE_TIME_HINT_RE.test(txt) &&
            numSoloRe.test(txt)
          ) {
            commentCount = Math.max(commentCount, parseCount(txt));
          }
        }
      }
    }

    if (ufiRowComments === 0 && commentCount === 0) {
      const commentTextPatterns = [
        new RegExp(numLead + '\\\\s*(?:รายการความคิดเห็น|ความคิดเห็น|ความเห็น|Comments?)(?!\\\\s*(?:ที่เกี่ยวข้อง|ทั้งหมด|ยอดนิยม|ล่าสุด|ใหม่ล่าสุด|เพิ่มเติม|ก่อนหน้า|ที่ถูกซ่อน|ที่อาจเป็นสแปม|ของคุณ|ของ|จาก|by|from|per|ต่อ))', 'ig'),
        new RegExp('(?:ความคิดเห็นทั้งหมด|ความคิดเห็น|Comments?)\\\\s*(?::\\\\s*|(?=' + numPat + '\\\\s*รายการ))' + numLead + '(?:\\\\s*รายการ)?', 'ig')
      ];
      for (const re of commentTextPatterns) {
        let m;
        while ((m = re.exec(cleanText)) !== null) {
          commentCount = Math.max(commentCount, parseCount(m[1]));
        }
      }
    }

    // --- 3. Shares (trust verified UFI row count when > 0; strict patterns otherwise) ---
    let shareCount = ufiRowShares;
    if (ufiRowShares === 0) {
      for (const el of nonCommentControls) {
        const aria = cleanTimeText(el.getAttribute('aria-label') || '');
        const cleanAria = aria.replace(RELATIVE_TIME_HINT_RE, ' ');
        const txt = readSpacedDomText(el);
        if (txt.length > 80) continue;

        if (/(?:การแชร์|แชร์|shares?|ส่งให้เพื่อน)/i.test(aria) || /(?:การแชร์|แชร์|shares?)/i.test(txt)) {
          const mAria1 = cleanAria.match(new RegExp(numLead + '\\\\s*(?:การแชร์|แชร์|shares?)', 'i'));
          if (mAria1) shareCount = Math.max(shareCount, parseCount(mAria1[1]));
          const mAria2 = cleanAria.match(new RegExp('^(?:การแชร์|แชร์|shares?)(?:\\\\s*ต่อ)?\\\\s*[:\\\\s]*' + numLead + '(?:\\\\s*ครั้ง)?', 'i'));
          if (mAria2 && (/ครั้ง/.test(cleanAria) || /:/.test(cleanAria) || /การแชร์|shares?/i.test(cleanAria))) {
            shareCount = Math.max(shareCount, parseCount(mAria2[1]));
          }

          const mTxt1 = txt.match(new RegExp('^' + numLead + '\\\\s*(?:การแชร์|แชร์|shares?)$', 'i'));
          if (mTxt1) shareCount = Math.max(shareCount, parseCount(mTxt1[1]));
          const mTxt2 = txt.match(new RegExp('^(?:การแชร์|แชร์|shares?)\\\\s*[:\\\\s]*' + numLead + '\\\\s*(?:ครั้ง)?$', 'i'));
          if (mTxt2) shareCount = Math.max(shareCount, parseCount(mTxt2[1]));

          // Compact Facebook share action button (e.g. aria="แชร์" / "Share" with txt="4")
          if (/(?:การแชร์|แชร์|shares?|ส่งให้เพื่อน)/i.test(aria) && !RELATIVE_TIME_HINT_RE.test(txt) && numSoloRe.test(txt)) {
            shareCount = Math.max(shareCount, parseCount(txt));
          }
        }
      }
    }

    if (ufiRowShares === 0 && shareCount === 0) {
      const shareTextPatterns = [
        new RegExp(numLead + '\\\\s*(?:การแชร์|แชร์|Shares?)(?!\\\\s*(?:โพสต์|ไปยัง|ต่อ|ให้|กลุ่ม|เพื่อน|ลิงก์))', 'ig'),
        new RegExp('(?:การแชร์|แชร์|Shares?)(?:\\\\s*ต่อ)?\\\\s*[:\\\\s]*' + numLead + '\\\\s*ครั้ง', 'ig'),
        new RegExp('(?:การแชร์|Shares?)\\\\s*[:\\\\s]+' + numLead + '(?:\\\\s*ครั้ง)?', 'ig')
      ];
      for (const re of shareTextPatterns) {
        let m;
        while ((m = re.exec(cleanText)) !== null) {
          shareCount = Math.max(shareCount, parseCount(m[1]));
        }
      }
    }

    const isUnexpandedFilterLabel = (t) =>
      COMMENT_FILTER_BTN_RE.test(t) && !/^(?:ความคิดเห็นทั้งหมด|ความเห็นทั้งหมด|All comments)$/i.test(t);
    const controlNodesForExpand = Array.from(
      postRoot.querySelectorAll('[role="button"], [role="link"], button, a[href], [tabindex="0"]')
    );
    const hasExplicitPostExp = controlNodesForExpand.some((el) => {
      if (!isElementVisible(el)) return false;
      const txt = readSpacedDomText(el);
      const aria = cleanTimeText(el.getAttribute('aria-label') || '');
      const isExp = EXPAND_CONTROL_RE.test(txt) || (aria && EXPAND_CONTROL_RE.test(aria));
      if (!isExp && (HIDE_CONTROL_RE.test(txt) || HIDE_CONTROL_RE.test(aria))) return false;
      return isExp;
    });
    const hasRelevantFilterLabel =
      (commentCount > 0 || (commentRoots && commentRoots.length > 0)) &&
      controlNodesForExpand.some((el) => isElementVisible(el) && isUnexpandedFilterLabel(readSpacedDomText(el)));
    const hasTruncatedCommentSeeMore = (commentRoots || []).some((cr) =>
      Array.from(cr.querySelectorAll('[role="button"], [role="link"], button, a[href], [tabindex="0"]')).some((el) => {
        if (!isElementVisible(el)) return false;
        const txt = readSpacedDomText(el);
        const aria = cleanTimeText(el.getAttribute('aria-label') || '');
        return SEE_MORE_BTN_RE.test(txt) || (!txt && aria && SEE_MORE_BTN_RE.test(aria));
      })
    );
    const hasUnexpandedComments = hasExplicitPostExp || hasRelevantFilterLabel || hasTruncatedCommentSeeMore;

    return {
      likes: likeCount,
      comments: commentCount,
      shares: shareCount,
      hasUnexpandedComments
    };
  }

  function extractGroupNameFromDocument() {
    const candidates = Array.from(document.querySelectorAll('[role="main"] h1, h1'));
    for (const h1 of candidates) {
      if (
        h1.closest(
          '[role="article"], [role="feed"], [aria-posinset], [role="dialog"], [role="banner"], [role="navigation"], [role="complementary"]'
        )
      ) {
        continue;
      }
      const txt = cleanTimeText(h1.innerText || h1.textContent || '');
      if (!txt || txt.length > 140) continue;
      if (/^(?:Facebook|หน้าแรก|Home|Notifications|การแจ้งเตือน|Watch|Marketplace|Groups|กลุ่ม)$/i.test(txt)) {
        continue;
      }
      return txt;
    }
    return document.title
      .replace(/^\\(\\d+\\)\\s*/, '')
      .replace(/\\s*\\|\\s*Facebook.*$/i, '')
      .trim();
  }

  function extractGroupPosts(targetPostId = '', skipSnapshots = false) {
    const groupId = extractTargetIdFromLocation();
    const groupName = extractGroupNameFromDocument();

    if (window.__gplusIncremental !== true) {
      window.__gplusSnapshots = {};
    }
    if (!window.__gplusSnapshots) window.__gplusSnapshots = {};

    const postContainers = findPostContainers();
    const normTargetPid = targetPostId ? String(targetPostId).trim() : '';
    const containerMatchesTargetPid = (c) => {
      if (!normTargetPid) return false;
      return Array.from(c.querySelectorAll('a[href]')).some((a) => {
        const ownerPid = extractOwningPostIdFromHref(a.href || '');
        if (ownerPid && ownerPid === normTargetPid) return true;
        return false;
      });
    };
    const hasExplicitMatchingContainer =
      Boolean(normTargetPid && postContainers.length > 1) &&
      postContainers.some((c) => containerMatchesTargetPid(c));

    const seen = new Set();
    const posts = [];

    for (let domIdx = 0; domIdx < postContainers.length; domIdx++) {
      const postRoot = postContainers[domIdx];
      if (hasExplicitMatchingContainer && !containerMatchesTargetPid(postRoot)) {
        continue;
      }
      let commentRoots = getCommentRoots(postRoot);
      const isTargetSinglePostCard =
        (containerMatchesTargetPid(postRoot) || (postContainers.length === 1 && domIdx === 0)) &&
        isSinglePostPageUrl() &&
        getOpenPostDialogs().length === 0;
      const singleScope = isTargetSinglePostCard ? pickSinglePostScope() : null;
      const otherContainers = isTargetSinglePostCard ? postContainers.filter((c) => c !== postRoot) : [];
      if (isTargetSinglePostCard && singleScope && singleScope !== postRoot && otherContainers.length === 0) {
        const existingSet = new Set(commentRoots);
        const extraRoots = getCommentRoots(singleScope).filter((cr) => {
          if (existingSet.has(cr) || postRoot.contains(cr) || cr.contains(postRoot)) return false;
          // Reject any external comment that explicitly references a DIFFERENT post ID
          if (normTargetPid) {
            const crLinks = Array.from(cr.querySelectorAll('a[href*="comment_id="], a[href*="reply_comment_id="]'));
            for (const cl of crLinks) {
              const ownerPid = extractOwningPostIdFromHref(cl.href || '');
              if (ownerPid && isConflictingPostId(ownerPid, normTargetPid)) return false;
            }
          }
          return true;
        });
        if (extraRoots.length > 0) {
          commentRoots = [...commentRoots, ...extraRoots].sort((a, b) => {
            if (a === b) return 0;
            const pos = a.compareDocumentPosition(b);
            return pos & 4 ? -1 : pos & 2 ? 1 : 0;
          });
        }
      }
      const sharedPostSubtrees = findSharedPostSubtrees(postRoot, commentRoots);
      const isInsideSharedCard = (node) => isNodeInsideSharedPost(node, sharedPostSubtrees);
      const allLinks = Array.from(postRoot.querySelectorAll('a[href]')).filter(
        (a) => !isNodeInsideComment(a, commentRoots)
      );
      // Outer header links first (outside story_message AND outside nested shared posts) so shared post links never overwrite the outer post's URL/group
      const outerHeaderLinksAll = allLinks.filter(
        (a) =>
          !isInsideSharedCard(a) &&
          !a.closest('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')
      );
      const outerBodyLinks = allLinks.filter(
        (a) => !isInsideSharedCard(a) && outerHeaderLinksAll.indexOf(a) === -1
      );
      const sharedFallbackLinks = allLinks.filter((a) => isInsideSharedCard(a));
      const links = [...outerHeaderLinksAll, ...outerBodyLinks, ...sharedFallbackLinks];

      let postUrl = '';
      let postId = '';
      let authorName = '';
      let authorUrl = '';
      let photoFallbackUrl = '';
      let photoFallbackId = '';

      const isGroupContextPage = window.location.pathname.includes('/groups/');
      const isPureGroupLink = (hrefStr) => {
        try {
          const u = new URL(hrefStr, window.location.origin);
          return /^\\/groups\\/[^/]+\\/?$/i.test(u.pathname);
        } catch (_e) {
          return false;
        }
      };
      const shouldSkipAsGroupTitle = (txt, hrefStr) => {
        if (!isGroupContextPage) return false;
        if (isPureGroupLink(hrefStr)) return true;
        return txt === groupName && !String(hrefStr || '').includes('/user/') && !String(hrefStr || '').includes('profile.php');
      };

      // Pass 1: Look for explicit user/page profile links on the outer post card first
      const rawHeaderLinks = Array.from(
        postRoot.querySelectorAll('[data-ad-rendering-role="profile_name"] a[href], h2 a[href], h3 a[href], h4 a[href], strong a[href], a[href*="/user/"]')
      ).filter((a) => !isNodeInsideComment(a, commentRoots));
      const outerHeaderLinks = rawHeaderLinks.filter((a) => !isInsideSharedCard(a));
      const headerProfileLinks = outerHeaderLinks.length > 0 ? [...outerHeaderLinks, ...rawHeaderLinks.filter((a) => outerHeaderLinks.indexOf(a) === -1)] : rawHeaderLinks;

      for (const a of headerProfileLinks) {
        if (a.getAttribute('aria-hidden') === 'true' || a.closest('[aria-hidden="true"]')) continue;
        const href = a.href || '';
        const txt = stripNoiseTokens(a.textContent || '');
        if (shouldSkipAsGroupTitle(txt, href)) continue;
        if (isCleanAuthorCandidate(txt)) {
          authorName = txt;
          authorUrl = href.split('&__cft__')[0].split('?__cft__')[0];
          break;
        }
      }

      for (const a of links) {
        const href = a.href || '';
        let decodedHref = href;
        try {
          if (href.includes('%2F') || href.includes('%3D') || href.includes('%26')) {
            decodedHref = decodeURIComponent(href);
          }
        } catch (_e) {}
        const grpPostMatch = decodedHref.match(/\\/groups\\/[^/]+\\/(?:posts|permalink)\\/([^/?&#]+)/);
        const multiMatch = decodedHref.match(/[?&]multi_permalinks=([^&#]+)/);
        const pagePostMatch = decodedHref.match(/\\/(?:posts|videos|reel)\\/([^/?&#]+)/);
        const sharePostMatch = decodedHref.match(/\\/share\\/(?:p|r|v)\\/([^/?&#]+)/);
        const commerceMatch = decodedHref.match(/\\/(?:commerce\\/listing|marketplace\\/item)\\/([^/?&#]+)/);
        const storyMatch = decodedHref.match(/[?&](?:story_fbid|v)=([^&#]+)/);
        const photoAlbumMatch = decodedHref.match(/[?&]set=(?:pcb|gm)\\.([^&#]+)/);
        const photoMatch = decodedHref.match(/\\/photo(?:\\.php)?\\?[^#]*fbid=([^&#]+)/);

        if ((grpPostMatch || multiMatch || pagePostMatch || sharePostMatch || commerceMatch || storyMatch) && !postUrl) {
          postUrl = href.split('&__cft__')[0].split('?__cft__')[0];
          postId =
            (grpPostMatch && grpPostMatch[1]) ||
            (multiMatch && multiMatch[1]) ||
            (pagePostMatch && pagePostMatch[1]) ||
            (sharePostMatch && sharePostMatch[1]) ||
            (commerceMatch && commerceMatch[1]) ||
            (storyMatch && storyMatch[1]) ||
            '';
        } else if ((photoMatch || photoAlbumMatch) && !photoFallbackUrl) {
          photoFallbackUrl = href.split('&__cft__')[0].split('?__cft__')[0];
          photoFallbackId = (photoAlbumMatch && photoAlbumMatch[1]) || (photoMatch && photoMatch[1]) || '';
        }

        if (!authorName) {
          if (a.getAttribute('aria-hidden') === 'true' || a.closest('[aria-hidden="true"]')) continue;
          const isProfileNode =
            a.closest('[data-ad-rendering-role="profile_name"], h2, h3, h4, strong') ||
            isProfileHref(href) ||
            href.includes('/user/') ||
            href.includes('/people/') ||
            href.includes('profile.php');
          if (isProfileNode) {
            const txt = stripNoiseTokens(a.textContent || '');
            if (!shouldSkipAsGroupTitle(txt, href) && isCleanAuthorCandidate(txt)) {
              authorName = txt;
              authorUrl = href.split('&__cft__')[0].split('?__cft__')[0];
            }
          }
        }
      }

      if (!postUrl && photoFallbackUrl) {
        postUrl = photoFallbackUrl;
        postId = photoFallbackId;
      }

      // Only inherit postId from window.location.href for the primary single-post card (never stamp onto secondary/related cards!)
      const locHrefForFallback = window.location.href;
      const locPidForFallback = extractOwningPostIdFromHref(locHrefForFallback);
      const otherAlreadyMatchedLoc =
        Boolean(locPidForFallback) &&
        seen.has(locPidForFallback);
      const allowLocationIdFallback =
        !postId &&
        Boolean(locPidForFallback) &&
        !otherAlreadyMatchedLoc &&
        isSinglePostPageUrl() &&
        (postContainers.length === 1 || domIdx === 0);
      if (allowLocationIdFallback) {
        postId = locPidForFallback;
        if (!postUrl) postUrl = locHrefForFallback.split('&__cft__')[0].split('?__cft__')[0];
      }

      if (!authorName) {
        const profileHeadings = Array.from(
          postRoot.querySelectorAll('[data-ad-rendering-role="profile_name"], h2, h3, h4')
        ).filter((el) => !isNodeInsideComment(el, commentRoots) && !isInsideSharedCard(el));
        for (const ph of profileHeadings) {
          const txt = stripNoiseTokens(ph.textContent || '');
          if (isCleanAuthorCandidate(txt) && (!isGroupContextPage || txt !== groupName)) {
            authorName = txt;
            break;
          }
        }
      }

      const explicitMsgBlocks = Array.from(
        postRoot.querySelectorAll(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'
        )
      ).filter((blk) => !isNodeInsideComment(blk, commentRoots));

      const uniqueLines = [];
      const collectFromBlocks = (blocks) => {
        for (const blk of blocks) {
          const t = readTextWithEmojis(blk);
          if (
            t &&
            t.length >= 1 &&
            t !== authorName &&
            !NOISE_RE.test(t) &&
            !uniqueLines.some((u) => u.includes(t) || t.includes(u))
          ) {
            uniqueLines.push(t);
          }
        }
      };

      const outerExplicitMsgs = explicitMsgBlocks.filter((blk) => !isInsideSharedCard(blk));
      if (outerExplicitMsgs.length > 0) {
        collectFromBlocks(outerExplicitMsgs);
      } else if (explicitMsgBlocks.length > 0) {
        collectFromBlocks(explicitMsgBlocks);
      }
      if (uniqueLines.length === 0) {
        const fallbackBlocks = Array.from(postRoot.querySelectorAll('div[dir="auto"], span[dir="auto"]')).filter(
          (blk) =>
            !isNodeInsideComment(blk, commentRoots) &&
            !blk.closest('h2, h3, h4, [data-ad-rendering-role="profile_name"], [role="button"]') &&
            !(blk.tagName === 'DIV' && blk.querySelector('div[dir="auto"]'))
        );
        collectFromBlocks(fallbackBlocks);
      }
      // Commerce / Buy-Sell listings often place price & title inside spans or link text rather than story_message
      if (uniqueLines.length === 0) {
        const commerceBlocks = Array.from(
          postRoot.querySelectorAll(
            'a[href*="/commerce/listing/"], a[href*="/commerce/listing/"] span, a[href*="/marketplace/item/"], a[href*="/marketplace/item/"] span, [data-ad-rendering-role="title"], [data-ad-rendering-role="description"], [data-ad-rendering-role="meta"], [role="link"] span[dir="auto"]'
          )
        ).filter((blk) => {
          if (isNodeInsideComment(blk, commentRoots)) return false;
          const t = stripNoiseTokens(blk.textContent || '');
          if (!t || parseFacebookTimestampDetailed(t)) return false;
          return true;
        });
        collectFromBlocks(commerceBlocks);
      }

      const postContent = stripNoiseTokens(uniqueLines.join('\\n'));
      const postAssets = collectMediaAndStickers(postRoot, commentRoots);
      const effectiveOwnerPostId = postId && !String(postId).startsWith('fb_') ? String(postId) : normTargetPid;
      const comments = extractCommentsFromPost(postRoot, groupId, commentRoots, effectiveOwnerPostId);
      let metrics = extractEngagementCounts(postRoot, commentRoots);
      if (isTargetSinglePostCard && singleScope && singleScope !== postRoot && otherContainers.length === 0 && (metrics.comments === 0 || !metrics.hasUnexpandedComments)) {
        const extraMetrics = extractEngagementCounts(singleScope, [...commentRoots, ...otherContainers]);
        metrics = {
          likes: metrics.likes > 0 ? metrics.likes : extraMetrics.likes,
          comments: metrics.comments > 0 ? metrics.comments : extraMetrics.comments,
          shares: metrics.shares > 0 ? metrics.shares : extraMetrics.shares,
          hasUnexpandedComments: Boolean(metrics.hasUnexpandedComments || extraMetrics.hasUnexpandedComments)
        };
      }

      if (
        !postContent &&
        postAssets.mediaUrls.length === 0 &&
        postAssets.stickerUrls.length === 0 &&
        comments.length === 0 &&
        !postId &&
        metrics.likes === 0 &&
        metrics.comments === 0 &&
        metrics.shares === 0
      ) {
        continue;
      }

      if (!postId) {
        const hasOwnSignature = Boolean(
          postContent || postAssets.mediaUrls[0] || postAssets.stickerUrls[0]
        );
        const seedParts = [
          groupId,
          authorName,
          postContent.slice(0, 80),
          postAssets.mediaUrls[0] || postAssets.stickerUrls[0] || ''
        ];
        if (!hasOwnSignature) seedParts.push('idx_' + domIdx);
        postId = 'fb_' + hashId(seedParts.join(':'));
        if (!postUrl) postUrl = window.location.href.split('?')[0];
      }

      if (seen.has(postId)) continue;
      seen.add(postId);

      const fullText = postRoot.innerText || '';
      const headSnippet = fullText.slice(0, 180);
      const isPinned = domIdx <= 10 && /ปักหมุด|โพสต์แนะนำ|Pinned|Featured/i.test(headSnippet);

      const ts = extractPostTimestamp(postRoot, commentRoots);
      const likeCount = metrics.likes;
      const commentCount = Math.max(comments.length, metrics.comments);
      const shareCount = metrics.shares;

      const commentSig = comments
        .map(
          (c) =>
            c.commentId +
            ':' +
            (c.content || '').length +
            ':' +
            (c.mediaUrls ? c.mediaUrls.length : 0) +
            ':' +
            (c.stickerUrls ? c.stickerUrls.length : 0) +
            ':' +
            (c.timestampPrecision || 0)
        )
        .join(',');
      const snapshot = [
        postUrl,
        authorName,
        postContent.length,
        postAssets.mediaUrls.length,
        postAssets.stickerUrls.length,
        comments.length,
        commentSig,
        likeCount,
        commentCount,
        shareCount,
        metrics.hasUnexpandedComments ? '1' : '0',
        ts.precision,
        ts.iso
      ].join('|');
      if (!skipSnapshots && window.__gplusSnapshots[postId] === snapshot) continue;
      if (!skipSnapshots) window.__gplusSnapshots[postId] = snapshot;

      const allCommentsHaveRealIds =
        comments.length === 0 ||
        comments.every((c) => {
          const cid = String((c && c.commentId) || '');
          if (!cid || cid.startsWith('cmt_')) return false;
          if (/^r_[a-z0-9]+$/i.test(cid) && !/^r_\\d+$/i.test(cid)) return false;
          return true;
        });
      const isPostCmtComplete =
        commentCount > 0 &&
        commentCount <= 3 &&
        !metrics.hasUnexpandedComments &&
        comments.length >= commentCount &&
        allCommentsHaveRealIds;
      posts.push({
        postId,
        groupId,
        groupName,
        authorName: authorName || 'สมาชิกกลุ่ม/เพจ Facebook',
        authorUrl: authorUrl || window.location.href.split('?')[0],
        postContent: postContent || '(โพสต์รูปภาพ/สื่อ)',
        mediaUrls: postAssets.mediaUrls,
        stickerUrls: postAssets.stickerUrls,
        stickerLabels: postAssets.stickerLabels,
        comments,
        postUrl: postUrl || window.location.href.split('?')[0],
        postedAt: ts.iso,
        hasParsedTimestamp: ts.parsed,
        timestampPrecision: ts.precision,
        hasUnexpandedComments: metrics.hasUnexpandedComments || commentCount > comments.length,
        metricsVerified: true,
        deepSyncedVersion: isPostCmtComplete ? '2.2.21' : null,
        deepSyncedCommentCount: isPostCmtComplete ? commentCount : null,
        feedOrder: domIdx,
        isPinned,
        engagementMetrics: {
          likes: likeCount,
          comments: commentCount,
          shares: shareCount
        }
      });
    }

    const singlePostView = isSinglePostPageUrl();
    posts.sort((a, b) => {
      if (singlePostView && (a.feedOrder === 0 || b.feedOrder === 0) && a.feedOrder !== b.feedOrder) {
        return a.feedOrder === 0 ? -1 : 1;
      }
      if (!a.hasParsedTimestamp && !b.hasParsedTimestamp) {
        return (a.feedOrder || 0) - (b.feedOrder || 0);
      }
      const ta = Date.parse(a.postedAt) || 0;
      const tb = Date.parse(b.postedAt) || 0;
      if ((a.timestampPrecision || 0) <= 1 && (b.timestampPrecision || 0) <= 1 && Math.abs(tb - ta) <= 120000) {
        const idCmp = compareNumericIdsDesc(a.postId, b.postId);
        if (idCmp !== 0) return idCmp;
      }
      if (tb !== ta) return tb - ta;
      const idCmp = compareNumericIdsDesc(a.postId, b.postId);
      if (idCmp !== 0) return idCmp;
      return (a.feedOrder || 0) - (b.feedOrder || 0);
    });
    return posts;
  }

  function auditPostCompleteness(capturedKeysOrUrls = []) {
    const capSet = new Set((Array.isArray(capturedKeysOrUrls) ? capturedKeysOrUrls : []).map(String));
    const containers = findPostContainers();
    const posinsetEls = Array.from(document.querySelectorAll('[aria-posinset]'));
    const posinsets = posinsetEls
      .map((el) => Number(el.getAttribute('aria-posinset')))
      .filter((n) => Number.isFinite(n) && n > 0);
    const groupId = extractTargetIdFromLocation();

    let uncapturedCards = 0;
    let capturedMatched = 0;

    for (let domIdx = 0; domIdx < containers.length; domIdx++) {
      const postRoot = containers[domIdx];
      let matched = false;
      const candidateKeys = [];

      const anchors = Array.from(postRoot.querySelectorAll('a[href]'));
      for (const a of anchors) {
        const href = a.href || '';
        const cleanUrl = href.split('&__cft__')[0].split('?__cft__')[0];
        if (cleanUrl && capSet.has(cleanUrl)) {
          matched = true;
          break;
        }
        let decoded = href;
        try {
          if (href.includes('%2F') || href.includes('%3D') || href.includes('%26')) decoded = decodeURIComponent(href);
        } catch (_e) {}
        const matches = [
          decoded.match(/\\/groups\\/[^/]+\\/(?:posts|permalink)\\/([^/?&#]+)/),
          decoded.match(/[?&]multi_permalinks=([^&#]+)/),
          decoded.match(/\\/(?:posts|videos|reel)\\/([^/?&#]+)/),
          decoded.match(/\\/share\\/(?:p|r|v)\\/([^/?&#]+)/),
          decoded.match(/\\/(?:commerce\\/listing|marketplace\\/item)\\/([^/?&#]+)/),
          decoded.match(/[?&](?:story_fbid|v)=([^&#]+)/),
          decoded.match(/[?&]set=(?:pcb|gm)\\.([^&#]+)/),
          decoded.match(/\\/photo(?:\\.php)?\\?[^#]*fbid=([^&#]+)/)
        ];
        for (const m of matches) {
          if (m && m[1]) {
            candidateKeys.push(m[1]);
            if (capSet.has(m[1])) {
              matched = true;
              break;
            }
          }
        }
        if (matched) break;
      }

      if (!matched && capSet.size > 0) {
        for (const k of capSet) {
          if (k && String(k).length >= 8 && postRoot.innerHTML && postRoot.innerHTML.includes(String(k))) {
            matched = true;
            break;
          }
        }
      }

      if (!matched) {
        const txtLen = cleanTimeText(postRoot.innerText || postRoot.textContent || '').length;
        const hasMedia = Boolean(postRoot.querySelector('img[src*="scontent"], img[src*="fbcdn"], video'));
        const hasSignals = Boolean(
          postRoot.querySelector(
            '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], a[href*="/commerce/listing/"], a[href*="/marketplace/item/"], a[href*="/posts/"], a[href*="/permalink/"]'
          )
        );
        const snapKey = window.__gplusSnapshots && candidateKeys.find((k) => Boolean(window.__gplusSnapshots[k]));
        if (snapKey) {
          matched = true;
        } else if (txtLen > 12 || hasMedia || hasSignals) {
          uncapturedCards++;
        }
      }
      if (matched) capturedMatched++;
    }

    return {
      domCards: Math.max(containers.length, posinsetEls.length),
      containersFound: containers.length,
      posinsets,
      capturedMatched,
      uncapturedCards,
      groupId
    };
  }

  function verifyPostComments(expectedCount = 0, capturedCount = 0) {
    const exp = Math.max(0, Number(expectedCount) || 0);
    const cap = Math.max(0, Number(capturedCount) || 0);
    const singleMain = isSinglePostPageUrl() ? document.querySelector('[role="main"]') : null;
    const singleComp = isSinglePostPageUrl() ? document.querySelector('[role="complementary"]') : null;
    const isMediaTheater = /\\/(?:photo(?:\\.php)?|watch\\/|reel\\/)|[?&]fbid=/i.test(window.location.href);
    const compHasComments = Boolean(
      singleComp &&
        singleComp.querySelector(
          'a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label*="ความคิดเห็นจาก"], [aria-label*="ความคิดเห็นของ"], [aria-label*="Comment by"], [data-ad-rendering-role="story_message"]'
        )
    );
    const mainHasComments = Boolean(
      singleMain &&
        singleMain.querySelector(
          'a[href*="comment_id="], a[href*="reply_comment_id="], [aria-label*="ความคิดเห็นจาก"], [aria-label*="Comment by"]'
        )
    );
    const singleScope =
      isMediaTheater && compHasComments
        ? singleComp
        : compHasComments && !mainHasComments
          ? singleComp
          : singleMain || singleComp;
    const scope = getOpenPostDialogs().slice(-1)[0] || singleScope || pickBestFeedScope() || document.body || document;

    const controls = Array.from(
      scope.querySelectorAll('[role="button"], [role="link"], [aria-haspopup="menu"], button, a[href], [tabindex="0"]')
    );
    let remainingExpandButtons = 0;
    let activeNonAllFilter = false;
    let activeFilterLabel = '';

    for (const btn of controls) {
      if (!isElementVisible(btn)) continue;
      const txt = readSpacedDomText(btn);
      const aria = cleanTimeText(btn.getAttribute('aria-label') || '');
      const eff = txt || aria;
      if (!eff || eff.length > 200) continue;

      if (COMMENT_FILTER_BTN_RE.test(eff) && !/^(?:ความคิดเห็นทั้งหมด|ความเห็นทั้งหมด|All comments)$/i.test(eff)) {
        activeNonAllFilter = true;
        if (!activeFilterLabel) activeFilterLabel = eff.replace(/[▾▼]/g, '').trim().slice(0, 60);
        continue;
      }
      if (/^(?:ใหม่ล่าสุด|ล่าสุด|Newest|Most recent)(?:\\s*[▾▼])?(?:\\s*(?:แสดง|ระบบ|ค่าเริ่มต้น|โดย|Including).*)?$/i.test(eff) && exp > cap) {
        activeNonAllFilter = true;
        if (!activeFilterLabel) activeFilterLabel = eff.replace(/[▾▼]/g, '').trim().slice(0, 60);
        continue;
      }
      if (isActiveFilterDropdownControl(btn, txt, aria)) continue;

      const isSeeMore =
        Boolean(btn.closest('[role="article"], [role="listitem"], ul, [role="list"]')) &&
        (SEE_MORE_BTN_RE.test(txt) || (!txt && aria && SEE_MORE_BTN_RE.test(aria)));
      const isExp = EXPAND_CONTROL_RE.test(txt) || (aria && EXPAND_CONTROL_RE.test(aria));
      if (!isExp && !isSeeMore) continue;
      if (!isExp && (HIDE_CONTROL_RE.test(txt) || HIDE_CONTROL_RE.test(aria))) continue;
      if (HIDE_CONTROL_RE.test(txt) && (!aria || !EXPAND_CONTROL_RE.test(aria))) continue;
      remainingExpandButtons++;
    }

    const domCommentsCount = getCommentRoots(scope).length;
    const effectiveCaptured = Math.max(cap, domCommentsCount);
    const complete =
      remainingExpandButtons === 0 &&
      !activeNonAllFilter &&
      (exp === 0 || effectiveCaptured >= exp);

    return {
      complete,
      remainingExpandButtons,
      activeNonAllFilter,
      activeFilterLabel,
      domCommentsCount,
      expectedCount: exp,
      capturedCount: cap
    };
  }

  function inspectPage() {
    return {
      url: window.location.href,
      isLoginWall: isLoginWall(),
      hasFeed: Boolean(document.querySelector('[role="feed"], [data-pagelet="GroupFeed"], [data-pagelet="ProfileTimeline"]')),
      posinsetCount: document.querySelectorAll('[aria-posinset]').length,
      articleCount: document.querySelectorAll('[role="article"]').length,
      containersFound: findPostContainers().length
    };
  }

  window.__gplusVersion = '2.2.21';
  window.__gplusHoverHydrate = hoverHydrateMetadata;
  window.__gplusEnsureNewestFeedSort = ensureNewestFeedSort;
  window.__gplusExpandComments = expandComments;
  window.__gplusExpandPostBodies = expandPostBodiesOnly;
  window.__gplusScrollStep = scrollStepInPage;
  window.__gplusExtractGroupPosts = extractGroupPosts;
  window.__gplusInspectPage = inspectPage;
  window.__gplusAuditPostCompleteness = auditPostCompleteness;
  window.__gplusVerifyPostComments = verifyPostComments;
  window.__gplusDismissBlockingDialogs = dismissBlockingDialogs;
  // Expose pure helpers for automated DOM testing
  window.__gplusInternal = {
    parseFacebookTimestampDetailed,
    parseFacebookTimestamp,
    parseCount,
    stripNoiseTokens,
    isCleanAuthorCandidate,
    getCommentRoots,
    extractCommentsFromPost,
    extractEngagementCounts,
    expandComments,
    findPostContainers,
    isCommentElement,
    isNonPostBlockingDialog,
    dismissBlockingDialogs,
    isReactionOrNonCommentControl,
    isLoginWall,
    auditPostCompleteness,
    verifyPostComments,
    extractGroupNameFromDocument,
    collectMediaAndStickers,
    isJunkFacebookUrl,
    decorateSpriteStickerUrl
  };
})();
`;

  const popupHtml = `<!doctype html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <style>
    body { width: 360px; margin: 0; padding: 16px; font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; }
    h1 { font-size: 16px; margin: 0 0 4px; font-weight: 700; }
    p { font-size: 12px; color: #475569; margin: 0 0 10px; }
    label { display: block; font-size: 11px; font-weight: 600; color: #334155; margin: 8px 0 4px; }
    input[type="url"], input[type="password"], select { width: 100%; box-sizing: border-box; padding: 7px 10px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 12px; background: #fff; }
    .toggle { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 12px; font-weight: 600; color: #0f172a; cursor: pointer; }
    .row { display: flex; gap: 8px; margin-top: 10px; }
    button { flex: 1; padding: 8px 10px; border: 0; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .primary { background: #0f172a; color: #fff; }
    .secondary { background: #e2e8f0; color: #0f172a; }
    .status { margin-top: 10px; font-size: 11px; line-height: 1.5; padding: 9px 10px; border-radius: 6px; background: #fff; border: 1px solid #e2e8f0; min-height: 34px; }
    .meta { margin-top: 6px; font-size: 10px; color: #64748b; }
  </style>
</head>
<body>
  <h1>G-PLUS Collector v2.2.21</h1>
  <p>ดึงโพสต์ โพสต์ขาย คอมเมนต์ รูปภาพ สติกเกอร์ และคำตอบย่อยครบทุกกลุ่มและเพจ (ตั้งค่าจำนวนจอเบื้องหลังได้ 1-15 จอ · ปิดจอเดิมอัตโนมัติ · ตรวจสอบความครบอัตโนมัติ)</p>

  <label>G-PLUS Server URL</label>
  <input id="serverUrl" type="url" />

  <label>Extension Token</label>
  <input id="extensionToken" type="password" />

  <label>ช่วงข้อมูลที่ต้องการดึง (Filter Range)</label>
  <select id="syncRange">
    <option value="server">ตามช่วงที่ฟิวเตอร์ไว้บนเว็บ G-PLUS (แนะนำ)</option>
    <option value="today">เฉพาะวันนี้</option>
    <option value="24h">24 ชั่วโมงล่าสุด</option>
    <option value="7d">7 วันล่าสุด</option>
    <option value="15d">15 วันล่าสุด</option>
    <option value="30d">30 วันล่าสุด</option>
    <option value="all">ทั้งหมดทุกช่วงเวลา</option>
  </select>

  <label>รอบเวลาดึงข้อมูลอัตโนมัติ (นาที)</label>
  <select id="frequencyMinutes">
    <option value="15">ทุก 15 นาที</option>
    <option value="30">ทุก 30 นาที</option>
    <option value="60">ทุก 60 นาที</option>
  </select>

  <label>จำนวนจอดึงข้อมูลพร้อมกัน (จอ)</label>
  <select id="scraperWindowCount">
    <option value="1">1 จอ (ประหยัดทรัพยากรเครื่อง)</option>
    <option value="2">2 จอ (ทำงานคู่ขนานเบาๆ)</option>
    <option value="3">3 จอ (ค่าเริ่มต้น · แนะนำ)</option>
    <option value="4">4 จอ</option>
    <option value="5">5 จอ</option>
    <option value="6">6 จอ</option>
    <option value="7">7 จอ</option>
    <option value="8">8 จอ</option>
    <option value="9">9 จอ</option>
    <option value="10">10 จอ</option>
    <option value="11">11 จอ</option>
    <option value="12">12 จอ</option>
    <option value="13">13 จอ</option>
    <option value="14">14 จอ</option>
    <option value="15">15 จอ (สูงสุด · ละเอียดเต็มรูปแบบ)</option>
  </select>

  <label class="toggle">
    <input id="autoEnabled" type="checkbox" checked />
    <span>เปิดใช้งานระบบดึงข้อมูลอัตโนมัติ (Auto-Sync)</span>
  </label>

  <div class="row">
    <button id="saveBtn" class="secondary">บันทึกตั้งค่า</button>
    <button id="scrapeTabBtn" class="primary">ดึงหน้านี้ทันที</button>
  </div>
  <div class="row">
    <button id="syncAllBtn" class="secondary">ซิงค์ทุกกลุ่มที่เปิดใช้งาน</button>
  </div>

  <div id="status" class="status">พร้อมเชื่อมต่อระบบ G-PLUS v2.2.21</div>
  <div id="meta" class="meta"></div>
  <script src="popup.js"></script>
</body>
</html>
`;

  const popupJs = `document.addEventListener('DOMContentLoaded', async () => {
  const serverInput = document.getElementById('serverUrl');
  const tokenInput = document.getElementById('extensionToken');
  const rangeSelect = document.getElementById('syncRange');
  const freqSelect = document.getElementById('frequencyMinutes');
  const windowCountSelect = document.getElementById('scraperWindowCount');
  const autoCheckbox = document.getElementById('autoEnabled');
  const statusEl = document.getElementById('status');
  const metaEl = document.getElementById('meta');

  function renderMeta(cfg) {
    const parts = [];
    const wCount = Math.max(1, Math.min(15, Math.round(Number(cfg.scraperWindowCount) || ${defaultWindowCount})));
    const fMin = Number(cfg.frequencyMinutes) || 15;
    parts.push('v2.2.21 · ' + wCount + ' จอ · Auto-Sync: ' + (cfg.autoEnabled !== false ? 'เปิดทำงาน (ทุก ' + fMin + ' นาที)' : 'ปิด'));
    if (cfg.lastSyncAt) {
      parts.push('ล่าสุด: ' + new Date(cfg.lastSyncAt).toLocaleString('th-TH'));
    }
    if (cfg.autoEnabled !== false && cfg.nextSyncAt) {
      parts.push('รอบถัดไป: ' + new Date(cfg.nextSyncAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }));
    }
    if (cfg.lastSyncSummary) {
      parts.push(cfg.lastSyncSummary);
    }
    if (cfg.lastError) {
      parts.push('แจ้งเตือน: ' + cfg.lastError);
    }
    metaEl.textContent = parts.join(' | ');
  }

  const cfg = await chrome.storage.local.get([
    'serverUrl',
    'extensionToken',
    'syncRange',
    'frequencyMinutes',
    'scraperWindowCount',
    'autoEnabled',
    'syncState',
    'syncProgress',
    'lastSyncAt',
    'nextSyncAt',
    'lastSyncSummary',
    'lastError'
  ]);
  serverInput.value = cfg.serverUrl || ${JSON.stringify(cleanOrigin)};
  tokenInput.value = cfg.extensionToken || ${JSON.stringify(extensionToken)};
  rangeSelect.value = cfg.syncRange || 'server';
  freqSelect.value = String(cfg.frequencyMinutes || 15);
  windowCountSelect.value = String(Math.max(1, Math.min(15, Math.round(Number(cfg.scraperWindowCount) || ${defaultWindowCount}))));
  autoCheckbox.checked = cfg.autoEnabled !== false;

  if (cfg.syncState === 'running' && cfg.syncProgress) {
    statusEl.textContent = cfg.syncProgress;
  } else if (cfg.lastError) {
    statusEl.textContent = 'ข้อผิดพลาดล่าสุด: ' + cfg.lastError;
  } else if (cfg.lastSyncSummary) {
    statusEl.textContent = cfg.lastSyncSummary;
  }
  renderMeta(cfg);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.scraperWindowCount && changes.scraperWindowCount.newValue) {
      windowCountSelect.value = String(Math.max(1, Math.min(15, Math.round(Number(changes.scraperWindowCount.newValue) || ${defaultWindowCount}))));
    }
    if (changes.syncProgress && changes.syncProgress.newValue) {
      statusEl.textContent = changes.syncProgress.newValue;
    } else if (changes.lastError && changes.lastError.newValue) {
      statusEl.textContent = 'ข้อผิดพลาด: ' + changes.lastError.newValue;
    } else if (changes.lastSyncSummary && changes.lastSyncSummary.newValue && (!changes.syncState || changes.syncState.newValue === 'idle')) {
      statusEl.textContent = changes.lastSyncSummary.newValue;
    }
    chrome.storage.local
      .get(['autoEnabled', 'frequencyMinutes', 'scraperWindowCount', 'lastSyncAt', 'nextSyncAt', 'lastSyncSummary', 'lastError'])
      .then(renderMeta);
  });

  document.getElementById('saveBtn').addEventListener('click', () => {
    const selectedWindows = Math.max(1, Math.min(15, Math.round(Number(windowCountSelect.value) || ${defaultWindowCount})));
    chrome.runtime.sendMessage(
      {
        type: 'UPDATE_CONFIG',
        config: {
          serverUrl: serverInput.value.trim().replace(/\\/+$/, '') || ${JSON.stringify(cleanOrigin)},
          extensionToken: tokenInput.value.trim() || ${JSON.stringify(extensionToken)},
          syncRange: rangeSelect.value || 'server',
          frequencyMinutes: Number(freqSelect.value) || 15,
          scraperWindowCount: selectedWindows,
          autoEnabled: autoCheckbox.checked
        }
      },
      () => {
        statusEl.textContent = autoCheckbox.checked
          ? 'บันทึกและเปิดใช้งาน Auto-Sync (' + selectedWindows + ' จอ) แล้ว'
          : 'บันทึกการตั้งค่า (' + selectedWindows + ' จอ · Auto-Sync ปิดอยู่) แล้ว';
      }
    );
  });

  document.getElementById('scrapeTabBtn').addEventListener('click', async () => {
    const selectedRange = rangeSelect.value || 'server';
    const selectedWindows = Math.max(1, Math.min(15, Math.round(Number(windowCountSelect.value) || ${defaultWindowCount})));
    statusEl.textContent = 'กำลังเริ่มดึงข้อมูลและเจาะคอมเมนต์ทุกโพสต์ (' + selectedWindows + ' จอ)...';
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id || !tab.url || !tab.url.includes('facebook.com/')) {
      statusEl.textContent = 'กรุณาเปิดหน้ากลุ่มหรือเพจ Facebook ก่อนกดดึงข้อมูล';
      return;
    }
    chrome.runtime.sendMessage({ type: 'START_SYNC_TAB', tabId: tab.id, syncRange: selectedRange, scraperWindowCount: selectedWindows }, (resp) => {
      if (chrome.runtime.lastError) {
        statusEl.textContent = 'เกิดข้อผิดพลาด: ' + chrome.runtime.lastError.message;
      } else if (resp && resp.started) {
        statusEl.textContent = 'กำลังเลื่อนฟีดและเจาะคอมเมนต์ (' + selectedWindows + ' จอ) โดยไม่ข้ามโพสต์';
      }
    });
  });

  document.getElementById('syncAllBtn').addEventListener('click', () => {
    const selectedRange = rangeSelect.value || 'server';
    const selectedWindows = Math.max(1, Math.min(15, Math.round(Number(windowCountSelect.value) || ${defaultWindowCount})));
    statusEl.textContent = 'กำลังเริ่มซิงค์ทุกกลุ่ม (' + selectedWindows + ' จอทำงานพร้อมกัน)...';
    chrome.runtime.sendMessage({ type: 'START_SYNC_NOW', syncRange: selectedRange, scraperWindowCount: selectedWindows }, (resp) => {
      if (chrome.runtime.lastError) {
        statusEl.textContent = 'ไม่สามารถสั่งเริ่มซิงค์ได้: ' + chrome.runtime.lastError.message;
      } else if (resp && resp.started) {
        statusEl.textContent = 'เริ่มซิงค์ทุกกลุ่ม (' + selectedWindows + ' จอ) แล้ว (ทำงานต่อเนื่องแม้ปิดหน้าต่างนี้)';
      }
    });
  });
});
`;

  const bridgeJs = `// G-PLUS Web App <-> Extension Command Bridge (v2.2.21)
(function () {
  if (
    window.location.hostname === 'aistudio.google.com' &&
    !(document.title || '').includes('G-PLUS')
  ) {
    return;
  }

  const BRIDGE_INSTANCE_ID =
    'gplus_bridge_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  window.__GPLUS_BRIDGE_ACTIVE_ID__ = BRIDGE_INSTANCE_ID;

  let pendingConfigResolvers = [];

  function isGplusFrame() {
    return (document.title || '').includes('G-PLUS');
  }

  function isBridgeInstanceActive() {
    if (window.__GPLUS_BRIDGE_ACTIVE_ID__ !== BRIDGE_INSTANCE_ID) return false;
    try {
      return typeof chrome !== 'undefined' && Boolean(chrome.runtime && chrome.runtime.id);
    } catch (_e) {
      return false;
    }
  }

  function teardownStaleListeners() {
    try {
      window.removeEventListener('message', onWindowMessage);
    } catch (_e) {}
    try {
      if (chrome && chrome.storage && chrome.storage.onChanged && onStorageChanged) {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      }
    } catch (_e) {}
    try {
      if (chrome && chrome.runtime && chrome.runtime.onMessage && onRuntimeMessage) {
        chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      }
    } catch (_e) {}
  }

  function syncOriginWithBackground(extensionToken, scraperWindowCount, onSynced) {
    if (!isBridgeInstanceActive()) {
      teardownStaleListeners();
      return;
    }
    if (!isGplusFrame()) {
      if (typeof onSynced === 'function') onSynced();
      return;
    }
    try {
      const payload = {
        type: extensionToken ? 'BRIDGE_SYNC_CONFIG' : 'BRIDGE_SYNC_ORIGIN',
        serverUrl: window.location.origin
      };
      if (extensionToken) payload.extensionToken = extensionToken;
      if (typeof scraperWindowCount === 'number' && Number.isFinite(scraperWindowCount)) {
        payload.scraperWindowCount = scraperWindowCount;
      }
      chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
        if (typeof onSynced === 'function') onSynced();
      });
    } catch (_e) {
      if (typeof onSynced === 'function') onSynced();
    }
  }

  function requestFreshTokenFromWebApp() {
    if (!isGplusFrame() || !isBridgeInstanceActive()) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingConfigResolvers = pendingConfigResolvers.filter((fn) => fn !== done);
        resolve(null);
      }, 1600);
      const done = (token) => {
        clearTimeout(timer);
        resolve(token || null);
      };
      pendingConfigResolvers.push(done);
      try {
        window.postMessage(
          { source: 'GPLUS_EXTENSION_BRIDGE', type: 'REQUEST_CONFIG_REFRESH' },
          window.location.origin
        );
      } catch (_e) {
        clearTimeout(timer);
        pendingConfigResolvers = pendingConfigResolvers.filter((fn) => fn !== done);
        resolve(null);
      }
    });
  }

  function emitBridgePayload(payload) {
    if (window.__GPLUS_BRIDGE_ACTIVE_ID__ !== BRIDGE_INSTANCE_ID) return;
    window.postMessage(
      {
        source: 'GPLUS_EXTENSION_BRIDGE',
        type: 'BRIDGE_STATE',
        payload
      },
      window.location.origin
    );
  }

  function postBridgeState(verifyServer = false) {
    if (!isBridgeInstanceActive()) {
      teardownStaleListeners();
      return;
    }
    try {
      chrome.runtime.sendMessage(
        { type: 'GET_CONNECTION_DIAGNOSTICS', verifyServer: Boolean(verifyServer) },
        (diag) => {
          if (!isBridgeInstanceActive()) {
            teardownStaleListeners();
            return;
          }
          if (!chrome.runtime.lastError && diag && diag.ok) {
            emitBridgePayload({
              connected: true,
              version: diag.version || '2.2.21',
              serverUrl: diag.serverUrl || null,
              hasToken: Boolean(diag.hasToken),
              tokenTail: diag.tokenTail || null,
              tokenFingerprint: diag.tokenFingerprint || null,
              serverVerifiedOk:
                typeof diag.serverVerifiedOk === 'boolean' ? diag.serverVerifiedOk : null,
              serverVerifyError: diag.serverVerifyError || null,
              syncState: diag.syncState || 'idle',
              syncProgress: diag.syncProgress || '',
              lastSyncAt: diag.lastSyncAt || null,
              lastSyncSummary: diag.lastSyncSummary || null,
              lastError: diag.lastError || null,
              manualCommentActiveCount: Number(diag.manualCommentActiveCount) || 0,
              manualCommentProgress: diag.manualCommentProgress || '',
              lastManualCommentAt: diag.lastManualCommentAt || null,
              lastManualCommentSummary: diag.lastManualCommentSummary || null,
              lastManualCommentError: diag.lastManualCommentError || null,
              autoEnabled: diag.autoEnabled !== false,
              frequencyMinutes: Number(diag.frequencyMinutes) || 15,
              scraperWindowCount: Number(diag.scraperWindowCount) || ${defaultWindowCount}
            });
            return;
          }
          chrome.storage.local
            .get([
              'syncState',
              'syncProgress',
              'lastSyncAt',
              'lastSyncSummary',
              'lastError',
              'manualCommentActiveCount',
              'manualCommentProgress',
              'lastManualCommentAt',
              'lastManualCommentSummary',
              'lastManualCommentError',
              'autoEnabled',
              'frequencyMinutes',
              'scraperWindowCount',
              'serverUrl'
            ])
            .then((state) => {
              emitBridgePayload({
                connected: true,
                version: '2.2.21',
                serverUrl: state.serverUrl || null,
                syncState: state.syncState || 'idle',
                syncProgress: state.syncProgress || '',
                lastSyncAt: state.lastSyncAt || null,
                lastSyncSummary: state.lastSyncSummary || null,
                lastError: state.lastError || null,
                manualCommentActiveCount: Number(state.manualCommentActiveCount) || 0,
                manualCommentProgress: state.manualCommentProgress || '',
                lastManualCommentAt: state.lastManualCommentAt || null,
                lastManualCommentSummary: state.lastManualCommentSummary || null,
                lastManualCommentError: state.lastManualCommentError || null,
                autoEnabled: state.autoEnabled !== false,
                frequencyMinutes: Number(state.frequencyMinutes) || 15,
                scraperWindowCount: Number(state.scraperWindowCount) || ${defaultWindowCount}
              });
            })
            .catch(() => {});
        }
      );
    } catch (_e) {}
  }

  function onRuntimeMessage(msg, _sender, sendResponse) {
    if (!isBridgeInstanceActive()) {
      teardownStaleListeners();
      return false;
    }
    if (!msg || msg.type !== 'PROXY_API_FETCH') return false;
    if (!isGplusFrame() && window.location.origin !== msg.targetOrigin) {
      return false;
    }

    const runFetch = async (tokenToUse) => {
      const headers = { 'X-Extension-Token': tokenToUse || '' };
      if (msg.body) headers['Content-Type'] = 'application/json';
      const timeoutMs =
        msg.apiPath && String(msg.apiPath).startsWith('/api/ingest')
          ? 45000
          : msg.apiPath && String(msg.apiPath).startsWith('/api/extension/report-failure')
            ? 10000
            : 28000;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(msg.apiPath, {
          method: msg.method || 'GET',
          credentials: 'include',
          headers,
          body: msg.body || undefined,
          signal: controller.signal
        });
        const ct = res.headers.get('content-type') || '';
        const text = await res.text();
        return { res, ct, text };
      } finally {
        clearTimeout(timer);
      }
    };

    (async () => {
      try {
        let activeToken = msg.extensionToken || '';
        let refreshedToken = null;
        let result = await runFetch(activeToken);

        if (result.res.status === 401 && isGplusFrame()) {
          const fresh = await requestFreshTokenFromWebApp();
          if (fresh && fresh !== activeToken) {
            activeToken = fresh;
            refreshedToken = fresh;
            result = await runFetch(activeToken);
          }
        }

        sendResponse({
          ok: result.res.ok,
          status: result.res.status,
          ct: result.ct,
          text: result.text,
          origin: window.location.origin,
          isGplusFrame: isGplusFrame(),
          refreshedToken
        });
      } catch (err) {
        sendResponse({
          ok: false,
          status: 0,
          ct: '',
          text: '',
          error: err && err.message ? err.message : 'fetch failed',
          origin: window.location.origin,
          isGplusFrame: isGplusFrame()
        });
      }
    })();
    return true;
  }

  try {
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
  } catch (_e) {}

  function postCommandFailureIfNoNewBridge(requestId) {
    setTimeout(() => {
      if (window.__GPLUS_BRIDGE_ACTIVE_ID__ !== BRIDGE_INSTANCE_ID) return;
      window.postMessage(
        {
          source: 'GPLUS_EXTENSION_BRIDGE',
          type: 'CMD_ACK',
          requestId: requestId || null,
          ok: false,
          error: 'ส่วนขยายถูก Reload หรืออัปเดต กรุณารีเฟรชหน้าเว็บ (F5) 1 ครั้ง'
        },
        window.location.origin
      );
    }, 150);
  }

  function onWindowMessage(event) {
    if (event.source !== window || !event.data || event.data.source !== 'GPLUS_WEB_APP') return;
    if (window.__GPLUS_BRIDGE_ACTIVE_ID__ !== BRIDGE_INSTANCE_ID) {
      teardownStaleListeners();
      return;
    }
    const msg = event.data;
    if (!isBridgeInstanceActive()) {
      teardownStaleListeners();
      if (msg.type === 'CMD_SYNC_ALL' || msg.type === 'CMD_SYNC_GROUP' || msg.type === 'CMD_SYNC_WATCHLIST') {
        postCommandFailureIfNoNewBridge(msg.requestId);
      }
      return;
    }
    if (msg.type === 'SYNC_BRIDGE_CONFIG') {
      const tok = typeof msg.extensionToken === 'string' ? msg.extensionToken.trim() : '';
      const winCount =
        typeof msg.scraperWindowCount === 'number' && Number.isFinite(msg.scraperWindowCount)
          ? msg.scraperWindowCount
          : undefined;
      if (tok || winCount !== undefined) {
        syncOriginWithBackground(tok || undefined, winCount, () => {
          postBridgeState(true);
        });
        if (tok) {
          const resolvers = pendingConfigResolvers.splice(0, pendingConfigResolvers.length);
          for (const resolveFn of resolvers) {
            resolveFn(tok);
          }
        }
      }
      return;
    }
    if (msg.type === 'PING_EXTENSION') {
      const verify = Boolean(msg.verifyServer);
      syncOriginWithBackground(undefined, undefined, () => {
        postBridgeState(verify);
      });
      return;
    }
    if (msg.type === 'CMD_CLEAR_ERROR') {
      try {
        chrome.runtime.sendMessage({ type: 'CLEAR_LAST_ERROR' }, () => {
          void chrome.runtime.lastError;
          postBridgeState(false);
        });
      } catch (_e) {
        teardownStaleListeners();
      }
      return;
    }
    if (msg.type === 'CMD_SYNC_ALL') {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'START_SYNC_NOW',
            syncWindow: msg.syncWindow || null,
            targetGroupId: msg.targetGroupId || null,
            scraperWindowCount: msg.scraperWindowCount || null
          },
          (resp) => {
            const errMsg = chrome.runtime.lastError
              ? chrome.runtime.lastError.message
              : (resp && resp.error) || null;
            window.postMessage(
              {
                source: 'GPLUS_EXTENSION_BRIDGE',
                type: 'CMD_ACK',
                requestId: msg.requestId || null,
                ok: Boolean(!chrome.runtime.lastError && resp && resp.started),
                error: errMsg
              },
              window.location.origin
            );
            postBridgeState();
          }
        );
      } catch (_e) {
        teardownStaleListeners();
        postCommandFailureIfNoNewBridge(msg.requestId);
      }
      return;
    }
    if (msg.type === 'CMD_SYNC_GROUP' && msg.groupId) {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'START_SYNC_GROUP',
            groupId: String(msg.groupId),
            syncWindow: msg.syncWindow || null,
            scraperWindowCount: msg.scraperWindowCount || null
          },
          (resp) => {
            const errMsg = chrome.runtime.lastError
              ? chrome.runtime.lastError.message
              : (resp && resp.error) || null;
            window.postMessage(
              {
                source: 'GPLUS_EXTENSION_BRIDGE',
                type: 'CMD_ACK',
                requestId: msg.requestId || null,
                ok: Boolean(!chrome.runtime.lastError && resp && resp.started),
                error: errMsg
              },
              window.location.origin
            );
            postBridgeState();
          }
        );
      } catch (_e) {
        teardownStaleListeners();
        postCommandFailureIfNoNewBridge(msg.requestId);
      }
      return;
    }
    if (msg.type === 'CMD_SYNC_WATCHLIST') {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'START_SYNC_WATCHLIST',
            postId: msg.postId ? String(msg.postId) : null,
            includeAny: Boolean(msg.includeAny && msg.postId),
            scraperWindowCount: msg.scraperWindowCount || null
          },
          (resp) => {
            const errMsg = chrome.runtime.lastError
              ? chrome.runtime.lastError.message
              : (resp && resp.error) || null;
            window.postMessage(
              {
                source: 'GPLUS_EXTENSION_BRIDGE',
                type: 'CMD_ACK',
                requestId: msg.requestId || null,
                ok: Boolean(!chrome.runtime.lastError && resp && resp.started),
                error: errMsg
              },
              window.location.origin
            );
            postBridgeState();
          }
        );
      } catch (_e) {
        teardownStaleListeners();
        postCommandFailureIfNoNewBridge(msg.requestId);
      }
    }
  }

  window.addEventListener('message', onWindowMessage);

  const BRIDGE_VISIBLE_STORAGE_KEYS = [
    'syncState',
    'syncProgress',
    'lastSyncAt',
    'lastSyncSummary',
    'lastError',
    'manualCommentActiveCount',
    'manualCommentProgress',
    'lastManualCommentAt',
    'lastManualCommentSummary',
    'lastManualCommentError',
    'autoEnabled',
    'frequencyMinutes',
    'scraperWindowCount',
    'serverUrl',
    'extensionToken'
  ];

  function onStorageChanged(changes, area) {
    if (!isBridgeInstanceActive()) {
      teardownStaleListeners();
      return;
    }
    if (area !== 'local' || !changes) return;
    const hasVisibleChange = BRIDGE_VISIBLE_STORAGE_KEYS.some((key) => key in changes);
    if (hasVisibleChange) {
      postBridgeState();
    }
  }

  try {
    chrome.storage.onChanged.addListener(onStorageChanged);
  } catch (_e) {}

  syncOriginWithBackground(undefined, undefined, () => {
    postBridgeState();
  });
})();
`;

  return [
    {
      filename: 'manifest.json',
      language: 'json',
      description: 'Manifest V3 permission and content-script configuration (v2.2.21)',
      content: manifestJson,
    },
    {
      filename: 'background.js',
      language: 'javascript',
      description: 'Auto-Sync v2.2.21 with protected manual comment-only metadata, isolated parallel windows, post/comment completeness audits, and configurable 1-15 concurrent windows',
      content: backgroundJs,
    },
    {
      filename: 'content.js',
      language: 'javascript',
      description: 'v2.2.21 Facebook DOM extractor with private-group post fix, unhydrated nested reply capture, portal menu reuse cooldown, and completeness verification',
      content: contentJs,
    },
    {
      filename: 'popup.html',
      language: 'html',
      description: 'Extension popup UI with Filter Range & Window Count (1-15) selectors, Auto-Sync toggle, live progress & manual sync trigger',
      content: popupHtml,
    },
    {
      filename: 'popup.js',
      language: 'javascript',
      description: 'Popup controller with Filter Range & Window Count (1-15) selection, dynamic injection, auto-scroll retry & live progress listener',
      content: popupJs,
    },
    {
      filename: 'bridge.js',
      language: 'javascript',
      description: 'Web-to-Extension command bridge forwarding active filters, window count, parallel manual comment status & automatic token synchronization (v2.2.21)',
      content: bridgeJs,
    },
  ];
}

export async function buildExtensionZipBuffer(
  serverOrigin: string,
  extensionToken: string,
  defaultScraperWindowCount = 3
): Promise<Buffer> {
  const zip = new JSZip();
  const files = getExtensionFiles(serverOrigin, extensionToken, defaultScraperWindowCount);
  for (const file of files) {
    zip.file(file.filename, file.content);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
