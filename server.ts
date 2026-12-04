import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import path from 'path';
import type {
  AlertChannelConfig,
  DashboardMetrics,
  FbGroup,
  FbPost,
  FrequencyMinutes,
  GroupPrivacy,
  GroupStatus,
  GroupType,
  KeywordCategory,
  KeywordRule,
  MenuKey,
  PermissionLevel,
  PostComment,
  RolePermissionMap,
  SourceKind,
  UserRole,
} from './src/types.js';
import {
  analyzePostSentimentWithGemini,
  analyzePostsBatchWithGemini,
  GeminiQuotaError,
  isGeminiCooldownActive,
  matchKeywords,
} from './server/ai.js';
import { dispatchAlerts, validateExternalWebhookUrl } from './server/alerts.js';
import {
  type AuthenticatedRequest,
  getEnvAdminPasscode,
  hashPassword,
  isSetupNeeded,
  requireAnyEdit,
  requireAuth,
  requireExtensionToken,
  requirePermission,
  resolveRequestUser,
  sanitizeUser,
  signSessionToken,
  verifyPassword,
} from './server/auth.js';
import { DEFAULT_ROLE_PERMISSIONS, loadDb, saveDb } from './server/db.js';
import { buildExtensionZipBuffer, getExtensionFiles } from './server/extensionBuilder.js';

dotenv.config({ path: '.env.local' });
dotenv.config();

const app = express();
const requestedPort = Number(process.env.PORT || process.env.GPLUS_PORT);
const PORT = Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort < 65536 ? requestedPort : 3000;
const HOST = process.env.HOST || process.env.GPLUS_HOST || '0.0.0.0';
const MAX_INGEST_POSTS = 500;

