import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import path from 'path';
import type {
  ActiveSyncWindow,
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
  SyncRequest,
  SyncRequestType,
  UserAccount,
  UserRole,
} from './src/types.js';
import {
  analyzePostSentimentWithGemini,
  analyzePostsBatchWithGemini,
  GeminiConfigError,
  GeminiQuotaError,
  isGeminiConfigured,
  isGeminiCooldownActive,
  matchKeywords,
} from './server/ai.js';
import { type AlertDispatchInput, dispatchAlerts, hasSentPostAlert, isPostAlertInFlight, isPostFromTodayInBangkok, validateExternalWebhookUrl } from './server/alerts.js';
import {
  type AuthenticatedRequest,
  getEnvAdminEmail,
  getEnvAdminName,
  getEnvAdminPasscode,
  hashPassword,
  isSetupNeeded,
  requireAnyEdit,
  requireAnyView,
  requireAuth,
  requireExtensionToken,
  requirePermission,
  resolveRequestUser,
  sanitizeUser,
  signSessionToken,
  verifyPassword,
  verifySecretMatch,
} from './server/auth.js';
import {
  DEFAULT_ROLE_PERMISSIONS,
  encodeUsersSeedPayload,
  ensureRemoteDbSynced,
  extractGroupKeyFromFacebookUrl,
  extractPostOwnerGroupKeyFromUrl,
  getActiveStorageDriver,
  getPersistenceDiagnostics,
  type GPlusDatabase,
  IS_SERVERLESS,
  isJunkFacebookAssetUrl,
  isRemoteDbConfigured,
  isTransientDbError,
  loadDb,
  parseUsersSeedPayload,
  POST_RETENTION_DAYS,
  pruneExpiredPosts,
  isPostExpiredByRetention,
  reconcilePostGroupMetadata,
  sanitizeRolePermissions,
  saveDb,
  saveDbAsync,
} from './server/db.js';
import { buildExtensionZipBuffer, getExtensionFiles } from './server/extensionBuilder.js';
import { computeInsights } from './server/insights.js';
import {
  buildAutoRepairStatus,
  isAutoRepairDue,
  normalizeAutoRepairSettings,
  queueIncompleteRepairs,
} from './server/autoRepair.js';
import { computeMonitorOverview } from './server/monitor.js';
import { computeRepeatAndRecurring } from './server/patterns.js';
import { detectSpikes, normalizeSpikeSettings } from './server/spikeDetector.js';
import {
  parseBangkokDateEndMs,
  parseBangkokDateStartMs,
  resolveSyncWindow,
} from './server/syncFilter.js';
import {
  compareCommentsTimelineDesc,
  comparePostsTimelineDesc,
  isPlaceholderAuthorName,
  stripFacebookBadgeNoise,
} from './src/utils/timelineSort.js';

if (!IS_SERVERLESS) {
  dotenv.config({ path: '.env.local' });
  dotenv.config();
}

const app = express();
app.set('trust proxy', 1);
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

app.use(
  '/api',
  asyncHandler(async (req, _res, next) => {
    if (req.path === '/health') {
      next();
      return;
    }
    const allowStaleRead = req.method === 'GET' || req.method === 'HEAD';
    await ensureRemoteDbSynced(false, allowStaleRead);
    next();
  })
);

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 25;

function getClientIp(req: express.Request): string {
  const candidates = [
    firstForwardedValue(req.headers['x-vercel-forwarded-for']),
    firstForwardedValue(req.headers['x-real-ip']),
    firstForwardedValue(req.headers['x-forwarded-for']),
    req.ip || '',
  ];
  for (const ip of candidates) {
    const clean = String(ip || '').trim();
    if (clean) return clean;
  }
  return 'unknown';
}

