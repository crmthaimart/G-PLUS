import type {
  FastRisingPostItem,
  FbGroup,
  FbPost,
  GroupCoverageRow,
  GroupHealthStatus,
  GroupType,
  HeatmapCell,
  IngestionRun,
  MonitorOverviewResponse,
} from '../src/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_LABELS = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];

const BKK_PARTS_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Bangkok',
  weekday: 'short',
  hour: '2-digit',
  hour12: false,
});

const WEEKDAY_TO_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

function toSafeHttpUrl(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

function getBangkokDayHour(iso: string): { dayIndex: number; hour: number } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = BKK_PARTS_FMT.formatToParts(d);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const hrRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const dayIndex = WEEKDAY_TO_INDEX[wd];
  if (dayIndex === undefined || !Number.isFinite(hrRaw)) return null;
  const hour = hrRaw === 24 ? 0 : Math.max(0, Math.min(23, hrRaw));
  return { dayIndex, hour };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function buildSnippet(text: string, maxLen = 180): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen).trim()}…`;
}

function formatStaleLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} นาที`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ชม.`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} วัน ${remHours} ชม.` : `${days} วัน`;
}

export interface ComputeMonitorOptions {
  range?: string;
  groupType?: string;
  windowHours?: number;
  nowMs?: number;
}

