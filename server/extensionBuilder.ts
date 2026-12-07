import JSZip from 'jszip';

export interface ExtensionFileEntry {
  filename: string;
  language: string;
  description: string;
  content: string;
}

export function getExtensionFiles(serverOrigin: string, extensionToken: string): ExtensionFileEntry[] {
  const cleanOrigin = serverOrigin.replace(/\/+$/, '');

  const hostPermissions = Array.from(
    new Set([
      'https://www.facebook.com/*',
      'https://web.facebook.com/*',
      'https://m.facebook.com/*',
      'https://aistudio.google.com/*',
      'https://*.run.app/*',
      'https://*.vercel.app/*',
      'https://*.usercontent.goog/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
      `${cleanOrigin}/*`,
    ])
  );

  const bridgeMatches = Array.from(
    new Set([
      'https://*.run.app/*',
      'https://*.vercel.app/*',
      'https://*.usercontent.goog/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
      `${cleanOrigin}/*`,
    ])
  );

  const manifestJson = JSON.stringify(
    {
      manifest_version: 3,
      name: 'G-PLUS Facebook Group Collector',
      version: '2.1.3',
      description:
        'ดึงโพสต์ คอมเมนต์ และคอมเมนต์ตอบกลับทุกระดับครบตามช่วงที่ฟิวเตอร์ แบบทำงานขนานความเร็วสูง ไม่ดึงโพสต์ที่ครบแล้วซ้ำ',
      permissions: ['storage', 'alarms', 'tabs', 'scripting', 'windows'],
      host_permissions: hostPermissions,
      background: {
        service_worker: 'background.js',
      },
      action: {
        default_popup: 'popup.html',
        default_title: 'G-PLUS Collector v2.1.3',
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

  const backgroundJs = `// G-PLUS Background Scheduler (Manifest V3 - v2.1.3)
const DEFAULT_CONFIG = {
  serverUrl: ${JSON.stringify(cleanOrigin)},
  extensionToken: ${JSON.stringify(extensionToken)},
  frequencyMinutes: 15,
  historyDays: 15,
  autoEnabled: true
};

const SYNC_STALE_MS = 90 * 60 * 1000;
let isSyncRunning = false;
let syncStartedAtMs = 0;

// Clear any stale 'running' state left in storage if MV3 Service Worker restarted mid-sync
chrome.storage.local
  .get(['syncState'])
  .then((s) => {
    if (s && s.syncState === 'running' && !isSyncRunning) {
      return chrome.storage.local.set({ syncState: 'idle', syncProgress: '' });
    }
  })
  .catch(() => {});

async function getConfig() {
  const stored = await chrome.storage.local.get([
    'serverUrl',
    'extensionToken',
    'frequencyMinutes',
    'historyDays',
    'autoEnabled'
  ]);
  return {
    serverUrl: (stored.serverUrl || DEFAULT_CONFIG.serverUrl).replace(/\\/+$/, ''),
    extensionToken: stored.extensionToken || DEFAULT_CONFIG.extensionToken,
    frequencyMinutes: Number(stored.frequencyMinutes) || DEFAULT_CONFIG.frequencyMinutes,
    historyDays: Math.max(1, Math.min(3650, Number(stored.historyDays) || DEFAULT_CONFIG.historyDays)),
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

chrome.runtime.onInstalled.addListener(async (details) => {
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
  const cfg = await getConfig();
  await chrome.storage.local.set({ syncState: 'idle', syncProgress: '' });
  setupAlarm(cfg.autoEnabled);
  if (cfg.autoEnabled) {
    setTimeout(() => {
      runScheduledSync(false).catch(() => {});
    }, 5000);
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'gplus-sync-alarm') {
    const cfg = await getConfig();
    if (cfg.autoEnabled) {
      await runScheduledSync(false);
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
      if (val.status === 413) {
        const err = new Error(parsed.error || 'HTTP 413');
        err.isHttpClientError = true;
        throw err;
      }
      return { handled: false };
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
        func: async (targetOrigin, reqPath, reqMethod, token, payloadStr) => {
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
          const res = await fetch(reqPath, {
            method: reqMethod,
            credentials: 'include',
            headers,
            body: payloadStr || undefined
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
        },
        args: [cfg.serverUrl, apiPath, method, cfg.extensionToken, bodyStr]
      });

      for (const frameRes of results || []) {
        const val = frameRes && frameRes.result;
        if (!val) continue;
        const outcome = await handleProxyResult(val, tab.id);
        if (outcome.handled) return outcome.data;
      }
    } catch (e) {
      if (e && e.isHttpClientError) throw e;
    }
  }

  if (sawTokenMismatch) {
    const tokenErr = new Error(
      'Extension Token ไม่ตรงกับเซิร์ฟเวอร์ กรุณารีเฟรชแท็บเว็บ G-PLUS (ที่ล็อกอินแล้ว) 1 ครั้ง หรือดาวน์โหลด Chrome Extension v2.1.3 ใหม่'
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

  try {
    const res = await fetch(fullUrl, {
      ...options,
      headers,
      credentials: 'include'
    });
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json();
      if (res.ok) return data;
      // Only treat 400/413/422 as fatal client errors; 401/403/404 fall through to open tab frame bridge
      const err = new Error(data.error || 'HTTP ' + res.status);
      err.isHttpClientError = res.status === 400 || res.status === 413 || res.status === 422;
      throw err;
    }
  } catch (err) {
    if (err && err.isHttpClientError) throw err;
  }

  return await fetchViaOpenTabFrame(cfg, apiPath, options);
}

async function fetchWithRetry(cfg, apiPath, options, maxRetries = 3) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await apiFetch(cfg, apiPath, options);
    } catch (err) {
      lastError = err;
      if (err && err.isHttpClientError) break;
    }
    if (attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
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
    console.error('Failed to report failure to G-PLUS:', e);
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
    func: () => typeof window.__gplusExtractGroupPosts === 'function' && window.__gplusVersion === '2.1.3'
  });
  const ready = check && check[0] && check[0].result;
  if (!ready) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
  }
}

async function waitInitialFeed(tabId, isSinglePost = false) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: async (singlePostMode) => {
      const deadline = Date.now() + (singlePostMode ? 14000 : 18000);
      let nudged = false;
      let firstSeenAt = 0;
      while (Date.now() < deadline) {
        const postEls = document.querySelectorAll(
          '[aria-posinset], [data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [data-ad-rendering-role="story_message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="multi_permalinks="]'
        );
        const hasDialog = Boolean(
          document.querySelector(
            '[role="dialog"] [data-ad-rendering-role="story_message"], [role="dialog"] a[href*="comment_id="], [role="dialog"] [aria-label*="ความคิดเห็น"], [role="dialog"] [aria-label*="Comment"]'
          )
        );
        const hasLogin = document.querySelector('form[action*="login"], input[name="pass"], #login_form');
        if (hasLogin) break;
        if (singlePostMode && (postEls.length >= 1 || hasDialog)) break;
        if (postEls.length >= 2 || hasDialog) break;
        if (postEls.length >= 1) {
          if (!firstSeenAt) firstSeenAt = Date.now();
          if (Date.now() - firstSeenAt >= 850) break;
        }
        if (!nudged && Date.now() > deadline - (singlePostMode ? 10000 : 12000)) {
          nudged = true;
          try {
            window.scrollBy(0, 320);
            window.dispatchEvent(new Event('scroll'));
          } catch (_e) {}
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      try {
        window.scrollTo(0, 0);
      } catch (_e) {}
      await new Promise((r) => setTimeout(r, singlePostMode ? 180 : 380));
    },
    args: [Boolean(isSinglePost)]
  });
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

async function runExpandRounds(tabId, maxRounds, allowModalToggle) {
  let lastProgressSig = '';
  let idleAfterClick = 0;
  let totalClickedAny = 0;
  let zeroWaitCount = 0;
  let prevClickedFilter = false;

  for (let expRound = 0; expRound < maxRounds; expRound++) {
    const expRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (allowToggle) =>
        window.__gplusExpandComments
          ? window.__gplusExpandComments(allowToggle)
          : { clicked: 0, sig: '', switchedFilter: false },
      args: [Boolean(allowModalToggle)]
    });
    const out = (expRes && expRes[0] && expRes[0].result) || { clicked: 0, sig: '', switchedFilter: false };
    const clickedCount = typeof out === 'number' ? out : Number(out.clicked) || 0;
    const sig = typeof out === 'object' && out ? String(out.sig || '') : '';
    const switchedFilter = Boolean(typeof out === 'object' && out && out.switchedFilter);

    if (clickedCount === 0) {
      if ((totalClickedAny > 0 || prevClickedFilter) && zeroWaitCount < 2) {
        zeroWaitCount++;
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      break;
    }

    zeroWaitCount = 0;
    prevClickedFilter = switchedFilter;
    totalClickedAny += clickedCount;
    if (sig && sig === lastProgressSig) {
      idleAfterClick++;
      if (idleAfterClick >= 4) break;
    } else {
      idleAfterClick = 0;
    }
    lastProgressSig = sig;
    await new Promise((r) => setTimeout(r, switchedFilter ? 850 : 560));
  }
  return totalClickedAny;
}

async function navigateTabAndWait(tabId, targetUrl, timeoutMs = 20000) {
  let prevUrl = '';
  try {
    const existingTab = await chrome.tabs.get(tabId);
    prevUrl = (existingTab && existingTab.url) || '';
  } catch (_e) {
    throw new Error('No tab with id: ' + tabId);
  }

  const startedAt = Date.now();
  await new Promise((resolve) => {
    let resolved = false;
    let sawLoading = false;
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
      try {
        const t = await chrome.tabs.get(tabId);
        const curUrl = (t && t.url) || '';
        const isFbUrl = curUrl.includes('facebook.com/') && !curUrl.startsWith('about:');
        if (
          isFbUrl &&
          t.status === 'complete' &&
          (sawLoading || curUrl !== prevUrl || Date.now() - startedAt > 1200)
        ) {
          done();
        }
      } catch (_e) {
        done();
      }
    };

    const listener = (updatedTabId, info, tab) => {
      if (updatedTabId !== tabId) return;
      if (info.status === 'loading' || (info.url && info.url !== prevUrl)) {
        sawLoading = true;
      }
      if (info.status === 'complete') {
        const curUrl = (tab && tab.url) || info.url || '';
        if (
          curUrl.includes('facebook.com/') &&
          !curUrl.startsWith('about:') &&
          (sawLoading || curUrl !== prevUrl || Date.now() - startedAt > 1200)
        ) {
          done();
        }
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url: targetUrl }).catch(() => done());
    pollTimer = setInterval(checkTabReady, 160);
    hardTimer = setTimeout(done, timeoutMs);
  });

  await new Promise((r) => setTimeout(r, 220));
}

function isDeepFetchablePostUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /^https:\\/\\/(?:www\\.|web\\.|m\\.)?facebook\\.com\\/.*(?:\\/posts\\/|\\/permalink\\/|permalink\\.php|story_fbid=|multi_permalinks=|\\/videos\\/|\\/reel\\/|\\/share\\/(?:p|r|v)\\/|\\/photo(?:\\.php)?|fbid=)/i.test(
    url
  );
}

function reconcilePostAndCommentTimestamps(post) {
  const comments = Array.isArray(post.comments) ? [...post.comments].sort(compareCommentsTimelineDesc) : [];
  let postedAt = post.postedAt;
  const postMs = Date.parse(postedAt);
  const postPrec = Number(post.timestampPrecision) || (post.hasParsedTimestamp ? 2 : 0);

  // If post only had a coarse relative hour ("7 ชั่วโมง") while earliest exact comment is <65m before it, clamp post before its first comment
  if (postPrec === 1 && !Number.isNaN(postMs) && comments.length > 0) {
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

async function fetchPostDeepComments(tabId, post) {
  if (!isDeepFetchablePostUrl(post.postUrl)) return null;
  await navigateTabAndWait(tabId, post.postUrl, 16000);
  await waitInitialFeed(tabId, true);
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
  let bestPost = post;
  let noNewScrollSteps = 0;

  for (let scrollStep = 0; scrollStep < 60; scrollStep++) {
    const expandClicked = await runExpandRounds(tabId, 60, true);

    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        if (window.__gplusHoverHydrate) window.__gplusHoverHydrate();
      }
    });
    await new Promise((r) => setTimeout(r, 120));

    const prevCmtSize = bestCommentsMap.size;
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        return {
          posts: window.__gplusExtractGroupPosts ? window.__gplusExtractGroupPosts() : []
        };
      }
    });

    const extracted = (results && results[0] && results[0].result) || { posts: [] };
    const found =
      (extracted.posts || []).find((x) => x.postId === post.postId) || (extracted.posts || [])[0];
    if (found) {
      for (const c of found.comments || []) {
        const merged = mergeScrapedComments([bestCommentsMap.get(c.commentId)].filter(Boolean), [c]);
        if (merged[0]) bestCommentsMap.set(c.commentId, merged[0]);
      }

      const prevPrec = Number(bestPost.timestampPrecision) || (bestPost.hasParsedTimestamp ? 2 : 0);
      const nextPrec = Number(found.timestampPrecision) || (found.hasParsedTimestamp ? 2 : 0);
      const useFoundTs =
        (found.hasParsedTimestamp && !bestPost.hasParsedTimestamp) ||
        nextPrec > prevPrec ||
        (nextPrec === prevPrec && found.hasParsedTimestamp && nextPrec >= 2);

      bestPost = {
        ...bestPost,
        postContent:
          found.postContent && found.postContent.length > (bestPost.postContent || '').length
            ? found.postContent
            : bestPost.postContent,
        authorName: !isPlaceholderAuthor(found.authorName) ? found.authorName : bestPost.authorName,
        authorUrl: found.authorUrl || bestPost.authorUrl,
        postedAt: useFoundTs ? found.postedAt : bestPost.postedAt,
        hasParsedTimestamp: Boolean(found.hasParsedTimestamp || bestPost.hasParsedTimestamp),
        timestampPrecision: Math.max(prevPrec, nextPrec),
        mediaUrls: Array.from(new Set([...(bestPost.mediaUrls || []), ...(found.mediaUrls || [])])).slice(0, 30),
        stickerUrls: Array.from(new Set([...(bestPost.stickerUrls || []), ...(found.stickerUrls || [])])).slice(0, 12),
        engagementMetrics: {
          likes: Math.max(bestPost.engagementMetrics?.likes || 0, found.engagementMetrics?.likes || 0),
          comments: Math.max(
            bestPost.engagementMetrics?.comments || 0,
            found.engagementMetrics?.comments || 0,
            bestCommentsMap.size
          ),
          shares: Math.max(bestPost.engagementMetrics?.shares || 0, found.engagementMetrics?.shares || 0)
        }
      };
    }

    const addedComments = bestCommentsMap.size - prevCmtSize;
    if (addedComments === 0 && expandClicked === 0) {
      noNewScrollSteps++;
    } else {
      noNewScrollSteps = 0;
    }

    const expectedTotal = bestPost.engagementMetrics ? Number(bestPost.engagementMetrics.comments) || 0 : 0;
    const stillHasExpandable = Boolean(found && found.hasUnexpandedComments);
    if (expectedTotal > 0 && bestCommentsMap.size >= expectedTotal && expandClicked === 0 && !stillHasExpandable) {
      break;
    }
    if (noNewScrollSteps >= 4) {
      break;
    }

    const scrollRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => (window.__gplusScrollStep ? window.__gplusScrollStep(true, false) : { moved: false })
    });
    const moved = Boolean(scrollRes && scrollRes[0] && scrollRes[0].result && scrollRes[0].result.moved);
    if (!moved && noNewScrollSteps >= 2 && expandClicked === 0) {
      break;
    }
    await new Promise((r) => setTimeout(r, moved ? 520 : 650));
  }

  return reconcilePostAndCommentTimestamps({
    ...bestPost,
    comments: Array.from(bestCommentsMap.values())
  });
}

async function ensureGroupNewestSort(tabId, isGroupTarget) {
  if (!isGroupTarget) return false;
  let switched = false;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const sortRes = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => (window.__gplusEnsureNewestFeedSort ? window.__gplusEnsureNewestFeedSort() : false)
      });
      const clicked = Boolean(sortRes && sortRes[0] && sortRes[0].result);
      if (!clicked) break;
      switched = true;
      await new Promise((r) => setTimeout(r, 850));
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

async function ingestPostsInChunks(cfg, groupId, groupName, posts) {
  let insertedTotal = 0;
  let updatedTotal = 0;
  const MAX_CHUNK_POSTS = 35;
  const MAX_CHUNK_BYTES = 1400000;

  let i = 0;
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

    const res = await fetchWithRetry(cfg, '/api/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'chrome_extension',
        groupId,
        groupName,
        posts: chunk
      })
    });
    insertedTotal += Number(res && res.inserted) || 0;
    updatedTotal += Number(res && res.updated) || 0;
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
  onProgress = null
) {
  const reportProgress = async (text) => {
    if (typeof onProgress === 'function') {
      await onProgress(text);
    } else {
      await chrome.storage.local.set({ syncProgress: text });
    }
  };

  await waitInitialFeed(tabId, false);
  await ensureContentScript(tabId);
  const switchedSort = await ensureGroupNewestSort(tabId, sourceKind !== 'page');
  if (switchedSort) {
    await waitInitialFeed(tabId, false);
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
  const maxScrollSteps =
    cutoffMs === 0 ? 1000 : Math.min(1000, Math.max(150, (Number(syncWindow.days) || 15) * 14));

  let resolvedGroupId = fallbackGroupId;
  let resolvedGroupName = fallbackGroupName;
  if (!resolvedGroupId) {
    try {
      const inspectRes = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => (window.__gplusInspectPage ? window.__gplusInspectPage() : null)
      });
      const url = inspectRes && inspectRes[0] && inspectRes[0].result && inspectRes[0].result.url;
      if (url) {
        const u = new URL(url);
        const gm = u.pathname.match(/\\/groups\\/([^/?#]+)/);
        if (gm && gm[1]) resolvedGroupId = gm[1];
        else if (u.pathname.includes('/profile.php') && u.searchParams.get('id')) {
          resolvedGroupId = u.searchParams.get('id');
        } else {
          const pm = u.pathname.match(/^\\/([^/?#]+)/);
          if (pm && pm[1] && pm[1] !== 'groups') resolvedGroupId = pm[1];
        }
      }
    } catch (_e) {}
  }

  const serverPostState = await fetchGroupSyncState(cfg, resolvedGroupId);

  const collectedMap = new Map();
  let nextArrivalOrder = 0;
  let lastScrollHeight = 0;
  let noDataWithMove = 0;
  let noDataNoMove = 0;

  for (let step = 0; step < maxScrollSteps; step++) {
    if (allowDeepPostNav) {
      // Fast feed pass: expand truncated post text + hover post/comment links so permalinks & timestamps hydrate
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
        await new Promise((r) => setTimeout(r, 150));
      }
    } else {
      const dialogRes = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => document.querySelectorAll('[role="dialog"]').length > 0
      });
      const hasAnyDialog = Boolean(dialogRes && dialogRes[0] && dialogRes[0].result);
      await runExpandRounds(tabId, 25, hasAnyDialog);
      await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          if (window.__gplusHoverHydrate) window.__gplusHoverHydrate();
        }
      });
      await new Promise((r) => setTimeout(r, 120));
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        return {
          posts: window.__gplusExtractGroupPosts ? window.__gplusExtractGroupPosts() : [],
          inspect: window.__gplusInspectPage ? window.__gplusInspectPage() : null,
          scrollHeight: document.body ? document.body.scrollHeight : 0
        };
      }
    });

    const extracted = (results && results[0] && results[0].result) || {
      posts: [],
      inspect: null,
      scrollHeight: 0
    };
    const batch = extracted.posts || [];
    const inspect = extracted.inspect;

    if (step === 0 && batch.length === 0 && inspect && inspect.isLoginWall) {
      throw new Error('กรุณาล็อกอินบัญชี Facebook ใน Chrome โปรไฟล์นี้ก่อนดึงข้อมูล');
    }

    const prevSize = collectedMap.size;
    let updatedExistingCount = 0;
    const batchOrdered = [...batch].sort((a, b) => (Number(a.feedOrder) || 0) - (Number(b.feedOrder) || 0));

    for (let idx = 0; idx < batchOrdered.length; idx++) {
      const p = batchOrdered[idx];
      if (!resolvedGroupId && p.groupId) resolvedGroupId = p.groupId;
      if (!resolvedGroupName && p.groupName) resolvedGroupName = p.groupName;

      // If a real permalink postId just hydrated for an earlier temporary fb_ hash of the same post, upgrade it in place
      if (p.postId && !String(p.postId).startsWith('fb_') && !collectedMap.has(p.postId)) {
        for (const [k, v] of collectedMap.entries()) {
          if (
            String(k).startsWith('fb_') &&
            (v.postContent || '').slice(0, 80) === (p.postContent || '').slice(0, 80) &&
            (v.postContent || '').length > 10
          ) {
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
        updatedExistingCount++;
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

        collectedMap.set(p.postId, {
          ...existing,
          ...p,
          arrivalOrder: existing.arrivalOrder,
          authorName: !isPlaceholderAuthor(p.authorName) ? p.authorName : existing.authorName,
          authorUrl: p.authorUrl || existing.authorUrl,
          postContent:
            p.postContent && p.postContent.length >= (existing.postContent || '').length
              ? p.postContent
              : existing.postContent,
          postedAt: useNewTs ? p.postedAt : existing.postedAt,
          hasParsedTimestamp: Boolean(p.hasParsedTimestamp || existing.hasParsedTimestamp),
          timestampPrecision: Math.max(prevPrec, nextPrec),
          hasUnexpandedComments: Boolean(p.hasUnexpandedComments || existing.hasUnexpandedComments),
          comments: mergedComments,
          mediaUrls: mergedMedia,
          stickerUrls: mergedStickers,
          stickerLabels: mergedStickerLabels,
          engagementMetrics: {
            likes: Math.max(existing.engagementMetrics?.likes || 0, p.engagementMetrics?.likes || 0),
            comments: Math.max(
              existing.engagementMetrics?.comments || 0,
              p.engagementMetrics?.comments || 0,
              mergedComments.length
            ),
            shares: Math.max(existing.engagementMetrics?.shares || 0, p.engagementMetrics?.shares || 0)
          }
        });
      }
    }

    // Track real DOM tail order (non-pinned posts) so bumped/featured posts don't cut off newer posts below
    const domOrderedNonPinned = Array.from(collectedMap.values())
      .filter((p) => p.hasParsedTimestamp && !p.isPinned)
      .sort((a, b) => (a.arrivalOrder || 0) - (b.arrivalOrder || 0));

    let bottomOldestMs = null;
    const tailSlice = domOrderedNonPinned.slice(-6);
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
      await reportProgress(progressPrefix + ' · พบ ' + collectedMap.size + ' โพสต์' + dateNote);
    }

    const reachedHistoryTarget =
      cutoffMs > 0 &&
      step >= 4 &&
      tailSlice.length >= 6 &&
      tailSlice.every((p) => {
        const t = Date.parse(p.postedAt);
        return !Number.isNaN(t) && t < cutoffMs;
      });
    if (reachedHistoryTarget) {
      break;
    }

    const scrollRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (isStalled) => {
        if (window.__gplusScrollStep) {
          return window.__gplusScrollStep(true, isStalled);
        }
        const jump = Math.max(550, Math.min(880, Math.round((window.innerHeight || 850) * 0.72)));
        const before = window.scrollY || 0;
        window.scrollBy({ top: jump, behavior: 'auto' });
        window.dispatchEvent(new Event('scroll'));
        return { moved: (window.scrollY || 0) > before + 5, mode: 'window' };
      },
      args: [noDataWithMove > 0 || noDataNoMove > 0]
    });
    const scrollInfo = (scrollRes && scrollRes[0] && scrollRes[0].result) || { moved: false };
    const curHeight = Number(extracted.scrollHeight) || 0;
    const madeDataProgress = collectedMap.size > prevSize || updatedExistingCount > 0 || curHeight > lastScrollHeight + 20;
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

    if (noDataNoMove >= 8 || noDataWithMove >= 22) {
      break;
    }

    await new Promise((r) => setTimeout(r, noDataWithMove > 0 || noDataNoMove > 0 ? 1200 : 700));
  }

  let allPosts = Array.from(collectedMap.values())
    .map((p) =>
      reconcilePostAndCommentTimestamps({
        ...p,
        groupId: resolvedGroupId || p.groupId,
        groupName: resolvedGroupName || p.groupName
      })
    )
    .sort(comparePostsTimelineDesc);

  if (allPosts.length === 0) {
    return await fetchWithRetry(cfg, '/api/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'chrome_extension',
        groupId: resolvedGroupId,
        groupName: resolvedGroupName,
        allowEmpty: true,
        posts: []
      })
    });
  }

  let insertedTotal = 0;
  let updatedTotal = 0;

  // Flush discovered feed posts immediately so data shows up while deep comment pass runs
  const initialFlush = await ingestPostsInChunks(cfg, resolvedGroupId, resolvedGroupName, allPosts);
  insertedTotal += initialFlush.inserted;
  updatedTotal += initialFlush.updated;

  // Uncapped Deep Comment & Timestamp Recovery Pass:
  // Fetches 100% of incomplete posts within the filtered range, skipping posts already complete on server
  if (allowDeepPostNav && allPosts.length > 0) {
    let skippedAlreadyComplete = 0;
    const deepTargets = allPosts
      .filter((p) => {
        const ts = Date.parse(p.postedAt);
        const tolMs = (Number(p.timestampPrecision) || 0) >= 2 ? 3600000 : 86400000;
        const withinLower = cutoffMs === 0 || Number.isNaN(ts) || ts >= cutoffMs - tolMs;
        const withinUpper = untilMs === 0 || Number.isNaN(ts) || ts <= untilMs + tolMs;
        if (!withinLower || !withinUpper) return false;

        const srv = serverPostState[p.postId];
        const expected = Math.max(
          p.engagementMetrics ? Number(p.engagementMetrics.comments) || 0 : 0,
          srv ? Number(srv.commentsCount) || 0 : 0
        );
        const capturedFeed = Array.isArray(p.comments) ? p.comments.length : 0;
        const alreadyCompleteOnServer = Boolean(
          srv &&
            Number(srv.timestampPrecision || 0) >= 2 &&
            Number(srv.capturedComments || 0) >= expected &&
            (!p.hasUnexpandedComments || (expected > 0 && Number(srv.capturedComments || 0) >= expected))
        );
        if (alreadyCompleteOnServer) {
          skippedAlreadyComplete++;
          return false;
        }

        const needsComments = expected > capturedFeed || (expected === 0 && Boolean(p.hasUnexpandedComments));
        const needsPreciseTime = !p.hasParsedTimestamp || (Number(p.timestampPrecision) || 0) < 2;
        return (needsComments || (expected > 0 && needsPreciseTime)) && isDeepFetchablePostUrl(p.postUrl);
      })
      .sort((a, b) => {
        const gapA = Math.max(0, (a.engagementMetrics?.comments || 0) - (a.comments?.length || 0));
        const gapB = Math.max(0, (b.engagementMetrics?.comments || 0) - (b.comments?.length || 0));
        if (gapB !== gapA) return gapB - gapA;
        return comparePostsTimelineDesc(a, b);
      });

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
      const skipNote = skippedAlreadyComplete > 0 ? ' · ข้ามที่ครบแล้ว ' + skippedAlreadyComplete : '';

      const runDeepWorker = async (workerTabId) => {
        while (nextTargetIdx < deepTargets.length) {
          const idx = nextTargetIdx++;
          const target = deepTargets[idx];
          try {
            const enriched = await fetchPostDeepComments(workerTabId, target);
            if (enriched) {
              const reconciled = reconcilePostAndCommentTimestamps(enriched);
              allPosts = allPosts.map((p) => (p.postId === target.postId ? reconciled : p));
              deepUpdatedBuffer.push(reconciled);
            }
          } catch (deepErr) {
            const msg = (deepErr && deepErr.message) || '';
            if (msg.includes('No tab with id')) {
              break;
            }
          } finally {
            completedDeep++;
            if (progressPrefix) {
              await reportProgress(
                progressPrefix +
                  ' · เจาะคอมเมนต์ (' +
                  completedDeep +
                  '/' +
                  deepTargets.length +
                  ')' +
                  skipNote
              );
            }
          }

          if (deepUpdatedBuffer.length >= 10) {
            const batch = deepUpdatedBuffer.splice(0, deepUpdatedBuffer.length);
            const flush = await ingestPostsInChunks(cfg, resolvedGroupId, resolvedGroupName, batch);
            insertedTotal += flush.inserted;
            updatedTotal += flush.updated;
          }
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
  }

  return { inserted: insertedTotal, updated: updatedTotal, totalFound: allPosts.length };
}

async function createScraperTabSession(initialUrl = 'https://www.facebook.com/') {
  const extraTabs = [];
  const createEnsureTabs = (windowId, primaryTabId) => async (desiredCount) => {
    const targetCount = Math.max(1, Math.min(3, Number(desiredCount) || 1));
    const alive = [];
    for (const tid of [primaryTabId, ...extraTabs]) {
      if (await isTabAlive(tid)) alive.push(tid);
    }
    while (alive.length < targetCount) {
      const createOpts = windowId
        ? { windowId, url: 'about:blank', active: false }
        : { url: 'about:blank', active: false };
      const t = await chrome.tabs.create(createOpts);
      if (t && t.id) {
        extraTabs.push(t.id);
        alive.push(t.id);
      } else {
        break;
      }
    }
    return alive;
  };

  try {
    if (chrome.windows && chrome.windows.create) {
      const win = await chrome.windows.create({
        url: initialUrl,
        focused: false,
        width: 1280,
        height: 920,
        type: 'normal'
      });
      const tab = win && win.tabs && win.tabs[0];
      if (win && win.id && tab && tab.id) {
        return {
          tabId: tab.id,
          windowId: win.id,
          ensureTabs: createEnsureTabs(win.id, tab.id),
          cleanup: async () => {
            await chrome.windows.remove(win.id).catch(() => {});
          }
        };
      }
    }
  } catch (_e) {}

  const fallbackTab = await chrome.tabs.create({ url: initialUrl, active: false });
  return {
    tabId: fallbackTab.id,
    windowId: null,
    ensureTabs: createEnsureTabs(null, fallbackTab.id),
    cleanup: async () => {
      for (const tid of [fallbackTab.id, ...extraTabs]) {
        if (tid) await chrome.tabs.remove(tid).catch(() => {});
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
  onProgress = null
) {
  let targetUrl = group.url;
  if (group.sourceKind !== 'page' && targetUrl.includes('/groups/') && !targetUrl.includes('sorting_setting=')) {
    targetUrl = targetUrl.includes('?')
      ? targetUrl + '&sorting_setting=CHRONOLOGICAL'
      : targetUrl.replace(/\\/?$/, '/') + '?sorting_setting=CHRONOLOGICAL';
  }

  let ownedSession = null;
  let tabId = reusableTabId;
  if (!tabId || !(await isTabAlive(tabId))) {
    ownedSession = await createScraperTabSession(targetUrl);
    tabId = ownedSession.tabId;
  }

  try {
    await navigateTabAndWait(tabId, targetUrl, 18000);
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
      onProgress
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

async function runScheduledSync(forceAll = false, targetGroupId = null, overrideWindow = null) {
  if (isSyncRunning) {
    if (syncStartedAtMs && Date.now() - syncStartedAtMs > SYNC_STALE_MS) {
      isSyncRunning = false;
    } else {
      return { skipped: true };
    }
  }
  isSyncRunning = true;
  syncStartedAtMs = Date.now();

  const cfg = await getConfig();
  let totalInserted = 0;
  let totalUpdated = 0;
  let syncedCount = 0;
  let firstError = '';
  let scraperSession = null;

  try {
    await chrome.storage.local.set({
      syncState: 'running',
      syncProgress: 'กำลังตรวจสอบรายการกลุ่ม/เพจและช่วงเวลาที่กรอง...',
      lastError: ''
    });

    const data = await fetchWithRetry(cfg, '/api/extension/groups', { method: 'GET' });
    if (data.settings && data.settings.globalFrequencyMinutes) {
      cfg.frequencyMinutes = Number(data.settings.globalFrequencyMinutes) || cfg.frequencyMinutes;
    }
    const historyDays = Math.max(
      1,
      Math.min(3650, Number(data.settings && data.settings.historyDays) || cfg.historyDays || 15)
    );
    await chrome.storage.local.set({
      frequencyMinutes: cfg.frequencyMinutes,
      historyDays
    });

    const nowMs = Date.now();
    const syncAllReqMs =
      data.settings && data.settings.syncAllRequestedAt
        ? Date.parse(data.settings.syncAllRequestedAt)
        : 0;
    const serverWin = data.settings && data.settings.activeSyncWindow;
    const useServerWin = Boolean(
      serverWin && (forceAll || (syncAllReqMs && nowMs - syncAllReqMs <= 2 * 3600 * 1000))
    );
    const effectiveWindow = normalizeSyncWindow(
      overrideWindow || (useServerWin ? serverWin : null),
      historyDays
    );
    const effectiveTargetGroupId =
      targetGroupId ||
      (overrideWindow && overrideWindow.groupId) ||
      (useServerWin && serverWin && serverWin.groupId) ||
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

    const dueGroups = [...rawDueGroups].sort((a, b) => {
      const ta = a.lastScrapedAt ? Date.parse(a.lastScrapedAt) : 0;
      const tb = b.lastScrapedAt ? Date.parse(b.lastScrapedAt) : 0;
      return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb);
    });

    if (dueGroups.length === 0) {
      await chrome.storage.local.set({
        syncState: 'idle',
        syncProgress: '',
        nextSyncAt: new Date(Date.now() + cfg.frequencyMinutes * 60 * 1000).toISOString()
      });
      return { ok: true, syncedCount: 0, inserted: 0, updated: 0 };
    }

    scraperSession = await createScraperTabSession('https://www.facebook.com/');
    const workerTabs = await scraperSession.ensureTabs(Math.min(3, dueGroups.length === 1 ? 3 : dueGroups.length));

    let nextGroupIdx = 0;
    let finishedGroups = 0;
    let abortAllLogin = false;
    const workerStatuses = new Map();
    let lastProgressWriteMs = 0;

    const publishWorkerProgress = async (workerIdx, text, force = false) => {
      if (text) {
        workerStatuses.set(workerIdx, text);
      } else {
        workerStatuses.delete(workerIdx);
      }
      const nowTick = Date.now();
      if (!force && nowTick - lastProgressWriteMs < 350) return;
      lastProgressWriteMs = nowTick;
      const activeList = Array.from(workerStatuses.values()).slice(0, 3);
      const summary =
        dueGroups.length === 1
          ? activeList[0] || ''
          : 'เสร็จแล้ว ' +
            finishedGroups +
            '/' +
            dueGroups.length +
            ' [' +
            effectiveWindow.label +
            ']' +
            (activeList.length > 0 ? ' · ' + activeList.join(' | ') : '');
      await chrome.storage.local.set({ syncProgress: summary });
    };

    const runGroupWorker = async (workerIdx, initialTabId, extraDeepTabs) => {
      let currentTabId = initialTabId;
      while (!abortAllLogin && nextGroupIdx < dueGroups.length) {
        const i = nextGroupIdx++;
        const group = dueGroups[i];
        const prefix =
          dueGroups.length === 1
            ? group.name + ' [' + effectiveWindow.label + ']'
            : group.name;
        await publishWorkerProgress(workerIdx, prefix, true);

        let groupDone = false;
        for (let tabRetry = 0; tabRetry < 2 && !groupDone; tabRetry++) {
          if (!(await isTabAlive(currentTabId))) {
            const refreshed = await scraperSession.ensureTabs(workerTabs.length);
            currentTabId = refreshed[workerIdx] || refreshed[0];
          }

          try {
            const res = await withTimeout(
              scrapeTabAndIngest(
                cfg,
                group,
                effectiveWindow,
                prefix,
                currentTabId,
                extraDeepTabs,
                (msgText) => publishWorkerProgress(workerIdx, msgText, false)
              ),
              1800000,
              'หมดเวลาในการดึงข้อมูลกลุ่ม ' + group.name
            );
            totalInserted += Number(res && res.inserted) || 0;
            totalUpdated += Number(res && res.updated) || 0;
            syncedCount++;
            groupDone = true;
          } catch (err) {
            const msg = (err && err.message) || 'Scrape failed';
            if (tabRetry === 0 && msg.includes('No tab with id')) {
              const refreshed = await scraperSession.ensureTabs(workerTabs.length);
              currentTabId = refreshed[workerIdx] || refreshed[0];
              continue;
            }
            if (!firstError) firstError = msg;
            await reportFailure(cfg, group.groupId, group.name, msg);
            if (msg.includes('ล็อกอิน')) {
              await chrome.storage.local.set({ lastError: msg });
              abortAllLogin = true;
            }
            break;
          }
        }
        finishedGroups++;
        await publishWorkerProgress(workerIdx, '', true);
      }
    };

    if (dueGroups.length === 1) {
      await runGroupWorker(0, workerTabs[0], workerTabs.slice(1));
    } else {
      const parallelGroupWorkers = Math.min(3, dueGroups.length, workerTabs.length);
      await Promise.all(
        Array.from({ length: parallelGroupWorkers }, (_, wIdx) =>
          runGroupWorker(wIdx, workerTabs[wIdx], [])
        )
      );
    }

    await chrome.storage.local.set({
      syncState: 'idle',
      syncProgress: '',
      lastSyncAt: new Date().toISOString(),
      lastSyncSummary:
        'ซิงค์แล้ว ' +
        syncedCount +
        ' กลุ่ม (' +
        effectiveWindow.label +
        ': +ใหม่ ' +
        totalInserted +
        ' / อัปเดต ' +
        totalUpdated +
        ')',
      lastError: syncedCount === 0 && firstError ? firstError : '',
      nextSyncAt: new Date(Date.now() + cfg.frequencyMinutes * 60 * 1000).toISOString()
    });
    return {
      ok: syncedCount > 0 || !firstError,
      syncedCount,
      inserted: totalInserted,
      updated: totalUpdated,
      error: firstError || undefined
    };
  } catch (err) {
    await chrome.storage.local.set({
      syncState: 'idle',
      syncProgress: '',
      lastError: (err && err.message) || 'Sync error'
    });
    return { ok: false, error: (err && err.message) || 'Sync error' };
  } finally {
    if (scraperSession) {
      await scraperSession.cleanup();
    }
    isSyncRunning = false;
    syncStartedAtMs = 0;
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
    const tabId = sender && sender.tab && sender.tab.id ? sender.tab.id : null;
    const frameId = sender && typeof sender.frameId === 'number' ? sender.frameId : null;
    chrome.storage.local
      .get(['serverUrl', 'extensionToken'])
      .then((stored) => {
        const updates = { lastBridgeAt: Date.now() };
        if (tabId) updates.bridgeTabId = tabId;
        if (frameId !== null) updates.bridgeFrameId = frameId;
        if (liveOrigin && stored.serverUrl !== liveOrigin) {
          updates.serverUrl = liveOrigin;
        }
        if (liveToken && stored.extensionToken !== liveToken) {
          updates.extensionToken = liveToken;
        }
        return chrome.storage.local.set(updates);
      })
      .then(() => sendResponse({ ok: true, serverUrl: liveOrigin }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'UPDATE_CONFIG') {
    chrome.storage.local.set(msg.config).then(() => {
      setupAlarm(Boolean(msg.config.autoEnabled));
      if (msg.config.autoEnabled) {
        setTimeout(() => {
          runScheduledSync(false).catch(() => {});
        }, 2500);
      }
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg.type === 'START_SYNC_NOW') {
    if (isSyncRunning && (!syncStartedAtMs || Date.now() - syncStartedAtMs <= SYNC_STALE_MS)) {
      sendResponse({ ok: false, started: false, busy: true, error: 'กำลังดึงข้อมูลอยู่ในขณะนี้ กรุณารอสักครู่' });
      return false;
    }
    if (isSyncRunning) isSyncRunning = false;
    const overrideWin = msg.syncWindow || (msg.syncRange && msg.syncRange !== 'server' ? { range: msg.syncRange } : null);
    const targetGrp = msg.targetGroupId ? String(msg.targetGroupId) : null;
    runScheduledSync(true, targetGrp, overrideWin).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'START_SYNC_GROUP' && msg.groupId) {
    if (isSyncRunning && (!syncStartedAtMs || Date.now() - syncStartedAtMs <= SYNC_STALE_MS)) {
      sendResponse({ ok: false, started: false, busy: true, error: 'กำลังดึงข้อมูลอยู่ในขณะนี้ กรุณารอสักครู่' });
      return false;
    }
    if (isSyncRunning) isSyncRunning = false;
    const overrideWin = msg.syncWindow || null;
    runScheduledSync(true, String(msg.groupId), overrideWin).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'START_SYNC_TAB' && msg.tabId) {
    if (isSyncRunning && (!syncStartedAtMs || Date.now() - syncStartedAtMs <= SYNC_STALE_MS)) {
      sendResponse({ ok: false, started: false, busy: true, error: 'กำลังดึงข้อมูลอยู่ในขณะนี้ กรุณารอสักครู่' });
      return false;
    }
    isSyncRunning = true;
    syncStartedAtMs = Date.now();
    (async () => {
      const cfg = await getConfig();
      let days = Math.max(1, Math.min(3650, Number(cfg.historyDays) || 15));
      let serverWin = null;
      try {
        try {
          const settingsRes = await apiFetch(cfg, '/api/extension/groups', { method: 'GET' });
          if (settingsRes && settingsRes.settings) {
            if (settingsRes.settings.historyDays) {
              days = Math.max(1, Math.min(3650, Number(settingsRes.settings.historyDays) || days));
              await chrome.storage.local.set({ historyDays: days });
            }
            if (settingsRes.settings.activeSyncWindow) {
              serverWin = settingsRes.settings.activeSyncWindow;
            }
          }
        } catch (_e) {}

        const explicitWin =
          msg.syncRange && msg.syncRange !== 'server'
            ? { range: msg.syncRange }
            : serverWin;
        const syncWindow = normalizeSyncWindow(explicitWin, days);

        const tabInfo = await chrome.tabs.get(msg.tabId).catch(() => null);
        const tabUrl = (tabInfo && tabInfo.url) || '';
        const kind = tabUrl.includes('/groups/') ? 'group' : 'page';

        await chrome.storage.local.set({
          syncState: 'running',
          syncProgress: 'กำลังดึงโพสต์และคอมเมนต์ครบถ้วน (' + syncWindow.label + ') จากหน้านี้...',
          lastError: ''
        });
        const res = await scrapeTabHistory(
          cfg,
          msg.tabId,
          '',
          '',
          syncWindow,
          'กำลังดึงหน้าปัจจุบัน (' + syncWindow.label + ')',
          true,
          kind
        );
        await chrome.storage.local.set({
          syncState: 'idle',
          syncProgress: '',
          lastSyncAt: new Date().toISOString(),
          lastSyncSummary:
            'ดึงหน้านี้สำเร็จ (' +
            syncWindow.label +
            ': +ใหม่ ' +
            (res.inserted || 0) +
            ' / อัปเดต ' +
            (res.updated || 0) +
            ' จาก ' +
            (res.totalFound || 0) +
            ' โพสต์)'
        });
      } catch (err) {
        await chrome.storage.local.set({
          syncState: 'idle',
          syncProgress: '',
          lastError: (err && err.message) || 'ดึงข้อมูลหน้านี้ไม่สำเร็จ'
        });
      } finally {
        isSyncRunning = false;
        syncStartedAtMs = 0;
      }
    })();
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'RUN_SYNC_NOW') {
    runScheduledSync(true)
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
          'autoEnabled',
          'frequencyMinutes'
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
          version: '2.1.3',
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
          autoEnabled: stored.autoEnabled !== false,
          frequencyMinutes: Number(stored.frequencyMinutes) || 15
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

  const contentJs = `// G-PLUS Facebook Group & Page DOM Extractor v2.1.3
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
    const match = clean.match(/([0-9]+(?:\\.[0-9]+)?)\\s*([KkMm]|พัน|หมื่น|แสน)?/);
    if (!match) return 0;
    let val = parseFloat(match[1]);
    const unit = match[2];
    if (unit === 'K' || unit === 'k' || unit === 'พัน') val *= 1000;
    if (unit === 'หมื่น') val *= 10000;
    if (unit === 'แสน') val *= 100000;
    if (unit === 'M' || unit === 'm') val *= 1000000;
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
    const text = cleaned
      .replace(/^(?:เมื่อ|ประมาณ|โพสต์เมื่อ|แสดงความคิดเห็นเมื่อ|ตอบกลับเมื่อ|แก้ไขล่าสุด|posted\\s+on|commented\\s+on)\\s+/i, '')
      .trim();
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
      const d = new Date(now);
      const t = parseTimePart(text);
      if (t.found) d.setHours(t.h, t.min, 0, 0);
      return { iso: d.toISOString(), precision: t.found ? 3 : 1 };
    }

    if (/^(?:เมื่อวาน(?:นี้)?|yesterday)/i.test(text)) {
      const d = new Date(now - 86400 * 1000);
      const t = parseTimePart(text);
      if (t.found) d.setHours(t.h, t.min, 0, 0);
      return { iso: d.toISOString(), precision: t.found ? 3 : 2 };
    }

    const thDateMatch = text.match(
      /(\\d{1,2})\\s+(มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม|ม\\.ค\\.|ก\\.พ\\.|มี\\.ค\\.|เม\\.ย\\.|พ\\.ค\\.|มิ\\.ย\\.|ก\\.ค\\.|ส\\.ค\\.|ก\\.ย\\.|ต\\.ค\\.|พ\\.ย\\.|ธ\\.ค\\.|มค|กพ|มีค|เมย|พค|มิย|กค|สค|กย|ตค|พย|ธค)(?:\\s*(?:ค\\.ศ\\.|พ\\.ศ\\.)?\\s*(\\d{2,4})(?!\\s*[:.]\\d{2}))?/
    );
    if (thDateMatch) {
      const day = parseInt(thDateMatch[1], 10);
      const month = THAI_MONTHS[thDateMatch[2]];
      let year = new Date().getFullYear();
      if (thDateMatch[3]) {
        year = parseInt(thDateMatch[3], 10);
        if (year < 100) year += 2500;
        if (year >= 2400) year -= 543;
      }
      const t = parseTimePart(text);
      const candidate = new Date(year, month, day, t.h, t.min, 0, 0);
      if (!thDateMatch[3] && candidate.getTime() > now + 2 * 86400 * 1000) {
        candidate.setFullYear(year - 1);
      }
      if (!Number.isNaN(candidate.getTime())) {
        return { iso: candidate.toISOString(), precision: t.found ? 3 : 2 };
      }
    }

    const enMatch1 = text.match(
      /(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?/i
    );
    const enMatch2 = text.match(
      /(\\d{1,2})\\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:,?\\s+(\\d{4}))?/i
    );
    if (enMatch1 || enMatch2) {
      const mName = (enMatch1 ? enMatch1[1] : enMatch2[2]).toLowerCase();
      const day = parseInt(enMatch1 ? enMatch1[2] : enMatch2[1], 10);
      const yrStr = enMatch1 ? enMatch1[3] : enMatch2[3];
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
      el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, cancelable: false, view: window }));
      if (typeof el.focus === 'function') {
        try {
          el.focus({ preventScroll: true });
        } catch (_e) {}
      }
    } catch (_e) {}
  }

  function hoverHydrateMetadata() {
    const scope =
      getOpenPostDialogs().slice(-1)[0] ||
      document.querySelector('[role="main"]') ||
      document.body;
    if (!scope || !scope.querySelectorAll) return 0;
    let touched = 0;
    const candidates = Array.from(
      scope.querySelectorAll(
        'a[href="#"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="comment_id="], a[href*="reply_comment_id="], a[href*="comment_id%3D"], a[href*="reply_comment_id%3D"], a[role="link"]'
      )
    );
    for (const a of candidates) {
      if (touched >= 250) break;
      if (a.dataset && a.dataset.gplusHovered === '1') continue;
      const href = a.getAttribute('href') || '';
      const txt = cleanTimeText(a.innerText || a.textContent || '');
      const looksLikeTimeLink =
        href === '#' ||
        href.includes('/posts/') ||
        href.includes('/permalink/') ||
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
    const utimeEl = Array.from(postRoot.querySelectorAll('[data-utime]')).find(
      (el) => !isNodeInsideComment(el, commentRoots)
    );
    if (utimeEl) {
      const sec = parseInt(utimeEl.getAttribute('data-utime') || '', 10);
      if (!Number.isNaN(sec) && sec > 1000000000) {
        return { iso: new Date(sec * 1000).toISOString(), parsed: true, precision: 3 };
      }
    }

    const timeEl = Array.from(postRoot.querySelectorAll('time[datetime]')).find(
      (el) => !isNodeInsideComment(el, commentRoots)
    );
    if (timeEl) {
      const dt = Date.parse(timeEl.getAttribute('datetime') || '');
      if (!Number.isNaN(dt)) {
        return { iso: new Date(dt).toISOString(), parsed: true, precision: 3 };
      }
    }

    const permalinkCandidates = Array.from(
      postRoot.querySelectorAll(
        'a[href*="/posts/"], a[href*="/permalink/"], a[href*="permalink.php"], a[href*="story_fbid="], a[href*="multi_permalinks="], a[href*="/videos/"], a[href*="/reel/"], a[href*="/share/"]'
      )
    ).filter((el) => !isNodeInsideComment(el, commentRoots));

    const headerFallbackCandidates = Array.from(
      postRoot.querySelectorAll('abbr, a[role="link"], span[id], a[href*="/photo"], span[aria-label], div[aria-label]')
    ).filter(
      (el) =>
        !isNodeInsideComment(el, commentRoots) &&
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
    const pageMatch = window.location.pathname.match(/^\\/([^/?#]+)/);
    return pageMatch ? pageMatch[1] : 'unknown-target';
  }

  function isLoginWall() {
    const hasPass = Boolean(document.querySelector('form[action*="login"], input[name="pass"], #login_form'));
    const hasFeedItems = Boolean(
      document.querySelector(
        '[aria-posinset], [role="feed"] [role="article"], [data-pagelet^="TimelineFeedUnit_"], [data-ad-rendering-role="story_message"]'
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
      /^(?:ความคิดเห็น(?:จาก|ของ|โดย)|ความเห็น(?:จาก|ของ|โดย)|การตอบกลับ(?:จาก|ของ|โดย|ต่อ)|ข้อความตอบกลับ(?:จาก|ของ|โดย|ต่อ)|ตอบกลับ(?:จาก|ของ|โดย|ต่อ|ความคิดเห็น)|แสดงความคิดเห็น(?:โดย|จาก)|Comment by|Comment from|Reply by|Reply from|Reply to)|(?:ความคิดเห็นจาก|ความคิดเห็นของ|ความคิดเห็นโดย|การตอบกลับจาก|การตอบกลับของ|การตอบกลับโดย|ข้อความตอบกลับจาก|ข้อความตอบกลับของ|ข้อความตอบกลับโดย|ตอบกลับของ|ตอบกลับจาก|ตอบกลับโดย|ตอบกลับต่อ|ตอบกลับความคิดเห็น|ได้ตอบกลับ|Comment by|Reply by|Reply to)/i.test(
        aria
      )
    ) {
      const hasStoryMsg = Boolean(el.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"]'));
      if (!hasStoryMsg) return true;
    }
    if (role === 'article') {
      const hasStoryMsg = Boolean(el.querySelector('[data-ad-rendering-role="story_message"], [data-ad-preview="message"]'));
      if (hasStoryMsg) return false;
      const hasCommentHref = Boolean(
        el.querySelector('a[href*="comment_id="], a[href*="reply_comment_id="], a[href*="comment_id%3D"], a[href*="reply_comment_id%3D"]')
      );
      if (hasCommentHref) {
        if (el.closest && el.closest('ul')) return true;
        const parentArt = el.parentElement ? el.parentElement.closest('[role="article"]') : null;
        if (parentArt) return true;
      }
      // Nested reply inside a parent comment or comment list even before hover hydrates comment_id href
      const parentArt = el.parentElement ? el.parentElement.closest('[role="article"]') : null;
      if (parentArt || (el.closest && el.closest('ul'))) {
        const isSharedPost = Boolean(
          el.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], [data-ad-rendering-role="story_message"]')
        );
        if (!isSharedPost) return true;
      }
    }
    return false;
  }

  function extractBackgroundImageUrl(el) {
    const bg = (el.style && el.style.backgroundImage) || window.getComputedStyle(el).backgroundImage || '';
    const match = bg.match(/url\\(["']?(https?:\\/\\/[^"')]+)["']?\\)/i);
    return match ? match[1] : null;
  }

  function isStickerElement(el) {
    const aria = (el.getAttribute('aria-label') || '').toLowerCase();
    const alt = (el.getAttribute('alt') || '').toLowerCase();
    const src = (el.getAttribute('src') || '').toLowerCase();
    const testId = (el.getAttribute('data-testid') || '').toLowerCase();
    return (
      aria.includes('sticker') ||
      aria.includes('สติกเกอร์') ||
      alt.includes('sticker') ||
      alt.includes('สติกเกอร์') ||
      testId.includes('sticker') ||
      src.includes('sticker')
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
        '[role="article"], [aria-label*="ความคิดเห็น"], [aria-label*="ความเห็น"], [aria-label*="การตอบกลับ"], [aria-label*="ข้อความตอบกลับ"], [aria-label*="ตอบกลับ"], [aria-label*="Comment by"], [aria-label*="Comment from"], [aria-label*="Reply by"], [aria-label*="Reply to"], [aria-label*="Reply from"]'
      )
    );
    for (const el of candidates) {
      if (el === postRoot || seen.has(el)) continue;
      if (isCommentElement(el)) {
        seen.add(el);
        roots.push(el);
      }
    }

    // Fallback pass: ensure nested replies ("คอมเม้นในคอมเม้น" level 2 & level 3) rendered in plain wrappers without role="article" are NEVER missed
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
        const innermostIds = extractRawCommentIdsFromLinks(innermostRoot);
        if (innermostIds.primaryId === targetKey) continue;
      }

      // Walk up from cl to find the largest dedicated container wrapping ONLY this single comment/reply (and not its parent/siblings)
      let bestWrapper = null;
      let cur = cl.parentElement;
      for (let depth = 0; cur && cur !== postRoot && depth < 8; depth++) {
        if (cur.contains(postRoot) || roots.some((r) => cur.contains(r) && cur !== r)) break;
        if (seen.has(cur)) break;
        if (cur.querySelector('[data-ad-rendering-role="story_message"]')) break;
        const distinctCount = countDistinctCommentLinkIds(cur);
        if (distinctCount > 1) break;
        const hasAuthorOrBody = Boolean(cur.querySelector('a[href], div[dir="auto"], span[dir="auto"]'));
        if (distinctCount <= 1 && hasAuthorOrBody) {
          bestWrapper = cur;
        }
        cur = cur.parentElement;
      }
      if (bestWrapper && !seen.has(bestWrapper)) {
        seen.add(bestWrapper);
        roots.push(bestWrapper);
      }
    }

    // Sort roots in strict DOM document order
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

    const imgs = Array.from(container.querySelectorAll('img[src], video[src], video[poster]'));
    for (const el of imgs) {
      if (commentRoots && isNodeInsideComment(el, commentRoots)) continue;
      const src = el.getAttribute('src') || el.getAttribute('poster') || '';
      if (!src.startsWith('http')) continue;
      if (src.includes('emoji.php') || src.includes('/rsrc.php/')) {
        if (!isStickerElement(el)) continue;
      }

      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
      const w = el.naturalWidth || rect.width || 0;
      const h = el.naturalHeight || rect.height || 0;

      if (isStickerElement(el)) {
        stickerSet.add(src);
        const label = (el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim();
        if (label) stickerLabelSet.add(label);
        continue;
      }

      if (w > 0 && w <= 48 && h > 0 && h <= 48) continue;
      if (el.closest('a[aria-hidden="true"]') && w > 0 && w <= 64) continue;
      if (src.includes('scontent') || src.includes('fbcdn') || el.tagName.toLowerCase() === 'video') {
        mediaSet.add(src);
      }
    }

    const bgNodes = Array.from(
      container.querySelectorAll(
        '[aria-label*="sticker" i], [aria-label*="สติกเกอร์"], [role="img"][style*="background-image"]'
      )
    );
    for (const node of bgNodes) {
      if (commentRoots && isNodeInsideComment(node, commentRoots)) continue;
      const bgUrl = extractBackgroundImageUrl(node);
      if (bgUrl && bgUrl.startsWith('http')) {
        stickerSet.add(bgUrl);
        const label = (node.getAttribute('aria-label') || '').trim();
        if (label) stickerLabelSet.add(label);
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

  function extractCommentsFromPost(postRoot, groupId, commentRoots) {
    const seenIds = new Set();
    const comments = [];
    const commentRootSet = new Set(commentRoots);
    const rootPrimaryIdMap = new Map();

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

      // Pass 1: find commentId + replyId across all links, and pick clean profile link (not avatar/follow button/timestamp)
      let fallbackAuthorCandidate = null;
      for (const a of links) {
        let href = a.href || '';
        try {
          if (href.includes('%3D') || href.includes('%26')) href = decodeURIComponent(href);
        } catch (_e) {}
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
          !textParts.some((u) => u === t || u.includes(t))
        ) {
          textParts.push(t);
        }
      }
      const content = stripNoiseTokens(textParts.join(' '));
      const assets = collectMediaAndStickers(commentEl, nestedRoots);

      if (!content && assets.mediaUrls.length === 0 && assets.stickerUrls.length === 0) {
        continue;
      }

      const hasExplicitId = Boolean(commentId);
      if (!commentId) {
        const rawKey = [
          groupId,
          isNestedReply ? 'reply' : 'cmt',
          authorName,
          content.slice(0, 80),
          assets.mediaUrls[0] || assets.stickerUrls[0] || ''
        ].join(':');
        commentId = (isNestedReply ? 'r_' : 'cmt_') + hashId(rawKey);
      }

      rootPrimaryIdMap.set(commentEl, commentId);
      if (seenIds.has(commentId)) {
        if (hasExplicitId) continue;
        let dupIdx = 2;
        while (seenIds.has(commentId + '_' + dupIdx)) dupIdx++;
        commentId = commentId + '_' + dupIdx;
      }
      seenIds.add(commentId);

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
    let bestPrimary = null;
    let bestPrimaryScore = 0;
    for (const sc of primaryFeeds) {
      if (!sc || !sc.querySelectorAll) continue;
      const score = sc.querySelectorAll(
        '[aria-posinset], [data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [data-ad-rendering-role="story_message"], [role="article"]'
      ).length;
      if (score >= bestPrimaryScore && score > 0) {
        bestPrimaryScore = score;
        bestPrimary = sc;
      }
    }
    if (bestPrimary) return bestPrimary;

    const mainEl = document.querySelector('[role="main"]');
    if (mainEl) return mainEl;
    return document.body || document;
  }

  function getOpenPostDialogs() {
    return Array.from(document.querySelectorAll('[role="dialog"]')).filter((dlg) => {
      const rect = dlg.getBoundingClientRect ? dlg.getBoundingClientRect() : { height: 0, width: 0 };
      if (rect.height < 260 || rect.width < 300) return false;
      return Boolean(
        dlg.querySelector(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="comment_id="], [aria-label*="ความคิดเห็น"], [aria-label*="Comment by"]'
        )
      );
    });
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
        !el.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="multi_permalinks="]')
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
      if (dlgArticles.length > 0) {
        dlgArticles.forEach((a) => addCandidate(a, true));
      } else {
        seenEl.add(topDlg);
        containers.push(topDlg);
      }
      if (containers.length > 0) return containers;
    }

    const scope = pickBestFeedScope();
    if (!scope || !scope.querySelectorAll) return [];

    // Strategy 1: Comet [aria-posinset] feed cards
    Array.from(scope.querySelectorAll('[aria-posinset]')).forEach((el) => addCandidate(el, true));

    // Strategy 2: Comet FeedUnit & TimelineFeedUnit pagelets (Pages & Groups)
    Array.from(
      scope.querySelectorAll('[data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [data-pagelet*="FeedUnit"]')
    ).forEach((el) => addCandidate(el, true));

    // Strategy 3: Top-level non-comment [role="article"]
    const allArticles = Array.from(scope.querySelectorAll('[role="article"]'));
    for (const art of allArticles) {
      if (isCommentElement(art)) continue;
      const parentArt = art.parentElement ? art.parentElement.closest('[role="article"]') : null;
      if (parentArt && !isCommentElement(parentArt)) continue;
      addCandidate(art, true);
    }

    // Strategy 4: Direct children of [role="feed"] or [data-pagelet="ProfileTimeline"] (drill down if single feed wrapper wraps multiple posts)
    const feedEls = Array.from(document.querySelectorAll('[role="feed"], [data-pagelet="ProfileTimeline"]'));
    const inspectFeedChild = (node, depth = 0) => {
      if (!node || depth > 2) return;
      const msgCount = node.querySelectorAll('[data-ad-rendering-role="story_message"], [data-ad-preview="message"]').length;
      if (msgCount >= 2 && node.children && node.children.length >= 2) {
        for (const sub of Array.from(node.children)) {
          inspectFeedChild(sub, depth + 1);
        }
        return;
      }
      if (
        node.querySelector(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="multi_permalinks="], a[href*="/photo"], a[href*="/videos/"], a[href*="/reel/"], [aria-label*="ความคิดเห็น"], [aria-label*="ถูกใจ"]'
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

    // Strategy 5: Single-post / Photo Theater permalink page fallback (when URL is a direct post/photo/video)
    if (
      containers.length === 0 &&
      /(?:\\/posts\\/|\\/permalink\\/|story_fbid=|multi_permalinks=|\\/photo|fbid=|\\/videos\\/|\\/reel\\/)/i.test(
        window.location.href
      )
    ) {
      const mainEl = document.querySelector('[role="main"]') || document.body;
      if (mainEl) {
        seenEl.add(mainEl);
        containers.push(mainEl);
      }
    }

    return containers;
  }

  function scrollStepInPage(allowDialogScroll, isStalled) {
    if (allowDialogScroll) {
      const openDialogs = getOpenPostDialogs();
      if (openDialogs.length > 0) {
        const dlg = openDialogs[openDialogs.length - 1];
        const scrollables = [dlg, ...Array.from(dlg.querySelectorAll('div'))]
          .filter((el) => {
            const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
            return (
              el.scrollHeight > el.clientHeight + 60 &&
              style &&
              /(auto|scroll)/.test(style.overflowY || '')
            );
          })
          .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));

        for (const sc of scrollables) {
          if (sc.scrollTop + sc.clientHeight < sc.scrollHeight - 16) {
            const before = sc.scrollTop;
            sc.scrollTop += Math.max(440, Math.round(sc.clientHeight * 0.75));
            sc.dispatchEvent(new Event('scroll'));
            if (sc.scrollTop > before + 5) {
              return { moved: true, mode: 'dialog', scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight };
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
    const stepPx = Math.max(520, Math.min(860, Math.round((window.innerHeight || 850) * 0.72)));
    if (isStalled) {
      window.scrollBy(0, -220);
      window.dispatchEvent(new Event('scroll'));
      const targetY = Math.min(
        document.body ? document.body.scrollHeight : beforeWin + stepPx,
        beforeWin + stepPx + 180
      );
      window.scrollTo({ top: targetY, behavior: 'auto' });
    } else {
      window.scrollBy({ top: stepPx, behavior: 'auto' });
    }
    window.dispatchEvent(new Event('scroll'));
    const afterWin =
      window.scrollY ||
      (document.scrollingElement && document.scrollingElement.scrollTop) ||
      document.documentElement.scrollTop ||
      0;
    if (afterWin > beforeWin + 8) {
      return {
        moved: true,
        mode: 'window',
        scrollTop: afterWin,
        scrollHeight: document.body ? document.body.scrollHeight : 0
      };
    }

    // Fallback: scroll inner Comet feed pane
    const feedNode = document.querySelector('[role="feed"], [data-pagelet="ProfileTimeline"], [role="main"]');
    let cur = feedNode;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const st = window.getComputedStyle ? window.getComputedStyle(cur) : null;
      if (st && /(auto|scroll)/.test(st.overflowY || '') && cur.scrollHeight > cur.clientHeight + 100) {
        const prevTop = cur.scrollTop;
        cur.scrollTop += stepPx;
        cur.dispatchEvent(new Event('scroll'));
        if (cur.scrollTop > prevTop + 8) {
          return { moved: true, mode: 'container', scrollTop: cur.scrollTop, scrollHeight: cur.scrollHeight };
        }
      }
      cur = cur.parentElement;
    }

    return {
      moved: false,
      mode: 'window',
      scrollTop: afterWin,
      scrollHeight: document.body ? document.body.scrollHeight : 0
    };
  }

  function dispatchReactClick(el) {
    if (!el) return;
    try {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
    } catch (_e) {}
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
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function ensureNewestFeedSort() {
    // 1. If a feed-sort menu is open, choose "โพสต์ใหม่" / "New posts" / "Recent posts"
    const menuItems = Array.from(
      document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"], [role="menuitemradio"], [role="option"]')
    ).filter(isElementVisible);
    for (const mi of menuItems) {
      const txt = cleanTimeText(mi.innerText || mi.textContent || '');
      if (/^(?:โพสต์ใหม่|ล่าสุด|New posts|Recent posts|Chronological)/i.test(txt)) {
        if (mi.dataset && mi.dataset.gplusFeedSorted === '1') return false;
        if (mi.dataset) mi.dataset.gplusFeedSorted = '1';
        dispatchReactClick(mi);
        return true;
      }
    }

    // 2. Otherwise look for Group feed sort button showing "เกี่ยวข้องมากที่สุด" / "กิจกรรมล่าสุด" / "Most relevant" / "Recent activity"
    const main = document.querySelector('[role="main"]') || document.body;
    if (!main) return false;
    const candidates = Array.from(main.querySelectorAll('[role="button"], [aria-haspopup="menu"]')).filter(isElementVisible);
    for (const btn of candidates) {
      if (btn.closest('[role="article"], [aria-posinset], [data-pagelet^="FeedUnit_"], [role="dialog"]')) continue;
      if (btn.dataset && btn.dataset.gplusFeedSortBtn === '1') continue;
      const txt = cleanTimeText(btn.innerText || btn.textContent || btn.getAttribute('aria-label') || '');
      if (/^(?:เกี่ยวข้องมากที่สุด|กิจกรรมล่าสุด|โพสต์ยอดนิยม|Most relevant|Recent activity|New activity|Top posts)(?:\\s*[▾▼])?$/i.test(txt)) {
        if (btn.dataset) btn.dataset.gplusFeedSortBtn = '1';
        dispatchReactClick(btn);
        return true;
      }
    }
    return false;
  }

  const EXPAND_CONTROL_RE =
    /(?:ดู(?:อีก\\s*)?\\d*\\s*(?:การตอบกลับ|ข้อความตอบกลับ|คำตอบ)(?:(?:\\s*ก่อนหน้า(?:นี้)?|\\s*เพิ่มเติม|\\s*ทั้งหมด)?\\s*(?:อีก\\s*)?\\d*\\s*(?:รายการ|ครั้ง|เพิ่มเติม|ทั้งหมด))?|แสดง(?:การตอบกลับ|ข้อความตอบกลับ|คำตอบ)(?:\\s*(?:อีก\\s*)?\\d+\\s*(?:รายการ|ครั้ง)|\\s*เพิ่มเติม|\\s*ทั้งหมด)?|(?:ตอบกลับ|ได้ตอบกลับ)\\s*[·•]\\s*\\d+\\s*(?:การตอบกลับ|ข้อความตอบกลับ)|ดูความคิดเห็น(?:ก่อนหน้า(?:นี้)?|ทั้งหมด|เพิ่มเติม|อีก\\s*\\d+\\s*(?:รายการ|ความคิดเห็น)?)|แสดงความคิดเห็น(?:ก่อนหน้า|ทั้งหมด|เพิ่มเติม)|ความคิดเห็น(?:ก่อนหน้า|เพิ่มเติม)|ดูอีก\\s*\\d+\\s*(?:ความคิดเห็น|การตอบกลับ|ข้อความตอบกลับ|รายการ)|View\\s+(?:previous|all|more|\\d+(?:\\s+more)?)\\s+(?:comments?|repl(?:y|ies))|View\\s+all\\s+\\d+\\s+repl(?:y|ies)|View\\s+\\d+\\s+repl(?:y|ies)|See\\s+(?:previous|all|more|\\d+)\\s+(?:comments?|repl(?:y|ies))|More\\s+(?:comments?|repl(?:y|ies))|Show\\s+(?:previous|all|more)\\s+(?:comments?|repl(?:y|ies))|replied\\s*[·•]\\s*\\d+\\s*repl(?:y|ies)|^\\d+\\s*(?:การตอบกลับ|ข้อความตอบกลับ|repl(?:y|ies)|more\\s+comments?)$)/i;

  const HIDE_CONTROL_RE = /^(?:ซ่อน|Hide\\s+(?:comments?|repl(?:y|ies)))/i;

  const COMMENT_FILTER_BTN_RE =
    /^(?:เกี่ยวข้องมากที่สุด|ความคิดเห็นที่เกี่ยวข้องมากที่สุด|ความคิดเห็นที่เกี่ยวข้อง|ความคิดเห็นยอดนิยม|ยอดนิยม|Most relevant|Top comments|Relevant)(?:\\s*[▾▼])?$/i;

  function buildExpandProgressSignature(scope) {
    const cmtCount = scope.querySelectorAll(
      '[role="article"], [aria-label*="ความคิดเห็น"], [aria-label*="การตอบกลับ"], [aria-label*="ข้อความตอบกลับ"], a[href*="reply_comment_id="], a[href*="comment_id="]'
    ).length;
    const textLen = (scope.innerText || '').length;
    return cmtCount + ':' + Math.round(textLen / 20);
  }

  function expandComments(allowModalToggle = false) {
    let clicked = 0;
    let switchedFilter = false;

    const expandScope =
      getOpenPostDialogs().slice(-1)[0] ||
      pickBestFeedScope() ||
      document.body ||
      document;

    // 1. If a comment filter menu ("ความคิดเห็นทั้งหมด" / "All comments" / "ใหม่ล่าสุด") is currently open, select it first
    const menuItems = Array.from(
      document.querySelectorAll(
        '[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"], [role="listbox"] [role="option"], [role="menuitem"], [role="menuitemradio"], [role="option"]'
      )
    ).filter(isElementVisible);

    for (const mi of menuItems) {
      if (mi.dataset && mi.dataset.gplusExpanded === '1') continue;
      const txt = cleanTimeText(mi.innerText || mi.textContent || '');
      if (/^(?:ความคิดเห็นทั้งหมด|ทั้งหมด|All comments)/i.test(txt)) {
        if (mi.dataset) mi.dataset.gplusExpanded = '1';
        dispatchReactClick(mi);
        clicked++;
        switchedFilter = true;
        return { clicked, switchedFilter, sig: buildExpandProgressSignature(expandScope) };
      }
    }
    for (const mi of menuItems) {
      if (mi.dataset && mi.dataset.gplusExpanded === '1') continue;
      const txt = cleanTimeText(mi.innerText || mi.textContent || '');
      if (/^(?:ใหม่ล่าสุด|ล่าสุด|Newest|Most recent)/i.test(txt)) {
        if (mi.dataset) mi.dataset.gplusExpanded = '1';
        dispatchReactClick(mi);
        clicked++;
        switchedFilter = true;
        return { clicked, switchedFilter, sig: buildExpandProgressSignature(expandScope) };
      }
    }

    // 2. Switch "เกี่ยวข้องมากที่สุด" / "Most relevant" dropdowns to reveal hidden comments & nested replies
    const filterButtons = Array.from(
      expandScope.querySelectorAll('[role="button"], span[role="button"], [aria-haspopup="menu"], button')
    ).filter(isElementVisible);
    for (const btn of filterButtons) {
      const tries = btn.dataset ? Number(btn.dataset.gplusFilterClicks || '0') : 0;
      if (tries >= 2) continue;
      const txt = cleanTimeText(btn.innerText || btn.textContent || btn.getAttribute('aria-label') || '');
      if (COMMENT_FILTER_BTN_RE.test(txt)) {
        if (btn.dataset) btn.dataset.gplusFilterClicks = String(tries + 1);
        dispatchReactClick(btn);
        clicked++;
        switchedFilter = true;
        return { clicked, switchedFilter, sig: buildExpandProgressSignature(expandScope) };
      }
    }

    // 3. Expand all "View more comments", "ดูการตอบกลับ X รายการ", nested reply loaders, and "See more" controls
    const buttons = Array.from(
      expandScope.querySelectorAll('[role="button"], span[role="button"], a[role="button"], button')
    ).filter(isElementVisible);
    for (const btn of buttons) {
      if (clicked >= 200) break;
      const anchor = btn.closest('a[href]');
      if (anchor) {
        const ah = (anchor.getAttribute('href') || '').trim();
        if (ah && ah !== '#' && !ah.startsWith('javascript:') && !ah.includes('comment_id=') && !ah.includes('reply_comment_id=')) {
          continue;
        }
      }
      const txt = cleanTimeText(btn.innerText || btn.textContent || '');
      if (!txt || txt.length > 120 || HIDE_CONTROL_RE.test(txt)) continue;

      const expandClicks = btn.dataset ? Number(btn.dataset.gplusExpandClicks || '0') : 0;
      const isSeeMoreToggle = /^(?:ดูเพิ่มเติม|ดูข้อความทั้งหมด|See more)$/i.test(txt);

      const isPostOrCommentBtn = Boolean(
        btn.closest('[role="article"], [aria-posinset], [data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [role="dialog"], [role="main"]')
      );
      if (isSeeMoreToggle) {
        if (!isPostOrCommentBtn || expandClicks >= 2) continue;
        if (btn.dataset) {
          btn.dataset.gplusExpandClicks = String(expandClicks + 1);
        }
        dispatchReactClick(btn);
        clicked++;
        continue;
      }

      // Pagination & nested-reply controls can retain the exact same text ("ดูการตอบกลับเพิ่มเติม" / "View more replies") across batches!
      if (EXPAND_CONTROL_RE.test(txt)) {
        if (expandClicks >= 30) continue;
        if (btn.dataset) {
          btn.dataset.gplusExpandClicks = String(expandClicks + 1);
        }
        dispatchReactClick(btn);
        clicked++;
      }
    }

    // 4. In single-post / modal view, click comment counter toggle if comments aren't rendered yet
    if (allowModalToggle) {
      const postContainers = findPostContainers();
      for (const postRoot of postContainers) {
        if (clicked >= 200) break;
        if (getCommentRoots(postRoot).length > 0) continue;
        const toggles = Array.from(postRoot.querySelectorAll('[role="button"], span[role="button"], button')).filter(isElementVisible);
        for (const btn of toggles) {
          if (btn.dataset && btn.dataset.gplusToggleComments === '1') continue;
          if (btn.closest('a[href]')) continue;
          const txt = cleanTimeText(btn.innerText || btn.textContent || '');
          const aria = cleanTimeText(btn.getAttribute('aria-label') || '');
          if (
            /^\\d+(?:[.,]\\d+)?[KkMm]?\\s*(?:ความคิดเห็น|Comments?)$/i.test(txt) ||
            /^แสดงความคิดเห็น|^ดูความคิดเห็น|\\d+\\s*(?:ความคิดเห็น|Comments?)/i.test(aria)
          ) {
            if (btn.dataset) btn.dataset.gplusToggleComments = '1';
            dispatchReactClick(btn);
            clicked++;
            break;
          }
        }
      }
    }

    return { clicked, switchedFilter, sig: buildExpandProgressSignature(expandScope) };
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

  function extractEngagementCounts(postRoot, commentRoots) {
    const nonCommentButtons = Array.from(postRoot.querySelectorAll('[role="button"], [aria-label]')).filter(
      (el) => !isNodeInsideComment(el, commentRoots)
    );
    const nonCommentLabels = nonCommentButtons.map((el) => el.getAttribute('aria-label') || '').join(' | ');

    // Also include text from non-comment DOM outside post body & comments
    const clone = postRoot.cloneNode(true);
    const commentNodesInClone = clone.querySelectorAll(
      '[aria-label^="ความคิดเห็น"], [aria-label^="ความเห็น"], [aria-label^="การตอบกลับ"], [aria-label^="ตอบกลับ"], [aria-label^="Comment by"], [aria-label^="Reply by"]'
    );
    for (const cn of commentNodesInClone) cn.remove();
    const cleanText = cleanTimeText(clone.innerText || '');
    const metricSource = cleanText + ' | ' + nonCommentLabels;

    let likeCount = 0;
    const likePatterns = [
      /(\\d+(?:[.,]\\d+)?[KkMm]|\\d+\\s*(?:พัน|หมื่น|แสน))\\s*(?:ถูกใจ|Likes?|ความรู้สึก)/i,
      /(?:ถูกใจ|ความรู้สึกทั้งหมด|ความรู้สึก|Reactions?)[:\\s]+(\\d+(?:[.,]\\d+)?[KkMm]?)(?:\\s*คน)?/i
    ];
    for (const re of likePatterns) {
      const m = metricSource.match(re);
      if (m) likeCount = Math.max(likeCount, parseCount(m[1]));
    }
    // Check reaction bar toolbar button text ("11" next to 👍 / "ความรู้สึกทั้งหมด: ...")
    for (const el of nonCommentButtons) {
      const aria = cleanTimeText(el.getAttribute('aria-label') || '');
      if (/ความรู้สึก|ถูกใจ|Reactions?|people reacted/i.test(aria)) {
        const numInAria = aria.match(/(\\d+(?:[.,]\\d+)?[KkMm]?)/);
        if (numInAria) likeCount = Math.max(likeCount, parseCount(numInAria[1]));
        const numInText = cleanTimeText(el.innerText || '').match(/^(\\d+(?:[.,]\\d+)?[KkMm]?)$/);
        if (numInText) likeCount = Math.max(likeCount, parseCount(numInText[1]));
      }
    }

    let commentCount = 0;
    const commentPatterns = [
      /(\\d+(?:[.,]\\d+)?[KkMm]|\\d+\\s*(?:พัน|หมื่น|แสน))\\s*(?:ความคิดเห็น|ความเห็น|Comments?)/i,
      /(?:ความคิดเห็นทั้งหมด|ความคิดเห็น|Comments?)[:\\s]+(\\d+(?:[.,]\\d+)?[KkMm]?)/i
    ];
    for (const re of commentPatterns) {
      const m = metricSource.match(re);
      if (m) commentCount = Math.max(commentCount, parseCount(m[1]));
    }
    // Standalone icon+number comment counter button (e.g., [chat icon] 13)
    for (const el of nonCommentButtons) {
      const aria = cleanTimeText(el.getAttribute('aria-label') || '');
      const txt = cleanTimeText(el.innerText || '');
      if (/ความคิดเห็น|comment/i.test(aria)) {
        const mAria = aria.match(/(\\d+(?:[.,]\\d+)?[KkMm]?)/);
        if (mAria) commentCount = Math.max(commentCount, parseCount(mAria[1]));
        const mTxt = txt.match(/^(\\d+(?:[.,]\\d+)?[KkMm]?)$/);
        if (mTxt) commentCount = Math.max(commentCount, parseCount(mTxt[1]));
      }
    }
    // Inspect standalone numeric badges sitting in engagement summary bar without double-counting nested elements
    const rawStatBtns = nonCommentButtons.filter((el) => /^\\d+(?:[.,]\\d+)?[KkMm]?$/.test(cleanTimeText(el.innerText || '')));
    const distinctStatBtns = [];
    for (const el of rawStatBtns) {
      if (distinctStatBtns.some((prev) => prev.contains(el) || el.contains(prev))) continue;
      distinctStatBtns.push(el);
    }
    if (distinctStatBtns.length >= 1 && likeCount === 0) {
      const firstVal = parseCount(distinctStatBtns[0].innerText || '');
      if (firstVal > 0) likeCount = firstVal;
    }
    if (commentCount === 0 && distinctStatBtns.length >= 2) {
      const secondVal = parseCount(distinctStatBtns[1].innerText || '');
      if (secondVal > 0) commentCount = secondVal;
    }

    let shareCount = 0;
    const sharePatterns = [
      /(\\d+(?:[.,]\\d+)?[KkMm]|\\d+\\s*(?:พัน|หมื่น|แสน))\\s*(?:แชร์|Shares?|ครั้ง)/i,
      /(?:แชร์|Shares?)[:\\s]+(\\d+(?:[.,]\\d+)?[KkMm]?)/i
    ];
    for (const re of sharePatterns) {
      const m = metricSource.match(re);
      if (m) shareCount = Math.max(shareCount, parseCount(m[1]));
    }
    for (const el of nonCommentButtons) {
      const aria = cleanTimeText(el.getAttribute('aria-label') || '');
      if (/แชร์|share/i.test(aria)) {
        const mAria = aria.match(/(\\d+(?:[.,]\\d+)?[KkMm]?)/);
        if (mAria) shareCount = Math.max(shareCount, parseCount(mAria[1]));
      }
    }

    const isUnexpandedFilterLabel = (t) =>
      COMMENT_FILTER_BTN_RE.test(t) && !/^(?:ความคิดเห็นทั้งหมด|All comments)$/i.test(t);
    const hasUnexpandedComments = nonCommentButtons.some((el) => {
      const txt = cleanTimeText(el.innerText || el.textContent || '');
      const aria = cleanTimeText(el.getAttribute('aria-label') || '');
      if (HIDE_CONTROL_RE.test(txt) || HIDE_CONTROL_RE.test(aria)) return false;
      return EXPAND_CONTROL_RE.test(txt) || isUnexpandedFilterLabel(txt) || EXPAND_CONTROL_RE.test(aria);
    }) || Array.from(postRoot.querySelectorAll('[role="button"], span[role="button"], button')).some((el) => {
      const txt = cleanTimeText(el.innerText || el.textContent || '');
      if (!txt || HIDE_CONTROL_RE.test(txt)) return false;
      return EXPAND_CONTROL_RE.test(txt) || isUnexpandedFilterLabel(txt);
    });

    return {
      likes: likeCount,
      comments: commentCount,
      shares: shareCount,
      hasUnexpandedComments
    };
  }

  function extractGroupPosts() {
    const groupId = extractTargetIdFromLocation();
    const h1 = document.querySelector('h1');
    const groupName =
      (h1 && h1.textContent ? h1.textContent.trim() : '') ||
      document.title.replace(/\\s*\\|\\s*Facebook.*$/i, '').trim();

    if (window.__gplusIncremental !== true) {
      window.__gplusSnapshots = {};
    }
    if (!window.__gplusSnapshots) window.__gplusSnapshots = {};

    const postContainers = findPostContainers();
    const seen = new Set();
    const posts = [];

    for (let domIdx = 0; domIdx < postContainers.length; domIdx++) {
      const postRoot = postContainers[domIdx];
      const commentRoots = getCommentRoots(postRoot);
      const allLinks = Array.from(postRoot.querySelectorAll('a[href]')).filter(
        (a) => !isNodeInsideComment(a, commentRoots)
      );
      // Header links first (outside story_message body) so shared post links don't overwrite the outer post's URL
      const headerLinks = allLinks.filter(
        (a) => !a.closest('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')
      );
      const links = headerLinks.length > 0 ? [...headerLinks, ...allLinks.filter((a) => headerLinks.indexOf(a) === -1)] : allLinks;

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
      const isInsideSharedCard = (node) => {
        if (!node || !node.parentElement) return false;
        const innerArt = node.closest('[role="article"]');
        return Boolean(innerArt && innerArt !== postRoot && !postRoot.contains(innerArt) === false && innerArt.parentElement && innerArt.parentElement.closest('[role="article"]'));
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
        const grpPostMatch = href.match(/\\/groups\\/[^/]+\\/(?:posts|permalink)\\/([^/?&#]+)/);
        const multiMatch = href.match(/[?&]multi_permalinks=([^&#]+)/);
        const pagePostMatch = href.match(/\\/(?:posts|videos|reel)\\/([^/?&#]+)/);
        const sharePostMatch = href.match(/\\/share\\/(?:p|r|v)\\/([^/?&#]+)/);
        const storyMatch = href.match(/[?&](?:story_fbid|v)=([^&#]+)/);
        const photoMatch = href.match(/\\/photo(?:\\.php)?\\?[^#]*fbid=([^&#]+)/);

        if ((grpPostMatch || multiMatch || pagePostMatch || sharePostMatch || storyMatch) && !postUrl) {
          postUrl = href.split('&__cft__')[0].split('?__cft__')[0];
          postId =
            (grpPostMatch && grpPostMatch[1]) ||
            (multiMatch && multiMatch[1]) ||
            (pagePostMatch && pagePostMatch[1]) ||
            (sharePostMatch && sharePostMatch[1]) ||
            (storyMatch && storyMatch[1]) ||
            '';
        } else if (photoMatch && !photoFallbackUrl) {
          photoFallbackUrl = href.split('&__cft__')[0].split('?__cft__')[0];
          photoFallbackId = photoMatch[1];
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

      if (!postId) {
        const locHref = window.location.href;
        const locGrp = locHref.match(/\\/groups\\/[^/]+\\/(?:posts|permalink)\\/([^/?&#]+)/);
        const locPage = locHref.match(/\\/(?:posts|videos|reel)\\/([^/?&#]+)/);
        const locStory = locHref.match(/[?&](?:story_fbid|multi_permalinks|fbid|v)=([^&#]+)/);
        if (locGrp || locPage || locStory) {
          postId = (locGrp && locGrp[1]) || (locPage && locPage[1]) || (locStory && locStory[1]) || '';
          if (!postUrl) postUrl = locHref.split('&__cft__')[0].split('?__cft__')[0];
        }
      }

      if (!authorName) {
        const profileHeadings = Array.from(
          postRoot.querySelectorAll('[data-ad-rendering-role="profile_name"], h2, h3, h4')
        ).filter((el) => !isNodeInsideComment(el, commentRoots));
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

      if (explicitMsgBlocks.length > 0) {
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

      const postContent = stripNoiseTokens(uniqueLines.join('\\n'));
      const postAssets = collectMediaAndStickers(postRoot, commentRoots);
      const comments = extractCommentsFromPost(postRoot, groupId, commentRoots);

      if (
        !postContent &&
        postAssets.mediaUrls.length === 0 &&
        postAssets.stickerUrls.length === 0 &&
        comments.length === 0
      ) {
        continue;
      }

      if (!postId) {
        const seedKey = [
          groupId,
          authorName,
          postContent.slice(0, 80),
          postAssets.mediaUrls[0] || postAssets.stickerUrls[0] || ''
        ].join(':');
        postId = 'fb_' + hashId(seedKey);
        if (!postUrl) postUrl = window.location.href.split('?')[0];
      }

      if (seen.has(postId)) continue;
      seen.add(postId);

      const fullText = postRoot.innerText || '';
      const headSnippet = fullText.slice(0, 140);
      const isPinned = domIdx <= 1 && /ปักหมุด|โพสต์แนะนำ|Pinned|Featured/i.test(headSnippet);

      const metrics = extractEngagementCounts(postRoot, commentRoots);
      const ts = extractPostTimestamp(postRoot, commentRoots);
      const likeCount = metrics.likes;
      const commentCount = Math.max(comments.length, metrics.comments);
      const shareCount = metrics.shares;

      const commentSig = comments
        .map((c) => c.commentId + ':' + (c.content || '').length + ':' + (c.timestampPrecision || 0))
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
        ts.precision,
        ts.iso
      ].join('|');
      if (window.__gplusSnapshots[postId] === snapshot) continue;
      window.__gplusSnapshots[postId] = snapshot;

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
        feedOrder: domIdx,
        isPinned,
        engagementMetrics: {
          likes: likeCount,
          comments: commentCount,
          shares: shareCount
        }
      });
    }

    posts.sort((a, b) => {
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

  window.__gplusVersion = '2.1.3';
  window.__gplusHoverHydrate = hoverHydrateMetadata;
  window.__gplusEnsureNewestFeedSort = ensureNewestFeedSort;
  window.__gplusExpandComments = expandComments;
  window.__gplusExpandPostBodies = expandPostBodiesOnly;
  window.__gplusScrollStep = scrollStepInPage;
  window.__gplusExtractGroupPosts = extractGroupPosts;
  window.__gplusInspectPage = inspectPage;
  // Expose pure helpers for automated DOM testing
  window.__gplusInternal = {
    parseFacebookTimestampDetailed,
    parseFacebookTimestamp,
    stripNoiseTokens,
    isCleanAuthorCandidate,
    getCommentRoots,
    extractCommentsFromPost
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
  <h1>G-PLUS Collector v2.1.3</h1>
  <p>ดึงครบทุกโพสต์ คอมเมนต์ และคอมเมนต์ตอบกลับทุกระดับตามช่วงที่ฟิวเตอร์ ไม่ดึงซ้ำ</p>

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

  <div id="status" class="status">พร้อมเชื่อมต่อระบบ G-PLUS v2.1.3</div>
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
  const autoCheckbox = document.getElementById('autoEnabled');
  const statusEl = document.getElementById('status');
  const metaEl = document.getElementById('meta');

  function renderMeta(cfg) {
    const parts = [];
    parts.push('v2.1.3 · Auto-Sync: ' + (cfg.autoEnabled !== false ? 'เปิดทำงาน' : 'ปิด'));
    if (cfg.lastSyncAt) {
      parts.push('ล่าสุด: ' + new Date(cfg.lastSyncAt).toLocaleString('th-TH'));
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
    'autoEnabled',
    'syncState',
    'syncProgress',
    'lastSyncAt',
    'lastSyncSummary',
    'lastError'
  ]);
  serverInput.value = cfg.serverUrl || ${JSON.stringify(cleanOrigin)};
  tokenInput.value = cfg.extensionToken || ${JSON.stringify(extensionToken)};
  rangeSelect.value = cfg.syncRange || 'server';
  freqSelect.value = String(cfg.frequencyMinutes || 15);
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
    if (changes.syncProgress && changes.syncProgress.newValue) {
      statusEl.textContent = changes.syncProgress.newValue;
    } else if (changes.lastError && changes.lastError.newValue) {
      statusEl.textContent = 'ข้อผิดพลาด: ' + changes.lastError.newValue;
    } else if (changes.lastSyncSummary && changes.lastSyncSummary.newValue && (!changes.syncState || changes.syncState.newValue === 'idle')) {
      statusEl.textContent = changes.lastSyncSummary.newValue;
    }
    chrome.storage.local
      .get(['autoEnabled', 'lastSyncAt', 'lastSyncSummary', 'lastError'])
      .then(renderMeta);
  });

  document.getElementById('saveBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage(
      {
        type: 'UPDATE_CONFIG',
        config: {
          serverUrl: serverInput.value.trim().replace(/\\/+$/, '') || ${JSON.stringify(cleanOrigin)},
          extensionToken: tokenInput.value.trim() || ${JSON.stringify(extensionToken)},
          syncRange: rangeSelect.value || 'server',
          frequencyMinutes: Number(freqSelect.value) || 15,
          autoEnabled: autoCheckbox.checked
        }
      },
      () => {
        statusEl.textContent = autoCheckbox.checked
          ? 'บันทึกและเปิดใช้งาน Auto-Sync แล้ว (จะเริ่มซิงค์กลุ่มที่ค้างทันที)'
          : 'บันทึกการตั้งค่าแล้ว (Auto-Sync ปิดอยู่)';
      }
    );
  });

  document.getElementById('scrapeTabBtn').addEventListener('click', async () => {
    const selectedRange = rangeSelect.value || 'server';
    statusEl.textContent = 'กำลังเริ่มดึงข้อมูลครบถ้วนจากหน้านี้ (ไม่ดึงซ้ำโพสต์ที่ครบแล้ว)...';
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id || !tab.url || !tab.url.includes('facebook.com/')) {
      statusEl.textContent = 'กรุณาเปิดหน้ากลุ่มหรือเพจ Facebook ก่อนกดดึงข้อมูล';
      return;
    }
    chrome.runtime.sendMessage({ type: 'START_SYNC_TAB', tabId: tab.id, syncRange: selectedRange }, (resp) => {
      if (chrome.runtime.lastError) {
        statusEl.textContent = 'เกิดข้อผิดพลาด: ' + chrome.runtime.lastError.message;
      } else if (resp && resp.started) {
        statusEl.textContent = 'กำลังเลื่อนฟีดและเจาะคอมเมนต์ครบถ้วน (ติดตามผลบนเว็บ G-PLUS ได้ทันที)';
      }
    });
  });

  document.getElementById('syncAllBtn').addEventListener('click', () => {
    const selectedRange = rangeSelect.value || 'server';
    statusEl.textContent = 'กำลังเริ่มซิงค์ทุกกลุ่มครบตามช่วงที่เลือกในพื้นหลัง...';
    chrome.runtime.sendMessage({ type: 'START_SYNC_NOW', syncRange: selectedRange }, (resp) => {
      if (chrome.runtime.lastError) {
        statusEl.textContent = 'ไม่สามารถสั่งเริ่มซิงค์ได้: ' + chrome.runtime.lastError.message;
      } else if (resp && resp.started) {
        statusEl.textContent = 'เริ่มซิงค์ทุกกลุ่มแล้ว (ทำงานต่อเนื่องแม้ปิดหน้าต่างนี้)';
      }
    });
  });
});
`;

  const bridgeJs = `// G-PLUS Web App <-> Extension Command Bridge (v2.1.3)
(function () {
  let pendingConfigResolvers = [];

  function isGplusFrame() {
    return (document.title || '').includes('G-PLUS');
  }

  function syncOriginWithBackground(extensionToken, onSynced) {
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
      chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
        if (typeof onSynced === 'function') onSynced();
      });
    } catch (_e) {
      if (typeof onSynced === 'function') onSynced();
    }
  }

  function requestFreshTokenFromWebApp() {
    if (!isGplusFrame()) return Promise.resolve(null);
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
    try {
      chrome.runtime.sendMessage(
        { type: 'GET_CONNECTION_DIAGNOSTICS', verifyServer: Boolean(verifyServer) },
        (diag) => {
          if (!chrome.runtime.lastError && diag && diag.ok) {
            emitBridgePayload({
              connected: true,
              version: diag.version || '2.1.3',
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
              autoEnabled: diag.autoEnabled !== false,
              frequencyMinutes: Number(diag.frequencyMinutes) || 15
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
              'autoEnabled',
              'frequencyMinutes',
              'serverUrl'
            ])
            .then((state) => {
              emitBridgePayload({
                connected: true,
                version: '2.1.3',
                serverUrl: state.serverUrl || null,
                syncState: state.syncState || 'idle',
                syncProgress: state.syncProgress || '',
                lastSyncAt: state.lastSyncAt || null,
                lastSyncSummary: state.lastSyncSummary || null,
                lastError: state.lastError || null,
                autoEnabled: state.autoEnabled !== false,
                frequencyMinutes: Number(state.frequencyMinutes) || 15
              });
            })
            .catch(() => {});
        }
      );
    } catch (_e) {}
  }

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || msg.type !== 'PROXY_API_FETCH') return false;
      if (!isGplusFrame() && window.location.origin !== msg.targetOrigin) {
        return false;
      }

      const runFetch = async (tokenToUse) => {
        const headers = { 'X-Extension-Token': tokenToUse || '' };
        if (msg.body) headers['Content-Type'] = 'application/json';
        const res = await fetch(msg.apiPath, {
          method: msg.method || 'GET',
          credentials: 'include',
          headers,
          body: msg.body || undefined
        });
        const ct = res.headers.get('content-type') || '';
        const text = await res.text();
        return { res, ct, text };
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
    });
  } catch (_e) {}

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'GPLUS_WEB_APP') return;
    const msg = event.data;
    if (msg.type === 'SYNC_BRIDGE_CONFIG') {
      const tok = typeof msg.extensionToken === 'string' ? msg.extensionToken.trim() : '';
      if (tok) {
        syncOriginWithBackground(tok, () => {
          postBridgeState(true);
        });
        const resolvers = pendingConfigResolvers.splice(0, pendingConfigResolvers.length);
        for (const resolveFn of resolvers) {
          resolveFn(tok);
        }
      }
      return;
    }
    if (msg.type === 'PING_EXTENSION') {
      const verify = Boolean(msg.verifyServer);
      syncOriginWithBackground(undefined, () => {
        postBridgeState(verify);
      });
      return;
    }
    if (msg.type === 'CMD_SYNC_ALL') {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'START_SYNC_NOW',
            syncWindow: msg.syncWindow || null,
            targetGroupId: msg.targetGroupId || null
          },
          (resp) => {
            window.postMessage(
              {
                source: 'GPLUS_EXTENSION_BRIDGE',
                type: 'CMD_ACK',
                requestId: msg.requestId || null,
                ok: Boolean(resp && resp.started),
                error: chrome.runtime.lastError ? chrome.runtime.lastError.message : (resp && resp.error) || null
              },
              window.location.origin
            );
            postBridgeState();
          }
        );
      } catch (_e) {}
      return;
    }
    if (msg.type === 'CMD_SYNC_GROUP' && msg.groupId) {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'START_SYNC_GROUP',
            groupId: String(msg.groupId),
            syncWindow: msg.syncWindow || null
          },
          (resp) => {
            window.postMessage(
              {
                source: 'GPLUS_EXTENSION_BRIDGE',
                type: 'CMD_ACK',
                requestId: msg.requestId || null,
                ok: Boolean(resp && resp.started),
                error: chrome.runtime.lastError ? chrome.runtime.lastError.message : (resp && resp.error) || null
              },
              window.location.origin
            );
            postBridgeState();
          }
        );
      } catch (_e) {}
    }
  });

  try {
    chrome.storage.onChanged.addListener((_changes, area) => {
      if (area === 'local') {
        postBridgeState();
      }
    });
  } catch (_e) {}

  syncOriginWithBackground();
  postBridgeState();
})();
`;

  return [
    {
      filename: 'manifest.json',
      language: 'json',
      description: 'Manifest V3 permission and content-script configuration (v2.1.3)',
      content: manifestJson,
    },
    {
      filename: 'background.js',
      language: 'javascript',
      description: 'Auto-Sync v2.1.3 high-speed parallel scheduler (complete nested comment expansion, byte-safe ingest & zero duplicate sync)',
      content: backgroundJs,
    },
    {
      filename: 'content.js',
      language: 'javascript',
      description: 'v2.1.3 Facebook DOM extractor with multi-level nested reply parsing, repeat load-more support & exact timestamps',
      content: contentJs,
    },
    {
      filename: 'popup.html',
      language: 'html',
      description: 'Extension popup UI with Filter Range selector, Auto-Sync toggle, live progress & manual sync trigger',
      content: popupHtml,
    },
    {
      filename: 'popup.js',
      language: 'javascript',
      description: 'Popup controller with Filter Range selection, dynamic injection, auto-scroll retry & live progress listener',
      content: popupJs,
    },
    {
      filename: 'bridge.js',
      language: 'javascript',
      description: 'Web-to-Extension command bridge forwarding active filters and automatic token synchronization',
      content: bridgeJs,
    },
  ];
}

export async function buildExtensionZipBuffer(
  serverOrigin: string,
  extensionToken: string
): Promise<Buffer> {
  const zip = new JSZip();
  const files = getExtensionFiles(serverOrigin, extensionToken);
  for (const file of files) {
    zip.file(file.filename, file.content);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