function getLoginBlockRemainingSeconds(key: string): number {
  const entry = loginAttempts.get(key);
  if (!entry) return 0;
  const remainingMs = entry.resetAt - Date.now();
  if (remainingMs <= 0) {
    loginAttempts.delete(key);
    return 0;
  }
  if (entry.count < LOGIN_MAX_ATTEMPTS) return 0;
  return Math.max(1, Math.ceil(remainingMs / 1000));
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

function clearLoginFailures(key: string, email?: string): void {
  loginAttempts.delete(key);
  if (email) {
    const suffix = `|${email}`;
    for (const k of loginAttempts.keys()) {
      if (k.endsWith(suffix)) {
        loginAttempts.delete(k);
      }
    }
  }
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

    const peopleMatch = parsed.pathname.match(/^\/people\/[^/?#]+\/(\d+)(?:\/|$)/i);
    if (peopleMatch && peopleMatch[1]) {
      const pid = peopleMatch[1].trim();
      return {
        groupId: pid,
        url: `https://www.facebook.com/profile.php?id=${pid}`,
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

async function retagAllPosts(): Promise<void> {
  const db = loadDb();
  for (const post of db.posts) {
    const matched = matchKeywords(post.postContent, db.keywords, post.comments || []);
    post.matchedTags = matched.matchedTags;
    post.isCrisis = matched.isCrisis;
  }
  await saveDbAsync(db);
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
  timestampPrecision?: number;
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
  timestampPrecision?: number;
  metricsVerified?: boolean;
  replaceAssets?: boolean;
  replaceComments?: boolean;
  replaceMediaVerified?: boolean;
  preservePostMeta?: boolean;
  hasUnexpandedComments?: boolean;
  deepSyncedVersion?: string | null;
  deepSyncedCommentCount?: number | null;
  engagementMetrics?: {
    likes?: number;
    comments?: number;
    shares?: number;
  };
}

interface CompletenessAuditPayload {
  postsExpectedDom?: number;
  uncapturedDomCards?: number;
  incompleteCommentsCount?: number;
  deepSyncVerifiedCount?: number;
  note?: string;
}

function computePostCompleteness(post: Pick<FbPost, 'engagementMetrics' | 'comments' | 'hasUnexpandedComments' | 'deepSyncedVersion'>): 'complete' | 'incomplete' | 'unverified' {
  const expected = Number(post.engagementMetrics?.comments) || 0;
  const captured = Array.isArray(post.comments) ? post.comments.length : 0;
  if (post.hasUnexpandedComments || (expected > 0 && captured < expected)) {
    return 'incomplete';
  }
  if (expected === 0 && captured === 0) {
    return 'complete';
  }
  if (captured >= expected && post.deepSyncedVersion === '2.2.21') {
    return 'complete';
  }
  return 'unverified';
}

function sanitizeHttpUrls(urls: unknown, maxCount: number): string[] {
  if (!Array.isArray(urls)) return [];
  return Array.from(
    new Set(
      urls
        .filter(
          (u): u is string =>
            typeof u === 'string' &&
            /^https?:\/\//i.test(u.trim()) &&
            !isJunkFacebookAssetUrl(u.trim())
        )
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
    const content = stripFacebookBadgeNoise(String(item.content || ''));
    const mediaUrls = sanitizeHttpUrls(item.mediaUrls, 12);
    const stickerUrls = sanitizeHttpUrls(item.stickerUrls, 10);
    const stickerLabels = Array.isArray(item.stickerLabels)
      ? item.stickerLabels.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 10)
      : [];

    if (!content && mediaUrls.length === 0 && stickerUrls.length === 0) continue;

    const cleanAuthor = stripFacebookBadgeNoise(String(item.authorName || ''));
    const authorName = !isPlaceholderAuthorName(cleanAuthor) ? cleanAuthor : 'ผู้แสดงความคิดเห็น';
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
      timestampPrecision:
        typeof item.timestampPrecision === 'number'
          ? item.timestampPrecision
          : item.hasParsedTimestamp
            ? 2
            : 0,
    });
  }

  result.sort(compareCommentsTimelineDesc);
  return result.slice(0, 2000);
}

function buildPostAlertInput(
  post: FbPost,
  triggerType: 'crisis_keyword' | 'negative_sentiment'
): AlertDispatchInput {
  const sortedComments = [...(post.comments || [])].sort(compareCommentsTimelineDesc);
  return {
    triggerType,
    groupId: post.groupId,
    groupName: post.groupName,
    postId: post.postId,
    postUrl: post.postUrl,
    sentiment: post.sentiment,
    summary: post.aiSummary || post.postContent.slice(0, 140),
    matchedTags: post.matchedTags,
    authorName: post.authorName,
    authorUrl: post.authorUrl,
    postedAt: post.postedAt,
    postContent: post.postContent,
    engagementMetrics: post.engagementMetrics,
    mediaUrls: post.mediaUrls || [],
    stickerCount: post.stickerUrls?.length || 0,
    comments: sortedComments,
  };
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

    if (
      (post.sentiment === 'Negative' || post.isCrisis) &&
      !post.alertDispatched &&
      isPostFromTodayInBangkok(post.postedAt)
    ) {
      await tryDispatchPostAlert(post);
    }
  }
  return analyzedCount;
}

async function tryDispatchPostAlert(post: FbPost): Promise<boolean> {
  const alertMeta = {
    postContent: post.postContent,
    groupId: post.groupId,
    groupName: post.groupName,
  };
  if (hasSentPostAlert(loadDb(), post.postId, post.postUrl, undefined, alertMeta)) {
    post.alertDispatched = true;
    return true;
  }
  if (isPostAlertInFlight(post.postId, post.postUrl, alertMeta)) {
    return false;
  }
  const triggerType = post.isCrisis ? 'crisis_keyword' : 'negative_sentiment';
  const logs = await dispatchAlerts(buildPostAlertInput(post, triggerType));
  const confirmedOrAmbiguous =
    logs.some(
      (l) =>
        l.status === 'sent' ||
        (l.channelType === 'lark' && String(l.errorMessage || '').startsWith('Timeout:'))
    ) ||
    hasSentPostAlert(loadDb(), post.postId, post.postUrl, undefined, alertMeta);
  post.alertDispatched = confirmedOrAmbiguous;
  return confirmedOrAmbiguous;
}

function scheduleBackgroundAiQueue() {
  if (bgAiRunning) return;
  if (!isGeminiConfigured()) return;
  if (isGeminiCooldownActive().active) return;
  bgAiRunning = true;

  setImmediate(async () => {
    try {
      while (true) {
        if (!isGeminiConfigured() || isGeminiCooldownActive().active) break;

        const db = loadDb();
        const batch = db.posts
          .filter(
            (p) =>
              p.sentimentState === 'pending' ||
              (p.sentimentState === 'error' &&
                Boolean(p.sentimentError && p.sentimentError.includes('GEMINI_API_KEY')))
          )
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
          await saveDbAsync(db);
        } catch (err) {
          if (err instanceof GeminiQuotaError || err instanceof GeminiConfigError) {
            // Pause background queue cleanly without corrupting remaining pending posts
            break;
          }
          const msg = err instanceof Error ? err.message : 'AI analysis failed';
          for (const p of batch) {
            p.sentimentState = 'error';
            p.sentimentError = msg;
          }
          await saveDbAsync(db);
        }

        await new Promise((r) => setTimeout(r, 1500));
      }
    } finally {
      bgAiRunning = false;
    }
  });
}

function findCanonicalGroup(db: GPlusDatabase, rawIdOrKey: string): FbGroup | undefined {
  const needle = String(rawIdOrKey || '').trim().toLowerCase();
  if (!needle) return undefined;
  return db.groups.find((g) => {
    if (g.groupId.trim().toLowerCase() === needle) return true;
    const urlKey = extractGroupKeyFromFacebookUrl(g.url);
    return Boolean(urlKey && urlKey.toLowerCase() === needle);
  });
}

async function processIngestedBatch(
  source: 'chrome_extension' | 'manual_trigger' | 'pipeline_test',
  groupIdInput: string,
  groupNameInput: string,
  incomingPosts: IncomingPostPayload[],
  runAiAnalysis = true,
  completenessAudit: CompletenessAuditPayload | null = null,
  skipGroupScrapedTimestamp = false
) {
  const startedAt = Date.now();
  const db = loadDb();
  const targetGroup = findCanonicalGroup(db, groupIdInput);
  const canonicalGroupId = targetGroup?.groupId || groupIdInput;
  const resolvedGroupName = targetGroup?.name || groupNameInput || canonicalGroupId;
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

    if (!content && safeMediaUrls.length === 0 && safeStickerUrls.length === 0) continue;

    const postId =
      String(item.postId || '').trim() ||
      `fb_${crypto.createHash('sha1').update(`${canonicalGroupId}:${content}:${safeMediaUrls[0] || ''}`).digest('hex').slice(0, 16)}`;
    const existing = db.posts.find((p) => p.postId === postId);

    // Cross-group attribution guard: if postUrl explicitly identifies a different registered group, never mislabel it under targetGroup
    // (Skip guard when preservePostMeta is true on an existing post so a manual comment fetch can never drop the target post.)
    const postUrlOwnerKey =
      typeof item.postUrl === 'string' ? extractPostOwnerGroupKeyFromUrl(item.postUrl) : null;
    const postUrlOwnerGroup = postUrlOwnerKey ? findCanonicalGroup(db, postUrlOwnerKey) : undefined;
    if (
      !(existing && item.preservePostMeta === true) &&
      postUrlOwnerGroup &&
      targetGroup &&
      postUrlOwnerGroup.groupId.toLowerCase() !== targetGroup.groupId.toLowerCase()
    ) {
      continue;
    }

    const itemEffectiveGroup = postUrlOwnerGroup || targetGroup;
    const itemGroupId = existing && item.preservePostMeta === true ? existing.groupId : (itemEffectiveGroup?.groupId || canonicalGroupId);
    const itemGroupName = existing && item.preservePostMeta === true ? existing.groupName : (itemEffectiveGroup?.name || resolvedGroupName);
    const itemGroupType: GroupType = existing && item.preservePostMeta === true ? existing.groupType : (itemEffectiveGroup?.type || resolvedGroupType);

    const incomingComments = sanitizeComments(item.comments, itemGroupId);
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

    const cleanIncomingAuthor = stripFacebookBadgeNoise(String(item.authorName || ''));
    const incomingAuthorName = !isPlaceholderAuthorName(cleanIncomingAuthor)
      ? cleanIncomingAuthor
      : 'สมาชิกกลุ่ม/เพจ Facebook';
    const incomingPrecision =
      typeof item.timestampPrecision === 'number'
        ? item.timestampPrecision
        : item.hasParsedTimestamp
          ? 2
          : 0;

    // Never store newly incoming posts older than the 14-day retention window
    if (!existing && parsedIncomingPostedAt && isPostExpiredByRetention(parsedIncomingPostedAt)) {
      continue;
    }

    if (existing) {
      let didUpdate = false;
      const preservePostMeta = item.preservePostMeta === true;
      if (!preservePostMeta) {
        if (existing.groupId !== itemGroupId) {
          existing.groupId = itemGroupId;
          didUpdate = true;
        }
        if (existing.groupName !== itemGroupName) {
          existing.groupName = itemGroupName;
          didUpdate = true;
        }
        if (existing.groupType !== itemGroupType) {
          existing.groupType = itemGroupType;
          didUpdate = true;
        }
      }
      const existingPrecision =
        typeof existing.timestampPrecision === 'number' ? existing.timestampPrecision : 0;
      const existingMs = Date.parse(existing.postedAt);
      const incomingMs = parsedIncomingPostedAt ? Date.parse(parsedIncomingPostedAt) : NaN;
      const existingHasValidDate = !Number.isNaN(existingMs) && existingMs > 0;
      const tsJumpTooLarge =
        existingHasValidDate &&
        !Number.isNaN(incomingMs) &&
        Math.abs(incomingMs - existingMs) > 30 * 86400 * 1000 &&
        existingPrecision >= 1;
      if (
        (!preservePostMeta || !existingHasValidDate) &&
        item.hasParsedTimestamp &&
        parsedIncomingPostedAt &&
        existing.postedAt !== parsedIncomingPostedAt &&
        incomingPrecision >= existingPrecision &&
        !tsJumpTooLarge
      ) {
        existing.postedAt = parsedIncomingPostedAt;
        existing.timestampPrecision = incomingPrecision;
        didUpdate = true;
      }
      if (isPlaceholderAuthorName(existing.authorName) && !isPlaceholderAuthorName(incomingAuthorName)) {
        existing.authorName = incomingAuthorName;
        if (typeof item.authorUrl === 'string' && /^https?:\/\//i.test(item.authorUrl)) {
          existing.authorUrl = item.authorUrl;
        }
        didUpdate = true;
      }
      if (content && (content.length > existing.postContent.length || existing.postContent === '(โพสต์รูปภาพ/สื่อ)')) {
        existing.postContent = content;
        didUpdate = true;
      }
      if (
        !preservePostMeta &&
        typeof item.postUrl === 'string' &&
        /^https?:\/\//i.test(item.postUrl) &&
        item.postUrl.length > existing.postUrl.length
      ) {
        existing.postUrl = item.postUrl;
      }
      const ageMs = Date.now() - new Date(existing.postedAt).getTime();
      const metricsVerified = Boolean(item.metricsVerified);
      const metricsChanged = metricsVerified
        ? likes !== existing.engagementMetrics.likes ||
          commentsCount !== existing.engagementMetrics.comments ||
          shares !== existing.engagementMetrics.shares
        : likes > existing.engagementMetrics.likes ||
          commentsCount > existing.engagementMetrics.comments ||
          shares > existing.engagementMetrics.shares;
      const replaceVerifiedComments =
        item.replaceComments === true &&
        (incomingComments.length > 0 || (commentsCount === 0 && !item.hasUnexpandedComments));
      if (ageMs <= windowMs || metricsChanged || replaceVerifiedComments) {
        existing.engagementMetrics = metricsVerified
          ? {
              likes,
              comments: Math.max(
                commentsCount,
                replaceVerifiedComments ? incomingComments.length : (existing.comments?.length || 0)
              ),
              shares,
            }
          : {
              likes: Math.max(existing.engagementMetrics.likes, likes),
              comments: Math.max(existing.engagementMetrics.comments, commentsCount),
              shares: Math.max(existing.engagementMetrics.shares, shares),
            };
        existing.lastMetricSyncAt = nowIso;
        if (metricsChanged || ageMs <= windowMs) {
          didUpdate = true;
        }
      }
      if (typeof item.deepSyncedVersion === 'string' && item.deepSyncedVersion.trim()) {
        existing.deepSyncedVersion = item.deepSyncedVersion.trim().slice(0, 24);
      } else if (item.deepSyncedVersion === null) {
        existing.deepSyncedVersion = null;
      }
      if (typeof item.deepSyncedCommentCount === 'number' && Number.isFinite(item.deepSyncedCommentCount) && item.deepSyncedCommentCount >= 0) {
        existing.deepSyncedCommentCount = Math.round(item.deepSyncedCommentCount);
      }
      if (typeof item.hasUnexpandedComments === 'boolean') {
        if (item.replaceAssets === true || preservePostMeta) {
          existing.hasUnexpandedComments = item.hasUnexpandedComments;
        } else if (item.hasUnexpandedComments) {
          existing.hasUnexpandedComments = true;
        }
      }

      const cleanExistingMedia = sanitizeHttpUrls(existing.mediaUrls, 30);
      const cleanExistingStickers = sanitizeHttpUrls(existing.stickerUrls, 12);
      const shouldReplaceMedia =
        (item.replaceAssets === true && !preservePostMeta) ||
        (item.replaceMediaVerified === true && safeMediaUrls.length > 0);
      if (shouldReplaceMedia) {
        const nextMedia = safeMediaUrls.length > 0 ? safeMediaUrls : cleanExistingMedia;
        const nextStickers =
          !preservePostMeta && safeStickerUrls.length > 0
            ? safeStickerUrls
            : safeStickerUrls.length > 0
              ? Array.from(new Set([...cleanExistingStickers, ...safeStickerUrls])).slice(0, 12)
              : cleanExistingStickers;
        const nextLabels =
          !preservePostMeta && safeStickerLabels.length > 0
            ? safeStickerLabels
            : safeStickerLabels.length > 0
              ? Array.from(new Set([...(existing.stickerLabels || []), ...safeStickerLabels])).slice(0, 12)
              : (existing.stickerLabels || []);
        if (
          JSON.stringify(cleanExistingMedia) !== JSON.stringify(nextMedia) ||
          cleanExistingMedia.length !== (existing.mediaUrls || []).length
        ) {
          didUpdate = true;
        }
        if (
          JSON.stringify(cleanExistingStickers) !== JSON.stringify(nextStickers) ||
          cleanExistingStickers.length !== (existing.stickerUrls || []).length
        ) {
          didUpdate = true;
        }
        existing.mediaUrls = nextMedia;
        existing.stickerUrls = nextStickers;
        existing.stickerLabels = nextLabels;
      } else {
        existing.mediaUrls =
          safeMediaUrls.length > 0
            ? Array.from(new Set([...cleanExistingMedia, ...safeMediaUrls])).slice(0, 30)
            : cleanExistingMedia;
        existing.stickerUrls =
          safeStickerUrls.length > 0
            ? Array.from(new Set([...cleanExistingStickers, ...safeStickerUrls])).slice(0, 12)
            : cleanExistingStickers;
        if (safeStickerLabels.length > 0) {
          existing.stickerLabels = Array.from(
            new Set([...(existing.stickerLabels || []), ...safeStickerLabels])
          ).slice(0, 12);
        }
      }
      if (item.replaceComments === true && (incomingComments.length > 0 || (commentsCount === 0 && !item.hasUnexpandedComments))) {
        const prevComments = existing.comments || [];
        const prevMap = new Map(prevComments.map((c) => [c.commentId, c]));
        const nextComments = incomingComments
          .map((c) => {
            const prev = prevMap.get(c.commentId);
            return {
              ...c,
              firstSeenAt: prev?.firstSeenAt || prev?.createdAt || nowIso,
            };
          })
          .sort(compareCommentsTimelineDesc)
          .slice(0, 2000);
        const prevSig = JSON.stringify(prevComments.map((c) => [c.commentId, c.authorName, c.content, c.mediaUrls, c.stickerUrls]));
        const nextSig = JSON.stringify(nextComments.map((c) => [c.commentId, c.authorName, c.content, c.mediaUrls, c.stickerUrls]));
        existing.comments = nextComments;
        existing.engagementMetrics.comments = Math.max(
          metricsVerified ? commentsCount : existing.engagementMetrics.comments,
          existing.comments.length
        );
        const kwReplaced = matchKeywords(existing.postContent, db.keywords, existing.comments);
        existing.matchedTags = kwReplaced.matchedTags;
        existing.isCrisis = kwReplaced.isCrisis;
        if (prevSig !== nextSig) {
          didUpdate = true;
        }
      } else if (incomingComments.length > 0) {
        const existingComments = existing.comments || [];
        const commentMap = new Map(existingComments.map((c) => [c.commentId, c]));
        let commentsChanged = false;
        for (const c of incomingComments) {
          const prev = commentMap.get(c.commentId);
          if (prev) {
            const cleanPrevMedia = sanitizeHttpUrls(prev.mediaUrls, 12);
            const cleanPrevStickers = sanitizeHttpUrls(prev.stickerUrls, 10);
            const mergedMedia =
              item.replaceAssets === true
                ? c.mediaUrls || []
                : Array.from(new Set([...cleanPrevMedia, ...(c.mediaUrls || [])])).slice(0, 12);
            const mergedStickers =
              item.replaceAssets === true
                ? c.stickerUrls || []
                : Array.from(new Set([...cleanPrevStickers, ...(c.stickerUrls || [])])).slice(0, 10);
            const mergedStickerLabels =
              item.replaceAssets === true
                ? c.stickerLabels || []
                : Array.from(new Set([...(prev.stickerLabels || []), ...(c.stickerLabels || [])])).slice(0, 10);
            const nextAuthorName = !isPlaceholderAuthorName(c.authorName)
              ? c.authorName
              : prev.authorName;
            const prevCleanContent = stripFacebookBadgeNoise(prev.content);
            const nextContent =
              c.content &&
              (c.content.length > prevCleanContent.length || prevCleanContent !== prev.content)
                ? c.content
                : prevCleanContent || prev.content;
            const prevPrec = Number(prev.timestampPrecision) || (prev.hasParsedTimestamp ? 2 : 0);
            const nextPrec = Number(c.timestampPrecision) || (c.hasParsedTimestamp ? 2 : 0);
            const preferNewTs =
              (c.hasParsedTimestamp && !prev.hasParsedTimestamp) ||
              nextPrec > prevPrec ||
              (nextPrec === prevPrec && c.hasParsedTimestamp && c.createdAt !== prev.createdAt && nextPrec >= 2);
            const nextCreatedAt = preferNewTs ? c.createdAt : prev.createdAt;
            const nextHasParsedTimestamp = Boolean(c.hasParsedTimestamp || prev.hasParsedTimestamp);

            if (
              nextAuthorName !== prev.authorName ||
              nextContent !== prev.content ||
              JSON.stringify(mergedMedia) !== JSON.stringify(prev.mediaUrls || []) ||
              JSON.stringify(mergedStickers) !== JSON.stringify(prev.stickerUrls || []) ||
              mergedStickerLabels.length !== (prev.stickerLabels || []).length ||
              nextCreatedAt !== prev.createdAt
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
              timestampPrecision: Math.max(prevPrec, nextPrec),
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
        const mergedComments = Array.from(commentMap.values()).sort(compareCommentsTimelineDesc);
        existing.comments = mergedComments.length > 2000 ? mergedComments.slice(0, 2000) : mergedComments;
        existing.engagementMetrics.comments = Math.max(
          existing.engagementMetrics.comments,
          existing.comments.length
        );
        const kwMerged = matchKeywords(existing.postContent, db.keywords, existing.comments);
        existing.matchedTags = kwMerged.matchedTags;
        existing.isCrisis = kwMerged.isCrisis;
        if (commentsChanged) {
          didUpdate = true;
        }
      }

      const postExpectedCmts = Number(existing.engagementMetrics?.comments) || 0;
      const postCapturedCmts = Array.isArray(existing.comments) ? existing.comments.length : 0;
      if (postExpectedCmts > postCapturedCmts || existing.hasUnexpandedComments) {
        const syncedCnt = typeof existing.deepSyncedCommentCount === 'number' ? existing.deepSyncedCommentCount : -1;
        // Clear stale deepSyncedVersion whenever new comments arrive beyond deepSyncedCommentCount or on older versions
        if (existing.deepSyncedVersion !== '2.2.21' || postExpectedCmts > syncedCnt || existing.hasUnexpandedComments) {
          existing.deepSyncedVersion = null;
        }
      }
      if (existing.manualSyncRequestedAt) {
        existing.manualSyncRequestedAt = null;
        didUpdate = true;
      }
      existing.commentCompleteness = computePostCompleteness(existing);

      if (existing.isWatchlisted) {
        const snapshot = {
          recordedAt: nowIso,
          likes: existing.engagementMetrics.likes,
          comments: existing.engagementMetrics.comments,
          shares: existing.engagementMetrics.shares,
          capturedComments: postCapturedCmts,
        };
        const history = Array.isArray(existing.watchHistory) ? [...existing.watchHistory] : [];
        const lastSnap = history[history.length - 1];
        const elapsedMs = lastSnap ? Date.parse(nowIso) - Date.parse(lastSnap.recordedAt) : Infinity;
        const metricsChangedSnap =
          !lastSnap ||
          lastSnap.likes !== snapshot.likes ||
          lastSnap.comments !== snapshot.comments ||
          lastSnap.shares !== snapshot.shares ||
          lastSnap.capturedComments !== snapshot.capturedComments;
        if (metricsChangedSnap || elapsedMs >= 60 * 1000) {
          history.push(snapshot);
          existing.watchHistory = history.length > 40 ? history.slice(history.length - 40) : history;
        }
        existing.watchLastCheckedAt = nowIso;
        didUpdate = true;
      }

      if (didUpdate) updated++;
      processedPosts.push(existing);
      continue;
    }

    const kw = matchKeywords(content, db.keywords, incomingComments);
    const defaultTargetUrl =
      itemEffectiveGroup?.url ||
      (itemEffectiveGroup?.sourceKind === 'page'
        ? `https://www.facebook.com/${itemGroupId}`
        : `https://www.facebook.com/groups/${itemGroupId}/`);

    const trackedComments: PostComment[] = incomingComments
      .map((c) => ({
        ...c,
        firstSeenAt: nowIso,
      }))
      .sort(compareCommentsTimelineDesc);

    const newPost: FbPost = {
      id: `post-${crypto.randomBytes(6).toString('hex')}`,
      postId,
      groupId: itemGroupId,
      groupName: itemGroupName,
      groupType: itemGroupType,
      authorName: incomingAuthorName,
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
      timestampPrecision: incomingPrecision,
      deepSyncedVersion:
        typeof item.deepSyncedVersion === 'string' &&
        item.deepSyncedVersion.trim() &&
        !item.hasUnexpandedComments &&
        trackedComments.length >= commentsCount
          ? item.deepSyncedVersion.trim().slice(0, 24)
          : null,
      deepSyncedCommentCount:
        typeof item.deepSyncedCommentCount === 'number' && Number.isFinite(item.deepSyncedCommentCount) && item.deepSyncedCommentCount >= 0
          ? Math.round(item.deepSyncedCommentCount)
          : null,
      hasUnexpandedComments: Boolean(item.hasUnexpandedComments ?? (commentsCount > trackedComments.length)),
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
      alertDispatched: hasSentPostAlert(db, postId, typeof item.postUrl === 'string' ? item.postUrl : null, undefined, {
        postContent: content,
        groupId: itemGroupId,
        groupName: itemGroupName,
      }),
    };
    newPost.commentCompleteness = computePostCompleteness(newPost);

    db.posts.unshift(newPost);
    inserted++;
    newlyInsertedPosts.push(newPost);
    processedPosts.push(newPost);
  }

  // For interactive pipeline_test, run immediate Gemini batch so UI displays sentiment right away;
  // For chrome_extension batches, let scheduleBackgroundAiQueue() analyze asynchronously so ingest never blocks.
  if (
    runAiAnalysis &&
    source !== 'chrome_extension' &&
    newlyInsertedPosts.length > 0 &&
    !isGeminiCooldownActive().active
  ) {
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

  reconcilePostGroupMetadata(db);

  // Keep global feed ordered from newest post by real postedAt + deterministic FB ID tie-breaker
  db.posts.sort(comparePostsTimelineDesc);

  if (targetGroup && !skipGroupScrapedTimestamp) {
    targetGroup.lastScrapedAt = new Date().toISOString();
    targetGroup.forceSyncRequestedAt = null;
    targetGroup.lastRunStatus = 'success';
    targetGroup.lastError = null;
  }

  // Auto-mark matching approved Sync Requests as completed once data arrives
  let completedAnySyncRequest = false;
  if (Array.isArray(db.syncRequests) && db.syncRequests.length > 0) {
    const completedAtIso = new Date().toISOString();
    const ingestedPostIds = new Set(
      processedPosts.map((p) => p.postId).filter((id): id is string => Boolean(id))
    );
    const activeGroupsList = db.groups.filter((g) => g.status === 'active');
    for (const sReq of db.syncRequests) {
      if (sReq.status !== 'approved') continue;
      const refMs = Date.parse(sReq.reviewedAt || sReq.requestedAt || '');
      if (sReq.type === 'group' && targetGroup && !skipGroupScrapedTimestamp) {
        if (sReq.groupId === targetGroup.groupId || sReq.groupDbId === targetGroup.id) {
          sReq.status = 'completed';
          sReq.completedAt = completedAtIso;
          sReq.note = incomingPosts.length > 0 ? `ดึงสำเร็จ (${incomingPosts.length} โพสต์)` : 'ดึงข้อมูลเรียบร้อยแล้ว';
          completedAnySyncRequest = true;
        }
      } else if (sReq.type === 'post' && sReq.postId && ingestedPostIds.has(sReq.postId)) {
        sReq.status = 'completed';
        sReq.completedAt = completedAtIso;
        sReq.note = 'อัปเดตคอมเมนต์โพสต์เรียบร้อยแล้ว';
        completedAnySyncRequest = true;
      } else if (sReq.type === 'watchlist' && processedPosts.some((p) => p.isWatchlisted)) {
        sReq.status = 'completed';
        sReq.completedAt = completedAtIso;
        sReq.note = 'อัปเดตโพสต์ที่ปักหมุดเรียบร้อยแล้ว';
        completedAnySyncRequest = true;
      } else if (sReq.type === 'all' && !skipGroupScrapedTimestamp && activeGroupsList.length > 0 && Number.isFinite(refMs)) {
        const syncedCount = activeGroupsList.filter((g) => {
          const lm = g.lastScrapedAt ? Date.parse(g.lastScrapedAt) : 0;
          return Number.isFinite(lm) && lm >= refMs;
        }).length;
        if (syncedCount === activeGroupsList.length) {
          sReq.status = 'completed';
          sReq.completedAt = completedAtIso;
          sReq.note = `ดึงครบ ${syncedCount}/${activeGroupsList.length} กลุ่ม/เพจ`;
          clearQueuedFlagsIfUnused(db, sReq, db.syncRequests.filter((r) => r.id !== sReq.id));
          completedAnySyncRequest = true;
        }
      }
    }
  }
  if (completedAnySyncRequest) {
    broadcastSyncQueueEvent({ type: 'updated', requestedAt: new Date().toISOString() });
  }

  db.ingestionRuns.unshift({
    id: `run-${crypto.randomBytes(6).toString('hex')}`,
    source,
    groupId: canonicalGroupId,
    groupName: resolvedGroupName,
    status: 'success',
    postsFound: incomingPosts.length,
    postsInserted: inserted,
    postsUpdated: updated,
    attempts: 1,
    errorMessage: null,
    durationMs: Date.now() - startedAt,
    ...(completenessAudit
      ? {
          postsExpectedDom:
            typeof completenessAudit.postsExpectedDom === 'number'
              ? Math.max(0, Math.round(completenessAudit.postsExpectedDom))
              : null,
          uncapturedDomCards:
            typeof completenessAudit.uncapturedDomCards === 'number'
              ? Math.max(0, Math.round(completenessAudit.uncapturedDomCards))
              : null,
          incompleteCommentsCount:
            typeof completenessAudit.incompleteCommentsCount === 'number'
              ? Math.max(0, Math.round(completenessAudit.incompleteCommentsCount))
              : null,
          deepSyncVerifiedCount:
            typeof completenessAudit.deepSyncVerifiedCount === 'number'
              ? Math.max(0, Math.round(completenessAudit.deepSyncVerifiedCount))
              : null,
          completenessNote:
            typeof completenessAudit.note === 'string' && completenessAudit.note.trim()
              ? completenessAudit.note.trim().slice(0, 240)
              : null,
        }
      : {}),
    createdAt: new Date().toISOString(),
  });
  if (db.ingestionRuns.length > 200) {
    db.ingestionRuns = db.ingestionRuns.slice(0, 200);
  }
  pruneExpiredPosts(db);

  await saveDbAsync(db);
  if (runAiAnalysis) {
    scheduleBackgroundAiQueue();
  }

  // Dispatch Real-Time Alerts only for today's (Asia/Bangkok) Negative or Crisis posts
  const alertCandidates = processedPosts.filter(
    (post) =>
      !post.alertDispatched &&
      (post.isCrisis || post.sentiment === 'Negative') &&
      isPostFromTodayInBangkok(post.postedAt)
  );
  if (alertCandidates.length > 0) {
    const runAlerts = async () => {
      let dbChanged = false;
      for (const post of alertCandidates) {
        if (post.alertDispatched) continue;
        const sentNow = await tryDispatchPostAlert(post);
        if (sentNow) dbChanged = true;
      }
      if (dbChanged) await saveDbAsync(loadDb());
    };
    if (source === 'chrome_extension') {
      setImmediate(() => {
        runAlerts().catch(() => {});
      });
    } else {
      await runAlerts();
    }
  }

  // Evaluate 24h vs baseline Spike Alerts asynchronously after ingest
  if (source === 'chrome_extension') {
    setImmediate(() => {
      void runSpikeAlertCheck().catch((err) => {
        console.warn('[G-PLUS] Async spike alert check failed:', err);
      });
    });
  }

  return {
    inserted,
    updated,
    totalReceived: incomingPosts.length,
    posts: processedPosts,
  };
}

let spikeCheckRunning = false;

async function runSpikeAlertCheck(options?: { force?: boolean; allowDisabled?: boolean }) {
  const force = Boolean(options?.force);
  const allowDisabled = Boolean(options?.allowDisabled);
  const db = loadDb();
  const settings = normalizeSpikeSettings(db.settings.spikeAlertSettings);
  const status = detectSpikes(db.posts, settings);

  if (spikeCheckRunning || (!settings.enabled && !allowDisabled) || !status.hasActiveSpike) {
    return { status, dispatchedCount: 0, skippedReason: !settings.enabled && !allowDisabled ? 'disabled' : !status.hasActiveSpike ? 'no_spike' : 'busy' };
  }

  spikeCheckRunning = true;
  let dispatchedCount = 0;
  try {
    const nowMs = Date.now();
    const cooldownMs = settings.cooldownHours * 3600 * 1000;
    const cooldowns: Record<string, string> = { ...(db.settings.spikeCooldowns || {}) };
    let cooldownsDirty = false;

    // Prune stale cooldown entries older than 7 days
    for (const [k, iso] of Object.entries(cooldowns)) {
      const ts = Date.parse(iso);
      if (Number.isNaN(ts) || nowMs - ts > 7 * 24 * 3600 * 1000) {
        delete cooldowns[k];
        cooldownsDirty = true;
      }
    }

    for (const event of status.events) {
      const lastSentMs = cooldowns[event.key] ? Date.parse(cooldowns[event.key]) : 0;
      if (!force && lastSentMs > 0 && nowMs - lastSentMs < cooldownMs) {
        continue;
      }
      const logs = await dispatchAlerts({
        triggerType: 'spike_alert',
        groupName: event.groupName || event.topicLabel || 'ภาพรวมทุกกลุ่มเป้าหมาย',
        postId: null,
        postUrl: event.samplePostUrl || null,
        sentiment: 'Negative',
        summary: `⚠️ [Spike Alert] ${event.title} — ${event.summary}`,
      });
      if (logs.length > 0) {
        const sentAny = logs.some((l) => l.status === 'sent');
        if (sentAny) {
          cooldowns[event.key] = new Date(nowMs).toISOString();
          cooldownsDirty = true;
          dispatchedCount += 1;
        }
      }
    }

    if (cooldownsDirty) {
      const latestDb = loadDb();
      latestDb.settings.spikeCooldowns = cooldowns;
      await saveDbAsync(latestDb);
    }
  } finally {
    spikeCheckRunning = false;
  }

  return { status, dispatchedCount, skippedReason: null };
}

// ---------- Health ----------
app.get('/api/health', async (_req, res) => {
  let posts = 0;
  let groups = 0;
  let dbReady = true;
  let dbError: string | null = null;
  try {
    await ensureRemoteDbSynced(false, false);
    const db = loadDb();
    posts = db.posts.length;
    groups = db.groups.length;
  } catch (err) {
    dbReady = false;
    dbError = err instanceof Error ? err.message : 'Database connection unavailable';
  }
  res.status(dbReady ? 200 : 503).json({
    ok: dbReady,
    service: 'g-plus',
    storageDriver: getActiveStorageDriver(),
    remoteDbConfigured: isRemoteDbConfigured(),
    dbError,
    aiConfigured: isGeminiConfigured(),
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
  const remoteDbConfigured = isRemoteDbConfigured();
  res.json({
    needsSetup,
    envPasscodeConfigured,
    authenticated: Boolean(resolved),
    user: resolved?.user ?? null,
    permissions: resolved?.permissions ?? null,
    storageDriver: getActiveStorageDriver(),
    remoteDbConfigured,
    serverlessNoRemoteDb: IS_SERVERLESS && !remoteDbConfigured,
  });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({
    user: req.authUser,
    permissions: req.authPermissions,
  });
});

app.post('/api/auth/setup', asyncHandler(async (req, res) => {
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
  await saveDbAsync(db);

  const token = signSessionToken(adminUser.id, adminUser.role);
  res.status(201).json({
    token,
    user: sanitizeUser(adminUser),
    permissions: db.rolePermissions.admin,
  });
}));

app.post('/api/auth/login', asyncHandler(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const attemptKey = `${getClientIp(req)}|${email}`;
  const blockedSeconds = getLoginBlockRemainingSeconds(attemptKey);
  if (blockedSeconds > 0) {
    res.status(429).json({ error: `เข้าสู่ระบบผิดพลาดหลายครั้งเกินไป กรุณารออีก ${blockedSeconds} วินาทีแล้วลองใหม่อีกครั้ง` });
    return;
  }
  const db = loadDb();
  const envPass = getEnvAdminPasscode();
  const envAdminEmail = getEnvAdminEmail();
  const envAdminName = getEnvAdminName();
  const isEnvAdminAlias =
    !email ||
    email === 'admin@gplus.local' ||
    email === 'admin' ||
    (Boolean(envAdminEmail) && email === envAdminEmail);

  if (envPass && isEnvAdminAlias && verifySecretMatch(password, envPass)) {
    const targetEmail = envAdminEmail || 'admin@gplus.local';
    const matchedAdmin = db.users.find(
      (u) => u.email.toLowerCase() === targetEmail && u.role === 'admin' && u.isActive
    );
    clearLoginFailures(attemptKey, email);
    if (matchedAdmin) {
      matchedAdmin.lastLoginAt = new Date().toISOString();
      await saveDbAsync(db);
      const token = signSessionToken(matchedAdmin.id, matchedAdmin.role);
      res.json({
        token,
        user: sanitizeUser(matchedAdmin),
        permissions: db.rolePermissions[matchedAdmin.role],
      });
      return;
    }

    const token = signSessionToken('env-admin', 'admin');
    res.json({
      token,
      user: {
        id: 'env-admin',
        name: envAdminName,
        email: targetEmail,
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

  clearLoginFailures(attemptKey, email);
  user.lastLoginAt = new Date().toISOString();
  await saveDbAsync(db);

  const token = signSessionToken(user.id, user.role);
  res.json({
    token,
    user: sanitizeUser(user),
    permissions: db.rolePermissions[user.role],
  });
}));

// ---------- Users & Granular RBAC Permissions ----------
app.get('/api/users', requirePermission('users', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({
    users: db.users.map(sanitizeUser),
    rolePermissions: db.rolePermissions,
    persistence: getPersistenceDiagnostics(db),
  });
});

app.post('/api/users/seed-export', requirePermission('users', 'edit'), (_req, res) => {
  const db = loadDb();
  const usersSeed = encodeUsersSeedPayload(db);
  res.json({
    usersSeed,
    userCount: db.users.length,
    persistence: getPersistenceDiagnostics(db),
  });
});

app.get('/api/users/backup-export', requirePermission('users', 'edit'), (_req, res) => {
  const db = loadDb();
  res.json({
    version: 1,
    exportedAt: new Date().toISOString(),
    users: db.users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email.trim().toLowerCase(),
      role: u.role,
      isActive: u.isActive,
      passwordHash: u.passwordHash,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
    })),
    rolePermissions: sanitizeRolePermissions(db.rolePermissions),
  });
});

app.post('/api/users/backup-import', requirePermission('users', 'edit'), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const rawInput =
    typeof req.body?.usersSeed === 'string'
      ? req.body.usersSeed
      : JSON.stringify(req.body?.backup ?? req.body ?? {});

  const parsed = parseUsersSeedPayload(rawInput);
  if (!parsed || parsed.users.length === 0) {
    res.status(400).json({ error: 'ไม่พบข้อมูลบัญชีผู้ใช้ที่ถูกต้องในไฟล์สำรองหรือ Seed' });
    return;
  }

  const db = loadDb();
  let importedCount = 0;
  let updatedCount = 0;
  const currentUserId = req.authUser?.id;
  const currentUserEmail = req.authUser?.email.toLowerCase();

  for (const incoming of parsed.users) {
    const emailLower = incoming.email.trim().toLowerCase();
    const existing = db.users.find(
      (u) => u.id === incoming.id || u.email.trim().toLowerCase() === emailLower
    );
    if (existing) {
      const isSelf = existing.id === currentUserId || existing.email.toLowerCase() === currentUserEmail;
      existing.name = incoming.name;
      existing.passwordHash = incoming.passwordHash;
      if (!isSelf) {
        existing.role = incoming.role;
        existing.isActive = incoming.isActive;
      }
      updatedCount++;
    } else {
      db.users.push(incoming);
      importedCount++;
    }
  }

  if (parsed.rolePermissions) {
    db.rolePermissions = sanitizeRolePermissions(parsed.rolePermissions, db.rolePermissions);
  }

  await saveDbAsync(db);
  res.json({
    importedCount,
    updatedCount,
    users: db.users.map(sanitizeUser),
    rolePermissions: db.rolePermissions,
    persistence: getPersistenceDiagnostics(db),
  });
}));

app.post('/api/users', requirePermission('users', 'edit'), asyncHandler(async (req, res) => {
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
  await saveDbAsync(db);

  res.status(201).json({ user: sanitizeUser(created) });
}));

app.patch('/api/users/:id', requirePermission('users', 'edit'), asyncHandler(async (req: AuthenticatedRequest, res) => {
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

  await saveDbAsync(db);
  res.json({ user: sanitizeUser(user) });
}));

app.delete('/api/users/:id', requirePermission('users', 'edit'), asyncHandler(async (req: AuthenticatedRequest, res) => {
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
  await saveDbAsync(db);
  res.json({ ok: true });
}));

app.get('/api/permissions', requirePermission('users', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({ rolePermissions: db.rolePermissions });
});

app.put('/api/permissions', requirePermission('users', 'edit'), asyncHandler(async (req, res) => {
  const incoming = req.body?.rolePermissions as Partial<Record<UserRole, Partial<RolePermissionMap>>> | undefined;
  if (!incoming) {
    res.status(400).json({ error: 'ข้อมูลสิทธิ์ไม่ถูกต้อง' });
    return;
  }

  const db = loadDb();
  const validMenus: MenuKey[] = [
    'dashboard',
    'new_comments',
    'watchlist',
    'sync_requests',
    'trends',
    'insights',
    'monitor',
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

  await saveDbAsync(db);
  res.json({ rolePermissions: db.rolePermissions });
}));

// ---------- Competitor & Topic Insight ----------
app.get('/api/insights', requirePermission('insights', 'view'), (req, res) => {
  const db = loadDb();
  const range = String(req.query.range || '30d').trim();
  const groupType = String(req.query.groupType || 'all').trim();
  const insights = computeInsights(db.posts, db.groups, db.keywords, {
    range,
    groupType,
  });
  res.json(insights);
});

app.get('/api/insights/patterns', requirePermission('insights', 'view'), (req, res) => {
  const db = loadDb();
  const range = String(req.query.range || '14d').trim();
  const groupType = String(req.query.groupType || 'all').trim();
  const rawMin = Number(req.query.minRepeats);
  const minRepeats = Number.isFinite(rawMin) ? rawMin : 2;
  const patterns = computeRepeatAndRecurring(db.posts, {
    range,
    groupType,
    minRepeats,
  });
  res.json(patterns);
});

// ---------- Monitor Center (Coverage, Heatmap, Fast-Rising) ----------
app.get('/api/monitor/overview', requirePermission('monitor', 'view'), (req, res) => {
  const db = loadDb();
  const range = String(req.query.range || '14d').trim();
  const groupType = String(req.query.groupType || 'all').trim();
  const rawHours = Number(req.query.windowHours);
  const windowHours = Number.isFinite(rawHours) ? rawHours : 48;
  const overview = computeMonitorOverview(db.groups, db.posts, db.ingestionRuns, {
    range,
    groupType,
    windowHours,
  });
  res.json(overview);
});

let autoRepairInFlight = false;
let lastAutoRepairAttemptMs = 0;

async function runAutoRepairCycle(options: {
  force?: boolean;
  groupType?: string;
  source?: 'auto' | 'manual';
}) {
  if (autoRepairInFlight) {
    const db = loadDb();
    return {
      ok: true,
      queuedGroups: [],
      queuedPosts: [],
      triggeredAiCount: 0,
      skippedCooldownGroups: 0,
      skippedCooldownPosts: 0,
      alreadyQueuedGroups: 0,
      alreadyQueuedPosts: 0,
      summary: 'กำลังประมวลผลรอบซ่อมข้อมูลอยู่ กรุณารอสักครู่',
      status: buildAutoRepairStatus(db, { groupType: options.groupType }),
    };
  }
  autoRepairInFlight = true;
  try {
    const nowMs = Date.now();
    lastAutoRepairAttemptMs = nowMs;
    const db = loadDb();
    const res = queueIncompleteRepairs(db, {
      force: options.force,
      groupType: options.groupType,
      nowMs,
    });
    if (res.changed || options.force) {
      await saveDbAsync(db);
    }
    if (res.changed) {
      broadcastSyncQueueEvent({
        type: 'updated',
        requestedAt: new Date(nowMs).toISOString(),
      });
    }
    if (res.triggeredAiCount > 0) {
      scheduleBackgroundAiQueue();
    }
    if (options.source === 'auto' && res.changed) {
      console.log(`[G-PLUS] Auto-repair queued: ${res.summary}`);
    }
    return {
      ok: true,
      queuedGroups: res.queuedGroups,
      queuedPosts: res.queuedPosts,
      triggeredAiCount: res.triggeredAiCount,
      skippedCooldownGroups: res.skippedCooldownGroups,
      skippedCooldownPosts: res.skippedCooldownPosts,
      alreadyQueuedGroups: res.alreadyQueuedGroups,
      alreadyQueuedPosts: res.alreadyQueuedPosts,
      summary: res.summary,
      status: res.status,
    };
  } finally {
    autoRepairInFlight = false;
  }
}

app.get('/api/monitor/auto-repair', requirePermission('monitor', 'view'), (req, res) => {
  const db = loadDb();
  const groupType = String(req.query.groupType || 'all').trim();
  res.json(buildAutoRepairStatus(db, { groupType }));
});

app.put('/api/monitor/auto-repair', requirePermission('monitor', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const nextSettings = normalizeAutoRepairSettings(
    {
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      intervalMinutes: body.intervalMinutes,
      cooldownMinutes: body.cooldownMinutes,
      repairFailed: typeof body.repairFailed === 'boolean' ? body.repairFailed : undefined,
      repairStale: typeof body.repairStale === 'boolean' ? body.repairStale : undefined,
      repairIncompleteGroups:
        typeof body.repairIncompleteGroups === 'boolean' ? body.repairIncompleteGroups : undefined,
      repairIncompleteComments:
        typeof body.repairIncompleteComments === 'boolean'
          ? body.repairIncompleteComments
          : undefined,
      maxGroupsPerCycle: body.maxGroupsPerCycle,
      maxPostsPerCycle: body.maxPostsPerCycle,
    },
    db.settings.autoRepairSettings
  );
  db.settings.autoRepairSettings = nextSettings;
  await saveDbAsync(db);
  res.json(buildAutoRepairStatus(db));
}));

app.post('/api/monitor/auto-repair/run', requirePermission('monitor', 'edit'), asyncHandler(async (req, res) => {
  const force = Boolean(req.body?.force);
  const groupType = typeof req.body?.groupType === 'string' ? req.body.groupType.trim() : 'all';
  const result = await runAutoRepairCycle({ force, groupType, source: 'manual' });
  res.json(result);
}));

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
  const lite = String(req.query.lite || '').trim() === '1';

  const rawPage = Number(req.query.page);
  const rawPageSize = Number(req.query.pageSize);
  const hasPagination =
    Number.isFinite(rawPage) && rawPage >= 1 && Number.isFinite(rawPageSize) && rawPageSize >= 1;
  const pageSize = hasPagination ? Math.min(200, Math.round(rawPageSize)) : 0;

  let cutoffMs = 0;
  if (range === '24h') cutoffMs = Date.now() - 24 * 3600 * 1000;
  else if (range === '7d') cutoffMs = Date.now() - 7 * 24 * 3600 * 1000;
  else if (range === '15d') cutoffMs = Date.now() - 15 * 24 * 3600 * 1000;
  else if (range === '30d') cutoffMs = Date.now() - 30 * 24 * 3600 * 1000;

  const fromMs = from ? (parseBangkokDateStartMs(from) || Date.parse(from)) : 0;
  const toMs = to ? (parseBangkokDateEndMs(to) || (Date.parse(to) + 86399999)) : 0;

  const filtered = db.posts
    .filter((p) => {
      const postTime = Date.parse(p.postedAt);
      if (cutoffMs && postTime < cutoffMs) return false;
      if (fromMs && !Number.isNaN(fromMs) && postTime < fromMs) return false;
      if (toMs && !Number.isNaN(toMs) && postTime > toMs) return false;
      if (groupId && p.groupId.toLowerCase() !== groupId.toLowerCase()) return false;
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
        const baseHay = `${p.postContent} ${p.authorName} ${p.groupName} ${p.postId} ${p.aiSummary ?? ''}`.toLowerCase();
        if (!baseHay.includes(search)) {
          const commentMatch = (p.comments || []).some((c) =>
            `${c.authorName} ${c.content}`.toLowerCase().includes(search)
          );
          if (!commentMatch) return false;
        }
      }
      return true;
    })
    .sort(comparePostsTimelineDesc);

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

  const totalPostsCount = filtered.length;
  const totalPages = hasPagination ? Math.max(1, Math.ceil(totalPostsCount / pageSize)) : 1;
  const safePage = hasPagination ? Math.min(Math.max(1, Math.round(rawPage)), totalPages) : 1;
  const slicedPosts = hasPagination
    ? filtered.slice((safePage - 1) * pageSize, safePage * pageSize)
    : filtered;

  const responsePosts = lite
    ? slicedPosts.map((p) => ({
        ...p,
        alertDispatched:
          Boolean(p.alertDispatched) &&
          hasSentPostAlert(db, p.postId, p.postUrl, undefined, {
            postContent: p.postContent,
            groupId: p.groupId,
            groupName: p.groupName,
          }),
        postContent: '',
        mediaUrls: [],
        stickerUrls: [],
        stickerLabels: [],
        comments: [],
      }))
    : slicedPosts.map((p) => ({
        ...p,
        alertDispatched:
          Boolean(p.alertDispatched) &&
          hasSentPostAlert(db, p.postId, p.postUrl, undefined, {
            postContent: p.postContent,
            groupId: p.groupId,
            groupName: p.groupName,
          }),
        comments: [...(p.comments || [])].sort(compareCommentsTimelineDesc),
      }));

  const metrics: DashboardMetrics = {
    totalPosts: totalPostsCount,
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
    posts: responsePosts,
    totalPosts: totalPostsCount,
    page: safePage,
    pageSize: hasPagination ? pageSize : totalPostsCount,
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

  const rawPage = Number(req.query.page);
  const rawPageSize = Number(req.query.pageSize);
  const hasPagination =
    Number.isFinite(rawPage) && rawPage >= 1 && Number.isFinite(rawPageSize) && rawPageSize >= 1;
  const pageSize = hasPagination ? Math.min(200, Math.round(rawPageSize)) : 0;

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
    if (groupId && post.groupId.toLowerCase() !== groupId.toLowerCase()) continue;
    if (crisisOnly && !post.isCrisis) continue;
    for (const c of post.comments || []) {
      const commentIso = c.createdAt || c.firstSeenAt || '';
      const commentMs = Date.parse(commentIso);
      const commentDateKey = toBangkokDateKey(commentIso);
      if (range === 'today' && commentDateKey !== todayKey) continue;
      if (cutoffMs && (Number.isNaN(commentMs) || commentMs < cutoffMs)) continue;
      if (from && (!commentDateKey || commentDateKey < from)) continue;
      if (to && (!commentDateKey || commentDateKey > to)) continue;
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

  items.sort((a, b) => compareCommentsTimelineDesc(a.comment, b.comment));

  const totalMatched = items.length;
  const totalPages = hasPagination ? Math.max(1, Math.ceil(totalMatched / pageSize)) : 1;
  const safePage = hasPagination ? Math.min(Math.max(1, Math.round(rawPage)), totalPages) : 1;
  const pagedItems = hasPagination
    ? items.slice((safePage - 1) * pageSize, safePage * pageSize)
    : items;

  res.json({
    items: pagedItems,
    page: safePage,
    pageSize: hasPagination ? pageSize : totalMatched,
    counts: {
      totalMatched,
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
    await saveDbAsync(db);

    if (
      (post.sentiment === 'Negative' || post.isCrisis) &&
      !post.alertDispatched &&
      isPostFromTodayInBangkok(post.postedAt)
    ) {
      await tryDispatchPostAlert(post);
      await saveDbAsync(loadDb());
    }

    res.json({ post });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'ไม่สามารถวิเคราะห์ด้วย AI ได้';
    post.sentimentState = 'error';
    post.sentimentError = msg;
    await saveDbAsync(db);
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
      if (err instanceof GeminiQuotaError || err instanceof GeminiConfigError) {
        hitQuota = err instanceof GeminiQuotaError;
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

  await saveDbAsync(db);
  if (analyzed === 0 && lastError) {
    res.status(hitQuota ? 429 : 502).json({ error: lastError, analyzed, failed });
    return;
  }
  res.json({ analyzed, failed, message: hitQuota ? lastError : undefined });
}));

app.patch('/api/posts/:id/metrics', requirePermission('dashboard', 'edit'), asyncHandler(async (req, res) => {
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
  await saveDbAsync(db);
  res.json({ post });
}));

app.delete('/api/posts/:id', requirePermission('dashboard', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const idx = db.posts.findIndex((p) => p.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบโพสต์' });
    return;
  }
  db.posts.splice(idx, 1);
  await saveDbAsync(db);
  res.json({ ok: true });
}));

// ---------- Trending & Watchlist ----------
const ALLOWED_WATCH_INTERVALS = [5, 10, 15, 30];

function normalizeWatchInterval(raw: unknown): number {
  const n = Math.round(Number(raw) || 5);
  return ALLOWED_WATCH_INTERVALS.includes(n) ? n : 5;
}

function computePostTrendingScore(post: FbPost, nowMs: number): number {
  const likes = Math.max(0, Number(post.engagementMetrics?.likes) || 0);
  const comments = Math.max(0, Number(post.engagementMetrics?.comments) || 0);
  const shares = Math.max(0, Number(post.engagementMetrics?.shares) || 0);
  const ageHours = Math.max(0.25, (nowMs - (Date.parse(post.postedAt) || nowMs)) / 3600000);
  const recencyBoost = ageHours <= 6 ? 2.6 : ageHours <= 24 ? 1.8 : ageHours <= 72 ? 1.2 : 0.6;
  const riskBoost = post.isCrisis ? 1.6 : post.sentiment === 'Negative' ? 1.35 : 1;
  const baseEngagement = likes + comments * 3 + shares * 4;
  const deltaBoost = post.watchBaselineEngagement
    ? Math.max(0, comments - post.watchBaselineEngagement.comments) * 6 +
      Math.max(0, shares - post.watchBaselineEngagement.shares) * 5 +
      Math.max(0, likes - post.watchBaselineEngagement.likes) * 1.5
    : 0;
  return Math.round(((baseEngagement * recencyBoost) / Math.pow(ageHours + 2, 0.55) + deltaBoost) * riskBoost);
}

function toWatchlistPostItem(post: FbPost, nowMs: number) {
  const interval = normalizeWatchInterval(post.watchIntervalMinutes);
  const base = post.watchBaselineEngagement;
  const likes = Math.max(0, Number(post.engagementMetrics?.likes) || 0);
  const comments = Math.max(0, Number(post.engagementMetrics?.comments) || 0);
  const shares = Math.max(0, Number(post.engagementMetrics?.shares) || 0);
  const lastCheckedMs = post.watchLastCheckedAt ? Date.parse(post.watchLastCheckedAt) : 0;
  const isWatchlisted = Boolean(post.isWatchlisted);
  const nextCheckMs =
    isWatchlisted && lastCheckedMs > 0 ? lastCheckedMs + interval * 60 * 1000 : isWatchlisted ? nowMs : 0;
  const dueNow = isWatchlisted && (lastCheckedMs <= 0 || nowMs >= nextCheckMs);
  const sortedComments = Array.isArray(post.comments)
    ? [...post.comments].sort(compareCommentsTimelineDesc)
    : [];
  const newestComment = sortedComments[0] || null;
  return {
    id: post.id,
    postId: post.postId,
    groupId: post.groupId,
    groupName: post.groupName,
    groupType: post.groupType,
    authorName: post.authorName,
    authorUrl: post.authorUrl,
    postContent: post.postContent,
    postUrl: post.postUrl,
    postedAt: post.postedAt,
    mediaCount: Array.isArray(post.mediaUrls) ? post.mediaUrls.length : 0,
    capturedComments: sortedComments.length,
    engagementMetrics: { likes, comments, shares },
    sentiment: post.sentiment,
    isCrisis: Boolean(post.isCrisis),
    matchedTags: Array.isArray(post.matchedTags) ? post.matchedTags : [],
    aiSummary: post.aiSummary || null,
    isWatchlisted,
    watchIntervalMinutes: interval,
    watchNote: post.watchNote || null,
    watchStartedAt: post.watchStartedAt || null,
    watchLastCheckedAt: post.watchLastCheckedAt || null,
    watchResolvedAt: post.watchResolvedAt || null,
    deltaLikes: base ? Math.max(0, likes - base.likes) : 0,
    deltaComments: base ? Math.max(0, comments - base.comments) : 0,
    deltaShares: base ? Math.max(0, shares - base.shares) : 0,
    trendingScore: computePostTrendingScore(post, nowMs),
    dueNow,
    nextCheckAt: isWatchlisted ? new Date(nextCheckMs).toISOString() : null,
    watchHistory: Array.isArray(post.watchHistory) ? post.watchHistory : [],
    comments: sortedComments,
    latestComment: newestComment
      ? {
          authorName: newestComment.authorName,
          content: newestComment.content || '',
          createdAt: newestComment.createdAt,
          mediaCount: Array.isArray(newestComment.mediaUrls) ? newestComment.mediaUrls.length : 0,
          stickerCount: Array.isArray(newestComment.stickerUrls) ? newestComment.stickerUrls.length : 0,
        }
      : null,
  };
}

app.get('/api/posts/:id/comments', (req: AuthenticatedRequest, res) => {
  const resolved = resolveRequestUser(req);
  if (!resolved) {
    res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน (Unauthorized)' });
    return;
  }
  const canViewAny =
    resolved.permissions.watchlist !== 'hidden' ||
    resolved.permissions.dashboard !== 'hidden' ||
    resolved.permissions.new_comments !== 'hidden';
  if (!canViewAny) {
    res.status(403).json({ error: 'สิทธิ์ของคุณถูกปิดการเข้าถึงความคิดเห็น' });
    return;
  }

  const db = loadDb();
  const post = db.posts.find((p) => p.id === req.params.id || p.postId === req.params.id);
  if (!post) {
    res.status(404).json({ error: 'ไม่พบโพสต์' });
    return;
  }
  const comments = Array.isArray(post.comments)
    ? [...post.comments].sort(compareCommentsTimelineDesc)
    : [];
  res.json({
    id: post.id,
    postId: post.postId,
    expectedComments: Math.max(0, Number(post.engagementMetrics?.comments) || 0, comments.length),
    capturedComments: comments.length,
    comments,
  });
});

app.get('/api/watchlist/count', requirePermission('watchlist', 'view'), (_req, res) => {
  const db = loadDb();
  const activeCount = db.posts.filter((p) => Boolean(p.isWatchlisted)).length;
  res.json({ activeCount });
});

app.get('/api/watchlist', requirePermission('watchlist', 'view'), (req, res) => {
  const db = loadDb();
  const search = String(req.query.search || '').trim().toLowerCase();
  const nowMs = Date.now();

  const matchesSearch = (p: FbPost) => {
    if (!search) return true;
    const hay = `${p.postContent} ${p.authorName} ${p.groupName} ${p.postId} ${p.watchNote || ''} ${(p.matchedTags || []).join(' ')}`.toLowerCase();
    return hay.includes(search);
  };

  const watchlisted = db.posts
    .filter((p) => Boolean(p.isWatchlisted) && matchesSearch(p))
    .map((p) => toWatchlistPostItem(p, nowMs))
    .sort((a, b) => {
      if (a.isCrisis !== b.isCrisis) return a.isCrisis ? -1 : 1;
      if (b.deltaComments !== a.deltaComments) return b.deltaComments - a.deltaComments;
      return b.trendingScore - a.trendingScore;
    });

  const trending = db.posts
    .filter((p) => !p.isWatchlisted && matchesSearch(p))
    .map((p) => toWatchlistPostItem(p, nowMs))
    .filter((item) => item.trendingScore > 0 || item.isCrisis || item.sentiment === 'Negative')
    .sort((a, b) => b.trendingScore - a.trendingScore)
    .slice(0, 20);

  const allWatchlisted = db.posts.filter((p) => Boolean(p.isWatchlisted)).map((p) => toWatchlistPostItem(p, nowMs));
  res.json({
    watchlisted,
    trending,
    summary: {
      activeWatchCount: allWatchlisted.length,
      dueNowCount: allWatchlisted.filter((i) => i.dueNow).length,
      totalNewCommentsSincePin: allWatchlisted.reduce((sum, i) => sum + i.deltaComments, 0),
      crisisWatchCount: allWatchlisted.filter((i) => i.isCrisis || i.sentiment === 'Negative').length,
    },
  });
});

app.patch('/api/posts/:id/watchlist', requireAnyEdit(['dashboard', 'watchlist']), asyncHandler(async (req, res) => {
  const db = loadDb();
  const post = db.posts.find((p) => p.id === req.params.id || p.postId === req.params.id);
  if (!post) {
    res.status(404).json({ error: 'ไม่พบโพสต์' });
    return;
  }

  const nowIso = new Date().toISOString();
  const nextWatch =
    typeof req.body?.isWatchlisted === 'boolean' ? req.body.isWatchlisted : Boolean(post.isWatchlisted);
  const interval =
    req.body?.watchIntervalMinutes !== undefined
      ? normalizeWatchInterval(req.body.watchIntervalMinutes)
      : normalizeWatchInterval(post.watchIntervalMinutes);
  const watchNote =
    req.body?.watchNote !== undefined
      ? String(req.body.watchNote || '').trim().slice(0, 300) || null
      : post.watchNote ?? null;

  const wasWatchlisted = Boolean(post.isWatchlisted);
  post.isWatchlisted = nextWatch;
  post.watchIntervalMinutes = interval;
  post.watchNote = watchNote;

  if (nextWatch && !wasWatchlisted) {
    const base = {
      likes: Math.max(0, Number(post.engagementMetrics?.likes) || 0),
      comments: Math.max(0, Number(post.engagementMetrics?.comments) || 0),
      shares: Math.max(0, Number(post.engagementMetrics?.shares) || 0),
      capturedAt: nowIso,
    };
    post.watchStartedAt = nowIso;
    post.watchLastCheckedAt = null;
    post.watchResolvedAt = null;
    post.watchBaselineEngagement = base;
    post.watchHistory = [
      {
        recordedAt: nowIso,
        likes: base.likes,
        comments: base.comments,
        shares: base.shares,
        capturedComments: Array.isArray(post.comments) ? post.comments.length : 0,
      },
    ];
  } else if (!nextWatch && wasWatchlisted) {
    post.watchResolvedAt = nowIso;
  }

  await saveDbAsync(db);
  res.json({ item: toWatchlistPostItem(post, Date.now()) });
}));

// ---------- Sync Request Queue & Auto-Approve Helpers ----------
function ensureSyncRequestsList(db: ReturnType<typeof loadDb>): SyncRequest[] {
  if (!Array.isArray(db.syncRequests)) {
    db.syncRequests = [];
  }
  return db.syncRequests;
}

function enqueueSyncRequestTarget(
  db: ReturnType<typeof loadDb>,
  sReq: SyncRequest,
  nowIso: string
): { queuedCount: number } {
  let queuedCount = 0;
  if (sReq.type === 'all') {
    const targetGroupId = sReq.syncWindow?.groupId || sReq.groupId || null;
    for (const grp of db.groups) {
      if (grp.status !== 'active') continue;
      if (targetGroupId && grp.groupId !== targetGroupId && grp.id !== targetGroupId) continue;
      grp.forceSyncRequestedAt = nowIso;
      grp.lastError = null;
      queuedCount++;
    }
    if (!targetGroupId) {
      db.settings.syncAllRequestedAt = nowIso;
      if (sReq.syncWindow) {
        db.settings.activeSyncWindow = sReq.syncWindow;
      }
    }
  } else if (sReq.type === 'group') {
    const grp = db.groups.find(
      (g) => (sReq.groupDbId && g.id === sReq.groupDbId) || (sReq.groupId && g.groupId === sReq.groupId)
    );
    if (grp) {
      grp.forceSyncRequestedAt = nowIso;
      grp.lastError = null;
      queuedCount = 1;
    }
  } else if (sReq.type === 'watchlist') {
    for (const post of db.posts) {
      if (!post.isWatchlisted) continue;
      if (sReq.postId && post.id !== sReq.postId && post.postId !== sReq.postId) continue;
      post.watchLastCheckedAt = null;
      if (sReq.postId && post.postUrl && /^https?:\/\//i.test(post.postUrl)) {
        post.manualSyncRequestedAt = nowIso;
      }
      queuedCount++;
    }
    if (!sReq.postId && queuedCount > 0) {
      db.settings.watchlistForceRequestedAt = nowIso;
    }
  } else if (sReq.type === 'post') {
    const post = db.posts.find(
      (p) => (sReq.postDbId && p.id === sReq.postDbId) || (sReq.postId && p.postId === sReq.postId)
    );
    if (post && post.postUrl && /^https?:\/\//i.test(post.postUrl)) {
      post.deepSyncedVersion = null;
      post.hasUnexpandedComments = true;
      post.manualSyncRequestedAt = nowIso;
      queuedCount = 1;
    }
  }
  return { queuedCount };
}

function createOrQueueViewerSyncRequest(
  db: ReturnType<typeof loadDb>,
  user: UserAccount,
  params: {
    type: SyncRequestType;
    targetLabel: string;
    groupId?: string | null;
    groupDbId?: string | null;
    postId?: string | null;
    postDbId?: string | null;
    syncWindow?: ActiveSyncWindow | null;
  },
  nowIso: string
): { request: SyncRequest; autoApproved: boolean; queuedCount: number } {
  const list = ensureSyncRequestsList(db);
  const nowMs = Date.parse(nowIso);
  const autoApprove = Boolean(db.settings.autoApproveSyncRequests);

  // Deduplicate identical pending request from the same user within 60 seconds
  if (!autoApprove) {
    const dup = list.find(
      (r) =>
        r.status === 'pending' &&
        r.requestedById === user.id &&
        r.type === params.type &&
        (r.groupId || null) === (params.groupId || null) &&
        (r.postId || null) === (params.postId || null) &&
        nowMs - Date.parse(r.requestedAt) < 60 * 1000
    );
    if (dup) {
      return { request: dup, autoApproved: false, queuedCount: 0 };
    }
  }

  const reqItem: SyncRequest = {
    id: `sreq-${crypto.randomBytes(6).toString('hex')}`,
    type: params.type,
    status: autoApprove ? 'approved' : 'pending',
    targetLabel: params.targetLabel.slice(0, 160),
    groupId: params.groupId || null,
    groupDbId: params.groupDbId || null,
    postId: params.postId || null,
    postDbId: params.postDbId || null,
    syncWindow: params.syncWindow || null,
    requestedById: user.id,
    requestedByName: user.name,
    requestedByEmail: user.email,
    requestedByRole: user.role,
    requestedAt: nowIso,
    autoApproved: autoApprove,
    reviewedByName: autoApprove ? 'Auto-Approve' : null,
    reviewedAt: autoApprove ? nowIso : null,
    rejectReason: null,
    completedAt: null,
  };

  let queuedCount = 0;
  if (autoApprove) {
    queuedCount = enqueueSyncRequestTarget(db, reqItem, nowIso).queuedCount;
  }

  list.unshift(reqItem);
  if (list.length > 200) {
    db.syncRequests = list.slice(0, 200);
  }
  return { request: reqItem, autoApproved: autoApprove, queuedCount };
}

const syncQueueStreamClients = new Set<express.Response>();

function broadcastSyncQueueEvent(event: {
  type: 'auto_approved' | 'approved' | 'dispatched' | 'updated';
  requestedAt: string;
  request?: SyncRequest;
}) {
  if (syncQueueStreamClients.size === 0) return;
  const payload = `event: sync_queue\ndata: ${JSON.stringify(event)}\n\n`;
  for (const client of syncQueueStreamClients) {
    try {
      client.write(payload);
    } catch {
      syncQueueStreamClients.delete(client);
    }
  }
}

app.get('/api/sync-requests/stream', requirePermission('sync_requests', 'edit'), (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(': connected\n\n');
  syncQueueStreamClients.add(res);
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      syncQueueStreamClients.delete(res);
    }
  }, 20000);
  req.on('close', () => {
    clearInterval(heartbeat);
    syncQueueStreamClients.delete(res);
  });
});

app.post('/api/sync-requests/mark-dispatched', requirePermission('sync_requests', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const list = ensureSyncRequestsList(db);
  const nowIso = new Date().toISOString();
  const targetId = typeof req.body?.requestId === 'string' ? req.body.requestId.trim() : '';
  const targetType = typeof req.body?.type === 'string' ? req.body.type.trim() : '';
  const targetGroupId = typeof req.body?.groupId === 'string' ? req.body.groupId.trim() : '';
  const targetPostId = typeof req.body?.postId === 'string' ? req.body.postId.trim() : '';
  let updatedCount = 0;

  for (const sReq of list) {
    if (sReq.status !== 'approved') continue;
    let matched = false;
    if (targetId && sReq.id === targetId) matched = true;
    else if (targetType === 'all' && sReq.type === 'all') matched = true;
    else if (targetType === 'group' && sReq.type === 'group' && (!targetGroupId || sReq.groupId === targetGroupId)) matched = true;
    else if (targetType === 'post' && sReq.type === 'post' && (!targetPostId || sReq.postId === targetPostId)) matched = true;
    else if (targetType === 'watchlist' && sReq.type === 'watchlist') matched = true;
    if (matched) {
      sReq.dispatchedAt = nowIso;
      updatedCount++;
    }
  }
  if (updatedCount > 0) {
    await saveDbAsync(db);
    broadcastSyncQueueEvent({ type: 'dispatched', requestedAt: nowIso });
  }
  res.json({ ok: true, updatedCount, dispatchedAt: nowIso });
}));

app.post('/api/sync-requests/complete-round', requirePermission('sync_requests', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const list = ensureSyncRequestsList(db);
  const nowIso = new Date().toISOString();
  const kind = req.body?.kind === 'manual_post' ? 'manual_post' : 'feed';
  const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim().slice(0, 240) : '';
  const errorMsg = typeof req.body?.error === 'string' ? req.body.error.trim().slice(0, 240) : '';
  const lastSyncAtMs = typeof req.body?.lastSyncAt === 'string' ? Date.parse(req.body.lastSyncAt) : Date.now();
  const cutoffMs = Number.isFinite(lastSyncAtMs) ? lastSyncAtMs : Date.now();
  const closedRequests: SyncRequest[] = [];

  for (const sReq of list) {
    if (sReq.status !== 'approved') continue;
    if (kind === 'manual_post') {
      if (sReq.type !== 'post') continue;
    } else {
      if (sReq.type === 'post') continue;
    }
    if (!sReq.dispatchedAt) continue;
    const dispMs = Date.parse(sReq.dispatchedAt);
    // Do not close a brand-new request that was dispatched after the round ended
    if (Number.isFinite(dispMs) && dispMs > cutoffMs + 1500) continue;

    sReq.status = errorMsg ? 'failed' : 'completed';
    sReq.completedAt = nowIso;
    sReq.note = errorMsg || summary || (errorMsg ? 'ดึงข้อมูลไม่สำเร็จ' : 'จบงานรอบนี้เรียบร้อยแล้ว');
    closedRequests.push(sReq);
  }

  if (closedRequests.length > 0) {
    for (const closed of closedRequests) {
      // Pass a view of remaining requests so shared flags are cleared once no other active approved request needs them
      const remaining = list.filter((r) => r.status === 'approved');
      clearQueuedFlagsIfUnused(db, { ...closed, status: 'approved' }, remaining);
    }
    await saveDbAsync(db);
    broadcastSyncQueueEvent({ type: 'updated', requestedAt: nowIso });
  }

  res.json({ ok: true, closedCount: closedRequests.length, completedAt: nowIso });
}));

app.get('/api/sync-requests/count', requirePermission('sync_requests', 'view'), (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const list = Array.isArray(db.syncRequests) ? db.syncRequests : [];
  const isAdmin = req.authUser?.role === 'admin' || req.authPermissions?.sync_requests === 'edit';
  const scoped = isAdmin ? list : list.filter((r) => r.requestedById === req.authUser?.id);
  res.json({
    pendingCount: scoped.filter((r) => r.status === 'pending').length,
    approvedCount: scoped.filter((r) => r.status === 'approved').length,
    autoApproveEnabled: Boolean(db.settings.autoApproveSyncRequests),
  });
});

app.get('/api/sync-requests', requirePermission('sync_requests', 'view'), (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const list = Array.isArray(db.syncRequests) ? db.syncRequests : [];
  const canApprove = req.authPermissions?.sync_requests === 'edit';
  const requests = canApprove
    ? list
    : list.filter((r) => r.requestedById === req.authUser?.id);
  res.json({
    requests,
    pendingCount: requests.filter((r) => r.status === 'pending').length,
    autoApproveEnabled: Boolean(db.settings.autoApproveSyncRequests),
    canApprove,
  });
});

app.patch('/api/sync-requests/settings', requirePermission('sync_requests', 'edit'), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const enabled = Boolean(req.body?.autoApproveEnabled);
  db.settings.autoApproveSyncRequests = enabled;
  let autoApprovedPendingCount = 0;

  if (enabled) {
    const nowIso = new Date().toISOString();
    const list = ensureSyncRequestsList(db);
    const approvedRequests: SyncRequest[] = [];
    for (const sReq of list) {
      if (sReq.status !== 'pending') continue;
      sReq.status = 'approved';
      sReq.autoApproved = true;
      sReq.reviewedByName = `${req.authUser?.name || 'Admin'} (Auto-Approve)`;
      sReq.reviewedAt = nowIso;
      enqueueSyncRequestTarget(db, sReq, nowIso);
      approvedRequests.push(sReq);
      autoApprovedPendingCount++;
    }
    await saveDbAsync(db);
    if (autoApprovedPendingCount > 0) {
      broadcastSyncQueueEvent({
        type: 'auto_approved',
        requestedAt: nowIso,
        request: approvedRequests.length === 1 ? approvedRequests[0] : undefined,
      });
    }
    res.json({
      ok: true,
      autoApproveEnabled: enabled,
      autoApprovedPendingCount,
      approvedRequests,
      requestedAt: autoApprovedPendingCount > 0 ? nowIso : undefined,
    });
    return;
  }

  await saveDbAsync(db);
  res.json({
    ok: true,
    autoApproveEnabled: enabled,
    autoApprovedPendingCount,
    approvedRequests: [],
  });
}));