export function computeMonitorOverview(
  allGroups: FbGroup[],
  allPosts: FbPost[],
  allRuns: IngestionRun[],
  options: ComputeMonitorOptions = {}
): MonitorOverviewResponse {
  const nowMs = options.nowMs ?? Date.now();
  const range = options.range === '7d' ? '7d' : '14d';
  const groupTypeFilter: GroupType | 'all' =
    options.groupType === 'company' ||
    options.groupType === 'competitor' ||
    options.groupType === 'community'
      ? options.groupType
      : 'all';
  const windowHoursRaw = Number(options.windowHours);
  const windowHours =
    Number.isFinite(windowHoursRaw) && windowHoursRaw >= 2
      ? Math.min(72, Math.round(windowHoursRaw))
      : 48;

  const last24hMs = nowMs - DAY_MS;
  const heatmapCutoffMs = nowMs - (range === '7d' ? 7 : 14) * DAY_MS;

  // ---------- 1. Group Coverage & Health ----------
  const latestRunByGroup = new Map<string, IngestionRun>();
  for (const run of allRuns) {
    const key = run.groupId.toLowerCase();
    if (!latestRunByGroup.has(key)) {
      latestRunByGroup.set(key, run);
    }
  }

  const postsByGroup = new Map<string, FbPost[]>();
  for (const p of allPosts) {
    const key = p.groupId.toLowerCase();
    const list = postsByGroup.get(key) ?? [];
    list.push(p);
    postsByGroup.set(key, list);
  }

  const coverageRows: GroupCoverageRow[] = allGroups
    .filter((g) => groupTypeFilter === 'all' || g.type === groupTypeFilter)
    .map((g) => {
      const key = g.groupId.toLowerCase();
      const groupPosts = postsByGroup.get(key) ?? [];
      const latestRun = latestRunByGroup.get(key) ?? null;

      let postsCount24h = 0;
      let negativeCount24h = 0;
      let crisisCount24h = 0;
      let incompleteCommentsCount = 0;
      let unverifiedCommentsCount = 0;
      let pendingAiCount = 0;
      let latestPostAtMs = 0;

      for (const p of groupPosts) {
        const postedMs = Date.parse(p.postedAt);
        if (!Number.isNaN(postedMs)) {
          if (postedMs > latestPostAtMs) latestPostAtMs = postedMs;
          if (postedMs >= last24hMs) {
            postsCount24h += 1;
            if (p.sentiment === 'Negative') negativeCount24h += 1;
            if (p.isCrisis) crisisCount24h += 1;
          }
        }
        if (p.commentCompleteness === 'incomplete') incompleteCommentsCount += 1;
        else if (!p.commentCompleteness || p.commentCompleteness === 'unverified') {
          if ((p.engagementMetrics?.comments || 0) > (p.comments?.length || 0)) {
            unverifiedCommentsCount += 1;
          }
        }
        if (p.sentiment === null) pendingAiCount += 1;
      }

      const lastScrapedMs = g.lastScrapedAt ? Date.parse(g.lastScrapedAt) : NaN;
      const hasValidScrape = !Number.isNaN(lastScrapedMs) && lastScrapedMs > 0;
      const minutesSinceLastScrape = hasValidScrape
        ? Math.max(0, Math.round((nowMs - lastScrapedMs) / 60000))
        : null;
      const staleThresholdMinutes = Math.max(90, (g.frequencyMinutes || 15) * 3);

      const lastUncapturedDomCards =
        typeof latestRun?.uncapturedDomCards === 'number' ? latestRun.uncapturedDomCards : 0;
      const lastPostsExpectedDom =
        typeof latestRun?.postsExpectedDom === 'number' ? latestRun.postsExpectedDom : null;

      const issues: string[] = [];
      let healthStatus: GroupHealthStatus;

      if (g.status !== 'active') {
        healthStatus = 'inactive';
      } else {
        const isFailed = g.lastRunStatus === 'failed' || latestRun?.status === 'failed';
        const isStale =
          minutesSinceLastScrape === null || minutesSinceLastScrape > staleThresholdMinutes;
        const hasIncomplete = incompleteCommentsCount > 0 || lastUncapturedDomCards > 0;

        if (isFailed) {
          issues.push(g.lastError || latestRun?.errorMessage || 'ดึงข้อมูลรอบล่าสุดไม่สำเร็จ');
        }
        if (minutesSinceLastScrape === null) {
          issues.push('ยังไม่เคยดึงข้อมูลกลุ่มนี้');
        } else if (minutesSinceLastScrape > staleThresholdMinutes) {
          issues.push(`ไม่ได้อัปเดตนาน ${formatStaleLabel(minutesSinceLastScrape)}`);
        }
        if (incompleteCommentsCount > 0) {
          issues.push(`คอมเมนต์ยังไม่ครบ ${incompleteCommentsCount} โพสต์`);
        }
        if (lastUncapturedDomCards > 0) {
          issues.push(`การ์ดตกหล่นรอบล่าสุด ${lastUncapturedDomCards} โพสต์`);
        }
        if (pendingAiCount > 0) {
          issues.push(`รอวิเคราะห์ AI ${pendingAiCount} โพสต์`);
        }

        if (isFailed) healthStatus = 'failed';
        else if (isStale) healthStatus = 'stale';
        else if (hasIncomplete) healthStatus = 'incomplete';
        else healthStatus = 'healthy';
      }

      return {
        dbId: g.id,
        groupId: g.groupId,
        name: g.name,
        url: toSafeHttpUrl(g.url),
        type: g.type,
        status: g.status,
        sourceKind: g.sourceKind || 'group',
        frequencyMinutes: g.frequencyMinutes,
        healthStatus,
        lastScrapedAt: g.lastScrapedAt,
        minutesSinceLastScrape,
        staleThresholdMinutes,
        latestPostAt: latestPostAtMs > 0 ? new Date(latestPostAtMs).toISOString() : null,
        lastRunStatus: g.lastRunStatus,
        lastError: g.lastError || latestRun?.errorMessage || null,
        lastPostsExpectedDom,
        lastUncapturedDomCards,
        lastCompletenessNote: latestRun?.completenessNote || null,
        postsCount14d: groupPosts.length,
        postsCount24h,
        negativeCount24h,
        crisisCount24h,
        incompleteCommentsCount,
        unverifiedCommentsCount,
        pendingAiCount,
        issues,
      };
    });

  const statusRank: Record<GroupHealthStatus, number> = {
    failed: 0,
    stale: 1,
    incomplete: 2,
    healthy: 3,
    inactive: 4,
  };

  coverageRows.sort(
    (a, b) =>
      statusRank[a.healthStatus] - statusRank[b.healthStatus] ||
      b.incompleteCommentsCount - a.incompleteCommentsCount ||
      (b.minutesSinceLastScrape ?? 999999) - (a.minutesSinceLastScrape ?? 999999) ||
      a.name.localeCompare(b.name, 'th')
  );

  const activeRows = coverageRows.filter((r) => r.status === 'active');
  const coverageSummary = {
    totalGroups: coverageRows.length,
    activeGroups: activeRows.length,
    healthyCount: activeRows.filter((r) => r.healthStatus === 'healthy').length,
    failedCount: activeRows.filter((r) => r.healthStatus === 'failed').length,
    staleCount: activeRows.filter((r) => r.healthStatus === 'stale').length,
    incompleteCount: activeRows.filter((r) => r.healthStatus === 'incomplete').length,
    attentionCount: activeRows.filter((r) => r.healthStatus !== 'healthy').length,
    totalIncompleteComments: activeRows.reduce((s, r) => s + r.incompleteCommentsCount, 0),
    totalPendingAi: activeRows.reduce((s, r) => s + r.pendingAiCount, 0),
  };

  // ---------- 2. Activity Heatmap (7 x 24, Asia/Bangkok) ----------
  const cells: HeatmapCell[] = [];
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      cells.push({
        dayIndex: d,
        dayLabel: DAY_LABELS[d],
        hour: h,
        totalCount: 0,
        negativeCount: 0,
        crisisCount: 0,
        positiveCount: 0,
      });
    }
  }

  const hourlyTotals = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    totalCount: 0,
    negativeCount: 0,
  }));
  const dailyTotals = Array.from({ length: 7 }, (_, dayIndex) => ({
    dayIndex,
    dayLabel: DAY_LABELS[dayIndex],
    totalCount: 0,
    negativeCount: 0,
  }));

  const scopedPosts = allPosts.filter((p) =>
    groupTypeFilter === 'all' ? true : p.groupType === groupTypeFilter
  );

  let heatmapTotalPosts = 0;
  let heatmapNegativePosts = 0;

  for (const p of scopedPosts) {
    const ms = Date.parse(p.postedAt);
    if (Number.isNaN(ms) || ms < heatmapCutoffMs) continue;
    const slot = getBangkokDayHour(p.postedAt);
    if (!slot) continue;
    const cell = cells[slot.dayIndex * 24 + slot.hour];
    if (!cell) continue;
    cell.totalCount += 1;
    heatmapTotalPosts += 1;
    hourlyTotals[slot.hour].totalCount += 1;
    dailyTotals[slot.dayIndex].totalCount += 1;

    if (p.sentiment === 'Positive') cell.positiveCount += 1;
    if (p.sentiment === 'Negative' || p.isCrisis) {
      cell.negativeCount += 1;
      heatmapNegativePosts += 1;
      hourlyTotals[slot.hour].negativeCount += 1;
      dailyTotals[slot.dayIndex].negativeCount += 1;
    }
    if (p.isCrisis) cell.crisisCount += 1;
  }

  let maxTotal = 0;
  let maxNegative = 0;
  let peakAll: { dayIndex: number; dayLabel: string; hour: number; count: number } | null = null;
  let peakNegative: { dayIndex: number; dayLabel: string; hour: number; count: number } | null = null;

  for (const c of cells) {
    if (c.totalCount > maxTotal) {
      maxTotal = c.totalCount;
      peakAll = { dayIndex: c.dayIndex, dayLabel: c.dayLabel, hour: c.hour, count: c.totalCount };
    }
    if (c.negativeCount > maxNegative) {
      maxNegative = c.negativeCount;
      peakNegative = {
        dayIndex: c.dayIndex,
        dayLabel: c.dayLabel,
        hour: c.hour,
        count: c.negativeCount,
      };
    }
  }

  // ---------- 3. Fast-Rising Posts Radar ----------
  const risingCutoffMs = nowMs - windowHours * 3600 * 1000;
  const risingCandidates: FastRisingPostItem[] = [];

  for (const p of scopedPosts) {
    const ms = Date.parse(p.postedAt);
    if (Number.isNaN(ms) || ms < risingCutoffMs || ms > nowMs + 3600 * 1000) continue;

    const likes = p.engagementMetrics?.likes || 0;
    const comments = p.engagementMetrics?.comments || 0;
    const shares = p.engagementMetrics?.shares || 0;
    const capturedComments = Array.isArray(p.comments) ? p.comments.length : 0;
    const engagementTotal = likes + comments + shares;
    const weightedScore = likes + comments * 2.5 + shares * 3;
    const ageMinutes = Math.max(1, Math.round((nowMs - ms) / 60000));
    const ageHours = Math.max(0.25, ageMinutes / 60);
    const velocityPerHour = round1(weightedScore / ageHours);

    const isEarlyWindow = ageMinutes <= 120;
    const baselineEng = p.watchBaselineEngagement
      ? (p.watchBaselineEngagement.likes || 0) +
        (p.watchBaselineEngagement.comments || 0) +
        (p.watchBaselineEngagement.shares || 0)
      : null;
    const recentDelta = baselineEng !== null ? Math.max(0, engagementTotal - baselineEng) : null;

    let heatLevel: FastRisingPostItem['heatLevel'] = 'watch';
    if (p.isCrisis || (p.sentiment === 'Negative' && velocityPerHour >= 12) || velocityPerHour >= 30) {
      heatLevel = 'critical';
    } else if (velocityPerHour >= 10 || (isEarlyWindow && engagementTotal >= 6) || engagementTotal >= 20) {
      heatLevel = 'hot';
    } else if (velocityPerHour >= 4 || engagementTotal >= 6 || p.sentiment === 'Negative') {
      heatLevel = 'rising';
    }

    if (heatLevel === 'watch' && engagementTotal === 0 && !p.isCrisis) {
      continue;
    }

    risingCandidates.push({
      id: p.id,
      postId: p.postId,
      groupId: p.groupId,
      groupName: p.groupName,
      groupType: p.groupType,
      authorName: p.authorName,
      postedAt: p.postedAt,
      postUrl: toSafeHttpUrl(p.postUrl),
      snippet: buildSnippet(p.aiSummary || p.postContent || ''),
      sentiment: p.sentiment,
      isCrisis: p.isCrisis,
      matchedTags: p.matchedTags || [],
      likes,
      comments,
      shares,
      capturedComments,
      engagementTotal,
      ageMinutes,
      velocityPerHour,
      recentDelta,
      isEarlyWindow,
      heatLevel,
      commentCompleteness: p.commentCompleteness || (comments > capturedComments ? 'incomplete' : 'complete'),
    });
  }

  const heatRank: Record<FastRisingPostItem['heatLevel'], number> = {
    critical: 0,
    hot: 1,
    rising: 2,
    watch: 3,
  };

  risingCandidates.sort(
    (a, b) =>
      heatRank[a.heatLevel] - heatRank[b.heatLevel] ||
      b.velocityPerHour - a.velocityPerHour ||
      b.engagementTotal - a.engagementTotal
  );

  const fastRising = risingCandidates.slice(0, 30);

  return {
    range,
    groupType: groupTypeFilter,
    windowHours,
    generatedAt: new Date(nowMs).toISOString(),
    coverageSummary,
    coverageRows,
    heatmap: {
      totalPosts: heatmapTotalPosts,
      negativePosts: heatmapNegativePosts,
      maxTotal,
      maxNegative,
      peakAll,
      peakNegative,
      cells,
      hourlyTotals,
      dailyTotals,
    },
    fastRisingSummary: {
      totalTracked: fastRising.length,
      criticalCount: fastRising.filter((p) => p.heatLevel === 'critical').length,
      hotCount: fastRising.filter((p) => p.heatLevel === 'hot').length,
      earlyWindowCount: fastRising.filter((p) => p.isEarlyWindow).length,
    },
    fastRising,
  };
}