process.on('unhandledRejection', (reason) => {
  console.error('[G-PLUS] Unhandled promise rejection:', reason);
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

app.use(express.json({ limit: '10mb' }));

type AsyncRoute = (
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) => Promise<unknown>;

/** Express 4 does not catch rejected promises in async handlers; route them to the error middleware. */
function asyncHandler(handler: AsyncRoute): express.RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

function isLoginBlocked(key: string): boolean {
  const entry = loginAttempts.get(key);
  if (!entry) return false;
  if (entry.resetAt <= Date.now()) {
    loginAttempts.delete(key);
    return false;
  }
  return entry.count >= LOGIN_MAX_ATTEMPTS;
}

function recordLoginFailure(key: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return;
  }
  entry.count += 1;
}

function clearLoginFailures(key: string): void {
  loginAttempts.delete(key);
}

// Restricted CORS only for Chrome Extension ingestion routes authenticated via X-Extension-Token
function extensionCors(req: express.Request, res: express.Response, next: express.NextFunction) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (origin && origin.startsWith('chrome-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Extension-Token');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

function parseGroupInput(
  rawUrlOrId: string,
  explicitKind?: SourceKind
): { groupId: string; url: string; sourceKind: SourceKind } {
  const trimmed = rawUrlOrId.trim();
  if (!trimmed) {
    throw new Error('กรุณาระบุ URL หรือ ID ของกลุ่ม/เพจ Facebook');
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed);
    if (!parsed.hostname.includes('facebook.com')) {
      throw new Error('URL ต้องเป็นลิงก์ของ facebook.com เท่านั้น');
    }

    const groupMatch = parsed.pathname.match(/\/groups\/([^/?#]+)/);
    if (groupMatch && groupMatch[1]) {
      const groupId = groupMatch[1];
      return {
        groupId,
        url: parsed.toString(),
        sourceKind: 'group',
      };
    }

    const profileId = parsed.searchParams.get('id');
    if (parsed.pathname.includes('/profile.php') && profileId) {
      return {
        groupId: profileId.trim(),
        url: `https://www.facebook.com/profile.php?id=${profileId.trim()}`,
        sourceKind: 'page',
      };
    }

    const pageMatch = parsed.pathname.match(/^\/([^/?#]+)/);
    if (pageMatch && pageMatch[1] && pageMatch[1] !== 'groups') {
      const slug = pageMatch[1];
      return {
        groupId: slug,
        url: `https://www.facebook.com/${slug}`,
        sourceKind: 'page',
      };
    }

    throw new Error('ไม่พบ Group ID หรือ Page ID ใน URL');
  }

  const sanitizedId = trimmed.replace(/[^a-zA-Z0-9._-]/g, '');
  if (!sanitizedId) {
    throw new Error('รูปแบบ ID ไม่ถูกต้อง');
  }
  const sourceKind: SourceKind = explicitKind === 'page' ? 'page' : 'group';
  return {
    groupId: sanitizedId,
    url:
      sourceKind === 'page'
        ? /^\d+$/.test(sanitizedId)
          ? `https://www.facebook.com/profile.php?id=${sanitizedId}`
          : `https://www.facebook.com/${sanitizedId}`
        : `https://www.facebook.com/groups/${sanitizedId}/`,
    sourceKind,
  };
}

function parseValidOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function firstForwardedValue(headerVal: string | string[] | undefined): string {
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (!raw) return '';
  return raw.split(',')[0].trim();
}

function getServerOrigin(req: express.Request): string {
  const queryOrigin = parseValidOrigin(req.query.origin);
  if (queryOrigin && !queryOrigin.startsWith('https://aistudio.google.com')) {
    return queryOrigin;
  }

  const headerOrigin = parseValidOrigin(req.headers.origin);
  if (
    headerOrigin &&
    !headerOrigin.startsWith('chrome-extension://') &&
    !headerOrigin.startsWith('https://aistudio.google.com')
  ) {
    return headerOrigin;
  }

  const forwardedProto = firstForwardedValue(req.headers['x-forwarded-proto']) || req.protocol || 'https';
  const forwardedHost = firstForwardedValue(req.headers['x-forwarded-host']);
  if (
    forwardedHost &&
    !forwardedHost.startsWith('localhost') &&
    !forwardedHost.startsWith('127.0.0.1')
  ) {
    const candidate = parseValidOrigin(`${forwardedProto}://${forwardedHost}`);
    if (candidate) return candidate;
  }

  const host = req.headers.host;
  if (host && !host.startsWith('localhost') && !host.startsWith('127.0.0.1')) {
    const candidate = parseValidOrigin(`${forwardedProto}://${host}`);
    if (candidate) return candidate;
  }

  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    const envOrigin = parseValidOrigin(process.env.APP_URL);
    if (envOrigin) return envOrigin;
  }

  return `${forwardedProto}://${host || `localhost:${PORT}`}`;
}

function retagAllPosts() {
  const db = loadDb();
  for (const post of db.posts) {
    const matched = matchKeywords(post.postContent, db.keywords, post.comments || []);
    post.matchedTags = matched.matchedTags;
    post.isCrisis = matched.isCrisis;
  }
  saveDb(db);
}

interface IncomingCommentPayload {
  commentId?: string;
  authorName?: string;
  authorUrl?: string;
  content?: string;
  mediaUrls?: string[];
  stickerUrls?: string[];
  stickerLabels?: string[];
  createdAt?: string;
  hasParsedTimestamp?: boolean;
}

interface IncomingPostPayload {
  postId?: string;
  groupId?: string;
  groupName?: string;
  authorName?: string;
  authorUrl?: string;
  postContent?: string;
  mediaUrls?: string[];
  stickerUrls?: string[];
  stickerLabels?: string[];
  comments?: IncomingCommentPayload[];
  postUrl?: string;
  postedAt?: string;
  hasParsedTimestamp?: boolean;
  engagementMetrics?: {
    likes?: number;
    comments?: number;
    shares?: number;
  };
}

function sanitizeHttpUrls(urls: unknown, maxCount: number): string[] {
  if (!Array.isArray(urls)) return [];
  return Array.from(
    new Set(
      urls
        .filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
        .map((u) => u.trim())
    )
  ).slice(0, maxCount);
}

function sanitizeComments(rawComments: unknown, groupId: string): PostComment[] {
  if (!Array.isArray(rawComments)) return [];
  const result: PostComment[] = [];
  const seen = new Set<string>();

  for (const raw of rawComments) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as IncomingCommentPayload;
    const content = String(item.content || '').trim();
    const mediaUrls = sanitizeHttpUrls(item.mediaUrls, 12);
    const stickerUrls = sanitizeHttpUrls(item.stickerUrls, 10);
    const stickerLabels = Array.isArray(item.stickerLabels)
      ? item.stickerLabels.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 10)
      : [];

    if (!content && mediaUrls.length === 0 && stickerUrls.length === 0) continue;

    const authorName = String(item.authorName || 'ผู้แสดงความคิดเห็น').trim();
    const commentId =
      String(item.commentId || '').trim() ||
      `cmt_${crypto
        .createHash('sha1')
        .update(`${groupId}:${authorName}:${content.slice(0, 60)}:${mediaUrls[0] || stickerUrls[0] || ''}`)
        .digest('hex')
        .slice(0, 14)}`;

    if (seen.has(commentId)) continue;
    seen.add(commentId);

    result.push({
      commentId,
      authorName,
      authorUrl:
        typeof item.authorUrl === 'string' && /^https?:\/\//i.test(item.authorUrl)
          ? item.authorUrl
          : `https://www.facebook.com/${groupId}`,
      content,
      mediaUrls,
      stickerUrls,
      stickerLabels,
      createdAt:
        item.createdAt && !Number.isNaN(Date.parse(item.createdAt))
          ? new Date(item.createdAt).toISOString()
          : new Date().toISOString(),
      hasParsedTimestamp: Boolean(item.hasParsedTimestamp),
    });
  }

  result.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  return result.slice(0, 1000);
}

let bgAiRunning = false;

async function applySentimentResultsAndAlerts(
  posts: FbPost[],
  resultMap: Map<string, { sentiment: 'Positive' | 'Neutral' | 'Negative'; confidence: number; summary: string }>,
  keywords: KeywordRule[]
): Promise<number> {
  let analyzedCount = 0;
  for (const post of posts) {
    const kw = matchKeywords(post.postContent, keywords, post.comments || []);
    post.matchedTags = kw.matchedTags;
    post.isCrisis = kw.isCrisis;

    const aiResult = resultMap.get(post.id);
    if (!aiResult) continue;

    post.sentiment = aiResult.sentiment;
    post.sentimentConfidence = aiResult.confidence;
    post.aiSummary = aiResult.summary;
    post.sentimentState = 'analyzed';
    post.sentimentError = null;
    analyzedCount++;

    if ((post.sentiment === 'Negative' || post.isCrisis) && !post.alertDispatched) {
      const logs = await dispatchAlerts({
        triggerType: post.isCrisis ? 'crisis_keyword' : 'negative_sentiment',
        groupName: post.groupName,
        postId: post.postId,
        postUrl: post.postUrl,
        sentiment: post.sentiment,
        summary: post.aiSummary || post.postContent.slice(0, 140),
        matchedTags: post.matchedTags,
      });
      if (logs.length > 0) {
        post.alertDispatched = true;
      }
    }
  }
  return analyzedCount;
}

function scheduleBackgroundAiQueue() {
  if (bgAiRunning) return;
  if (isGeminiCooldownActive().active) return;
  bgAiRunning = true;

  setImmediate(async () => {
    try {
      while (true) {
        if (isGeminiCooldownActive().active) break;

        const db = loadDb();
        const batch = db.posts
          .filter((p) => p.sentimentState === 'pending')
          .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))
          .slice(0, 15);
        if (batch.length === 0) break;

        try {
          const resultMap = await analyzePostsBatchWithGemini(
            batch.map((p) => ({
              id: p.id,
              postContent: p.postContent,
              groupName: p.groupName,
              comments: p.comments || [],
            }))
          );
          const count = await applySentimentResultsAndAlerts(batch, resultMap, db.keywords);
          if (count === 0) {
            break;
          }
          saveDb(db);
        } catch (err) {
          if (err instanceof GeminiQuotaError) {
            // Pause background queue cleanly without corrupting remaining pending posts
            break;
          }
          const msg = err instanceof Error ? err.message : 'AI analysis failed';
          for (const p of batch) {
            p.sentimentState = 'error';
            p.sentimentError = msg;
          }
          saveDb(db);
        }

        await new Promise((r) => setTimeout(r, 1500));
      }
    } finally {
      bgAiRunning = false;
    }
  });
}

async function processIngestedBatch(
  source: 'chrome_extension' | 'manual_trigger' | 'pipeline_test',
  groupIdInput: string,
  groupNameInput: string,
  incomingPosts: IncomingPostPayload[],
  runAiAnalysis = true
) {
  const startedAt = Date.now();
  const db = loadDb();
  const targetGroup = db.groups.find((g) => g.groupId === groupIdInput);
  const resolvedGroupName = targetGroup?.name || groupNameInput || groupIdInput;
  const resolvedGroupType: GroupType = targetGroup?.type || 'community';

  let inserted = 0;
  let updated = 0;
  const newlyInsertedPosts: FbPost[] = [];
  const processedPosts: FbPost[] = [];
  const windowMs = (db.settings.engagementUpdateWindowHours || 24) * 3600 * 1000;

  const sortedIncoming = [...incomingPosts].sort((a, b) => {
    const ta = a.postedAt ? Date.parse(a.postedAt) : 0;
    const tb = b.postedAt ? Date.parse(b.postedAt) : 0;
    return (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
  });

  for (const item of sortedIncoming) {
    const content = String(item.postContent || '').trim();
    const safeMediaUrls = sanitizeHttpUrls(item.mediaUrls, 30);
    const safeStickerUrls = sanitizeHttpUrls(item.stickerUrls, 12);
    const safeStickerLabels = Array.isArray(item.stickerLabels)
      ? item.stickerLabels.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 12)
      : [];
    const incomingComments = sanitizeComments(item.comments, groupIdInput);

    if (!content && safeMediaUrls.length === 0 && safeStickerUrls.length === 0) continue;

    const postId =
      String(item.postId || '').trim() ||
      `fb_${crypto.createHash('sha1').update(`${groupIdInput}:${content}:${safeMediaUrls[0] || ''}`).digest('hex').slice(0, 16)}`;
    const existing = db.posts.find((p) => p.postId === postId);
    const nowIso = new Date().toISOString();
    const parsedIncomingPostedAt =
      item.postedAt && !Number.isNaN(Date.parse(item.postedAt))
        ? new Date(item.postedAt).toISOString()
        : null;

    const likes = Math.max(0, Math.round(Number(item.engagementMetrics?.likes ?? 0)));
    const commentsCount = Math.max(
      incomingComments.length,
      Math.round(Number(item.engagementMetrics?.comments ?? 0))
    );
    const shares = Math.max(0, Math.round(Number(item.engagementMetrics?.shares ?? 0)));

    if (existing) {
      let didUpdate = false;
      if (item.hasParsedTimestamp && parsedIncomingPostedAt && existing.postedAt !== parsedIncomingPostedAt) {
        existing.postedAt = parsedIncomingPostedAt;
        didUpdate = true;
      }
      const ageMs = Date.now() - new Date(existing.postedAt).getTime();
      if (ageMs <= windowMs) {
        existing.engagementMetrics = { likes, comments: commentsCount, shares };
        existing.lastMetricSyncAt = nowIso;
        didUpdate = true;
      }

      if (safeMediaUrls.length > 0) {
        existing.mediaUrls = Array.from(new Set([...(existing.mediaUrls || []), ...safeMediaUrls])).slice(0, 30);
      }
      if (safeStickerUrls.length > 0) {
        existing.stickerUrls = Array.from(new Set([...(existing.stickerUrls || []), ...safeStickerUrls])).slice(0, 12);
      }
      if (incomingComments.length > 0) {
        const existingComments = existing.comments || [];
        const commentMap = new Map(existingComments.map((c) => [c.commentId, c]));
        let commentsChanged = false;
        for (const c of incomingComments) {
          const prev = commentMap.get(c.commentId);
          if (prev) {
            const mergedMedia = Array.from(
              new Set([...(prev.mediaUrls || []), ...(c.mediaUrls || [])])
            ).slice(0, 12);
            const mergedStickers = Array.from(
              new Set([...(prev.stickerUrls || []), ...(c.stickerUrls || [])])
            ).slice(0, 10);
            const mergedStickerLabels = Array.from(
              new Set([...(prev.stickerLabels || []), ...(c.stickerLabels || [])])
            ).slice(0, 10);
            const nextAuthorName =
              c.authorName && c.authorName !== 'ผู้แสดงความคิดเห็น'
                ? c.authorName
                : prev.authorName;
            const nextContent =
              c.content && c.content.length > prev.content.length ? c.content : prev.content;
            const nextCreatedAt =
              c.hasParsedTimestamp || !prev.hasParsedTimestamp ? c.createdAt : prev.createdAt;
            const nextHasParsedTimestamp = Boolean(
              c.hasParsedTimestamp || prev.hasParsedTimestamp
            );

            if (
              nextAuthorName !== prev.authorName ||
              nextContent !== prev.content ||
              mergedMedia.length !== (prev.mediaUrls || []).length ||
              mergedStickers.length !== (prev.stickerUrls || []).length ||
              (c.hasParsedTimestamp &&
                (!prev.hasParsedTimestamp || nextCreatedAt !== prev.createdAt))
            ) {
              commentsChanged = true;
            }

            commentMap.set(c.commentId, {
              ...prev,
              authorName: nextAuthorName,
              authorUrl: c.authorUrl || prev.authorUrl,
              content: nextContent,
              mediaUrls: mergedMedia,
              stickerUrls: mergedStickers,
              stickerLabels: mergedStickerLabels,
              createdAt: nextCreatedAt,
              hasParsedTimestamp: nextHasParsedTimestamp,
              firstSeenAt: prev.firstSeenAt || prev.createdAt || nowIso,
            });
          } else {
            commentMap.set(c.commentId, {
              ...c,
              firstSeenAt: nowIso,
            });
            commentsChanged = true;
          }
        }
        const mergedComments = Array.from(commentMap.values()).sort((a, b) => {
          const diff = (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
          if (diff !== 0) return diff;
          return (
            (Date.parse(b.firstSeenAt || b.createdAt) || 0) -
            (Date.parse(a.firstSeenAt || a.createdAt) || 0)
          );
        });
        existing.comments = mergedComments.length > 1000 ? mergedComments.slice(0, 1000) : mergedComments;
        const kwMerged = matchKeywords(existing.postContent, db.keywords, existing.comments);
        existing.matchedTags = kwMerged.matchedTags;
        existing.isCrisis = kwMerged.isCrisis;
        if (commentsChanged) {
          didUpdate = true;
        }
      }

      if (didUpdate) updated++;
      processedPosts.push(existing);
      continue;
    }

    const kw = matchKeywords(content, db.keywords, incomingComments);
    const defaultTargetUrl =
      targetGroup?.url ||
      (targetGroup?.sourceKind === 'page'
        ? `https://www.facebook.com/${groupIdInput}`
        : `https://www.facebook.com/groups/${groupIdInput}/`);

    const trackedComments: PostComment[] = incomingComments
      .map((c) => ({
        ...c,
        firstSeenAt: nowIso,
      }))
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));

    const newPost: FbPost = {
      id: `post-${crypto.randomBytes(6).toString('hex')}`,
      postId,
      groupId: groupIdInput,
      groupName: resolvedGroupName,
      groupType: resolvedGroupType,
      authorName: String(item.authorName || 'สมาชิกกลุ่ม/เพจ Facebook').trim(),
      authorUrl:
        typeof item.authorUrl === 'string' && /^https?:\/\//i.test(item.authorUrl)
          ? item.authorUrl
          : defaultTargetUrl,
      postContent: content || '(โพสต์รูปภาพ/สื่อ)',
      mediaUrls: safeMediaUrls,
      stickerUrls: safeStickerUrls,
      stickerLabels: safeStickerLabels,
      comments: trackedComments,
      postUrl:
        typeof item.postUrl === 'string' && /^https?:\/\//i.test(item.postUrl)
          ? item.postUrl
          : defaultTargetUrl,
      postedAt: parsedIncomingPostedAt || nowIso,
      scrapedAt: nowIso,
      lastMetricSyncAt: nowIso,
      engagementMetrics: { likes, comments: commentsCount, shares },
      matchedTags: kw.matchedTags,
      isCrisis: kw.isCrisis,
      sentiment: null,
      sentimentConfidence: null,
      sentimentState: 'pending',
      sentimentError: null,
      aiSummary: null,
      alertDispatched: false,
    };

    db.posts.unshift(newPost);
    inserted++;
    newlyInsertedPosts.push(newPost);
    processedPosts.push(newPost);
  }

  // Analyze up to 15 newest inserted posts in 1 batched Gemini request (saves ~15x API quota)
  if (runAiAnalysis && newlyInsertedPosts.length > 0 && !isGeminiCooldownActive().active) {
    const syncBatch = newlyInsertedPosts.slice(0, 15);
    try {
      const resultMap = await analyzePostsBatchWithGemini(
        syncBatch.map((p) => ({
          id: p.id,
          postContent: p.postContent,
          groupName: p.groupName,
          comments: p.comments || [],
        }))
      );
      await applySentimentResultsAndAlerts(syncBatch, resultMap, db.keywords);
    } catch (err) {
      if (!(err instanceof GeminiQuotaError)) {
        const msg = err instanceof Error ? err.message : 'AI analysis failed';
        for (const p of syncBatch) {
          p.sentimentState = 'error';
          p.sentimentError = msg;
        }
      }
      // On GeminiQuotaError, leave posts as 'pending' so they aren't lost and won't spam 429s
    }
  }

  // Keep global feed ordered from newest post by real postedAt
  db.posts.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));

  if (targetGroup) {
    targetGroup.lastScrapedAt = new Date().toISOString();
    targetGroup.forceSyncRequestedAt = null;
    targetGroup.lastRunStatus = 'success';
    targetGroup.lastError = null;
  }

  db.ingestionRuns.unshift({
    id: `run-${crypto.randomBytes(6).toString('hex')}`,
    source,
    groupId: groupIdInput,
    groupName: resolvedGroupName,
    status: 'success',
    postsFound: incomingPosts.length,
    postsInserted: inserted,
    postsUpdated: updated,
    attempts: 1,
    errorMessage: null,
    durationMs: Date.now() - startedAt,
    createdAt: new Date().toISOString(),
  });
  if (db.ingestionRuns.length > 200) {
    db.ingestionRuns = db.ingestionRuns.slice(0, 200);
  }

  saveDb(db);
  if (runAiAnalysis) {
    scheduleBackgroundAiQueue();
  }

  // Dispatch Real-Time Alerts for newly inserted Negative or Crisis posts
  for (const post of processedPosts) {
    if (post.alertDispatched) continue;
    const isNegative = post.sentiment === 'Negative';
    if (post.isCrisis || isNegative) {
      const triggerType = post.isCrisis ? 'crisis_keyword' : 'negative_sentiment';
      const logs = await dispatchAlerts({
        triggerType,
        groupName: post.groupName,
        postId: post.postId,
        postUrl: post.postUrl,
        sentiment: post.sentiment,
        summary: post.aiSummary || post.postContent.slice(0, 140),
        matchedTags: post.matchedTags,
      });
      if (logs.length > 0) {
        post.alertDispatched = true;
      }
    }
  }
  saveDb(db);

  return {
    inserted,
    updated,
    totalReceived: incomingPosts.length,
    posts: processedPosts,
  };
}