app.post('/api/sync-requests/approve-all', requirePermission('sync_requests', 'edit'), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const nowIso = new Date().toISOString();
  const list = ensureSyncRequestsList(db);
  const approvedRequests: SyncRequest[] = [];
  let approvedCount = 0;
  for (const sReq of list) {
    if (sReq.status !== 'pending') continue;
    sReq.status = 'approved';
    sReq.autoApproved = false;
    sReq.reviewedByName = req.authUser?.name || 'Admin';
    sReq.reviewedAt = nowIso;
    enqueueSyncRequestTarget(db, sReq, nowIso);
    approvedRequests.push(sReq);
    approvedCount++;
  }
  await saveDbAsync(db);
  if (approvedCount > 0) {
    broadcastSyncQueueEvent({
      type: 'approved',
      requestedAt: nowIso,
      request: approvedRequests.length === 1 ? approvedRequests[0] : undefined,
    });
  }
  res.json({
    ok: true,
    approvedCount,
    approvedRequests,
    requestedAt: approvedCount > 0 ? nowIso : undefined,
  });
}));

app.post('/api/sync-requests/:id/approve', requirePermission('sync_requests', 'edit'), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const list = ensureSyncRequestsList(db);
  const sReq = list.find((r) => r.id === req.params.id);
  if (!sReq) {
    res.status(404).json({ error: 'ไม่พบคำขอที่ต้องการอนุมัติ' });
    return;
  }
  if (sReq.status !== 'pending') {
    res.status(400).json({ error: 'คำขอนี้ไม่ได้อยู่ในสถานะรออนุมัติแล้ว' });
    return;
  }
  const nowIso = new Date().toISOString();
  sReq.status = 'approved';
  sReq.autoApproved = false;
  sReq.reviewedByName = req.authUser?.name || 'Admin';
  sReq.reviewedAt = nowIso;
  const { queuedCount } = enqueueSyncRequestTarget(db, sReq, nowIso);
  await saveDbAsync(db);
  broadcastSyncQueueEvent({ type: 'approved', requestedAt: nowIso, request: sReq });
  res.json({ ok: true, request: sReq, queuedCount, requestedAt: nowIso });
}));

