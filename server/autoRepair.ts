import type {
  AutoRepairQueuedGroup,
  AutoRepairQueuedPost,
  AutoRepairSettings,
  AutoRepairStatusResponse,
  FbGroup,
  FbPost,
  GroupType,
  IngestionRun,
} from '../src/types.js';
import { computeMonitorOverview } from './monitor.js';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_GROUP_QUEUE_WINDOW_MS = 60 * MINUTE_MS;

export const DEFAULT_AUTO_REPAIR_SETTINGS: AutoRepairSettings = {
  enabled: true,
  intervalMinutes: 30,
  cooldownMinutes: 45,
  repairFailed: true,
  repairStale: true,
  repairIncompleteGroups: true,
  repairIncompleteComments: true,
  maxGroupsPerCycle: 5,
  maxPostsPerCycle: 5,
  lastRunAt: null,
  lastRunSummary: null,
  lastQueuedGroupsCount: 0,
  lastQueuedPostsCount: 0,
  lastTriggeredAiCount: 0,
};

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function isSafeHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeAutoRepairSettings(
  raw: Partial<AutoRepairSettings> | null | undefined,
  prev?: AutoRepairSettings | null
): AutoRepairSettings {
  const base = prev ? { ...DEFAULT_AUTO_REPAIR_SETTINGS, ...prev } : { ...DEFAULT_AUTO_REPAIR_SETTINGS };
  if (!raw || typeof raw !== 'object') {
    return {
      ...base,
      intervalMinutes: clampInt(base.intervalMinutes, 15, 240, DEFAULT_AUTO_REPAIR_SETTINGS.intervalMinutes),
      cooldownMinutes: clampInt(base.cooldownMinutes, 15, 240, DEFAULT_AUTO_REPAIR_SETTINGS.cooldownMinutes),
      maxGroupsPerCycle: clampInt(base.maxGroupsPerCycle, 1, 20, DEFAULT_AUTO_REPAIR_SETTINGS.maxGroupsPerCycle),
      maxPostsPerCycle: clampInt(base.maxPostsPerCycle, 1, 10, DEFAULT_AUTO_REPAIR_SETTINGS.maxPostsPerCycle),
    };
  }
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    intervalMinutes: clampInt(raw.intervalMinutes, 15, 240, base.intervalMinutes),
    cooldownMinutes: clampInt(raw.cooldownMinutes, 15, 240, base.cooldownMinutes),
    repairFailed: typeof raw.repairFailed === 'boolean' ? raw.repairFailed : base.repairFailed,
    repairStale: typeof raw.repairStale === 'boolean' ? raw.repairStale : base.repairStale,
    repairIncompleteGroups:
      typeof raw.repairIncompleteGroups === 'boolean'
        ? raw.repairIncompleteGroups
        : base.repairIncompleteGroups,
    repairIncompleteComments:
      typeof raw.repairIncompleteComments === 'boolean'
        ? raw.repairIncompleteComments
        : base.repairIncompleteComments,
    maxGroupsPerCycle: clampInt(raw.maxGroupsPerCycle, 1, 20, base.maxGroupsPerCycle),
    maxPostsPerCycle: clampInt(raw.maxPostsPerCycle, 1, 10, base.maxPostsPerCycle),
    lastRunAt: typeof raw.lastRunAt === 'string' && raw.lastRunAt ? raw.lastRunAt : base.lastRunAt,
    lastRunSummary:
      typeof raw.lastRunSummary === 'string' ? raw.lastRunSummary.slice(0, 400) : base.lastRunSummary,
    lastQueuedGroupsCount: clampInt(raw.lastQueuedGroupsCount, 0, 1000, base.lastQueuedGroupsCount),
    lastQueuedPostsCount: clampInt(raw.lastQueuedPostsCount, 0, 1000, base.lastQueuedPostsCount),
    lastTriggeredAiCount: clampInt(raw.lastTriggeredAiCount, 0, 100000, base.lastTriggeredAiCount),
  };
}

