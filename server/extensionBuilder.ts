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
      version: '1.3.6',
      description:
        'ดึงโพสต์ คอมเมนต์ รูปภาพ และสติกเกอร์จากกลุ่ม/เพจ Facebook ทั้งกลุ่มปิดและสาธารณะส่งเข้า G-PLUS อัตโนมัติ',
      permissions: ['storage', 'alarms', 'tabs', 'scripting', 'windows'],
      host_permissions: hostPermissions,
      background: {
        service_worker: 'background.js',
      },
      action: {
        default_popup: 'popup.html',
        default_title: 'G-PLUS Collector',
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

  const backgroundJs = `// G-PLUS Background Scheduler (Manifest V3)
const DEFAULT_CONFIG = {
  serverUrl: ${JSON.stringify(cleanOrigin)},
  extensionToken: ${JSON.stringify(extensionToken)},
  frequencyMinutes: 15,
  historyDays: 15,
  autoEnabled: true
};

let isSyncRunning = false;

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
    historyDays: Math.max(15, Number(stored.historyDays) || DEFAULT_CONFIG.historyDays),
    autoEnabled: stored.autoEnabled !== undefined ? Boolean(stored.autoEnabled) : DEFAULT_CONFIG.autoEnabled
  };
}

function setupAlarm(enabled) {
  chrome.alarms.clear('gplus-sync-alarm', () => {
    if (enabled) {
      // 1-minute scheduler tick checks which groups are due based on per-group frequencyMinutes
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
    historyDays: Math.max(15, Number(stored.historyDays) || DEFAULT_CONFIG.historyDays),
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
    if (storedMeta.bridgeTabId && t.id === storedMeta.bridgeTabId) score += 100;
    if (t.url.startsWith(cfg.serverUrl)) score += 80;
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

  const handleProxyResult = async (val, tabId) => {
    if (!val || typeof val !== 'object') return { handled: false };
    if (val.ct && val.ct.includes('application/json')) {
      let parsed;
      try {
        parsed = JSON.parse(val.text);
      } catch (_e) {
        return { handled: false };
      }
      if (val.origin && isValidServerOrigin(val.origin) && val.origin !== cfg.serverUrl) {
        cfg.serverUrl = val.origin;
        await chrome.storage.local.set({ serverUrl: val.origin, bridgeTabId: tabId }).catch(() => {});
      } else if (tabId) {
        await chrome.storage.local.set({ bridgeTabId: tabId }).catch(() => {});
      }
      if (val.ok) {
        return { handled: true, data: parsed };
      }
      const err = new Error(
        val.status === 401
          ? 'Extension Token ไม่ตรงกับเซิร์ฟเวอร์ กรุณาดาวน์โหลด Chrome Extension v1.3.6 ใหม่หรือนำ Token จากหน้า Chrome Extension มาบันทึก'
          : parsed.error || 'HTTP ' + val.status
      );
      err.isHttpClientError = val.status >= 400 && val.status < 500;
      throw err;
    }
    if (val.isGplusFrame) {
      sawAuthRedirect = true;
    }
    return { handled: false };
  };

  for (const tab of candidateTabs) {
    // Strategy 1: Direct message to already-injected bridge.js inside G-PLUS iframe/tab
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

    // Strategy 2: Inject & execute across permitted frames (works even if tab was not refreshed after reload)
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: async (targetOrigin, reqPath, reqMethod, token, payloadStr) => {
          const origin = window.location.origin;
          const title = document.title || '';
          const hasRoot = Boolean(document.getElementById('root'));
          const isExactOrigin = origin === targetOrigin;
          const isGplusApp =
            title.includes('G-PLUS') &&
            hasRoot &&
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
            isGplusFrame: title.includes('G-PLUS') || hasRoot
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
      if (res.status === 401 && data && data.error && data.error.includes('Extension Token')) {
        const tokenErr = new Error(
          'Extension Token ไม่ตรงกับเซิร์ฟเวอร์ กรุณาดาวน์โหลด Chrome Extension v1.3.6 ใหม่หรือนำ Token จากหน้า Chrome Extension มาบันทึก'
        );
        tokenErr.isHttpClientError = true;
        throw tokenErr;
      }
      const err = new Error(data.error || 'HTTP ' + res.status);
      err.isHttpClientError = res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403;
      throw err;
    }
  } catch (err) {
    if (err && err.isHttpClientError) throw err;
  }

  // Redirected to proxy auth HTML or network/CORS fallback -> execute inside open G-PLUS tab/iframe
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

async function ensureContentScript(tabId) {
  const check = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => typeof window.__gplusExtractGroupPosts === 'function'
  });
  const ready = check && check[0] && check[0].result;
  if (!ready) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
  }
}

async function waitInitialFeed(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: async () => {
      const deadline = Date.now() + 22000;
      let nudged = false;
      let firstSeenAt = 0;
      while (Date.now() < deadline) {
        const postEls = document.querySelectorAll(
          '[aria-posinset], [data-pagelet^="FeedUnit_"], [data-ad-rendering-role="story_message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="]'
        );
        const hasDialog = Boolean(document.querySelector('[role="dialog"] [data-ad-rendering-role="story_message"], [role="dialog"] a[href*="comment_id="]'));
        const hasLogin = document.querySelector('form[action*="login"], input[name="pass"], #login_form');
        if (hasLogin) break;
        if (postEls.length >= 2 || hasDialog) break;
        if (postEls.length >= 1) {
          if (!firstSeenAt) firstSeenAt = Date.now();
          if (Date.now() - firstSeenAt >= 2600) break;
        }
        if (!nudged && Date.now() > deadline - 15000) {
          nudged = true;
          try {
            window.scrollBy(0, 360);
            window.dispatchEvent(new Event('scroll'));
          } catch (_e) {}
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      try {
        window.scrollTo(0, 0);
      } catch (_e) {}
      await new Promise((r) => setTimeout(r, 1500));
    }
  });
}

function mergeScrapedComments(existingComments, incomingComments) {
  const commentMap = new Map();
  for (const c of existingComments || []) commentMap.set(c.commentId, c);
  for (const c of incomingComments || []) {
    const prev = commentMap.get(c.commentId);
    if (prev) {
      commentMap.set(c.commentId, {
        ...prev,
        ...c,
        authorName:
          c.authorName && c.authorName !== 'ผู้แสดงความคิดเห็น'
            ? c.authorName
            : prev.authorName,
        content:
          c.content && (!prev.content || c.content.length >= prev.content.length)
            ? c.content
            : prev.content,
        createdAt:
          c.hasParsedTimestamp || !prev.hasParsedTimestamp ? c.createdAt : prev.createdAt,
        hasParsedTimestamp: Boolean(c.hasParsedTimestamp || prev.hasParsedTimestamp),
        mediaUrls: Array.from(new Set([...(prev.mediaUrls || []), ...(c.mediaUrls || [])])).slice(0, 12),
        stickerUrls: Array.from(new Set([...(prev.stickerUrls || []), ...(c.stickerUrls || [])])).slice(0, 10),
        stickerLabels: Array.from(new Set([...(prev.stickerLabels || []), ...(c.stickerLabels || [])])).slice(0, 10)
      });
    } else {
      commentMap.set(c.commentId, c);
    }
  }
  return Array.from(commentMap.values()).sort(
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
  );
}

async function runExpandRounds(tabId, maxRounds, allowModalToggle) {
  for (let expRound = 0; expRound < maxRounds; expRound++) {
    const expRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (allowToggle) => (window.__gplusExpandComments ? window.__gplusExpandComments(allowToggle) : 0),
      args: [Boolean(allowModalToggle)]
    });
    const clickedCount = (expRes && expRes[0] && expRes[0].result) || 0;
    if (clickedCount === 0) {
      if (expRound === 0) await new Promise((r) => setTimeout(r, 700));
      break;
    }
    await new Promise((r) => setTimeout(r, 1150));
  }
}

async function navigateTabAndWait(tabId, targetUrl, timeoutMs = 15000) {
  await new Promise((resolve) => {
    let resolved = false;
    const done = () => {
      if (!resolved) {
        resolved = true;
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    const listener = (updatedTabId, info) => {
      if (updatedTabId === tabId && info.status === 'complete') done();
    };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url: targetUrl }).catch(() => done());
    setTimeout(done, timeoutMs);
  });
}

function isDeepFetchablePostUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /^https:\\/\\/(?:www\\.|web\\.|m\\.)?facebook\\.com\\/.*(?:\\/posts\\/|\\/permalink\\/|permalink\\.php|story_fbid=|\\/videos\\/|\\/reel\\/|fbid=)/i.test(url);
}

async function fetchPostDeepComments(tabId, post) {
  if (!isDeepFetchablePostUrl(post.postUrl)) return null;
  await navigateTabAndWait(tabId, post.postUrl, 15000);
  await waitInitialFeed(tabId);
  await ensureContentScript(tabId);

  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      window.__gplusIncremental = true;
      window.__gplusSnapshots = {};
    }
  });

  const bestCommentsMap = new Map();
  for (const c of post.comments || []) bestCommentsMap.set(c.commentId, c);
  let bestPost = post;

  for (let scrollStep = 0; scrollStep < 8; scrollStep++) {
    await runExpandRounds(tabId, 24, true);

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        posts: window.__gplusExtractGroupPosts ? window.__gplusExtractGroupPosts() : [],
        scrollInfo: window.__gplusScrollStep ? window.__gplusScrollStep(true) : { moved: false }
      })
    });

    const extracted = (results && results[0] && results[0].result) || { posts: [], scrollInfo: { moved: false } };
    const found = (extracted.posts || []).find((x) => x.postId === post.postId) || (extracted.posts || [])[0];
    if (found) {
      for (const c of found.comments || []) {
        const merged = mergeScrapedComments([bestCommentsMap.get(c.commentId)].filter(Boolean), [c]);
        if (merged[0]) bestCommentsMap.set(c.commentId, merged[0]);
      }
      bestPost = {
        ...bestPost,
        postContent:
          found.postContent && found.postContent.length > (bestPost.postContent || '').length
            ? found.postContent
            : bestPost.postContent,
        authorName:
          found.authorName && found.authorName !== 'สมาชิกกลุ่ม/เพจ Facebook'
            ? found.authorName
            : bestPost.authorName,
        postedAt: found.hasParsedTimestamp ? found.postedAt : bestPost.postedAt,
        hasParsedTimestamp: Boolean(found.hasParsedTimestamp || bestPost.hasParsedTimestamp),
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

    if (!extracted.scrollInfo || !extracted.scrollInfo.moved) break;
    await new Promise((r) => setTimeout(r, 1200));
  }

  const finalComments = Array.from(bestCommentsMap.values()).sort(
    (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
  );
  return {
    ...bestPost,
    comments: finalComments,
    engagementMetrics: {
      ...bestPost.engagementMetrics,
      comments: Math.max(bestPost.engagementMetrics?.comments || 0, finalComments.length)
    }
  };
}

async function scrapeTabHistory(cfg, tabId, fallbackGroupId, fallbackGroupName, historyDays, progressPrefix, allowDeepPostNav = false) {
  await waitInitialFeed(tabId);
  await ensureContentScript(tabId);

  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      window.__gplusIncremental = true;
      window.__gplusSnapshots = {};
    }
  });

  const days = Math.max(15, Number(historyDays) || 15);
  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  const collectedMap = new Map();
  let lastScrollHeight = 0;
  let stallCount = 0;
  let resolvedGroupId = fallbackGroupId;
  let resolvedGroupName = fallbackGroupName;

  for (let step = 0; step < 160; step++) {
    const dialogRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => document.querySelectorAll('[role="dialog"]').length > 0
    });
    const hasAnyDialog = Boolean(dialogRes && dialogRes[0] && dialogRes[0].result);
    await runExpandRounds(tabId, 20, hasAnyDialog);

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        posts: window.__gplusExtractGroupPosts ? window.__gplusExtractGroupPosts() : [],
        inspect: window.__gplusInspectPage ? window.__gplusInspectPage() : null,
        scrollHeight: document.body ? document.body.scrollHeight : 0
      })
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
    for (let idx = 0; idx < batch.length; idx++) {
      const p = batch[idx];
      if (!resolvedGroupId && p.groupId) resolvedGroupId = p.groupId;
      if (!resolvedGroupName && p.groupName) resolvedGroupName = p.groupName;

      const existing = collectedMap.get(p.postId);
      if (!existing) {
        collectedMap.set(p.postId, p);
      } else {
        updatedExistingCount++;
        const mergedComments = mergeScrapedComments(existing.comments || [], p.comments || []);
        const mergedMedia = Array.from(new Set([...(existing.mediaUrls || []), ...(p.mediaUrls || [])])).slice(0, 30);
        const mergedStickers = Array.from(new Set([...(existing.stickerUrls || []), ...(p.stickerUrls || [])])).slice(0, 12);
        const mergedStickerLabels = Array.from(new Set([...(existing.stickerLabels || []), ...(p.stickerLabels || [])])).slice(0, 12);
        collectedMap.set(p.postId, {
          ...existing,
          ...p,
          authorName:
            p.authorName && p.authorName !== 'สมาชิกกลุ่ม/เพจ Facebook'
              ? p.authorName
              : existing.authorName,
          postedAt: p.hasParsedTimestamp ? p.postedAt : existing.postedAt,
          hasParsedTimestamp: p.hasParsedTimestamp || existing.hasParsedTimestamp,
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

    // Determine real bottom-of-feed date (ordered by DOM feedOrder, ignoring pinned posts at top)
    const domNonPinned = [...batch]
      .sort((a, b) => (a.feedOrder || 0) - (b.feedOrder || 0))
      .filter((p) => p.hasParsedTimestamp && !p.isPinned);

    let bottomOldestMs = null;
    const tailSlice = domNonPinned.slice(-3);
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
      await chrome.storage.local.set({
        syncProgress: progressPrefix + ' · พบ ' + collectedMap.size + ' โพสต์' + dateNote
      });
    }

    // Only stop when bottom tail of feed has genuinely passed cutoffMs (prevents pinned posts from stopping early)
    const reachedHistoryTarget =
      step >= 4 &&
      tailSlice.length >= 3 &&
      tailSlice.every((p) => {
        const t = Date.parse(p.postedAt);
        return !Number.isNaN(t) && t < cutoffMs;
      });
    if (reachedHistoryTarget) {
      break;
    }

    const curHeight = Number(extracted.scrollHeight) || 0;
    if (collectedMap.size === prevSize && updatedExistingCount === 0 && curHeight <= lastScrollHeight) {
      stallCount++;
    } else {
      stallCount = 0;
    }
    lastScrollHeight = Math.max(lastScrollHeight, curHeight);
    if (stallCount >= 10) {
      break;
    }

    const scrollRes = await chrome.scripting.executeScript({
      target: { tabId },
      func: (isStalled) => {
        if (window.__gplusScrollStep) {
          return window.__gplusScrollStep(true, isStalled);
        }
        const jump = Math.max(550, Math.min(900, Math.round((window.innerHeight || 850) * 0.78)));
        window.scrollBy({ top: jump, behavior: 'auto' });
        window.dispatchEvent(new Event('scroll'));
        return { moved: true, mode: 'window' };
      },
      args: [stallCount > 0]
    });
    const scrollInfo = scrollRes && scrollRes[0] && scrollRes[0].result;
    if (scrollInfo && scrollInfo.mode === 'dialog' && scrollInfo.moved) {
      stallCount = 0;
    }
    await new Promise((r) => setTimeout(r, stallCount > 0 ? 2600 : 1900));
  }

  let allPosts = Array.from(collectedMap.values())
    .map((p) => ({
      ...p,
      groupId: resolvedGroupId || p.groupId,
      groupName: resolvedGroupName || p.groupName
    }))
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));

  // Deep Comment Fetch Pass: open post permalinks for recent posts whose captured comments < Facebook comment counter
  if (allowDeepPostNav && allPosts.length > 0) {
    const deepTargets = allPosts
      .filter((p) => {
        const ts = Date.parse(p.postedAt);
        const withinWindow = Number.isNaN(ts) || ts >= cutoffMs;
        const expected = p.engagementMetrics ? Number(p.engagementMetrics.comments) || 0 : 0;
        const captured = Array.isArray(p.comments) ? p.comments.length : 0;
        return withinWindow && expected > captured && isDeepFetchablePostUrl(p.postUrl);
      })
      .slice(0, 20);

    for (let k = 0; k < deepTargets.length; k++) {
      const target = deepTargets[k];
      if (progressPrefix) {
        await chrome.storage.local.set({
          syncProgress:
            progressPrefix +
            ' · ดึงคอมเมนต์ครบ (' +
            (k + 1) +
            '/' +
            deepTargets.length +
            ')'
        });
      }
      try {
        const enriched = await fetchPostDeepComments(tabId, target);
        if (enriched) {
          allPosts = allPosts.map((p) => (p.postId === target.postId ? enriched : p));
        }
      } catch (_e) {}
    }
  }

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
  const CHUNK_SIZE = 25;
  for (let i = 0; i < allPosts.length; i += CHUNK_SIZE) {
    const chunk = allPosts.slice(i, i + CHUNK_SIZE);
    const res = await fetchWithRetry(cfg, '/api/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'chrome_extension',
        groupId: resolvedGroupId,
        groupName: resolvedGroupName,
        posts: chunk
      })
    });
    insertedTotal += Number(res && res.inserted) || 0;
    updatedTotal += Number(res && res.updated) || 0;
  }

  return { inserted: insertedTotal, updated: updatedTotal, totalFound: allPosts.length };
}

async function createScraperTabSession() {
  try {
    if (chrome.windows && chrome.windows.create) {
      const win = await chrome.windows.create({
        url: 'about:blank',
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
          cleanup: async () => {
            await chrome.windows.remove(win.id).catch(() => {});
          }
        };
      }
    }
  } catch (_e) {}

  const fallbackTab = await chrome.tabs.create({ url: 'about:blank', active: false });
  return {
    tabId: fallbackTab.id,
    windowId: null,
    cleanup: async () => {
      if (fallbackTab && fallbackTab.id) {
        await chrome.tabs.remove(fallbackTab.id).catch(() => {});
      }
    }
  };
}

async function scrapeTabAndIngest(cfg, group, historyDays, progressPrefix, reusableTabId = null) {
  let targetUrl = group.url;
  if (group.sourceKind !== 'page' && targetUrl.includes('/groups/') && !targetUrl.includes('sorting_setting=')) {
    targetUrl = targetUrl.includes('?')
      ? targetUrl + '&sorting_setting=CHRONOLOGICAL'
      : targetUrl.replace(/\\/?$/, '/') + '?sorting_setting=CHRONOLOGICAL';
  }

  let ownedSession = null;
  let tabId = reusableTabId;
  if (!tabId) {
    ownedSession = await createScraperTabSession();
    tabId = ownedSession.tabId;
  }

  try {
    await navigateTabAndWait(tabId, targetUrl, 15000);
    return await scrapeTabHistory(
      cfg,
      tabId,
      group.groupId,
      group.name,
      historyDays,
      progressPrefix,
      true
    );
  } finally {
    if (ownedSession) {
      await ownedSession.cleanup();
    }
  }
}

async function runScheduledSync(forceAll = false, targetGroupId = null) {
  if (isSyncRunning) return { skipped: true };
  isSyncRunning = true;

  const cfg = await getConfig();
  let totalInserted = 0;
  let totalUpdated = 0;
  let syncedCount = 0;
  let scraperSession = null;

  try {
    await chrome.storage.local.set({
      syncState: 'running',
      syncProgress: 'กำลังตรวจสอบรายการกลุ่ม/เพจจาก G-PLUS...',
      lastError: ''
    });

    const data = await fetchWithRetry(cfg, '/api/extension/groups', { method: 'GET' });
    if (data.settings && data.settings.globalFrequencyMinutes) {
      cfg.frequencyMinutes = Number(data.settings.globalFrequencyMinutes) || cfg.frequencyMinutes;
    }
    const historyDays = Math.max(
      15,
      Number(data.settings && data.settings.historyDays) || cfg.historyDays || 15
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
    const allGroups = data.groups || [];
    const activeGroups = allGroups.filter((g) => g.status === 'active');

    const rawDueGroups = targetGroupId
      ? allGroups.filter((g) => g.groupId === targetGroupId || g.id === targetGroupId)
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

    // Prioritize never-scraped and oldest-scraped targets so no group/page starves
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

    scraperSession = await createScraperTabSession();

    for (let i = 0; i < dueGroups.length; i++) {
      const group = dueGroups[i];
      const prefix = 'กำลังดึง (' + (i + 1) + '/' + dueGroups.length + '): ' + group.name;
      await chrome.storage.local.set({
        syncProgress: prefix
      });

      try {
        const res = await scrapeTabAndIngest(
          cfg,
          group,
          historyDays,
          prefix,
          scraperSession ? scraperSession.tabId : null
        );
        totalInserted += Number(res && res.inserted) || 0;
        totalUpdated += Number(res && res.updated) || 0;
        syncedCount++;
      } catch (err) {
        const msg = (err && err.message) || 'Scrape failed';
        await reportFailure(cfg, group.groupId, group.name, msg);
        if (msg.includes('ล็อกอิน')) {
          await chrome.storage.local.set({ lastError: msg });
          break;
        }
      }

      if (i < dueGroups.length - 1) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    await chrome.storage.local.set({
      syncState: 'idle',
      syncProgress: '',
      lastSyncAt: new Date().toISOString(),
      lastSyncSummary: 'ซิงค์แล้ว ' + syncedCount + ' กลุ่ม (+ใหม่ ' + totalInserted + ' / อัปเดต ' + totalUpdated + ')',
      nextSyncAt: new Date(Date.now() + cfg.frequencyMinutes * 60 * 1000).toISOString()
    });
    return { ok: true, syncedCount, inserted: totalInserted, updated: totalUpdated };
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
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'BRIDGE_SYNC_ORIGIN' && isValidServerOrigin(msg.serverUrl)) {
    const liveOrigin = new URL(msg.serverUrl).origin.replace(/\\/+$/, '');
    const tabId = sender && sender.tab && sender.tab.id ? sender.tab.id : null;
    const frameId = sender && typeof sender.frameId === 'number' ? sender.frameId : null;
    chrome.storage.local
      .get(['serverUrl'])
      .then((stored) => {
        const updates = { lastBridgeAt: Date.now() };
        if (tabId) updates.bridgeTabId = tabId;
        if (frameId !== null) updates.bridgeFrameId = frameId;
        if (liveOrigin && stored.serverUrl !== liveOrigin) {
          updates.serverUrl = liveOrigin;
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
    if (isSyncRunning) {
      sendResponse({ ok: false, started: false, busy: true, error: 'กำลังดึงข้อมูลอยู่ในขณะนี้ กรุณารอสักครู่' });
      return false;
    }
    runScheduledSync(true, null).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'START_SYNC_GROUP' && msg.groupId) {
    if (isSyncRunning) {
      sendResponse({ ok: false, started: false, busy: true, error: 'กำลังดึงข้อมูลอยู่ในขณะนี้ กรุณารอสักครู่' });
      return false;
    }
    runScheduledSync(false, String(msg.groupId)).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.type === 'START_SYNC_TAB' && msg.tabId) {
    if (isSyncRunning) {
      sendResponse({ ok: false, started: false, busy: true, error: 'กำลังดึงข้อมูลอยู่ในขณะนี้ กรุณารอสักครู่' });
      return false;
    }
    isSyncRunning = true;
    (async () => {
      const cfg = await getConfig();
      let days = Math.max(15, Number(cfg.historyDays) || 15);
      try {
        try {
          const settingsRes = await apiFetch(cfg, '/api/extension/groups', { method: 'GET' });
          if (settingsRes && settingsRes.settings && settingsRes.settings.historyDays) {
            days = Math.max(15, Number(settingsRes.settings.historyDays) || days);
            await chrome.storage.local.set({ historyDays: days });
          }
        } catch (_e) {}

        await chrome.storage.local.set({
          syncState: 'running',
          syncProgress: 'กำลังดึงโพสต์ย้อนหลัง ' + days + ' วันจากหน้าปัจจุบัน...',
          lastError: ''
        });
        const res = await scrapeTabHistory(
          cfg,
          msg.tabId,
          '',
          '',
          days,
          'กำลังดึงหน้าปัจจุบัน (ย้อนหลัง ' + days + ' วัน)'
        );
        await chrome.storage.local.set({
          syncState: 'idle',
          syncProgress: '',
          lastSyncAt: new Date().toISOString(),
          lastSyncSummary:
            'ดึงหน้านี้สำเร็จ (+ใหม่ ' +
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

  const contentJs = `// G-PLUS Facebook Group & Page DOM Extractor (Posts, Comments, Photos & Stickers)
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

  function parseCount(text) {
    if (!text) return 0;
    const clean = text.replace(/,/g, '').trim();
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

  function parseFacebookTimestamp(rawText) {
    if (!rawText) return null;
    const cleaned = cleanTimeText(rawText);
    if (!cleaned || cleaned.length > 100) return null;
    const text = cleaned.replace(/^(?:เมื่อ|ประมาณ|โพสต์เมื่อ|posted\\s+on|commented\\s+on)\\s+/i, '').trim();
    const now = Date.now();

    // ISO date string
    if (/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}/.test(text)) {
      const isoMs = Date.parse(text);
      if (!Number.isNaN(isoMs)) return new Date(isoMs).toISOString();
    }

    if (/^(?:เมื่อสักครู่|เมื่อครู่|สักครู่|just now|now)$/i.test(text)) {
      return new Date(now).toISOString();
    }

    const secMatch = text.match(/^(\\d+)\\s*(?:วินาที|วินาทีที่แล้ว|secs?|seconds?|s)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (secMatch) {
      return new Date(now - parseInt(secMatch[1], 10) * 1000).toISOString();
    }

    const minMatch = text.match(/^(\\d+)\\s*(?:นาที|น\\.|mins?|minutes?|m)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (minMatch) {
      return new Date(now - parseInt(minMatch[1], 10) * 60 * 1000).toISOString();
    }

    const hrMatch = text.match(/^(\\d+)\\s*(?:ชม\\.?|ชั่วโมง|hrs?|hours?|h)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (hrMatch) {
      return new Date(now - parseInt(hrMatch[1], 10) * 3600 * 1000).toISOString();
    }

    const dayRelMatch = text.match(/^(\\d+)\\s*(?:วัน|days?|d)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (dayRelMatch) {
      return new Date(now - parseInt(dayRelMatch[1], 10) * 86400 * 1000).toISOString();
    }

    const wkRelMatch = text.match(/^(\\d+)\\s*(?:สัปดาห์|อาทิตย์|wks?|weeks?|w)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (wkRelMatch) {
      return new Date(now - parseInt(wkRelMatch[1], 10) * 7 * 86400 * 1000).toISOString();
    }

    const yrRelMatch = text.match(/^(\\d+)\\s*(?:ปี|yrs?|years?|y)(?:\\s*ที่แล้ว|\\s*ago)?$/i);
    if (yrRelMatch) {
      return new Date(now - parseInt(yrRelMatch[1], 10) * 365 * 86400 * 1000).toISOString();
    }

    if (/^(?:วันนี้|today)/i.test(text)) {
      const d = new Date(now);
      const t = parseTimePart(text);
      if (t.found) d.setHours(t.h, t.min, 0, 0);
      return d.toISOString();
    }

    if (/^(?:เมื่อวาน(?:นี้)?|yesterday)/i.test(text)) {
      const d = new Date(now - 86400 * 1000);
      const t = parseTimePart(text);
      if (t.found) d.setHours(t.h, t.min, 0, 0);
      return d.toISOString();
    }

    // Thai date format: "28 พ.ย.", "วันพุธที่ 4 ธันวาคม 2026 เวลา 14:30 น.", "28 พ.ย. 2569", "4 ธ.ค. 69"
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
      if (!Number.isNaN(candidate.getTime())) return candidate.toISOString();
    }

    // English date format: "November 28 at 2:30 PM", "28 Nov 2026", "Thursday, December 3, 2026 at 11:45 PM"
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
        if (!Number.isNaN(candidate.getTime())) return candidate.toISOString();
      }
    }

    // Numeric format: DD/MM/YYYY
    const slashMatch = text.match(/(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})/);
    if (slashMatch) {
      const day = parseInt(slashMatch[1], 10);
      const month = parseInt(slashMatch[2], 10) - 1;
      let year = parseInt(slashMatch[3], 10);
      if (year >= 2400) year -= 543;
      const t = parseTimePart(text);
      const candidate = new Date(year, month, day, t.h, t.min, 0, 0);
      if (!Number.isNaN(candidate.getTime())) return candidate.toISOString();
    }

    return null;
  }

  function collectNodeTimeStrings(el) {
    const out = [];
    if (!el) return out;
    const push = (v) => {
      const c = cleanTimeText(v);
      if (c && out.indexOf(c) === -1) out.push(c);
    };
    push(el.getAttribute('aria-label'));
    push(el.getAttribute('title'));
    push(el.getAttribute('data-tooltip-content'));
    if (el.querySelectorAll) {
      const labeled = el.querySelectorAll('[aria-label], [title], abbr, time');
      for (const child of labeled) {
        push(child.getAttribute('aria-label'));
        push(child.getAttribute('title'));
        push(child.innerText);
      }
    }
    push(el.innerText);
    return out;
  }

  function extractPostTimestamp(postRoot, commentRoots) {
    const utimeEl = Array.from(postRoot.querySelectorAll('[data-utime]')).find(
      (el) => !isNodeInsideComment(el, commentRoots)
    );
    if (utimeEl) {
      const sec = parseInt(utimeEl.getAttribute('data-utime') || '', 10);
      if (!Number.isNaN(sec) && sec > 1000000000) {
        return { iso: new Date(sec * 1000).toISOString(), parsed: true };
      }
    }

    const timeEl = Array.from(postRoot.querySelectorAll('time[datetime]')).find(
      (el) => !isNodeInsideComment(el, commentRoots)
    );
    if (timeEl) {
      const dt = Date.parse(timeEl.getAttribute('datetime') || '');
      if (!Number.isNaN(dt)) {
        return { iso: new Date(dt).toISOString(), parsed: true };
      }
    }

    // Pass 1: Permalink links in post header (most reliable timestamp source)
    const permalinkCandidates = Array.from(
      postRoot.querySelectorAll(
        'a[href*="/posts/"], a[href*="/permalink/"], a[href*="permalink.php"], a[href*="story_fbid="], a[href*="/videos/"], a[href*="/reel/"]'
      )
    ).filter((el) => !isNodeInsideComment(el, commentRoots));

    for (const el of permalinkCandidates) {
      for (const raw of collectNodeTimeStrings(el)) {
        const parsed = parseFacebookTimestamp(raw);
        if (parsed) return { iso: parsed, parsed: true };
      }
    }

    // Pass 2: Header timestamp tags outside post body text
    const fallbackCandidates = Array.from(
      postRoot.querySelectorAll('abbr, a[role="link"], span[id], a[href*="/photo"], span[aria-label], div[aria-label]')
    ).filter(
      (el) =>
        !isNodeInsideComment(el, commentRoots) &&
        !el.closest('[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]')
    );

    for (const el of fallbackCandidates) {
      for (const raw of collectNodeTimeStrings(el)) {
        const parsed = parseFacebookTimestamp(raw);
        if (parsed) return { iso: parsed, parsed: true };
      }
    }

    return { iso: new Date().toISOString(), parsed: false };
  }

  function extractCommentTimestamp(commentEl, commentRootSet) {
    const isOwnNode = (node) => !commentRootSet || !isInsideNestedComment(node, commentEl, commentRootSet);
    const utimeEl = Array.from(commentEl.querySelectorAll('[data-utime]')).find(isOwnNode);
    if (utimeEl) {
      const sec = parseInt(utimeEl.getAttribute('data-utime') || '', 10);
      if (!Number.isNaN(sec) && sec > 1000000000) {
        return { iso: new Date(sec * 1000).toISOString(), parsed: true };
      }
    }

    const timeEl = Array.from(commentEl.querySelectorAll('time[datetime]')).find(isOwnNode);
    if (timeEl) {
      const dt = Date.parse(timeEl.getAttribute('datetime') || '');
      if (!Number.isNaN(dt)) {
        return { iso: new Date(dt).toISOString(), parsed: true };
      }
    }

    // Prioritize explicit comment timestamp links before general role=link elements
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

    for (const el of primaryNodes) {
      for (const raw of collectNodeTimeStrings(el)) {
        const parsed = parseFacebookTimestamp(raw);
        if (parsed) return { iso: parsed, parsed: true };
      }
    }

    // Fallback: any short span/aria-label inside comment meta bar
    const metaSpans = Array.from(commentEl.querySelectorAll('span[aria-label], span[title], span')).filter(isOwnNode);
    for (const el of metaSpans) {
      const txt = cleanTimeText(el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText);
      if (!txt || txt.length > 50) continue;
      const parsed = parseFacebookTimestamp(txt);
      if (parsed) return { iso: parsed, parsed: true };
    }

    return { iso: new Date().toISOString(), parsed: false };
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
      document.querySelector('[aria-posinset], [role="feed"] [role="article"], [data-ad-rendering-role="story_message"]')
    );
    return hasPass && !hasFeedItems;
  }

  function isCommentElement(el) {
    if (!el || !el.getAttribute) return false;
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (/^(?:ความคิดเห็น|การตอบกลับ|Comment|Reply)|(?:ความคิดเห็นจาก|การตอบกลับจาก|Comment by|Reply by)/i.test(aria)) {
      return true;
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

  function getCommentRoots(postRoot) {
    const roots = [];
    const seen = new Set();
    const candidates = Array.from(
      postRoot.querySelectorAll(
        '[role="article"], [aria-label^="ความคิดเห็น"], [aria-label^="การตอบกลับ"], [aria-label^="Comment by"], [aria-label^="Reply by"], [aria-label*="ความคิดเห็นจาก"], [aria-label*="การตอบกลับจาก"]'
      )
    );
    for (const el of candidates) {
      if (el === postRoot || seen.has(el)) continue;
      if (el.getAttribute('role') === 'article' || isCommentElement(el)) {
        seen.add(el);
        roots.push(el);
      }
    }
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

      // Skip small profile avatars or tiny UI icons when rendered dimensions are known
      if (w > 0 && w <= 48 && h > 0 && h <= 48) continue;
      // Skip SVG/data icons or tiny avatar links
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

  const NOISE_RE = /^(ถูกใจ|แสดงความคิดเห็น|แชร์|ส่ง|ดูเพิ่มเติม|ติดตาม|ติดตามกลับ|ติดตามแล้ว|กำลังติดตาม|เข้าร่วม|ได้รับการสนับสนุน|ผู้มีส่วนร่วมยอดนิยม|ผู้มีส่วนร่วมดาวเด่น|ผู้มีส่วนร่วมหน้าใหม่|แฟนตัวยง|ผู้เขียน|ผู้ดูแล|ผู้ดูแลกลุ่ม|ผู้คุมกฎ|แก้ไขแล้ว|Like|Comment|Share|Send|See more|Follow|Follow back|Following|Join|Sponsored|Top fan|Top contributor|Rising contributor|New contributor|Author|Admin|Moderator|Edited|Reply|ตอบกลับ|\\d+\\s*(?:นาที|ชม\\.|ชั่วโมง|วัน|สัปดาห์|m|h|d|w)|เมื่อสักครู่|Just now)$/i;

  function readTextWithEmojis(node) {
    if (!node) return '';
    const clone = node.cloneNode(true);
    const imgs = clone.querySelectorAll('img[alt]');
    for (const img of imgs) {
      const alt = (img.getAttribute('alt') || '').trim();
      const src = (img.getAttribute('src') || '').toLowerCase();
      if (alt && (src.includes('emoji') || src.includes('/rsrc.php/') || alt.length <= 4)) {
        img.replaceWith(document.createTextNode(alt));
      }
    }
    return (clone.innerText || clone.textContent || '').trim();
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

    for (const commentEl of commentRoots) {
      const nestedRoots = commentRoots.filter((cr) => cr !== commentEl && commentEl.contains(cr));
      const links = Array.from(commentEl.querySelectorAll('a[href]')).filter(
        (a) => !isInsideNestedComment(a, commentEl, commentRootSet)
      );
      let commentId = '';
      let authorName = '';
      let authorUrl = '';

      for (const a of links) {
        const href = a.href || '';
        const replyMatch = href.match(/[?&]reply_comment_id=([^&#]+)/);
        const cidMatch = href.match(/[?&]comment_id=([^&#]+)/);
        if (replyMatch && (!commentId || !commentId.startsWith('r_'))) {
          commentId = 'r_' + replyMatch[1];
        } else if (cidMatch && !commentId) {
          commentId = cidMatch[1];
        }
        if (
          !authorName &&
          (isProfileHref(href) ||
            href.includes('/user/') ||
            href.includes('profile.php') ||
            a.querySelector('span[dir="auto"]') ||
            a.getAttribute('role') === 'link')
        ) {
          const txt = (a.textContent || '').trim();
          if (txt && txt.length > 1 && txt.length < 80 && !NOISE_RE.test(txt)) {
            authorName = txt;
            authorUrl = href.split('&__cft__')[0];
          }
        }
      }

      const textBlocks = Array.from(commentEl.querySelectorAll('div[dir="auto"], span[dir="auto"]')).filter(
        (blk) => !isInsideNestedComment(blk, commentEl, commentRootSet)
      );
      const textParts = [];
      for (const blk of textBlocks) {
        if (blk.closest('a[href]') && (blk.textContent || '').trim() === authorName) continue;
        const t = readTextWithEmojis(blk);
        if (
          t &&
          t !== authorName &&
          t.length >= 1 &&
          !NOISE_RE.test(t) &&
          !textParts.some((u) => u.includes(t) || t.includes(u))
        ) {
          textParts.push(t);
        }
      }
      const content = textParts.join(' ').trim();
      const assets = collectMediaAndStickers(commentEl, nestedRoots);

      if (!content && assets.mediaUrls.length === 0 && assets.stickerUrls.length === 0) {
        continue;
      }

      if (!commentId) {
        const rawKey = [
          groupId,
          authorName,
          content.slice(0, 80),
          assets.mediaUrls[0] || assets.stickerUrls[0] || ''
        ].join(':');
        commentId = 'cmt_' + hashId(rawKey);
      }

      if (seenIds.has(commentId)) continue;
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
        hasParsedTimestamp: commentTs.parsed
      });
    }

    comments.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    return comments.slice(0, 1000);
  }

  function pickBestFeedScope() {
    const scopeCandidates = Array.from(
      document.querySelectorAll('[role="feed"], [data-pagelet="GroupFeed"], [data-pagelet="ProfileTimeline"], [role="main"]')
    );
    let bestScope = null;
    let bestScore = -1;
    for (const sc of scopeCandidates) {
      if (!sc || !sc.querySelectorAll) continue;
      const score = sc.querySelectorAll(
        '[aria-posinset], [data-pagelet^="FeedUnit_"], [data-ad-rendering-role="story_message"], [role="article"]'
      ).length;
      if (score > bestScore) {
        bestScore = score;
        bestScope = sc;
      }
    }
    if (bestScope && bestScore > 0) return bestScope;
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
    const addCandidate = (el) => {
      if (!el || seenEl.has(el)) return;
      if (isCommentElement(el)) return;
      const txt = (el.innerText || '').slice(0, 120);
      if (/^(คุณคิดอะไรอยู่|Write something|สร้างโพสต์|Create post)/i.test(txt.trim()) && !el.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="]')) {
        return;
      }
      let target = el;
      const innerArticle = el.querySelector('[role="article"]');
      if (
        el.getAttribute('role') !== 'article' &&
        innerArticle &&
        !isCommentElement(innerArticle)
      ) {
        target = innerArticle;
      }
      if (seenEl.has(target)) return;
      for (const existing of containers) {
        if (existing.contains(target) || target.contains(existing)) return;
      }
      seenEl.add(target);
      containers.push(target);
    };

    // Priority: active single-post lightbox/modal dialog (e.g. "โพสต์ของ ...")
    if (openDialogs.length > 0) {
      const topDlg = openDialogs[openDialogs.length - 1];
      const dlgArticles = Array.from(topDlg.querySelectorAll('[role="article"]')).filter(
        (art) => !isCommentElement(art) && !(art.parentElement && art.parentElement.closest('[role="article"]') && !isCommentElement(art.parentElement.closest('[role="article"]')))
      );
      if (dlgArticles.length > 0) {
        dlgArticles.forEach(addCandidate);
      } else {
        seenEl.add(topDlg);
        containers.push(topDlg);
      }
      if (containers.length > 0) return containers;
    }

    const scope = pickBestFeedScope();
    if (!scope || !scope.querySelectorAll) return [];

    // Strategy 1: Comet [aria-posinset] feed cards
    Array.from(scope.querySelectorAll('[aria-posinset]')).forEach(addCandidate);

    // Strategy 2: Comet FeedUnit pagelets
    Array.from(scope.querySelectorAll('[data-pagelet^="FeedUnit_"]')).forEach(addCandidate);

    // Strategy 3: Top-level non-comment [role="article"]
    const allArticles = Array.from(scope.querySelectorAll('[role="article"]'));
    for (const art of allArticles) {
      if (isCommentElement(art)) continue;
      const parentArt = art.parentElement ? art.parentElement.closest('[role="article"]') : null;
      if (parentArt && !isCommentElement(parentArt)) continue;
      addCandidate(art);
    }

    // Strategy 4: Direct children of any [role="feed"] containing a story message or permalink
    if (containers.length === 0) {
      const feedEls = Array.from(document.querySelectorAll('[role="feed"]'));
      for (const feedEl of feedEls) {
        for (const child of Array.from(feedEl.children)) {
          if (
            child.querySelector(
              '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"], a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid="], a[href*="/photo"]'
            )
          ) {
            addCandidate(child);
          }
        }
      }
    }

    return containers;
  }

  function scrollStepInPage(allowDialogScroll, isStalled) {
    if (allowDialogScroll) {
      const openDialogs = getOpenPostDialogs();
      if (openDialogs.length > 0) {
        const dlg = openDialogs[openDialogs.length - 1];
        const scrollables = [dlg, ...Array.from(dlg.querySelectorAll('div'))].filter(
          (el) => el.scrollHeight > el.clientHeight + 80
        );
        for (const sc of scrollables) {
          const style = window.getComputedStyle ? window.getComputedStyle(sc) : null;
          if (style && /(auto|scroll)/.test(style.overflowY || '') && sc.scrollTop + sc.clientHeight < sc.scrollHeight - 20) {
            const before = sc.scrollTop;
            sc.scrollTop += Math.max(450, Math.round(sc.clientHeight * 0.78));
            sc.dispatchEvent(new Event('scroll'));
            if (sc.scrollTop > before) return { moved: true, mode: 'dialog' };
          }
        }
      }
    }

    const beforeWin = window.scrollY || document.documentElement.scrollTop || 0;
    const stepPx = Math.max(550, Math.min(900, Math.round((window.innerHeight || 850) * 0.78)));
    if (isStalled) {
      window.scrollBy(0, -240);
      window.dispatchEvent(new Event('scroll'));
      const targetY = Math.min(
        document.body ? document.body.scrollHeight : beforeWin + stepPx,
        beforeWin + stepPx + 200
      );
      window.scrollTo({ top: targetY, behavior: 'auto' });
    } else {
      window.scrollBy({ top: stepPx, behavior: 'auto' });
    }
    window.dispatchEvent(new Event('scroll'));
    const afterWin = window.scrollY || document.documentElement.scrollTop || 0;
    return { moved: afterWin > beforeWin + 10, mode: 'window' };
  }

  function expandComments(allowModalToggle = false) {
    let clicked = 0;

    // 1. If a comment filter menu ("ความคิดเห็นทั้งหมด" / "All comments") is currently open, select it first
    const menuItems = Array.from(
      document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"], [role="menuitem"], [role="menuitemradio"], [role="option"]')
    );
    let selectedFilter = false;
    for (const mi of menuItems) {
      if (mi.dataset && mi.dataset.gplusExpanded === '1') continue;
      const txt = (mi.innerText || mi.textContent || '').replace(/\\s+/g, ' ').trim();
      if (/^(?:ความคิดเห็นทั้งหมด|ทั้งหมด|All comments)/i.test(txt)) {
        try {
          if (mi.dataset) mi.dataset.gplusExpanded = '1';
          mi.click();
          clicked++;
          selectedFilter = true;
          return clicked;
        } catch (e) {}
      }
    }
    if (!selectedFilter) {
      for (const mi of menuItems) {
        if (mi.dataset && mi.dataset.gplusExpanded === '1') continue;
        const txt = (mi.innerText || mi.textContent || '').replace(/\\s+/g, ' ').trim();
        if (/^(?:ใหม่ล่าสุด|Newest|Most recent)/i.test(txt)) {
          try {
            if (mi.dataset) mi.dataset.gplusExpanded = '1';
            mi.click();
            clicked++;
            return clicked;
          } catch (e) {}
        }
      }
    }

    const expandScope =
      getOpenPostDialogs().slice(-1)[0] ||
      pickBestFeedScope() ||
      document.body ||
      document;

    // 2. Switch "เกี่ยวข้องมากที่สุด" / "Most relevant" dropdowns to reveal hidden comments
    const filterButtons = Array.from(expandScope.querySelectorAll('[role="button"], span[role="button"], [aria-haspopup="menu"]'));
    for (const btn of filterButtons) {
      if (btn.dataset && btn.dataset.gplusFilterClicked === '1') continue;
      const txt = (btn.innerText || btn.textContent || btn.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
      if (/^(?:เกี่ยวข้องมากที่สุด|ความคิดเห็นที่เกี่ยวข้องมากที่สุด|ยอดนิยม|Most relevant|Top comments|Relevant)(?:\\s*[▾▼])?$/i.test(txt)) {
        try {
          if (btn.dataset) btn.dataset.gplusFilterClicked = '1';
          btn.click();
          clicked++;
          return clicked;
        } catch (e) {}
      }
    }

    // 3. Expand all inline "View more comments", "ดูการตอบกลับ ... รายการ", and "See more" controls
    const buttons = Array.from(expandScope.querySelectorAll('[role="button"], span[role="button"], a[role="button"]'));
    for (const btn of buttons) {
      if (clicked >= 150) break;
      if (btn.dataset && btn.dataset.gplusExpanded === '1') continue;
      const anchor = btn.closest('a[href]');
      if (anchor) {
        const ah = (anchor.getAttribute('href') || '').trim();
        if (ah && ah !== '#' && !ah.startsWith('javascript:')) continue;
      }
      const txt = (btn.innerText || btn.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!txt || txt.length > 90) continue;

      const isPostOrCommentBtn = Boolean(
        btn.closest('[role="article"], [aria-posinset], [data-pagelet^="FeedUnit_"], [role="dialog"]')
      );
      if (/^(?:ดูเพิ่มเติม|See more)$/i.test(txt)) {
        if (!isPostOrCommentBtn) continue;
        try {
          if (btn.dataset) btn.dataset.gplusExpanded = '1';
          btn.click();
          clicked++;
        } catch (e) {}
        continue;
      }

      if (
        /^(?:ดูความคิดเห็นก่อนหน้า|ดูความคิดเห็นก่อนหน้านี้|แสดงความคิดเห็นก่อนหน้า|ดูความคิดเห็นทั้งหมด|ดูความคิดเห็นเพิ่มเติม|ดูอีก\\s*\\d+\\s*(?:ความคิดเห็น|รายการ)|ดูความคิดเห็นอีก\\s*\\d+\\s*(?:รายการ|ความคิดเห็น)|แสดงความคิดเห็นเพิ่มเติม|แสดงความคิดเห็นทั้งหมด|ความคิดเห็นก่อนหน้า|ความคิดเห็นเพิ่มเติม|ดูการตอบกลับ|ดู\\s*\\d+\\s*การตอบกลับ|ดูคำตอบ|ตอบกลับ\\s*\\d+\\s*รายการ|\\d+\\s*การตอบกลับ|View\\s+(?:previous|all|more|\\d+(?:\\s+more)?)\\s+(?:comments?|repl(?:y|ies))|More\\s+(?:comments?|repl(?:y|ies))|Show\\s+more\\s+(?:comments?|repl(?:y|ies))|\\d+\\s+(?:more\\s+)?(?:comments?|repl(?:y|ies))$)/i.test(
          txt
        ) ||
        /(?:ตอบกลับ\\s*·\\s*\\d+\\s*การตอบกลับ|replied\\s*·\\s*\\d+\\s*repl(?:y|ies))$/i.test(txt)
      ) {
        try {
          if (btn.dataset) btn.dataset.gplusExpanded = '1';
          btn.click();
          clicked++;
        } catch (e) {}
      }
    }

    // 4. In single-post / modal view, click comment counter toggle if no comments are rendered yet
    if (allowModalToggle) {
      const postContainers = findPostContainers();
      for (const postRoot of postContainers) {
        if (clicked >= 150) break;
        if (getCommentRoots(postRoot).length > 0) continue;
        const toggles = Array.from(postRoot.querySelectorAll('[role="button"], span[role="button"]'));
        for (const btn of toggles) {
          if (btn.dataset && btn.dataset.gplusToggleComments === '1') continue;
          if (btn.closest('a[href]')) continue;
          const txt = (btn.innerText || btn.textContent || '').replace(/\\s+/g, ' ').trim();
          if (/^\\d+(?:[.,]\\d+)?[KkMm]?\\s*(?:ความคิดเห็น|Comments?)$/i.test(txt)) {
            try {
              if (btn.dataset) btn.dataset.gplusToggleComments = '1';
              btn.click();
              clicked++;
              break;
            } catch (e) {}
          }
        }
      }
    }

    return clicked;
  }

  function isProfileHref(href) {
    try {
      const u = new URL(href, window.location.origin);
      if (!u.hostname.endsWith('facebook.com')) return false;
      if (u.pathname === '/profile.php') return Boolean(u.searchParams.get('id'));
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length !== 1) return false;
      const reserved = [
        'groups', 'posts', 'photo.php', 'photo', 'watch', 'reel', 'video', 'share',
        'hashtag', 'search', 'events', 'marketplace', 'gaming', 'stories',
        'permalink.php', 'plugins', 'login', 'help', 'policies', 'privacy'
      ];
      if (reserved.indexOf(parts[0]) !== -1) return false;
      return /^[A-Za-z0-9._-]+$/.test(parts[0]);
    } catch (e) {
      return false;
    }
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
      const links = Array.from(postRoot.querySelectorAll('a[href]')).filter(
        (a) => !isNodeInsideComment(a, commentRoots)
      );

      let postUrl = '';
      let postId = '';
      let authorName = '';
      let authorUrl = '';

      let photoFallbackUrl = '';
      let photoFallbackId = '';

      for (const a of links) {
        const href = a.href || '';
        const grpPostMatch = href.match(/\\/groups\\/[^/]+\\/(?:posts|permalink)\\/([^/?&#]+)/);
        const pagePostMatch = href.match(/\\/(?:posts|videos|reel)\\/([^/?&#]+)/);
        const sharePostMatch = href.match(/\\/share\\/(?:p|r|v)\\/([^/?&#]+)/);
        const storyMatch = href.match(/[?&](?:story_fbid|multi_permalinks|v)=([^&#]+)/);
        const photoMatch = href.match(/\\/photo(?:\\.php)?\\?[^#]*fbid=([^&#]+)/);
        if ((grpPostMatch || pagePostMatch || sharePostMatch || storyMatch) && !postUrl) {
          postUrl = href.split('&__cft__')[0].split('?__cft__')[0];
          postId =
            (grpPostMatch && grpPostMatch[1]) ||
            (pagePostMatch && pagePostMatch[1]) ||
            (sharePostMatch && sharePostMatch[1]) ||
            (storyMatch && storyMatch[1]) ||
            '';
        } else if (photoMatch && !photoFallbackUrl) {
          photoFallbackUrl = href.split('&__cft__')[0].split('?__cft__')[0];
          photoFallbackId = photoMatch[1];
        }

        if (!authorName) {
          const isProfileNode =
            a.closest('[data-ad-rendering-role="profile_name"], h2, h3, h4, strong') ||
            isProfileHref(href) ||
            href.includes('/user/') ||
            href.includes('profile.php');
          if (isProfileNode) {
            const txt = (a.textContent || '').trim();
            if (txt && txt.length > 1 && txt.length < 80 && !NOISE_RE.test(txt)) {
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
        const locStory = locHref.match(/[?&](?:story_fbid|fbid|v)=([^&#]+)/);
        if (locGrp || locPage || locStory) {
          postId = (locGrp && locGrp[1]) || (locPage && locPage[1]) || (locStory && locStory[1]) || '';
          if (!postUrl) postUrl = locHref.split('&__cft__')[0].split('?__cft__')[0];
        }
      }

      if (!authorName) {
        const profileHeading = postRoot.querySelector('[data-ad-rendering-role="profile_name"], h2, h3, h4');
        if (profileHeading && !isNodeInsideComment(profileHeading, commentRoots)) {
          const txt = (profileHeading.textContent || '').trim();
          if (txt && txt.length > 1 && txt.length < 80 && !NOISE_RE.test(txt)) {
            authorName = txt;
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
          const t = (blk.innerText || blk.textContent || '').trim();
          if (
            t &&
            t.length >= 2 &&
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
            !blk.closest('h2, h3, h4, [data-ad-rendering-role="profile_name"]')
        );
        collectFromBlocks(fallbackBlocks);
      }

      const postContent = uniqueLines.join('\\n').trim();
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
      const headSnippet = fullText.slice(0, 120);
      const isPinned = domIdx <= 1 && /ปักหมุด|โพสต์แนะนำ|Pinned|Featured/i.test(headSnippet);

      const nonCommentLabels = Array.from(postRoot.querySelectorAll('[aria-label]'))
        .filter((el) => !isNodeInsideComment(el, commentRoots))
        .map((el) => el.getAttribute('aria-label') || '')
        .join(' | ');
      const metricSource = fullText + ' | ' + nonCommentLabels;

      const likeMatch =
        metricSource.match(/(\\d+(?:[.,]\\d+)?[KkMm]|\\d+\\s*(?:พัน|หมื่น|แสน))\\s*(?:ถูกใจ|Likes?|ความรู้สึก)/i) ||
        metricSource.match(/(?:ถูกใจ|ความรู้สึกทั้งหมด)[:\\s]*(\\d+(?:[.,]\\d+)?[KkMm]?)/i);
      const commentMatch =
        metricSource.match(/(\\d+(?:[.,]\\d+)?[KkMm]|\\d+\\s*(?:พัน|หมื่น|แสน))\\s*(?:ความคิดเห็น|Comments?)/i) ||
        metricSource.match(/(?:ความคิดเห็น)[:\\s]*(\\d+(?:[.,]\\d+)?[KkMm]?)/i);
      const shareMatch =
        metricSource.match(/(\\d+(?:[.,]\\d+)?[KkMm]|\\d+\\s*(?:พัน|หมื่น|แสน))\\s*(?:แชร์|Shares?)/i) ||
        metricSource.match(/(?:แชร์)[:\\s]*(\\d+(?:[.,]\\d+)?[KkMm]?)/i);

      const ts = extractPostTimestamp(postRoot, commentRoots);

      const likeCount = likeMatch ? parseCount(likeMatch[1]) : 0;
      const commentCount = Math.max(comments.length, commentMatch ? parseCount(commentMatch[1]) : 0);
      const shareCount = shareMatch ? parseCount(shareMatch[1]) : 0;
      const commentSig = comments
        .map((c) => c.commentId + ':' + (c.content || '').length + ':' + (c.hasParsedTimestamp ? 1 : 0))
        .join(',');
      const snapshot = [
        postContent.length,
        postAssets.mediaUrls.length,
        postAssets.stickerUrls.length,
        comments.length,
        commentSig,
        likeCount,
        commentCount,
        shareCount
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
        feedOrder: domIdx,
        isPinned,
        engagementMetrics: {
          likes: likeCount,
          comments: commentCount,
          shares: shareCount
        }
      });
    }

    posts.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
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

  window.__gplusExpandComments = expandComments;
  window.__gplusScrollStep = scrollStepInPage;
  window.__gplusExtractGroupPosts = extractGroupPosts;
  window.__gplusInspectPage = inspectPage;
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
  <h1>G-PLUS Collector</h1>
  <p>ดึงโพสต์ คอมเมนต์ รูปภาพ และสติกเกอร์จาก Facebook (เรียงจากใหม่ล่าสุด ย้อนหลังอย่างน้อย 15 วัน)</p>

  <label>G-PLUS Server URL</label>
  <input id="serverUrl" type="url" />

  <label>Extension Token</label>
  <input id="extensionToken" type="password" />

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

  <div id="status" class="status">พร้อมเชื่อมต่อระบบ G-PLUS</div>
  <div id="meta" class="meta"></div>
  <script src="popup.js"></script>
</body>
</html>
`;

  const popupJs = `document.addEventListener('DOMContentLoaded', async () => {
  const serverInput = document.getElementById('serverUrl');
  const tokenInput = document.getElementById('extensionToken');
  const freqSelect = document.getElementById('frequencyMinutes');
  const autoCheckbox = document.getElementById('autoEnabled');
  const statusEl = document.getElementById('status');
  const metaEl = document.getElementById('meta');

  function renderMeta(cfg) {
    const parts = [];
    parts.push('Auto-Sync: ' + (cfg.autoEnabled !== false ? 'เปิดทำงาน' : 'ปิด'));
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
    statusEl.textContent = 'กำลังเริ่มดึงโพสต์ย้อนหลัง 15 วันจากหน้านี้ (เรียงจากใหม่ล่าสุด)...';
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id || !tab.url || !tab.url.includes('facebook.com/')) {
      statusEl.textContent = 'กรุณาเปิดหน้ากลุ่มหรือเพจ Facebook ก่อนกดดึงข้อมูล';
      return;
    }
    chrome.runtime.sendMessage({ type: 'START_SYNC_TAB', tabId: tab.id }, (resp) => {
      if (chrome.runtime.lastError) {
        statusEl.textContent = 'เกิดข้อผิดพลาด: ' + chrome.runtime.lastError.message;
      } else if (resp && resp.started) {
        statusEl.textContent = 'กำลังเลื่อนฟีดดึงย้อนหลัง 15 วัน (ติดตามผลได้ที่นี่หรือบนเว็บ G-PLUS)';
      }
    });
  });

  document.getElementById('syncAllBtn').addEventListener('click', () => {
    statusEl.textContent = 'กำลังเริ่มซิงค์ทุกกลุ่มย้อนหลัง 15 วันในพื้นหลัง...';
    chrome.runtime.sendMessage({ type: 'START_SYNC_NOW' }, (resp) => {
      if (chrome.runtime.lastError) {
        statusEl.textContent = 'ไม่สามารถสั่งเริ่มซิงค์ได้: ' + chrome.runtime.lastError.message;
      } else if (resp && resp.started) {
        statusEl.textContent = 'เริ่มซิงค์ทุกกลุ่มแล้ว (ทำงานต่อเนื่องแม้ปิดหน้าต่างนี้)';
      }
    });
  });
});
`;

  return [
    {
      filename: 'manifest.json',
      language: 'json',
      description: 'Manifest V3 permission and content-script configuration',
      content: manifestJson,
    },
    {
      filename: 'background.js',
      language: 'javascript',
      description: '1-minute Auto-Sync scheduler, AI Studio proxy fallback, retry & failure alerting',
      content: backgroundJs,
    },
    {
      filename: 'content.js',
      language: 'javascript',
      description: 'Multi-strategy DOM extractor for Public/Private Facebook Groups, Pages, Comments & Stickers',
      content: contentJs,
    },
    {
      filename: 'popup.html',
      language: 'html',
      description: 'Extension popup UI with Auto-Sync toggle, live progress & manual sync trigger',
      content: popupHtml,
    },
    {
      filename: 'popup.js',
      language: 'javascript',
      description: 'Popup controller with dynamic injection, auto-scroll retry & live progress listener',
      content: popupJs,
    },
    {
      filename: 'bridge.js',
      language: 'javascript',
      description: 'Web-to-Extension command bridge enabling 1-click sync from G-PLUS Web UI',
      content: `// G-PLUS Web App <-> Extension Command Bridge
(function () {
  function isGplusFrame() {
    return (
      (document.title || '').includes('G-PLUS') ||
      Boolean(document.getElementById('root'))
    );
  }

  function syncOriginWithBackground() {
    if (!isGplusFrame()) return;
    try {
      const p = chrome.runtime.sendMessage({
        type: 'BRIDGE_SYNC_ORIGIN',
        serverUrl: window.location.origin
      });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_e) {}
  }

  function postBridgeState() {
    try {
      chrome.storage.local
        .get([
          'syncState',
          'syncProgress',
          'lastSyncAt',
          'lastSyncSummary',
          'lastError',
          'autoEnabled',
          'frequencyMinutes'
        ])
        .then((state) => {
          window.postMessage(
            {
              source: 'GPLUS_EXTENSION_BRIDGE',
              type: 'BRIDGE_STATE',
              payload: {
                connected: true,
                version: '1.3.6',
                syncState: state.syncState || 'idle',
                syncProgress: state.syncProgress || '',
                lastSyncAt: state.lastSyncAt || null,
                lastSyncSummary: state.lastSyncSummary || null,
                lastError: state.lastError || null,
                autoEnabled: state.autoEnabled !== false,
                frequencyMinutes: Number(state.frequencyMinutes) || 15
              }
            },
            window.location.origin
          );
        })
        .catch(() => {});
    } catch (_e) {}
  }

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || msg.type !== 'PROXY_API_FETCH') return false;
      if (!isGplusFrame() && window.location.origin !== msg.targetOrigin) {
        return false;
      }
      const headers = { 'X-Extension-Token': msg.extensionToken || '' };
      if (msg.body) headers['Content-Type'] = 'application/json';
      fetch(msg.apiPath, {
        method: msg.method || 'GET',
        credentials: 'include',
        headers,
        body: msg.body || undefined
      })
        .then(async (res) => {
          const ct = res.headers.get('content-type') || '';
          const text = await res.text();
          sendResponse({
            ok: res.ok,
            status: res.status,
            ct,
            text,
            origin: window.location.origin,
            isGplusFrame: isGplusFrame()
          });
        })
        .catch((err) => {
          sendResponse({
            ok: false,
            status: 0,
            ct: '',
            text: '',
            error: err && err.message ? err.message : 'fetch failed',
            origin: window.location.origin,
            isGplusFrame: isGplusFrame()
          });
        });
      return true;
    });
  } catch (_e) {}

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'GPLUS_WEB_APP') return;
    const msg = event.data;
    if (msg.type === 'PING_EXTENSION') {
      syncOriginWithBackground();
      postBridgeState();
      return;
    }
    if (msg.type === 'CMD_SYNC_ALL') {
      try {
        chrome.runtime.sendMessage({ type: 'START_SYNC_NOW' }, (resp) => {
          window.postMessage(
            {
              source: 'GPLUS_EXTENSION_BRIDGE',
              type: 'CMD_ACK',
              requestId: msg.requestId || null,
              ok: Boolean(resp && resp.started),
              error: chrome.runtime.lastError ? chrome.runtime.lastError.message : null
            },
            window.location.origin
          );
          postBridgeState();
        });
      } catch (_e) {}
      return;
    }
    if (msg.type === 'CMD_SYNC_GROUP' && msg.groupId) {
      try {
        chrome.runtime.sendMessage(
          { type: 'START_SYNC_GROUP', groupId: String(msg.groupId) },
          (resp) => {
            window.postMessage(
              {
                source: 'GPLUS_EXTENSION_BRIDGE',
                type: 'CMD_ACK',
                requestId: msg.requestId || null,
                ok: Boolean(resp && resp.started),
                error: chrome.runtime.lastError ? chrome.runtime.lastError.message : null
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
`,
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