app.post('/api/sync-requests/:id/dispatch', requirePermission('sync_requests', 'edit'), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const list = ensureSyncRequestsList(db);
  const sReq = list.find((r) => r.id === req.params.id);
  if (!sReq) {
    res.status(404).json({ error: 'ไม่พบคำขอที่ต้องการส่งดึงข้อมูล' });
    return;
  }
  if (sReq.status !== 'approved') {
    res.status(400).json({ error: 'สามารถสั่งดึงซ้ำได้เฉพาะคำขอที่อยู่ในสถานะอนุมัติแล้วเท่านั้น' });
    return;
  }
  const nowIso = new Date().toISOString();
  sReq.dispatchedAt = null;
  const { queuedCount } = enqueueSyncRequestTarget(db, sReq, nowIso);
  await saveDbAsync(db);
  broadcastSyncQueueEvent({ type: 'approved', requestedAt: nowIso, request: sReq });
  res.json({ ok: true, request: sReq, queuedCount, requestedAt: nowIso });
}));

app.post('/api/sync-requests/:id/reject', requirePermission('sync_requests', 'edit'), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const list = ensureSyncRequestsList(db);
  const sReq = list.find((r) => r.id === req.params.id);
  if (!sReq) {
    res.status(404).json({ error: 'ไม่พบคำขอที่ต้องการปฏิเสธ' });
    return;
  }
  if (sReq.status !== 'pending') {
    res.status(400).json({ error: 'คำขอนี้ไม่ได้อยู่ในสถานะรออนุมัติแล้ว' });
    return;
  }
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 240) : '';
  sReq.status = 'rejected';
  sReq.reviewedByName = req.authUser?.name || 'Admin';
  sReq.reviewedAt = new Date().toISOString();
  sReq.rejectReason = reason || null;
  await saveDbAsync(db);
  res.json({ ok: true, request: sReq });
}));