export interface AutoRepairDbLike {
  groups: FbGroup[];
  posts: FbPost[];
  ingestionRuns: IngestionRun[];
  settings: {
    autoRepairSettings?: AutoRepairSettings;
    autoRepairCooldowns?: Record<string, string>;
  };
}

function normalizeGroupType(raw?: string): GroupType | 'all' {
  if (raw === 'company' || raw === 'competitor' || raw === 'community') return raw;
  return 'all';
}

function isGroupCurrentlyQueued(g: FbGroup, nowMs: number): boolean {
  if (!g.forceSyncRequestedAt) return false;
  const reqMs = Date.parse(g.forceSyncRequestedAt);
  if (!Number.isFinite(reqMs) || nowMs - reqMs > ACTIVE_GROUP_QUEUE_WINDOW_MS) return false;
  const lastMs = g.lastScrapedAt ? Date.parse(g.lastScrapedAt) : 0;
  return !lastMs || Number.isNaN(lastMs) || reqMs > lastMs;
}

function isPostCurrentlyQueued(p: FbPost, nowMs: number, cooldownMs: number): boolean {
  if (!p.manualSyncRequestedAt) return false;
  const reqMs = Date.parse(p.manualSyncRequestedAt);
  if (!Number.isFinite(reqMs)) return false;
  return nowMs - reqMs < cooldownMs;
}

function isPostMissingComments(p: FbPost): { missing: boolean; deficit: number } {
  const expected = Math.max(0, Number(p.engagementMetrics?.comments) || 0);
  const captured = Array.isArray(p.comments) ? p.comments.length : 0;
  const deficit = Math.max(0, expected - captured);
  if (p.commentCompleteness === 'incomplete') {
    return { missing: true, deficit };
  }
  if (deficit > 0 && p.commentCompleteness !== 'complete') {
    return { missing: true, deficit };
  }
  return { missing: false, deficit: 0 };
}