// ---------- Health ----------
app.get('/api/health', (_req, res) => {
  let posts = 0;
  let groups = 0;
  let dbReady = true;
  try {
    const db = loadDb();
    posts = db.posts.length;
    groups = db.groups.length;
  } catch {
    dbReady = false;
  }
  res.status(dbReady ? 200 : 503).json({
    ok: dbReady,
    service: 'g-plus',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    posts,
    groups,
  });
});

// ---------- Auth & Setup ----------
app.get('/api/auth/status', (req, res) => {
  const needsSetup = isSetupNeeded();
  const envPasscodeConfigured = Boolean(getEnvAdminPasscode());
  const resolved = resolveRequestUser(req);
  res.json({
    needsSetup,
    envPasscodeConfigured,
    authenticated: Boolean(resolved),
    user: resolved?.user ?? null,
    permissions: resolved?.permissions ?? null,
  });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({
    user: req.authUser,
    permissions: req.authPermissions,
  });
});

app.post('/api/auth/setup', (req, res) => {
  if (!isSetupNeeded()) {
    res.status(409).json({ error: 'ระบบได้ตั้งค่าผู้ดูแลระบบเริ่มต้นแล้ว กรุณาเข้าสู่ระบบ' });
    return;
  }

  const name = String(req.body?.name || '').trim() || 'System Admin';
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (!email || !email.includes('@')) {
    res.status(400).json({ error: 'กรุณาระบุอีเมลที่ถูกต้อง' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร' });
    return;
  }

  const db = loadDb();
  const adminUser = {
    id: `usr-${crypto.randomBytes(6).toString('hex')}`,
    name,
    email,
    role: 'admin' as UserRole,
    isActive: true,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
    lastLoginAt: new Date().toISOString(),
  };

  db.users.push(adminUser);
  saveDb(db);

  const token = signSessionToken(adminUser.id, adminUser.role);
  res.status(201).json({
    token,
    user: sanitizeUser(adminUser),
    permissions: db.rolePermissions.admin,
  });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const attemptKey = `${req.ip || 'unknown'}|${email}`;
  if (isLoginBlocked(attemptKey)) {
    res.status(429).json({ error: 'เข้าสู่ระบบผิดพลาดหลายครั้งเกินไป กรุณารออีก 15 นาที' });
    return;
  }
  const db = loadDb();
  const envPass = getEnvAdminPasscode();

  if (envPass && password === envPass && (!email || email === 'admin@gplus.local' || email === 'admin')) {
    const token = signSessionToken('env-admin', 'admin');
    clearLoginFailures(attemptKey);
    res.json({
      token,
      user: {
        id: 'env-admin',
        name: 'System Admin',
        email: 'admin@gplus.local',
        role: 'admin',
        isActive: true,
        createdAt: new Date(0).toISOString(),
        lastLoginAt: new Date().toISOString(),
      },
      permissions: db.rolePermissions.admin,
    });
    return;
  }

  const user = db.users.find((u) => u.email.toLowerCase() === email);
  if (!user || !user.isActive || !verifyPassword(password, user.passwordHash)) {
    recordLoginFailure(attemptKey);
    res.status(401).json({ error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' });
    return;
  }

  clearLoginFailures(attemptKey);
  user.lastLoginAt = new Date().toISOString();
  saveDb(db);

  const token = signSessionToken(user.id, user.role);
  res.json({
    token,
    user: sanitizeUser(user),
    permissions: db.rolePermissions[user.role],
  });
});

// ---------- Users & Granular RBAC Permissions ----------
app.get('/api/users', requirePermission('users', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({
    users: db.users.map(sanitizeUser),
    rolePermissions: db.rolePermissions,
  });
});

app.post('/api/users', requirePermission('users', 'edit'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const role: UserRole = req.body?.role === 'admin' ? 'admin' : 'viewer';

  if (!name || !email.includes('@')) {
    res.status(400).json({ error: 'กรุณาระบุชื่อและอีเมลให้ครบถ้วน' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร' });
    return;
  }

  const db = loadDb();
  if (db.users.some((u) => u.email.toLowerCase() === email)) {
    res.status(409).json({ error: 'อีเมลนี้มีอยู่ในระบบแล้ว' });
    return;
  }

  const created = {
    id: `usr-${crypto.randomBytes(6).toString('hex')}`,
    name,
    email,
    role,
    isActive: true,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
  };
  db.users.push(created);
  saveDb(db);

  res.status(201).json({ user: sanitizeUser(created) });
});

app.patch('/api/users/:id', requirePermission('users', 'edit'), (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const user = db.users.find((u) => u.id === req.params.id);
  if (!user) {
    res.status(404).json({ error: 'ไม่พบผู้ใช้งาน' });
    return;
  }

  if (typeof req.body?.name === 'string' && req.body.name.trim()) {
    user.name = req.body.name.trim();
  }
  if (req.body?.role === 'admin' || req.body?.role === 'viewer') {
    if (req.authUser?.id === user.id && req.body.role !== 'admin') {
      res.status(400).json({ error: 'ไม่สามารถลดสิทธิ์บัญชี Admin ที่กำลังใช้งานอยู่ได้' });
      return;
    }
    user.role = req.body.role;
  }
  if (typeof req.body?.isActive === 'boolean') {
    if (req.authUser?.id === user.id && !req.body.isActive) {
      res.status(400).json({ error: 'ไม่สามารถปิดใช้งานบัญชีที่กำลังล็อกอินอยู่ได้' });
      return;
    }
    user.isActive = req.body.isActive;
  }
  if (typeof req.body?.password === 'string' && req.body.password.length >= 6) {
    user.passwordHash = hashPassword(req.body.password);
  }

  saveDb(db);
  res.json({ user: sanitizeUser(user) });
});

app.delete('/api/users/:id', requirePermission('users', 'edit'), (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  if (req.authUser?.id === req.params.id) {
    res.status(400).json({ error: 'ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้' });
    return;
  }
  const idx = db.users.findIndex((u) => u.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบผู้ใช้งาน' });
    return;
  }
  db.users.splice(idx, 1);
  saveDb(db);
  res.json({ ok: true });
});

app.get('/api/permissions', requirePermission('users', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({ rolePermissions: db.rolePermissions });
});

app.put('/api/permissions', requirePermission('users', 'edit'), (req, res) => {
  const incoming = req.body?.rolePermissions as Partial<Record<UserRole, Partial<RolePermissionMap>>> | undefined;
  if (!incoming) {
    res.status(400).json({ error: 'ข้อมูลสิทธิ์ไม่ถูกต้อง' });
    return;
  }

  const db = loadDb();
  const validMenus: MenuKey[] = [
    'dashboard',
    'new_comments',
    'trends',
    'groups',
    'keywords',
    'alerts',
    'extension',
    'docs',
    'users',
  ];
  const validLevels: PermissionLevel[] = ['edit', 'view', 'hidden'];

  for (const role of ['admin', 'viewer'] as UserRole[]) {
    const rolePatch = incoming[role];
    if (!rolePatch) continue;
    for (const menu of validMenus) {
      const level = rolePatch[menu];
      if (level && validLevels.includes(level)) {
        if (role === 'admin' && menu === 'users') {
          db.rolePermissions.admin.users = 'edit';
        } else {
          db.rolePermissions[role][menu] = level;
        }
      }
    }
  }

  saveDb(db);
  res.json({ rolePermissions: db.rolePermissions });
});

// ---------- Dashboard & Live Feed ----------
app.get('/api/dashboard', requirePermission('dashboard', 'view'), (req, res) => {
  const db = loadDb();
  const search = String(req.query.search || '').trim().toLowerCase();
  const groupId = String(req.query.groupId || '').trim();
  const groupType = String(req.query.groupType || '').trim();
  const sentiment = String(req.query.sentiment || '').trim();
  const tag = String(req.query.tag || '').trim();
  const range = String(req.query.range || 'all').trim();
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();

  let cutoffMs = 0;
  if (range === '24h') cutoffMs = Date.now() - 24 * 3600 * 1000;
  else if (range === '7d') cutoffMs = Date.now() - 7 * 24 * 3600 * 1000;
  else if (range === '15d') cutoffMs = Date.now() - 15 * 24 * 3600 * 1000;
  else if (range === '30d') cutoffMs = Date.now() - 30 * 24 * 3600 * 1000;

  const fromMs = from ? Date.parse(from) : 0;
  const toMs = to ? Date.parse(to) + 86399999 : 0;

  const filtered = db.posts
    .filter((p) => {
      const postTime = Date.parse(p.postedAt);
      if (cutoffMs && postTime < cutoffMs) return false;
      if (fromMs && !Number.isNaN(fromMs) && postTime < fromMs) return false;
      if (toMs && !Number.isNaN(toMs) && postTime > toMs) return false;
      if (groupId && p.groupId !== groupId) return false;
      if (groupType && p.groupType !== groupType) return false;
      if (sentiment) {
        if (sentiment === 'Pending') {
          if (p.sentiment !== null) return false;
        } else if (p.sentiment !== sentiment) {
          return false;
        }
      }
      if (tag && !p.matchedTags.includes(tag)) return false;
      if (search) {
        const commentsText = (p.comments || []).map((c) => `${c.authorName} ${c.content}`).join(' ');
        const hay = `${p.postContent} ${p.authorName} ${p.groupName} ${p.postId} ${p.aiSummary ?? ''} ${commentsText}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const diff = (Date.parse(b.postedAt) || 0) - (Date.parse(a.postedAt) || 0);
      if (diff !== 0) return diff;
      return (Date.parse(b.scrapedAt) || 0) - (Date.parse(a.scrapedAt) || 0);
    })
    .map((p) => ({
      ...p,
      comments: [...(p.comments || [])].sort((a, b) => {
        const diff = (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
        if (diff !== 0) return diff;
        return (
          (Date.parse(b.firstSeenAt || b.createdAt) || 0) -
          (Date.parse(a.firstSeenAt || a.createdAt) || 0)
        );
      }),
    }));

  const groupMap = new Map<
    string,
    { groupId: string; groupName: string; groupType: GroupType; postCount: number; negativeCount: number; engagementTotal: number }
  >();
  const tagMap = new Map<string, number>();

  let positiveCount = 0;
  let neutralCount = 0;
  let negativeCount = 0;
  let unanalyzedCount = 0;
  let crisisCount = 0;
  let totalLikes = 0;
  let totalComments = 0;
  let totalShares = 0;

  for (const p of filtered) {
    if (p.sentiment === 'Positive') positiveCount++;
    else if (p.sentiment === 'Neutral') neutralCount++;
    else if (p.sentiment === 'Negative') negativeCount++;
    else unanalyzedCount++;

    if (p.isCrisis) crisisCount++;
    totalLikes += p.engagementMetrics.likes;
    totalComments += p.engagementMetrics.comments;
    totalShares += p.engagementMetrics.shares;

    const eng = p.engagementMetrics.likes + p.engagementMetrics.comments + p.engagementMetrics.shares;
    const grp = groupMap.get(p.groupId) ?? {
      groupId: p.groupId,
      groupName: p.groupName,
      groupType: p.groupType,
      postCount: 0,
      negativeCount: 0,
      engagementTotal: 0,
    };
    grp.postCount++;
    if (p.sentiment === 'Negative') grp.negativeCount++;
    grp.engagementTotal += eng;
    groupMap.set(p.groupId, grp);

    for (const t of p.matchedTags) {
      tagMap.set(t, (tagMap.get(t) ?? 0) + 1);
    }
  }

  const metrics: DashboardMetrics = {
    totalPosts: filtered.length,
    positiveCount,
    neutralCount,
    negativeCount,
    unanalyzedCount,
    crisisCount,
    totalLikes,
    totalComments,
    totalShares,
    activeGroupsCount: db.groups.filter((g) => g.status === 'active').length,
    topGroups: Array.from(groupMap.values())
      .sort((a, b) => b.postCount - a.postCount || b.engagementTotal - a.engagementTotal)
      .slice(0, 6),
    topTags: Array.from(tagMap.entries())
      .map(([t, count]) => ({ tag: t, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
  };

  res.json({
    posts: filtered,
    metrics,
    groupOptions: db.groups.map((g) => ({ groupId: g.groupId, name: g.name, type: g.type })),
    tagOptions: Array.from(new Set(db.keywords.map((k) => k.tagLabel || k.keyword))),
  });
});

// ---------- New Comments Feed (ป้องกันคอมเมนต์หลุด) ----------
const bangkokDateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' });

function toBangkokDateKey(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return bangkokDateFormatter.format(new Date(ms));
}

function getNewCommentsSummary(posts: FbPost[]) {
  const nowMs = Date.now();
  const todayKey = bangkokDateFormatter.format(new Date(nowMs));
  const cutoff24h = nowMs - 24 * 3600 * 1000;
  let totalComments = 0;
  let todayCount = 0;
  let last24hCount = 0;
  let crisisCount = 0;

  for (const post of posts) {
    for (const c of post.comments || []) {
      totalComments++;
      const commentIso = c.createdAt || c.firstSeenAt || '';
      const commentMs = Date.parse(commentIso);
      if (toBangkokDateKey(commentIso) === todayKey) {
        todayCount++;
      }
      if (!Number.isNaN(commentMs) && commentMs >= cutoff24h) {
        last24hCount++;
      }
      if (post.isCrisis) {
        crisisCount++;
      }
    }
  }

  return { totalComments, todayCount, last24hCount, crisisCount };
}

app.get('/api/comments/new/count', requirePermission('new_comments', 'view'), (_req, res) => {
  const db = loadDb();
  res.json(getNewCommentsSummary(db.posts));
});

app.get('/api/comments/new', requirePermission('new_comments', 'view'), (req, res) => {
  const db = loadDb();
  const range = String(req.query.range || 'all').trim();
  const groupId = String(req.query.groupId || '').trim();
  const search = String(req.query.search || '').trim().toLowerCase();
  const crisisOnly = req.query.crisisOnly === 'true';
  const from = String(req.query.from || '').trim();
  const to = String(req.query.to || '').trim();

  const nowMs = Date.now();
  const todayKey = bangkokDateFormatter.format(new Date(nowMs));
  let cutoffMs = 0;
  if (range === '24h') cutoffMs = nowMs - 24 * 3600 * 1000;
  else if (range === '7d') cutoffMs = nowMs - 7 * 24 * 3600 * 1000;
  else if (range === '15d') cutoffMs = nowMs - 15 * 24 * 3600 * 1000;

  const summary = getNewCommentsSummary(db.posts);

  const items: Array<{
    postId: string;
    fbPostId: string;
    groupId: string;
    groupName: string;
    groupType: GroupType;
    postAuthorName: string;
    postContent: string;
    postUrl: string;
    postedAt: string;
    postSentiment: FbPost['sentiment'];
    postIsCrisis: boolean;
    postMatchedTags: string[];
    comment: PostComment;
  }> = [];

  for (const post of db.posts) {
    for (const c of post.comments || []) {
      const commentIso = c.createdAt || c.firstSeenAt || '';
      const commentMs = Date.parse(commentIso);
      const commentDateKey = toBangkokDateKey(commentIso);
      if (range === 'today' && commentDateKey !== todayKey) continue;
      if (cutoffMs && (Number.isNaN(commentMs) || commentMs < cutoffMs)) continue;
      if (from && (!commentDateKey || commentDateKey < from)) continue;
      if (to && (!commentDateKey || commentDateKey > to)) continue;
      if (groupId && post.groupId !== groupId) continue;
      if (crisisOnly && !post.isCrisis) continue;
      if (search) {
        const hay = `${c.authorName} ${c.content} ${post.postContent} ${post.groupName} ${post.authorName}`.toLowerCase();
        if (!hay.includes(search)) continue;
      }

      items.push({
        postId: post.id,
        fbPostId: post.postId,
        groupId: post.groupId,
        groupName: post.groupName,
        groupType: post.groupType,
        postAuthorName: post.authorName,
        postContent: post.postContent,
        postUrl: post.postUrl,
        postedAt: post.postedAt,
        postSentiment: post.sentiment,
        postIsCrisis: post.isCrisis,
        postMatchedTags: post.matchedTags,
        comment: {
          ...c,
          createdAt: commentIso,
          firstSeenAt: c.firstSeenAt || commentIso,
        },
      });
    }
  }

  items.sort((a, b) => {
    const ta = Date.parse(a.comment.createdAt);
    const tb = Date.parse(b.comment.createdAt);
    const diff = (Number.isNaN(tb) ? 0 : tb) - (Number.isNaN(ta) ? 0 : ta);
    if (diff !== 0) return diff;
    const sa = Date.parse(a.comment.firstSeenAt || a.comment.createdAt);
    const sb = Date.parse(b.comment.firstSeenAt || b.comment.createdAt);
    return (Number.isNaN(sb) ? 0 : sb) - (Number.isNaN(sa) ? 0 : sa);
  });

  res.json({
    items,
    counts: {
      totalMatched: items.length,
      ...summary,
    },
    groupOptions: db.groups.map((g) => ({ groupId: g.groupId, name: g.name, type: g.type })),
  });
});

app.post('/api/posts/:id/analyze', requirePermission('dashboard', 'edit'), async (req, res) => {
  const db = loadDb();
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post) {
    res.status(404).json({ error: 'ไม่พบโพสต์ที่ต้องการวิเคราะห์' });
    return;
  }

  const kw = matchKeywords(post.postContent, db.keywords, post.comments || []);
  post.matchedTags = kw.matchedTags;
  post.isCrisis = kw.isCrisis;

  try {
    const result = await analyzePostSentimentWithGemini(
      post.postContent,
      post.groupName,
      post.comments || []
    );
    post.sentiment = result.sentiment;
    post.sentimentConfidence = result.confidence;
    post.aiSummary = result.summary;
    post.sentimentState = 'analyzed';
    post.sentimentError = null;
    saveDb(db);

    if ((post.sentiment === 'Negative' || post.isCrisis) && !post.alertDispatched) {
      const logs = await dispatchAlerts({
        triggerType: post.isCrisis ? 'crisis_keyword' : 'negative_sentiment',
        groupName: post.groupName,
        postId: post.postId,
        postUrl: post.postUrl,
        sentiment: post.sentiment,
        summary: post.aiSummary || post.postContent.slice(0, 140),
        matchedTags: post.matchedTags,
      });
      if (logs.length > 0) {
        post.alertDispatched = true;
        saveDb(db);
      }
    }

    res.json({ post });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'ไม่สามารถวิเคราะห์ด้วย AI ได้';
    post.sentimentState = 'error';
    post.sentimentError = msg;
    saveDb(db);
    const status = err instanceof GeminiQuotaError ? 429 : 502;
    res.status(status).json({ error: msg, post });
  }
});

app.post('/api/posts/analyze-pending', requirePermission('dashboard', 'edit'), asyncHandler(async (_req, res) => {
  const db = loadDb();
  const targets = db.posts
    .filter((p) => p.sentimentState !== 'analyzed')
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))
    .slice(0, 45);
  if (targets.length === 0) {
    res.json({ analyzed: 0, failed: 0, message: 'ไม่มีโพสต์ที่รอวิเคราะห์' });
    return;
  }

  let analyzed = 0;
  let failed = 0;
  let lastError: string | null = null;
  let hitQuota = false;

  // Batch up to 15 posts per Gemini API request
  for (let i = 0; i < targets.length; i += 15) {
    const chunk = targets.slice(i, i + 15);
    try {
      const resultMap = await analyzePostsBatchWithGemini(
        chunk.map((p) => ({
          id: p.id,
          postContent: p.postContent,
          groupName: p.groupName,
          comments: p.comments || [],
        })),
        { bypassCooldown: i === 0 }
      );
      const count = await applySentimentResultsAndAlerts(chunk, resultMap, db.keywords);
      analyzed += count;
      if (count < chunk.length) {
        failed += chunk.length - count;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'AI analysis error';
      if (err instanceof GeminiQuotaError) {
        hitQuota = true;
        chunk[0].sentimentState = 'error';
        chunk[0].sentimentError = lastError;
        failed += targets.length - i;
        break;
      }
      failed += chunk.length;
      for (const p of chunk) {
        p.sentimentState = 'error';
        p.sentimentError = lastError;
      }
    }
  }

  saveDb(db);
  if (analyzed === 0 && lastError) {
    res.status(hitQuota ? 429 : 502).json({ error: lastError, analyzed, failed });
    return;
  }
  res.json({ analyzed, failed, message: hitQuota ? lastError : undefined });
}));

app.patch('/api/posts/:id/metrics', requirePermission('dashboard', 'edit'), (req, res) => {
  const db = loadDb();
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post) {
    res.status(404).json({ error: 'ไม่พบโพสต์' });
    return;
  }

  const ageHours = (Date.now() - Date.parse(post.postedAt)) / 3600000;
  const maxHours = db.settings.engagementUpdateWindowHours || 24;
  if (ageHours > maxHours) {
    res.status(400).json({ error: `โพสต์นี้มีอายุเกิน ${maxHours} ชั่วโมงแรกแล้ว จึงล็อกยอด Engagement ไว้ตามนโยบาย` });
    return;
  }

  post.engagementMetrics = {
    likes: Math.max(0, Math.round(Number(req.body?.likes ?? post.engagementMetrics.likes))),
    comments: Math.max(0, Math.round(Number(req.body?.comments ?? post.engagementMetrics.comments))),
    shares: Math.max(0, Math.round(Number(req.body?.shares ?? post.engagementMetrics.shares))),
  };
  post.lastMetricSyncAt = new Date().toISOString();
  saveDb(db);
  res.json({ post });
});

app.delete('/api/posts/:id', requirePermission('dashboard', 'edit'), (req, res) => {
  const db = loadDb();
  const idx = db.posts.findIndex((p) => p.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบโพสต์' });
    return;
  }
  db.posts.splice(idx, 1);
  saveDb(db);
  res.json({ ok: true });
});

// ---------- Group Management (2.1) ----------
app.get('/api/groups', requirePermission('groups', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({ groups: db.groups });
});

app.post('/api/groups', requirePermission('groups', 'edit'), (req, res) => {
  try {
    const explicitKind: SourceKind | undefined =
      req.body?.sourceKind === 'page' ? 'page' : req.body?.sourceKind === 'group' ? 'group' : undefined;
    const { groupId, url, sourceKind } = parseGroupInput(
      String(req.body?.urlOrId || req.body?.url || req.body?.groupId || ''),
      explicitKind
    );
    const name = String(req.body?.name || '').trim() || `Facebook ${sourceKind === 'page' ? 'Page' : 'Group'} ${groupId}`;
    const type: GroupType =
      req.body?.type === 'company' || req.body?.type === 'competitor' ? req.body.type : 'community';
    const privacy: GroupPrivacy = req.body?.privacy === 'private' ? 'private' : 'public';
    const status: GroupStatus = req.body?.status === 'inactive' ? 'inactive' : 'active';
    const freq: FrequencyMinutes =
      req.body?.frequencyMinutes === 30 || req.body?.frequencyMinutes === 60 ? req.body.frequencyMinutes : 15;

    const db = loadDb();
    if (db.groups.some((g) => g.groupId.toLowerCase() === groupId.toLowerCase())) {
      res.status(409).json({ error: `เป้าหมาย ${groupId} มีอยู่ในระบบแล้ว` });
      return;
    }

    const group: FbGroup = {
      id: `grp-${crypto.randomBytes(6).toString('hex')}`,
      groupId,
      name,
      url,
      sourceKind,
      type,
      privacy,
      status,
      frequencyMinutes: freq,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt: new Date().toISOString(),
    };
    db.groups.unshift(group);
    saveDb(db);
    res.status(201).json({ group });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'ข้อมูลกลุ่มหรือเพจไม่ถูกต้อง' });
  }
});

app.patch('/api/groups/:id', requirePermission('groups', 'edit'), (req, res) => {
  const db = loadDb();
  const group = db.groups.find((g) => g.id === req.params.id);
  if (!group) {
    res.status(404).json({ error: 'ไม่พบกลุ่มหรือเพจที่ต้องการแก้ไข' });
    return;
  }

  try {
    const explicitKind: SourceKind | undefined =
      req.body?.sourceKind === 'page' ? 'page' : req.body?.sourceKind === 'group' ? 'group' : group.sourceKind;
    if (typeof req.body?.urlOrId === 'string' && req.body.urlOrId.trim()) {
      const parsed = parseGroupInput(req.body.urlOrId, explicitKind);
      const duplicate = db.groups.some(
        (g) => g.id !== group.id && g.groupId.toLowerCase() === parsed.groupId.toLowerCase()
      );
      if (duplicate) {
        res.status(409).json({ error: `เป้าหมาย ${parsed.groupId} มีอยู่ในระบบแล้ว` });
        return;
      }
      group.groupId = parsed.groupId;
      group.url = parsed.url;
      group.sourceKind = parsed.sourceKind;
    } else if (req.body?.sourceKind === 'page' || req.body?.sourceKind === 'group') {
      group.sourceKind = req.body.sourceKind;
    }
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      group.name = req.body.name.trim();
    }
    if (req.body?.type === 'company' || req.body?.type === 'competitor' || req.body?.type === 'community') {
      group.type = req.body.type;
    }
    if (req.body?.privacy === 'public' || req.body?.privacy === 'private') {
      group.privacy = req.body.privacy;
    }
    if (req.body?.status === 'active' || req.body?.status === 'inactive') {
      group.status = req.body.status;
    }
    if (req.body?.frequencyMinutes === 15 || req.body?.frequencyMinutes === 30 || req.body?.frequencyMinutes === 60) {
      group.frequencyMinutes = req.body.frequencyMinutes;
    }

    saveDb(db);
    res.json({ group });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'ข้อมูลไม่ถูกต้อง' });
  }
});

app.delete('/api/groups/:id', requirePermission('groups', 'edit'), (req, res) => {
  const db = loadDb();
  const idx = db.groups.findIndex((g) => g.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบกลุ่ม' });
    return;
  }
  db.groups.splice(idx, 1);
  saveDb(db);
  res.json({ ok: true });
});

app.post('/api/groups/trigger-all', requireAnyEdit(['groups', 'dashboard', 'extension']), (_req, res) => {
  const db = loadDb();
  const now = new Date().toISOString();
  let queuedCount = 0;
  for (const grp of db.groups) {
    if (grp.status === 'active') {
      grp.forceSyncRequestedAt = now;
      grp.lastError = null;
      queuedCount++;
    }
  }
  db.settings.syncAllRequestedAt = now;
  saveDb(db);
  res.json({ queuedCount, requestedAt: now });
});

app.post('/api/groups/:id/trigger', requirePermission('groups', 'edit'), (req, res) => {
  const db = loadDb();
  const group = db.groups.find((g) => g.id === req.params.id);
  if (!group) {
    res.status(404).json({ error: 'ไม่พบกลุ่ม' });
    return;
  }
  group.forceSyncRequestedAt = new Date().toISOString();
  group.lastError = null;
  saveDb(db);
  res.json({ group, queued: true });
});

// ---------- Keywords (2.3) ----------
app.get('/api/keywords', requirePermission('keywords', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({ keywords: db.keywords });
});

app.post('/api/keywords', requirePermission('keywords', 'edit'), (req, res) => {
  const keyword = String(req.body?.keyword || '').trim();
  const tagLabel = String(req.body?.tagLabel || '').trim() || keyword;
  const category: KeywordCategory =
    req.body?.category === 'brand' ||
    req.body?.category === 'product' ||
    req.body?.category === 'complaint' ||
    req.body?.category === 'crisis'
      ? req.body.category
      : 'brand';
  const isCrisis = Boolean(req.body?.isCrisis) || category === 'crisis';

  if (!keyword) {
    res.status(400).json({ error: 'กรุณาระบุคำสำคัญ (Keyword)' });
    return;
  }

  const db = loadDb();
  const rule: KeywordRule = {
    id: `kw-${crypto.randomBytes(6).toString('hex')}`,
    keyword,
    tagLabel,
    category,
    isCrisis,
    isActive: req.body?.isActive !== false,
    createdAt: new Date().toISOString(),
  };
  db.keywords.unshift(rule);
  saveDb(db);
  retagAllPosts();

  res.status(201).json({ keyword: rule });
});

app.patch('/api/keywords/:id', requirePermission('keywords', 'edit'), (req, res) => {
  const db = loadDb();
  const rule = db.keywords.find((k) => k.id === req.params.id);
  if (!rule) {
    res.status(404).json({ error: 'ไม่พบคำสำคัญ' });
    return;
  }

  if (typeof req.body?.keyword === 'string' && req.body.keyword.trim()) {
    rule.keyword = req.body.keyword.trim();
  }
  if (typeof req.body?.tagLabel === 'string' && req.body.tagLabel.trim()) {
    rule.tagLabel = req.body.tagLabel.trim();
  }
  if (
    req.body?.category === 'brand' ||
    req.body?.category === 'product' ||
    req.body?.category === 'complaint' ||
    req.body?.category === 'crisis'
  ) {
    rule.category = req.body.category;
  }
  if (typeof req.body?.isCrisis === 'boolean') {
    rule.isCrisis = req.body.isCrisis;
  }
  if (typeof req.body?.isActive === 'boolean') {
    rule.isActive = req.body.isActive;
  }

  saveDb(db);
  retagAllPosts();
  res.json({ keyword: rule });
});

app.delete('/api/keywords/:id', requirePermission('keywords', 'edit'), (req, res) => {
  const db = loadDb();
  const idx = db.keywords.findIndex((k) => k.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบคำสำคัญ' });
    return;
  }
  db.keywords.splice(idx, 1);
  saveDb(db);
  retagAllPosts();
  res.json({ ok: true });
});

// ---------- Alerts (2.5) ----------
app.get('/api/alerts', requirePermission('alerts', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({
    channels: db.alertChannels.map((c) => ({
      ...c,
      authToken: c.authToken ? '••••••••' : '',
      hasToken: Boolean(c.authToken),
    })),
    logs: db.alertLogs,
  });
});

app.post('/api/alerts/channels', requirePermission('alerts', 'edit'), (req, res) => {
  const name = String(req.body?.name || '').trim();
  const channelType = req.body?.channelType as AlertChannelConfig['channelType'];
  const webhookUrl = String(req.body?.webhookUrl || '').trim();
  const authToken = String(req.body?.authToken || '').trim();
  const targetId = String(req.body?.targetId || '').trim();

  if (!name) {
    res.status(400).json({ error: 'กรุณาระบุชื่อช่องทางแจ้งเตือน' });
    return;
  }
  if (!['line_oa', 'line_notify', 'slack', 'email_webhook'].includes(channelType)) {
    res.status(400).json({ error: 'ประเภทช่องทางไม่ถูกต้อง' });
    return;
  }

  const effectiveUrl = channelType === 'line_oa' && !webhookUrl ? 'https://api.line.me/v2/bot/message/push' : webhookUrl;
  if (effectiveUrl) {
    try {
      validateExternalWebhookUrl(effectiveUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook URL ไม่ถูกต้อง' });
      return;
    }
  }

  const db = loadDb();
  const channel: AlertChannelConfig = {
    id: `ch-${crypto.randomBytes(6).toString('hex')}`,
    name,
    channelType,
    webhookUrl: effectiveUrl,
    authToken,
    targetId,
    triggerOnNegative: req.body?.triggerOnNegative !== false,
    triggerOnCrisisKeyword: req.body?.triggerOnCrisisKeyword !== false,
    triggerOnPipelineFailure: req.body?.triggerOnPipelineFailure !== false,
    isActive: req.body?.isActive !== false,
    createdAt: new Date().toISOString(),
  };
  db.alertChannels.unshift(channel);
  saveDb(db);
  res.status(201).json({
    channel: { ...channel, authToken: channel.authToken ? '••••••••' : '', hasToken: Boolean(channel.authToken) },
  });
});

app.patch('/api/alerts/channels/:id', requirePermission('alerts', 'edit'), (req, res) => {
  const db = loadDb();
  const ch = db.alertChannels.find((c) => c.id === req.params.id);
  if (!ch) {
    res.status(404).json({ error: 'ไม่พบช่องทางแจ้งเตือน' });
    return;
  }

  if (typeof req.body?.name === 'string' && req.body.name.trim()) {
    ch.name = req.body.name.trim();
  }
  if (typeof req.body?.webhookUrl === 'string') {
    const nextUrl = req.body.webhookUrl.trim();
    if (nextUrl) {
      try {
        validateExternalWebhookUrl(nextUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook URL ไม่ถูกต้อง' });
        return;
      }
    }
    ch.webhookUrl = nextUrl;
  }
  if (typeof req.body?.authToken === 'string' && req.body.authToken !== '••••••••') {
    ch.authToken = req.body.authToken.trim();
  }
  if (typeof req.body?.targetId === 'string') {
    ch.targetId = req.body.targetId.trim();
  }
  if (typeof req.body?.triggerOnNegative === 'boolean') ch.triggerOnNegative = req.body.triggerOnNegative;
  if (typeof req.body?.triggerOnCrisisKeyword === 'boolean') ch.triggerOnCrisisKeyword = req.body.triggerOnCrisisKeyword;
  if (typeof req.body?.triggerOnPipelineFailure === 'boolean') ch.triggerOnPipelineFailure = req.body.triggerOnPipelineFailure;
  if (typeof req.body?.isActive === 'boolean') ch.isActive = req.body.isActive;

  saveDb(db);
  res.json({
    channel: { ...ch, authToken: ch.authToken ? '••••••••' : '', hasToken: Boolean(ch.authToken) },
  });
});

app.delete('/api/alerts/channels/:id', requirePermission('alerts', 'edit'), (req, res) => {
  const db = loadDb();
  const idx = db.alertChannels.findIndex((c) => c.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบช่องทางแจ้งเตือน' });
    return;
  }
  db.alertChannels.splice(idx, 1);
  saveDb(db);
  res.json({ ok: true });
});

app.post('/api/alerts/channels/:id/test', requirePermission('alerts', 'edit'), async (req, res) => {
  const db = loadDb();
  const ch = db.alertChannels.find((c) => c.id === req.params.id);
  if (!ch) {
    res.status(404).json({ error: 'ไม่พบช่องทางแจ้งเตือน' });
    return;
  }

  const logs = await dispatchAlerts(
    {
      triggerType: 'manual_test',
      groupName: 'เสียงจากผู้ค้าไทยมาร์ท (ทดสอบระบบแจ้งเตือน)',
      postId: 'test-alert-001',
      postUrl: 'https://www.facebook.com/groups/772038022637456',
      sentiment: 'Negative',
      summary: 'นี่คือข้อความทดสอบระบบแจ้งเตือน Real-time Alert จาก G-PLUS พร้อมลิงก์โพสต์ต้นทาง',
      matchedTags: ['ทดสอบระบบ'],
    },
    ch.id
  );

  res.json({ log: logs[0] ?? null });
});

// ---------- Extension & Data Pipeline (2.2) ----------
app.get('/api/extension/config', requirePermission('extension', 'view'), (req, res) => {
  const db = loadDb();
  const origin = getServerOrigin(req);
  res.json({
    serverOrigin: origin,
    settings: db.settings,
    runs: db.ingestionRuns,
    files: getExtensionFiles(origin, db.settings.extensionToken),
  });
});

app.put('/api/extension/settings', requirePermission('extension', 'edit'), (req, res) => {
  const db = loadDb();
  const freq = req.body?.globalFrequencyMinutes;
  if (freq === 15 || freq === 30 || freq === 60) {
    db.settings.globalFrequencyMinutes = freq;
  }
  if (typeof req.body?.engagementUpdateWindowHours === 'number') {
    db.settings.engagementUpdateWindowHours = Math.max(1, Math.min(72, Math.round(req.body.engagementUpdateWindowHours)));
  }
  if (typeof req.body?.maxRetries === 'number') {
    db.settings.maxRetries = Math.max(1, Math.min(5, Math.round(req.body.maxRetries)));
  }
  if (typeof req.body?.historyDays === 'number') {
    db.settings.historyDays = Math.max(15, Math.min(90, Math.round(req.body.historyDays)));
  }
  saveDb(db);
  res.json({ settings: db.settings });
});

app.post('/api/extension/rotate-token', requirePermission('extension', 'edit'), (_req, res) => {
  const db = loadDb();
  db.settings.extensionToken = crypto.randomBytes(24).toString('hex');
  saveDb(db);
  res.json({ extensionToken: db.settings.extensionToken });
});

app.get('/api/extension/download', requirePermission('extension', 'view'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const origin = getServerOrigin(req);
  const zipBuffer = await buildExtensionZipBuffer(origin, db.settings.extensionToken);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="g-plus-chrome-extension.zip"');
  res.send(zipBuffer);
}));

app.post('/api/extension/test-ingest', requirePermission('extension', 'edit'), asyncHandler(async (req, res) => {
  const groupId = String(req.body?.groupId || '772038022637456').trim();
  const groupName = String(req.body?.groupName || '').trim();
  const postContent = String(req.body?.postContent || '').trim();
  const authorName = String(req.body?.authorName || 'ผู้ทดสอบระบบ Pipeline').trim();
  const postUrl = String(req.body?.postUrl || '').trim();

  if (!postContent) {
    res.status(400).json({ error: 'กรุณาระบุเนื้อหาโพสต์สำหรับทดสอบ Pipeline' });
    return;
  }

  const mediaUrls = Array.isArray(req.body?.mediaUrls) ? req.body.mediaUrls : [];
  const stickerUrls = Array.isArray(req.body?.stickerUrls) ? req.body.stickerUrls : [];
  const stickerLabels = Array.isArray(req.body?.stickerLabels) ? req.body.stickerLabels : [];
  const commentsPayload = Array.isArray(req.body?.commentsList)
    ? req.body.commentsList
    : Array.isArray(req.body?.comments)
      ? req.body.comments
      : [];

  const result = await processIngestedBatch(
    'pipeline_test',
    groupId,
    groupName,
    [
      {
        postId: req.body?.postId ? String(req.body.postId) : undefined,
        groupId,
        groupName,
        authorName,
        postContent,
        mediaUrls,
        stickerUrls,
        stickerLabels,
        comments: commentsPayload,
        postUrl: postUrl || `https://www.facebook.com/groups/${groupId}/`,
        postedAt: new Date().toISOString(),
        engagementMetrics: {
          likes: Number(req.body?.likes ?? 12),
          comments: Number(
            Array.isArray(req.body?.comments) ? req.body.comments.length : (req.body?.comments ?? 4)
          ),
          shares: Number(req.body?.shares ?? 1),
        },
      },
    ],
    true
  );

  res.status(201).json(result);
}));

// External Chrome Extension APIs (protected by X-Extension-Token)
app.options('/api/extension/groups', extensionCors);
app.get('/api/extension/groups', extensionCors, requireExtensionToken, (_req, res) => {
  const db = loadDb();
  res.json({
    groups: db.groups,
    settings: {
      globalFrequencyMinutes: db.settings.globalFrequencyMinutes,
      engagementUpdateWindowHours: db.settings.engagementUpdateWindowHours,
      maxRetries: db.settings.maxRetries,
      historyDays: db.settings.historyDays ?? 15,
      syncAllRequestedAt: db.settings.syncAllRequestedAt ?? null,
    },
  });
});

app.options('/api/ingest', extensionCors);
app.post('/api/ingest', extensionCors, requireExtensionToken, asyncHandler(async (req, res) => {
  const groupId = String(req.body?.groupId || '').trim();
  const groupName = String(req.body?.groupName || '').trim();
  const posts = Array.isArray(req.body?.posts) ? (req.body.posts as IncomingPostPayload[]) : [];
  const allowEmpty = req.body?.allowEmpty === true;

  if (!groupId || (posts.length === 0 && !allowEmpty)) {
    res.status(400).json({ error: 'groupId and non-empty posts array are required' });
    return;
  }
  if (posts.length > MAX_INGEST_POSTS) {
    res.status(413).json({ error: `ส่งโพสต์ได้สูงสุด ${MAX_INGEST_POSTS} รายการต่อครั้ง` });
    return;
  }

  const result = await processIngestedBatch('chrome_extension', groupId, groupName, posts, true);
  res.status(201).json(result);
}));

app.options('/api/extension/report-failure', extensionCors);
app.post('/api/extension/report-failure', extensionCors, requireExtensionToken, asyncHandler(async (req, res) => {
  const groupId = String(req.body?.groupId || 'unknown').trim();
  const groupName = String(req.body?.groupName || groupId).trim();
  const errorMessage = String(req.body?.errorMessage || 'Extraction failed').trim();

  const db = loadDb();
  const grp = db.groups.find((g) => g.groupId === groupId);
  if (grp) {
    grp.lastRunStatus = 'failed';
    grp.lastError = errorMessage;
  }

  db.ingestionRuns.unshift({
    id: `run-${crypto.randomBytes(6).toString('hex')}`,
    source: 'chrome_extension',
    groupId,
    groupName,
    status: 'failed',
    postsFound: 0,
    postsInserted: 0,
    postsUpdated: 0,
    attempts: db.settings.maxRetries || 3,
    errorMessage,
    durationMs: 0,
    createdAt: new Date().toISOString(),
  });
  saveDb(db);

  await dispatchAlerts({
    triggerType: 'pipeline_failure',
    groupName,
    postId: null,
    postUrl: grp?.url ?? null,
    sentiment: null,
    summary: `การดึงข้อมูลจากกลุ่ม "${groupName}" ล้มเหลวครบ ${db.settings.maxRetries} ครั้ง: ${errorMessage}`,
  });

  res.json({ ok: true });
}));

app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'ไม่พบ API endpoint ที่ร้องขอ' });
});

app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const message = err instanceof Error ? err.message : 'เกิดข้อผิดพลาดภายในระบบ';
    const isBodyParseError =
      typeof err === 'object' && err !== null && (err as { type?: string }).type === 'entity.parse.failed';
    console.error(`[G-PLUS] ${req.method} ${req.path} failed:`, err);
    res.status(isBodyParseError ? 400 : 500).json({
      error: isBodyParseError
        ? 'รูปแบบ JSON ของคำขอไม่ถูกต้อง'
        : 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่อีกครั้ง',
      detail: process.env.NODE_ENV === 'production' ? undefined : message,
    });
  }
);

async function startServer() {
  // Ensure database initialized on boot
  loadDb();

  if (process.env.NODE_ENV !== 'production') {
    const viteModuleName = 'vite';
    const { createServer: createViteServer } = await import(/* @vite-ignore */ viteModuleName);
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`G-PLUS server listening on http://${HOST}:${PORT}`);
  });

  const shutdown = (signal: string) => {
    console.log(`[G-PLUS] ${signal} received, shutting down...`);
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

const isServerless = Boolean(
  process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME
);

if (!isServerless) {
  startServer();
}

export { app };
export default app;

void (DEFAULT_ROLE_PERMISSIONS);