function clearQueuedFlagsIfUnused(db: ReturnType<typeof loadDb>, removed: SyncRequest, remaining: SyncRequest[]) {
  if (removed.status !== 'approved') return;
  const hasOtherApproved = (pred: (r: SyncRequest) => boolean) =>
    remaining.some((r) => r.status === 'approved' && pred(r));

  if (removed.type === 'all') {
    if (!hasOtherApproved((r) => r.type === 'all')) {
      db.settings.syncAllRequestedAt = null;
      db.settings.activeSyncWindow = null;
      for (const grp of db.groups) {
        if (grp.status !== 'active') continue;
        if (!hasOtherApproved((r) => r.type === 'group' && (r.groupId === grp.groupId || r.groupDbId === grp.id))) {
          grp.forceSyncRequestedAt = null;
        }
      }
    }
  } else if (removed.type === 'group') {
    const grp = db.groups.find(
      (g) => (removed.groupDbId && g.id === removed.groupDbId) || (removed.groupId && g.groupId === removed.groupId)
    );
    if (
      grp &&
      !hasOtherApproved((r) => r.type === 'all' || (r.type === 'group' && (r.groupId === grp.groupId || r.groupDbId === grp.id)))
    ) {
      grp.forceSyncRequestedAt = null;
    }
  } else if (removed.type === 'watchlist') {
    if (!removed.postId && !hasOtherApproved((r) => r.type === 'watchlist' && !r.postId)) {
      db.settings.watchlistForceRequestedAt = null;
    }
  } else if (removed.type === 'post' && removed.postId) {
    if (!hasOtherApproved((r) => (r.type === 'post' || r.type === 'watchlist') && r.postId === removed.postId)) {
      const post = db.posts.find((p) => p.postId === removed.postId || (removed.postDbId && p.id === removed.postDbId));
      if (post) {
        post.manualSyncRequestedAt = null;
      }
    }
  }
}