function getCooldownMap(db: AutoRepairDbLike, nowMs: number): Record<string, string> {
  const raw =
    db.settings.autoRepairCooldowns && typeof db.settings.autoRepairCooldowns === 'object'
      ? db.settings.autoRepairCooldowns
      : {};
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string') continue;
    const ms = Date.parse(v);
    if (Number.isFinite(ms) && nowMs - ms <= DAY_MS) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

function computeRepairCandidates(
  db: AutoRepairDbLike,
  settings: AutoRepairSettings,
  options: { force?: boolean; groupType?: string; nowMs: number }
) {
  const nowMs = options.nowMs;
  const force = Boolean(options.force);
  const groupType = normalizeGroupType(options.groupType);
  const cooldownMs = settings.cooldownMinutes * MINUTE_MS;
  const cooldowns = getCooldownMap(db, nowMs);

  const overview = computeMonitorOverview(db.groups, db.posts, db.ingestionRuns, {
    range: '14d',
    groupType,
    windowHours: 72,
    nowMs,
  });

  const groupById = new Map<string, FbGroup>();
  for (const g of db.groups) {
    groupById.set(g.id, g);
  }

  const readyGroups: Array<{ group: FbGroup; reason: 'failed' | 'stale' | 'incomplete' }> = [];
  let alreadyQueuedGroups = 0;
  let skippedCooldownGroups = 0;

  for (const row of overview.coverageRows) {
    if (row.status !== 'active') continue;
    let wanted = false;
    let reason: 'failed' | 'stale' | 'incomplete' | null = null;
    if (row.healthStatus === 'failed' && settings.repairFailed) {
      wanted = true;
      reason = 'failed';
    } else if (row.healthStatus === 'stale' && settings.repairStale) {
      wanted = true;
      reason = 'stale';
    } else if (row.healthStatus === 'incomplete' && settings.repairIncompleteGroups) {
      wanted = true;
      reason = 'incomplete';
    }
    if (!wanted || !reason) continue;

    const grp = groupById.get(row.dbId);
    if (!grp || grp.status !== 'active') continue;

    if (!force && isGroupCurrentlyQueued(grp, nowMs)) {
      alreadyQueuedGroups += 1;
      continue;
    }

    const lastCooldownIso = cooldowns[`grp:${grp.groupId}`];
    if (!force && lastCooldownIso) {
      const cdMs = Date.parse(lastCooldownIso);
      if (Number.isFinite(cdMs) && nowMs - cdMs < cooldownMs) {
        skippedCooldownGroups += 1;
        continue;
      }
    }

    readyGroups.push({ group: grp, reason });
  }

  const readyPosts: Array<{ post: FbPost; deficit: number; priority: number }> = [];
  let alreadyQueuedPosts = 0;
  let skippedCooldownPosts = 0;

  if (settings.repairIncompleteComments) {
    for (const p of db.posts) {
      if (groupType !== 'all' && p.groupType !== groupType) continue;
      if (!isSafeHttpUrl(p.postUrl)) continue;
      const postedMs = Date.parse(p.postedAt);
      if (Number.isNaN(postedMs) || nowMs - postedMs > 14 * DAY_MS) continue;

      const check = isPostMissingComments(p);
      if (!check.missing) continue;

      if (!force && isPostCurrentlyQueued(p, nowMs, cooldownMs)) {
        alreadyQueuedPosts += 1;
        continue;
      }

      const lastCooldownIso = cooldowns[`post:${p.postId}`];
      if (!force && lastCooldownIso) {
        const cdMs = Date.parse(lastCooldownIso);
        if (Number.isFinite(cdMs) && nowMs - cdMs < cooldownMs) {
          skippedCooldownPosts += 1;
          continue;
        }
      }

      const priority =
        (p.isCrisis ? 1000 : 0) +
        (p.sentiment === 'Negative' ? 300 : 0) +
        (nowMs - postedMs <= 2 * DAY_MS ? 200 : 0) +
        Math.min(200, check.deficit * 5);

      readyPosts.push({ post: p, deficit: check.deficit, priority });
    }

    readyPosts.sort(
      (a, b) =>
        b.priority - a.priority ||
        Date.parse(b.post.postedAt) - Date.parse(a.post.postedAt)
    );
  }

  return {
    cooldowns,
    readyGroups,
    readyPosts,
    alreadyQueuedGroups,
    alreadyQueuedPosts,
    skippedCooldownGroups,
    skippedCooldownPosts,
    pendingAiCount: overview.coverageSummary.totalPendingAi,
  };
}

export function buildAutoRepairStatus(
  db: AutoRepairDbLike,
  options: { groupType?: string; nowMs?: number } = {}
): AutoRepairStatusResponse {
  const nowMs = options.nowMs ?? Date.now();
  const settings = normalizeAutoRepairSettings(db.settings.autoRepairSettings);
  const candidates = computeRepairCandidates(db, settings, {
    force: false,
    groupType: options.groupType,
    nowMs,
  });

  return {
    settings,
    readyGroupsCount: candidates.readyGroups.length,
    readyPostsCount: candidates.readyPosts.length,
    pendingAiCount: candidates.pendingAiCount,
    alreadyQueuedGroupsCount: candidates.alreadyQueuedGroups,
    alreadyQueuedPostsCount: candidates.alreadyQueuedPosts,
  };
}

export function isAutoRepairDue(db: AutoRepairDbLike, nowMs = Date.now()): boolean {
  const settings = normalizeAutoRepairSettings(db.settings.autoRepairSettings);
  if (!settings.enabled) return false;
  if (!settings.lastRunAt) return true;
  const lastMs = Date.parse(settings.lastRunAt);
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs >= settings.intervalMinutes * MINUTE_MS;
}

export function queueIncompleteRepairs(
  db: AutoRepairDbLike,
  options: { force?: boolean; groupType?: string; nowMs?: number } = {}
): {
  changed: boolean;
  queuedGroups: AutoRepairQueuedGroup[];
  queuedPosts: AutoRepairQueuedPost[];
  triggeredAiCount: number;
  skippedCooldownGroups: number;
  skippedCooldownPosts: number;
  alreadyQueuedGroups: number;
  alreadyQueuedPosts: number;
  summary: string;
  status: AutoRepairStatusResponse;
} {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const force = Boolean(options.force);
  const settings = normalizeAutoRepairSettings(db.settings.autoRepairSettings);

  const candidates = computeRepairCandidates(db, settings, {
    force,
    groupType: options.groupType,
    nowMs,
  });

  const cooldowns = candidates.cooldowns;
  const queuedGroups: AutoRepairQueuedGroup[] = [];
  const queuedPosts: AutoRepairQueuedPost[] = [];

  const groupsToQueue = candidates.readyGroups.slice(0, settings.maxGroupsPerCycle);
  for (const item of groupsToQueue) {
    item.group.forceSyncRequestedAt = nowIso;
    item.group.lastError = null;
    cooldowns[`grp:${item.group.groupId}`] = nowIso;
    queuedGroups.push({
      dbId: item.group.id,
      groupId: item.group.groupId,
      name: item.group.name,
      reason: item.reason,
    });
  }

  const postsToQueue = candidates.readyPosts.slice(0, settings.maxPostsPerCycle);
  for (const item of postsToQueue) {
    item.post.manualSyncRequestedAt = nowIso;
    cooldowns[`post:${item.post.postId}`] = nowIso;
    queuedPosts.push({
      id: item.post.id,
      postId: item.post.postId,
      groupId: item.post.groupId,
      groupName: item.post.groupName,
      missingComments: item.deficit,
    });
  }

  const triggeredAiCount = candidates.pendingAiCount;

  const parts: string[] = [];
  if (queuedGroups.length > 0) parts.push(`ส่งซ่อมกลุ่ม ${queuedGroups.length} กลุ่ม`);
  if (queuedPosts.length > 0) parts.push(`ส่งดึงคอมเมนต์เพิ่ม ${queuedPosts.length} โพสต์`);
  if (triggeredAiCount > 0) parts.push(`กระตุ้นวิเคราะห์ AI ${triggeredAiCount} โพสต์`);

  const summary =
    parts.length > 0
      ? parts.join(' · ')
      : candidates.alreadyQueuedGroups > 0 || candidates.alreadyQueuedPosts > 0
        ? `มีงานค้างอยู่ในคิวแล้ว (${candidates.alreadyQueuedGroups} กลุ่ม / ${candidates.alreadyQueuedPosts} โพสต์)`
        : candidates.skippedCooldownGroups > 0 || candidates.skippedCooldownPosts > 0
          ? `ข้ามรายการที่เพิ่งส่งซ่อมไป (${candidates.skippedCooldownGroups} กลุ่ม / ${candidates.skippedCooldownPosts} โพสต์อยู่ในช่วงพัก)`
          : 'ทุกกลุ่มและโพสต์ครบถ้วนแล้ว ไม่มีรายการต้องซ่อม';

  const updatedSettings: AutoRepairSettings = {
    ...settings,
    lastRunAt: nowIso,
    lastRunSummary: summary,
    lastQueuedGroupsCount: queuedGroups.length,
    lastQueuedPostsCount: queuedPosts.length,
    lastTriggeredAiCount: triggeredAiCount,
  };

  db.settings.autoRepairCooldowns = cooldowns;
  db.settings.autoRepairSettings = updatedSettings;

  const changed = queuedGroups.length > 0 || queuedPosts.length > 0;
  const status = buildAutoRepairStatus(db, { groupType: options.groupType, nowMs });

  return {
    changed,
    queuedGroups,
    queuedPosts,
    triggeredAiCount,
    skippedCooldownGroups: candidates.skippedCooldownGroups,
    skippedCooldownPosts: candidates.skippedCooldownPosts,
    alreadyQueuedGroups: candidates.alreadyQueuedGroups,
    alreadyQueuedPosts: candidates.alreadyQueuedPosts,
    summary,
    status,
  };
}