async function handleDeleteSyncRequestById(req: express.Request, res: express.Response) {
  const db = loadDb();
  const list = ensureSyncRequestsList(db);
  const targetId = String(req.params.id || '').trim();
  const idx = list.findIndex((r) => r.id === targetId);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบคำขอที่ต้องการลบ' });
    return;
  }
  const [removed] = list.splice(idx, 1);
  clearQueuedFlagsIfUnused(db, removed, list);
  await saveDbAsync(db);
  broadcastSyncQueueEvent({ type: 'updated', requestedAt: new Date().toISOString() });
  res.json({ ok: true, deletedId: removed.id });
}

app.delete('/api/sync-requests/:id', requirePermission('sync_requests', 'edit'), asyncHandler(handleDeleteSyncRequestById));
app.post('/api/sync-requests/:id/delete', requirePermission('sync_requests', 'edit'), asyncHandler(handleDeleteSyncRequestById));

app.post('/api/sync-requests/clear', requirePermission('sync_requests', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const list = ensureSyncRequestsList(db);
  const scope = req.body?.scope === 'all' ? 'all' : 'finished';
  const before = list.length;
  if (scope === 'all') {
    const approvedRemoved = list.filter((r) => r.status === 'approved');
    db.syncRequests = [];
    for (const removed of approvedRemoved) {
      clearQueuedFlagsIfUnused(db, removed, []);
    }
  } else {
    db.syncRequests = list.filter((r) => r.status === 'pending' || r.status === 'approved');
  }
  const deletedCount = before - db.syncRequests.length;
  await saveDbAsync(db);
  broadcastSyncQueueEvent({ type: 'updated', requestedAt: new Date().toISOString() });
  res.json({ ok: true, deletedCount });
}));

app.post('/api/watchlist/force-check', requireAnyView(['dashboard', 'watchlist']), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const targetPostId = typeof req.body?.postId === 'string' ? req.body.postId.trim() : '';
  const requestedAt = new Date().toISOString();
  const isViewer = req.authUser?.role !== 'admin';

  if (isViewer && req.authUser) {
    const watchCount = db.posts.filter(
      (p) => p.isWatchlisted && (!targetPostId || p.id === targetPostId || p.postId === targetPostId)
    ).length;
    if (watchCount === 0) {
      res.json({ queuedCount: 0, requestedAt, scraperWindowCount: db.settings.scraperWindowCount ?? 3 });
      return;
    }
    const targetPost = targetPostId
      ? db.posts.find((p) => p.id === targetPostId || p.postId === targetPostId)
      : null;
    const result = createOrQueueViewerSyncRequest(
      db,
      req.authUser,
      {
        type: 'watchlist',
        targetLabel: targetPost ? `Watchlist: ${targetPost.groupName}` : `โพสต์ที่ปักหมุด (${watchCount} โพสต์)`,
        postId: targetPost?.postId || targetPostId || null,
        postDbId: targetPost?.id || null,
      },
      requestedAt
    );
    await saveDbAsync(db);
    broadcastSyncQueueEvent({
      type: result.autoApproved ? 'auto_approved' : 'updated',
      requestedAt,
      request: result.autoApproved ? result.request : undefined,
    });
    res.json({
      queuedCount: result.autoApproved ? result.queuedCount : 0,
      requestedAt,
      scraperWindowCount: db.settings.scraperWindowCount ?? 3,
      targetPostId: targetPostId || undefined,
      requiresApproval: !result.autoApproved,
      autoApproved: result.autoApproved,
      request: result.request,
    });
    return;
  }

  let queuedCount = 0;
  for (const post of db.posts) {
    if (!post.isWatchlisted) continue;
    if (targetPostId && post.id !== targetPostId && post.postId !== targetPostId) continue;
    post.watchLastCheckedAt = null;
    if (targetPostId && post.postUrl && /^https?:\/\//i.test(post.postUrl)) {
      post.manualSyncRequestedAt = requestedAt;
    }
    queuedCount++;
  }
  if (!targetPostId && queuedCount > 0) {
    db.settings.watchlistForceRequestedAt = requestedAt;
  }
  await saveDbAsync(db);
  res.json({
    queuedCount,
    requestedAt,
    scraperWindowCount: db.settings.scraperWindowCount ?? 3,
    targetPostId: targetPostId || undefined,
  });
}));

app.post('/api/posts/:id/sync', requireAnyView(['dashboard', 'watchlist']), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const targetId = String(req.params.id || '').trim();
  const post = db.posts.find((p) => p.id === targetId || p.postId === targetId);
  if (!post) {
    res.status(404).json({ error: 'ไม่พบโพสต์ที่ต้องการดึงคอมเมนต์' });
    return;
  }
  if (!post.postUrl || !/^https?:\/\//i.test(post.postUrl)) {
    res.status(400).json({ error: 'โพสต์นี้ไม่มีลิงก์ต้นทางสำหรับเปิดดึงคอมเมนต์' });
    return;
  }
  const requestedAt = new Date().toISOString();
  const isViewer = req.authUser?.role !== 'admin';

  if (isViewer && req.authUser) {
    const snippet = (post.postContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const result = createOrQueueViewerSyncRequest(
      db,
      req.authUser,
      {
        type: 'post',
        targetLabel: `คอมเมนต์โพสต์ · ${post.groupName}${snippet ? ` (${snippet}...)` : ''}`,
        groupId: post.groupId,
        postId: post.postId,
        postDbId: post.id,
      },
      requestedAt
    );
    await saveDbAsync(db);
    broadcastSyncQueueEvent({
      type: result.autoApproved ? 'auto_approved' : 'updated',
      requestedAt,
      request: result.autoApproved ? result.request : undefined,
    });
    res.json({
      ok: true,
      id: post.id,
      postId: post.postId,
      groupName: post.groupName,
      postUrl: post.postUrl,
      requestedAt,
      scraperWindowCount: 1,
      requiresApproval: !result.autoApproved,
      autoApproved: result.autoApproved,
      request: result.request,
    });
    return;
  }

  post.deepSyncedVersion = null;
  post.hasUnexpandedComments = true;
  post.manualSyncRequestedAt = requestedAt;
  await saveDbAsync(db);
  res.json({
    ok: true,
    id: post.id,
    postId: post.postId,
    groupName: post.groupName,
    postUrl: post.postUrl,
    requestedAt,
    scraperWindowCount: 1,
  });
}));

// ---------- Group Management (2.1) ----------
app.get('/api/groups', requirePermission('groups', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({ groups: db.groups });
});

app.post('/api/groups', requirePermission('groups', 'edit'), asyncHandler(async (req, res) => {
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
    await saveDbAsync(db);
    res.status(201).json({ group });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'ข้อมูลกลุ่มหรือเพจไม่ถูกต้อง' });
  }
}));

app.patch('/api/groups/:id', requirePermission('groups', 'edit'), asyncHandler(async (req, res) => {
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

    reconcilePostGroupMetadata(db);
    await saveDbAsync(db);
    res.json({ group });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'ข้อมูลไม่ถูกต้อง' });
  }
}));

app.delete('/api/groups/:id', requirePermission('groups', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const idx = db.groups.findIndex((g) => g.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบกลุ่ม' });
    return;
  }
  db.groups.splice(idx, 1);
  await saveDbAsync(db);
  res.json({ ok: true });
}));

app.post('/api/groups/trigger-all', requireAnyView(['groups', 'dashboard', 'extension']), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const now = new Date().toISOString();
  const syncWindow = resolveSyncWindow(
    {
      range: req.body?.range,
      fromDate: req.body?.fromDate,
      toDate: req.body?.toDate,
      groupId: req.body?.groupId,
    },
    Math.min(POST_RETENTION_DAYS, db.settings.historyDays ?? POST_RETENTION_DAYS)
  );
  const targetGroupId = syncWindow.groupId;
  const matchingGroups = db.groups.filter((grp) => {
    if (grp.status !== 'active') return false;
    if (targetGroupId && grp.groupId !== targetGroupId && grp.id !== targetGroupId) return false;
    return true;
  });
  const isViewer = req.authUser?.role !== 'admin';

  if (isViewer && req.authUser) {
    if (matchingGroups.length === 0) {
      res.json({
        queuedCount: 0,
        requestedAt: now,
        syncWindow,
        scraperWindowCount: db.settings.scraperWindowCount ?? 3,
      });
      return;
    }
    const label = targetGroupId
      ? `กลุ่ม/เพจ: ${matchingGroups[0].name}`
      : `ทุกกลุ่ม/เพจ (${matchingGroups.length} เป้าหมาย)`;
    const result = createOrQueueViewerSyncRequest(
      db,
      req.authUser,
      {
        type: targetGroupId ? 'group' : 'all',
        targetLabel: label,
        groupId: targetGroupId ? matchingGroups[0].groupId : null,
        groupDbId: targetGroupId ? matchingGroups[0].id : null,
        syncWindow,
      },
      now
    );
    await saveDbAsync(db);
    broadcastSyncQueueEvent({
      type: result.autoApproved ? 'auto_approved' : 'updated',
      requestedAt: now,
      request: result.autoApproved ? result.request : undefined,
    });
    res.json({
      queuedCount: result.autoApproved ? result.queuedCount : matchingGroups.length,
      requestedAt: now,
      syncWindow,
      scraperWindowCount: db.settings.scraperWindowCount ?? 3,
      requiresApproval: !result.autoApproved,
      autoApproved: result.autoApproved,
      request: result.request,
    });
    return;
  }

  let queuedCount = 0;
  for (const grp of matchingGroups) {
    grp.forceSyncRequestedAt = now;
    grp.lastError = null;
    queuedCount++;
  }
  if (!targetGroupId) {
    db.settings.syncAllRequestedAt = now;
    db.settings.activeSyncWindow = syncWindow;
  }
  await saveDbAsync(db);
  res.json({
    queuedCount,
    requestedAt: now,
    syncWindow,
    scraperWindowCount: db.settings.scraperWindowCount ?? 3,
  });
}));

app.post('/api/groups/:id/trigger', requirePermission('groups', 'view'), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const db = loadDb();
  const group = db.groups.find((g) => g.id === req.params.id);
  if (!group) {
    res.status(404).json({ error: 'ไม่พบกลุ่ม' });
    return;
  }
  const now = new Date().toISOString();
  const syncWindow = resolveSyncWindow(
    {
      range: req.body?.range,
      fromDate: req.body?.fromDate,
      toDate: req.body?.toDate,
      groupId: group.groupId,
    },
    Math.min(POST_RETENTION_DAYS, db.settings.historyDays ?? POST_RETENTION_DAYS)
  );
  const isViewer = req.authUser?.role !== 'admin';

  if (isViewer && req.authUser) {
    const result = createOrQueueViewerSyncRequest(
      db,
      req.authUser,
      {
        type: 'group',
        targetLabel: `กลุ่ม/เพจ: ${group.name}`,
        groupId: group.groupId,
        groupDbId: group.id,
        syncWindow,
      },
      now
    );
    await saveDbAsync(db);
    broadcastSyncQueueEvent({
      type: result.autoApproved ? 'auto_approved' : 'updated',
      requestedAt: now,
      request: result.autoApproved ? result.request : undefined,
    });
    res.json({
      group,
      queued: result.autoApproved,
      requestedAt: now,
      syncWindow,
      scraperWindowCount: db.settings.scraperWindowCount ?? 3,
      requiresApproval: !result.autoApproved,
      autoApproved: result.autoApproved,
      request: result.request,
    });
    return;
  }

  group.forceSyncRequestedAt = now;
  group.lastError = null;
  await saveDbAsync(db);
  res.json({
    group,
    queued: true,
    requestedAt: now,
    syncWindow,
    scraperWindowCount: db.settings.scraperWindowCount ?? 3,
  });
}));

// ---------- Keywords (2.3) ----------
app.get('/api/keywords', requirePermission('keywords', 'view'), (_req, res) => {
  const db = loadDb();
  res.json({ keywords: db.keywords });
});

app.post('/api/keywords', requirePermission('keywords', 'edit'), asyncHandler(async (req, res) => {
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
  await saveDbAsync(db);
  await retagAllPosts();

  res.status(201).json({ keyword: rule });
}));

app.patch('/api/keywords/:id', requirePermission('keywords', 'edit'), asyncHandler(async (req, res) => {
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

  await saveDbAsync(db);
  await retagAllPosts();
  res.json({ keyword: rule });
}));

app.delete('/api/keywords/:id', requirePermission('keywords', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const idx = db.keywords.findIndex((k) => k.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบคำสำคัญ' });
    return;
  }
  db.keywords.splice(idx, 1);
  await saveDbAsync(db);
  await retagAllPosts();
  res.json({ ok: true });
}));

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

app.get('/api/alerts/spike-status', requireAnyView(['alerts', 'insights', 'dashboard']), (_req, res) => {
  const db = loadDb();
  const status = detectSpikes(db.posts, db.settings.spikeAlertSettings);
  res.json(status);
});

app.put('/api/alerts/spike-settings', requirePermission('alerts', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const nextSettings = normalizeSpikeSettings({
    ...db.settings.spikeAlertSettings,
    ...(req.body && typeof req.body === 'object' ? req.body : {}),
  });
  db.settings.spikeAlertSettings = nextSettings;
  await saveDbAsync(db);
  const status = detectSpikes(db.posts, nextSettings);
  res.json({ ok: true, settings: nextSettings, status });
}));

app.post('/api/alerts/spike-check', requirePermission('alerts', 'edit'), asyncHandler(async (req, res) => {
  const force = req.body?.force === true;
  const result = await runSpikeAlertCheck({ force, allowDisabled: true });
  res.json({
    ok: true,
    dispatchedCount: result.dispatchedCount,
    skippedReason: result.skippedReason,
    status: result.status,
  });
}));

app.post('/api/alerts/channels', requirePermission('alerts', 'edit'), asyncHandler(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const channelType = req.body?.channelType as AlertChannelConfig['channelType'];
  const webhookUrl = String(req.body?.webhookUrl || '').trim();
  const authToken = String(req.body?.authToken || '').trim();
  const targetId = String(req.body?.targetId || '').trim();

  if (!name) {
    res.status(400).json({ error: 'กรุณาระบุชื่อช่องทางแจ้งเตือน' });
    return;
  }
  if (!['line_oa', 'line_notify', 'slack', 'lark', 'email_webhook'].includes(channelType)) {
    res.status(400).json({ error: 'ประเภทช่องทางไม่ถูกต้อง' });
    return;
  }

  const effectiveUrl = channelType === 'line_oa' && !webhookUrl ? 'https://api.line.me/v2/bot/message/push' : webhookUrl;
  if (channelType === 'lark' && !effectiveUrl) {
    res.status(400).json({ error: 'กรุณาระบุ Lark Webhook URL' });
    return;
  }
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
  await saveDbAsync(db);
  res.status(201).json({
    channel: { ...channel, authToken: channel.authToken ? '••••••••' : '', hasToken: Boolean(channel.authToken) },
  });
}));

app.patch('/api/alerts/channels/:id', requirePermission('alerts', 'edit'), asyncHandler(async (req, res) => {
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

  await saveDbAsync(db);
  res.json({
    channel: { ...ch, authToken: ch.authToken ? '••••••••' : '', hasToken: Boolean(ch.authToken) },
  });
}));

app.delete('/api/alerts/channels/:id', requirePermission('alerts', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const idx = db.alertChannels.findIndex((c) => c.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'ไม่พบช่องทางแจ้งเตือน' });
    return;
  }
  db.alertChannels.splice(idx, 1);
  await saveDbAsync(db);
  res.json({ ok: true });
}));

app.post('/api/alerts/channels/:id/test', requirePermission('alerts', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const ch = db.alertChannels.find((c) => c.id === req.params.id);
  if (!ch) {
    res.status(404).json({ error: 'ไม่พบช่องทางแจ้งเตือน' });
    return;
  }

  const nowIso = new Date().toISOString();
  const logs = await dispatchAlerts(
    {
      triggerType: 'manual_test',
      groupName: 'เสียงจากผู้ค้าไทยมาร์ท (ทดสอบระบบแจ้งเตือน)',
      postId: 'test-alert-001',
      postUrl: 'https://www.facebook.com/groups/772038022637456',
      sentiment: 'Negative',
      summary: 'นี่คือข้อความทดสอบแจ้งเตือนแบบกระชับจาก G-PLUS แสดงเฉพาะข้อมูลสำคัญของโพสต์ สถิติ และคอมเมนต์ล่าสุด',
      matchedTags: ['ทดสอบระบบ'],
      authorName: 'ผู้โพสต์ตัวอย่าง',
      postedAt: nowIso,
      postContent: 'ข้อความตัวอย่างเนื้อหาโพสต์สำหรับทดสอบระบบแจ้งเตือน ให้ทีมเห็นภาพรวมและตัดสินใจกดดูโพสต์ต้นทางได้ทันที',
      engagementMetrics: { likes: 12, comments: 4, shares: 1 },
      mediaUrls: [],
      stickerCount: 0,
      comments: [
        {
          commentId: 'test-c-1',
          authorName: 'ผู้แสดงความคิดเห็นตัวอย่าง 1',
          authorUrl: '',
          content: 'ตัวอย่างคอมเมนต์ล่าสุดที่ 1 สำหรับตรวจสอบการแสดงผล',
          mediaUrls: [],
          stickerUrls: [],
          createdAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
        },
        {
          commentId: 'test-c-2',
          authorName: 'ผู้แสดงความคิดเห็นตัวอย่าง 2',
          authorUrl: '',
          content: 'ตัวอย่างคอมเมนต์ล่าสุดที่ 2 แสดงแบบสั้นอ่านง่าย',
          mediaUrls: [],
          stickerUrls: [],
          createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
        },
        {
          commentId: 'test-c-3',
          authorName: 'ผู้แสดงความคิดเห็นตัวอย่าง 3',
          authorUrl: '',
          content: 'ตัวอย่างคอมเมนต์ล่าสุดที่ 3 พร้อมนับจำนวนที่เหลือให้อัตโนมัติ',
          mediaUrls: [],
          stickerUrls: [],
          createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
        },
        {
          commentId: 'test-c-4',
          authorName: 'ผู้แสดงความคิดเห็นตัวอย่าง 4',
          authorUrl: '',
          content: 'คอมเมนต์ลำดับที่ 4 (จะแสดงเป็นจำนวนที่เหลือและกดดูเพิ่มที่โพสต์ต้นทาง)',
          mediaUrls: [],
          stickerUrls: [],
          createdAt: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
        },
      ],
    },
    ch.id
  );
  await saveDbAsync(loadDb());

  res.json({ log: logs[0] ?? null });
}));

// ---------- Extension & Data Pipeline (2.2) ----------
app.get('/api/extension/config', requirePermission('extension', 'view'), (req, res) => {
  const db = loadDb();
  const origin = getServerOrigin(req);
  const windowCount = Math.max(1, Math.min(15, Math.round(Number(db.settings.scraperWindowCount) || 3)));
  const metaOnly = String(req.query.metaOnly || '').trim() === '1';
  const includeFiles = !metaOnly && String(req.query.includeFiles ?? '1').trim() !== '0';
  res.json({
    serverOrigin: origin,
    settings: { ...db.settings, scraperWindowCount: windowCount },
    runs: metaOnly ? [] : db.ingestionRuns,
    files: includeFiles ? getExtensionFiles(origin, db.settings.extensionToken, windowCount) : [],
  });
});

app.put('/api/extension/settings', requirePermission('extension', 'edit'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const prevFreq = db.settings.globalFrequencyMinutes;
  const freq = req.body?.globalFrequencyMinutes;
  if (freq === 15 || freq === 30 || freq === 60) {
    db.settings.globalFrequencyMinutes = freq;
    if (prevFreq !== freq) {
      for (const g of db.groups) {
        if (!g.frequencyMinutes || g.frequencyMinutes === prevFreq) {
          g.frequencyMinutes = freq;
        }
      }
    }
  }
  if (typeof req.body?.engagementUpdateWindowHours === 'number') {
    db.settings.engagementUpdateWindowHours = Math.max(1, Math.min(72, Math.round(req.body.engagementUpdateWindowHours)));
  }
  if (typeof req.body?.maxRetries === 'number') {
    db.settings.maxRetries = Math.max(1, Math.min(5, Math.round(req.body.maxRetries)));
  }
  if (typeof req.body?.historyDays === 'number') {
    db.settings.historyDays = Math.max(1, Math.min(POST_RETENTION_DAYS, Math.round(req.body.historyDays)));
  }
  if (typeof req.body?.scraperWindowCount === 'number' && Number.isFinite(req.body.scraperWindowCount)) {
    db.settings.scraperWindowCount = Math.max(1, Math.min(15, Math.round(req.body.scraperWindowCount)));
  }
  pruneExpiredPosts(db);
  await saveDbAsync(db);
  res.json({ settings: db.settings });
}));

app.post('/api/posts/prune', requirePermission('extension', 'edit'), asyncHandler(async (_req, res) => {
  const db = loadDb();
  const deletedCount = pruneExpiredPosts(db);
  if (deletedCount > 0) {
    await saveDbAsync(db);
  }
  res.json({
    ok: true,
    deletedCount,
    remainingCount: db.posts.length,
    retentionDays: POST_RETENTION_DAYS,
  });
}));

app.post('/api/extension/rotate-token', requirePermission('extension', 'edit'), asyncHandler(async (_req, res) => {
  const db = loadDb();
  db.settings.extensionToken = crypto.randomBytes(24).toString('hex');
  await saveDbAsync(db);
  res.json({ extensionToken: db.settings.extensionToken });
}));

app.get('/api/extension/download', requirePermission('extension', 'view'), asyncHandler(async (req, res) => {
  const db = loadDb();
  const origin = getServerOrigin(req);
  const windowCount = Math.max(1, Math.min(15, Math.round(Number(db.settings.scraperWindowCount) || 3)));
  const zipBuffer = await buildExtensionZipBuffer(origin, db.settings.extensionToken, windowCount);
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

app.get('/api/extension/status', requireAuth, (req, res) => {
  const db = loadDb();
  const origin = getServerOrigin(req);
  const token = db.settings.extensionToken || '';
  const tokenFingerprint = token
    ? crypto.createHash('sha256').update(token).digest('hex').slice(0, 12)
    : '';
  const tokenTail = token ? token.slice(-4) : '';
  const latestRun = db.ingestionRuns[0] ?? null;
  const nowMs = Date.now();
  const maxGroupQueueAgeMs = 6 * 60 * 60 * 1000;
  const maxPostQueueAgeMs = 24 * 60 * 60 * 1000;
  const pendingGroupSyncs = db.groups
    .filter((g) => {
      if (g.status !== 'active' || !g.forceSyncRequestedAt) return false;
      const reqMs = Date.parse(g.forceSyncRequestedAt);
      if (!Number.isFinite(reqMs) || nowMs - reqMs > maxGroupQueueAgeMs) return false;
      const lastMs = g.lastScrapedAt ? Date.parse(g.lastScrapedAt) : 0;
      return !lastMs || Number.isNaN(lastMs) || reqMs > lastMs;
    })
    .map((g) => ({
      id: g.id,
      groupId: g.groupId,
      name: g.name,
      requestedAt: g.forceSyncRequestedAt as string,
    }));
  const pendingPostSyncs = db.posts
    .filter((p) => {
      if (!p.manualSyncRequestedAt || !p.postUrl || !/^https?:\/\//i.test(p.postUrl)) return false;
      const reqMs = Date.parse(p.manualSyncRequestedAt);
      return Number.isFinite(reqMs) && nowMs - reqMs <= maxPostQueueAgeMs;
    })
    .sort((a, b) => Date.parse(b.manualSyncRequestedAt || '') - Date.parse(a.manualSyncRequestedAt || ''))
    .slice(0, 10)
    .map((p) => ({
      postId: p.postId,
      groupName: p.groupName,
      requestedAt: p.manualSyncRequestedAt as string,
    }));
  res.json({
    expectedVersion: '2.2.21',
    minCompatibleVersion: '2.1.0',
    serverOrigin: origin,
    tokenFingerprint,
    tokenTail,
    scraperWindowCount: db.settings.scraperWindowCount ?? 3,
    latestRunAt: latestRun?.createdAt ?? null,
    latestRunStatus: latestRun?.status ?? null,
    latestRunError: latestRun?.errorMessage ?? null,
    syncAllRequestedAt: db.settings.syncAllRequestedAt ?? null,
    activeSyncWindow: db.settings.activeSyncWindow ?? null,
    watchlistForceRequestedAt: db.settings.watchlistForceRequestedAt ?? null,
    autoApproveSyncRequests: Boolean(db.settings.autoApproveSyncRequests),
    pendingRequestCount: Array.isArray(db.syncRequests)
      ? db.syncRequests.filter((r) => r.status === 'pending').length
      : 0,
    pendingGroupSyncs,
    pendingPostSyncs,
  });
});

// External Chrome Extension APIs (protected by X-Extension-Token)
app.options('/api/extension/verify', extensionCors);
app.get('/api/extension/verify', extensionCors, requireExtensionToken, (_req, res) => {
  res.json({
    ok: true,
    version: '2.2.21',
    serverTime: new Date().toISOString(),
  });
});

app.options('/api/extension/groups', extensionCors);
app.get('/api/extension/groups', extensionCors, requireExtensionToken, (_req, res) => {
  const db = loadDb();
  const maxQueueAgeMs = 24 * 60 * 60 * 1000;
  const nowMs = Date.now();
  const pendingPostSyncs = db.posts
    .filter((p) => {
      if (!p.manualSyncRequestedAt || !p.postUrl || !/^https?:\/\//i.test(p.postUrl)) return false;
      const reqMs = Date.parse(p.manualSyncRequestedAt);
      return Number.isFinite(reqMs) && nowMs - reqMs <= maxQueueAgeMs;
    })
    .sort((a, b) => Date.parse(b.manualSyncRequestedAt || '') - Date.parse(a.manualSyncRequestedAt || ''))
    .slice(0, 10)
    .map((p) => ({
      postId: p.postId,
      groupId: p.groupId,
      groupName: p.groupName,
      postUrl: p.postUrl,
      requestedAt: p.manualSyncRequestedAt,
    }));
  res.json({
    groups: db.groups,
    pendingPostSyncs,
    settings: {
      globalFrequencyMinutes: db.settings.globalFrequencyMinutes,
      engagementUpdateWindowHours: db.settings.engagementUpdateWindowHours,
      maxRetries: db.settings.maxRetries,
      historyDays: Math.min(POST_RETENTION_DAYS, db.settings.historyDays ?? POST_RETENTION_DAYS),
      scraperWindowCount: db.settings.scraperWindowCount ?? 3,
      syncAllRequestedAt: db.settings.syncAllRequestedAt ?? null,
      watchlistForceRequestedAt: db.settings.watchlistForceRequestedAt ?? null,
      activeSyncWindow: db.settings.activeSyncWindow ?? null,
    },
  });
});

app.options('/api/extension/watchlist', extensionCors);
app.get('/api/extension/watchlist', extensionCors, requireExtensionToken, (req, res) => {
  const db = loadDb();
  const dueOnly = req.query.dueOnly === '1' || req.query.dueOnly === 'true';
  const targetPostId = String(req.query.postId || '').trim();
  const includeAny = Boolean(targetPostId && (req.query.includeAny === '1' || req.query.includeAny === 'true'));
  const nowMs = Date.now();
  const posts = db.posts
    .filter((p) => {
      if (!p.postUrl) return false;
      if (!includeAny && !p.isWatchlisted) return false;
      if (targetPostId && p.postId !== targetPostId && p.id !== targetPostId) return false;
      if (dueOnly && !includeAny) {
        const intervalMs = normalizeWatchInterval(p.watchIntervalMinutes) * 60 * 1000;
        const lastMs = p.watchLastCheckedAt ? Date.parse(p.watchLastCheckedAt) : 0;
        if (lastMs > 0 && nowMs - lastMs < intervalMs) return false;
      }
      return true;
    })
    .map((p) => ({
      postId: p.postId,
      groupId: p.groupId,
      groupName: p.groupName,
      authorName: p.authorName,
      postContent: p.postContent,
      postUrl: p.postUrl,
      postedAt: p.postedAt,
      timestampPrecision: p.timestampPrecision || 0,
      watchIntervalMinutes: normalizeWatchInterval(p.watchIntervalMinutes),
      watchLastCheckedAt: p.watchLastCheckedAt || null,
      engagementMetrics: p.engagementMetrics,
      capturedComments: Array.isArray(p.comments) ? p.comments.length : 0,
    }));
  res.json({
    posts,
    scraperWindowCount: db.settings.scraperWindowCount ?? 3,
    serverTime: new Date(nowMs).toISOString(),
  });
});

app.options('/api/extension/group-sync-state', extensionCors);
app.get('/api/extension/group-sync-state', extensionCors, requireExtensionToken, (req, res) => {
  const rawGroupId = String(req.query.groupId || '').trim();
  if (!rawGroupId) {
    res.status(400).json({ error: 'groupId is required' });
    return;
  }
  const db = loadDb();
  const canonical = findCanonicalGroup(db, rawGroupId);
  const groupId = canonical?.groupId || rawGroupId;
  const targetLower = groupId.toLowerCase();
  const posts: Record<
    string,
    {
      commentsCount: number;
      capturedComments: number;
      timestampPrecision: number;
      deepSyncedVersion: string | null;
      deepSyncedCommentCount: number | null;
      hasUnexpandedComments: boolean;
      commentCompleteness: 'complete' | 'incomplete' | 'unverified';
      likes: number;
      shares: number;
      postedAt: string;
      postUrl: string;
      authorName: string;
      postContent: string;
    }
  > = {};
  for (const p of db.posts) {
    if (p.groupId.toLowerCase() !== targetLower) continue;
    posts[p.postId] = {
      commentsCount: Number(p.engagementMetrics?.comments) || 0,
      capturedComments: Array.isArray(p.comments) ? p.comments.length : 0,
      timestampPrecision: typeof p.timestampPrecision === 'number' ? p.timestampPrecision : 0,
      deepSyncedVersion: p.deepSyncedVersion ?? null,
      deepSyncedCommentCount: typeof p.deepSyncedCommentCount === 'number' ? p.deepSyncedCommentCount : null,
      hasUnexpandedComments: Boolean(p.hasUnexpandedComments),
      commentCompleteness: p.commentCompleteness || computePostCompleteness(p),
      likes: Number(p.engagementMetrics?.likes) || 0,
      shares: Number(p.engagementMetrics?.shares) || 0,
      postedAt: p.postedAt,
      postUrl: p.postUrl || '',
      authorName: p.authorName || '',
      postContent: (p.postContent || '').slice(0, 140),
    };
  }
  res.json({ groupId, posts });
});

app.options('/api/ingest', extensionCors);
app.post('/api/ingest', extensionCors, requireExtensionToken, asyncHandler(async (req, res) => {
  const groupId = String(req.body?.groupId || '').trim();
  const groupName = String(req.body?.groupName || '').trim();
  const posts = Array.isArray(req.body?.posts) ? (req.body.posts as IncomingPostPayload[]) : [];
  const allowEmpty = req.body?.allowEmpty === true;
  const rawAudit = req.body?.completenessAudit;
  const completenessAudit: CompletenessAuditPayload | null =
    rawAudit && typeof rawAudit === 'object'
      ? {
          postsExpectedDom:
            typeof rawAudit.postsExpectedDom === 'number' && Number.isFinite(rawAudit.postsExpectedDom)
              ? rawAudit.postsExpectedDom
              : undefined,
          uncapturedDomCards:
            typeof rawAudit.uncapturedDomCards === 'number' && Number.isFinite(rawAudit.uncapturedDomCards)
              ? rawAudit.uncapturedDomCards
              : undefined,
          incompleteCommentsCount:
            typeof rawAudit.incompleteCommentsCount === 'number' && Number.isFinite(rawAudit.incompleteCommentsCount)
              ? rawAudit.incompleteCommentsCount
              : undefined,
          deepSyncVerifiedCount:
            typeof rawAudit.deepSyncVerifiedCount === 'number' && Number.isFinite(rawAudit.deepSyncVerifiedCount)
              ? rawAudit.deepSyncVerifiedCount
              : undefined,
          note: typeof rawAudit.note === 'string' ? rawAudit.note : undefined,
        }
      : null;

  if (!groupId || (posts.length === 0 && !allowEmpty)) {
    res.status(400).json({ error: 'groupId and non-empty posts array are required' });
    return;
  }
  if (posts.length > MAX_INGEST_POSTS) {
    res.status(413).json({ error: `ส่งโพสต์ได้สูงสุด ${MAX_INGEST_POSTS} รายการต่อครั้ง` });
    return;
  }

  const skipGroupScrapedTimestamp = req.body?.skipGroupScrapedTimestamp === true;
  const result = await processIngestedBatch(
    'chrome_extension',
    groupId,
    groupName,
    posts,
    true,
    completenessAudit,
    skipGroupScrapedTimestamp
  );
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
  const maxRetries = db.settings.maxRetries || 3;
  await saveDbAsync(db);

  res.json({ ok: true });

  // Dispatch pipeline_failure alerts asynchronously so /api/extension/report-failure never times out
  void dispatchAlerts({
    triggerType: 'pipeline_failure',
    groupName,
    postId: null,
    postUrl: grp?.url ?? null,
    sentiment: null,
    summary: `การดึงข้อมูลจากกลุ่ม "${groupName}" ล้มเหลวครบ ${maxRetries} ครั้ง: ${errorMessage}`,
  }).catch((err) => {
    console.warn('[G-PLUS] Async pipeline_failure alert dispatch failed:', err);
  });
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
    const isTransientDb = !isBodyParseError && isTransientDbError(err);
    console.error(`[G-PLUS] ${req.method} ${req.path} failed:`, err);
    res.status(isBodyParseError ? 400 : isTransientDb ? 503 : 500).json({
      error: isBodyParseError
        ? 'รูปแบบ JSON ของคำขอไม่ถูกต้อง'
        : isTransientDb
          ? `ไม่สามารถเชื่อมต่อฐานข้อมูลหรือระบบหลังบ้านได้ (${message})`
          : 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่อีกครั้ง',
      detail: process.env.NODE_ENV === 'production' ? undefined : message,
    });
  }
);

async function startServer() {
  // Ensure database initialized & synced on boot without crashing HTTP listener on transient remote timeout
  try {
    await ensureRemoteDbSynced(true);
    const bootDb = loadDb();
    const prunedOnBoot = pruneExpiredPosts(bootDb);
    if (prunedOnBoot > 0) {
      await saveDbAsync(bootDb);
      console.log(`[G-PLUS] Retention cleanup on boot removed ${prunedOnBoot} posts older than ${POST_RETENTION_DAYS} days.`);
    }
    scheduleBackgroundAiQueue();
  } catch (err) {
    console.error('[G-PLUS] Initial remote DB sync failed on boot (server will stay online and retry):', err);
    setTimeout(() => {
      ensureRemoteDbSynced(true)
        .then(async () => {
          const retryDb = loadDb();
          if (pruneExpiredPosts(retryDb) > 0) await saveDbAsync(retryDb);
          scheduleBackgroundAiQueue();
        })
        .catch((retryErr) => {
          console.error('[G-PLUS] Background DB recovery retry failed:', retryErr);
        });
    }, 5000).unref();
  }

  // Periodically prune expired posts (> 14 days) even when no new ingest runs
  setInterval(() => {
    try {
      const db = loadDb();
      const deleted = pruneExpiredPosts(db);
      if (deleted > 0) {
        void saveDbAsync(db).then(() => {
          console.log(`[G-PLUS] Periodic retention cleanup removed ${deleted} expired posts.`);
        }).catch(() => {});
      }
    } catch {
      // Ignore transient cleanup errors
    }
  }, 6 * 60 * 60 * 1000).unref();

  // Periodically check 24h vs baseline Spike Alerts every 30 minutes
  setInterval(() => {
    void runSpikeAlertCheck().catch(() => {});
  }, 30 * 60 * 1000).unref();

  // Periodically auto-queue failed/stale/incomplete groups and posts for repair
  const checkScheduledAutoRepair = () => {
    try {
      const db = loadDb();
      const nowMs = Date.now();
      const settings = normalizeAutoRepairSettings(db.settings.autoRepairSettings);
      if (!settings.enabled) return;
      if (lastAutoRepairAttemptMs > 0 && nowMs - lastAutoRepairAttemptMs < settings.intervalMinutes * 60 * 1000) {
        return;
      }
      if (!isAutoRepairDue(db, nowMs)) return;
      void runAutoRepairCycle({ force: false, source: 'auto' }).catch(() => {});
    } catch {
      // Ignore transient auto-repair scheduling errors
    }
  };
  setTimeout(checkScheduledAutoRepair, 30 * 1000).unref();
  setInterval(checkScheduledAutoRepair, 5 * 60 * 1000).unref();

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
