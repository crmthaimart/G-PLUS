import type {
  FbPost,
  SpikeAlertSettings,
  SpikeEvent,
  SpikeMetricSnapshot,
  SpikeStatusResponse,
} from '../src/types.js';
import { PATTERN_TOPIC_RULES } from './patterns.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_SPIKE_SETTINGS: SpikeAlertSettings = {
  enabled: true,
  multiplier: 2,
  minPosts: 3,
  cooldownHours: 6,
};

export function normalizeSpikeSettings(raw?: Partial<SpikeAlertSettings> | null): SpikeAlertSettings {
  const multiplierRaw = Number(raw?.multiplier);
  const minPostsRaw = Number(raw?.minPosts);
  const cooldownRaw = Number(raw?.cooldownHours);
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_SPIKE_SETTINGS.enabled,
    multiplier:
      Number.isFinite(multiplierRaw) && multiplierRaw >= 1.2
        ? Math.max(1.2, Math.min(10, Math.round(multiplierRaw * 10) / 10))
        : DEFAULT_SPIKE_SETTINGS.multiplier,
    minPosts:
      Number.isFinite(minPostsRaw) && minPostsRaw >= 2
        ? Math.max(2, Math.min(50, Math.round(minPostsRaw)))
        : DEFAULT_SPIKE_SETTINGS.minPosts,
    cooldownHours:
      Number.isFinite(cooldownRaw) && cooldownRaw >= 1
        ? Math.max(1, Math.min(48, Math.round(cooldownRaw)))
        : DEFAULT_SPIKE_SETTINGS.cooldownHours,
  };
}

function toSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function evaluateMetric(
  current24h: number,
  baselineTotal: number,
  baselineDays: number,
  settings: SpikeAlertSettings
): SpikeMetricSnapshot {
  const baselineAvgPerDay = baselineDays > 0 ? round1(baselineTotal / baselineDays) : 0;
  const thresholdFromAvg = baselineAvgPerDay > 0 ? Math.ceil(baselineAvgPerDay * settings.multiplier) : settings.minPosts;
  const thresholdCount = Math.max(settings.minPosts, thresholdFromAvg);
  const ratio =
    baselineAvgPerDay > 0
      ? round1(current24h / baselineAvgPerDay)
      : current24h > 0
        ? current24h
        : 0;
  const isSpiking =
    current24h >= settings.minPosts &&
    (baselineAvgPerDay > 0 ? current24h >= baselineAvgPerDay * settings.multiplier : current24h >= settings.minPosts);

  return {
    current24h,
    baselineTotal,
    baselineAvgPerDay,
    ratio,
    isSpiking,
    thresholdCount,
  };
}

function formatRatioText(metric: SpikeMetricSnapshot): string {
  if (metric.baselineAvgPerDay <= 0) {
    return `พบใหม่ ${metric.current24h} โพสต์ (ค่าเฉลี่ยเดิม 0/วัน)`;
  }
  return `พุ่งสูง ${metric.ratio.toFixed(1)} เท่า (${metric.current24h} โพสต์ เทียบเฉลี่ย ${metric.baselineAvgPerDay.toFixed(1)}/วัน)`;
}

export function detectSpikes(
  allPosts: FbPost[],
  rawSettings?: Partial<SpikeAlertSettings> | null,
  nowMs = Date.now()
): SpikeStatusResponse {
  const settings = normalizeSpikeSettings(rawSettings);
  const last24hStart = nowMs - DAY_MS;
  const maxBaselineStart = nowMs - 7 * DAY_MS;

  let earliestBaselineMs = Infinity;
  const recentPosts: FbPost[] = [];
  const baselinePosts: FbPost[] = [];

  for (const p of allPosts) {
    const t = Date.parse(p.postedAt);
    if (Number.isNaN(t) || t > nowMs + 3600 * 1000) continue;
    if (t >= last24hStart) {
      recentPosts.push(p);
    } else if (t >= maxBaselineStart) {
      baselinePosts.push(p);
      if (t < earliestBaselineMs) earliestBaselineMs = t;
    }
  }

  // Elapsed days before the last 24h window (1..6 within 7-day retention)
  const baselineDays =
    baselinePosts.length === 0 || !Number.isFinite(earliestBaselineMs)
      ? 0
      : Math.max(1, Math.min(6, Math.ceil((last24hStart - earliestBaselineMs) / DAY_MS)));

  const recentNegative = recentPosts.filter((p) => p.sentiment === 'Negative');
  const baselineNegative = baselinePosts.filter((p) => p.sentiment === 'Negative');
  const recentCrisis = recentPosts.filter((p) => p.isCrisis);
  const baselineCrisis = baselinePosts.filter((p) => p.isCrisis);

  const negative = evaluateMetric(recentNegative.length, baselineNegative.length, baselineDays, settings);
  const crisis = evaluateMetric(recentCrisis.length, baselineCrisis.length, baselineDays, settings);

  const events: SpikeEvent[] = [];

  if (negative.isSpiking) {
    const sample = recentNegative.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))[0];
    events.push({
      key: 'spike:overall:negative',
      scope: 'overall_negative',
      title: 'โพสต์เชิงลบพุ่งสูงผิดปกติ',
      summary: `โพสต์เชิงลบใน 24 ชม. ล่าสุด${formatRatioText(negative)}`,
      current24h: negative.current24h,
      baselineAvgPerDay: negative.baselineAvgPerDay,
      ratio: negative.ratio,
      severity: negative.ratio >= settings.multiplier * 1.5 || negative.current24h >= settings.minPosts * 2 ? 'critical' : 'high',
      samplePostUrl: toSafeHttpUrl(sample?.postUrl),
      samplePostsCount: recentNegative.length,
    });
  }

  if (crisis.isSpiking) {
    const sample = recentCrisis.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))[0];
    events.push({
      key: 'spike:overall:crisis',
      scope: 'overall_crisis',
      title: 'โพสต์วิกฤต (Crisis) พุ่งสูงผิดปกติ',
      summary: `โพสต์เข้าข่ายวิกฤตใน 24 ชม. ล่าสุด${formatRatioText(crisis)}`,
      current24h: crisis.current24h,
      baselineAvgPerDay: crisis.baselineAvgPerDay,
      ratio: crisis.ratio,
      severity: 'critical',
      samplePostUrl: toSafeHttpUrl(sample?.postUrl),
      samplePostsCount: recentCrisis.length,
    });
  }

  // Group-level negative/crisis spikes
  const recentComplaintPosts = recentPosts.filter((p) => p.sentiment === 'Negative' || p.isCrisis);
  const baselineComplaintPosts = baselinePosts.filter((p) => p.sentiment === 'Negative' || p.isCrisis);

  const groupRecent = new Map<string, { name: string; posts: FbPost[] }>();
  const groupBaseline = new Map<string, number>();
  for (const p of recentComplaintPosts) {
    const k = p.groupId.toLowerCase();
    const cur = groupRecent.get(k) ?? { name: p.groupName, posts: [] };
    cur.posts.push(p);
    groupRecent.set(k, cur);
  }
  for (const p of baselineComplaintPosts) {
    const k = p.groupId.toLowerCase();
    groupBaseline.set(k, (groupBaseline.get(k) || 0) + 1);
  }

  for (const [groupKey, entry] of groupRecent.entries()) {
    const metric = evaluateMetric(entry.posts.length, groupBaseline.get(groupKey) || 0, baselineDays, settings);
    if (!metric.isSpiking) continue;
    const sample = entry.posts.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))[0];
    events.push({
      key: `spike:group:${groupKey}`,
      scope: 'group',
      title: `กลุ่ม "${entry.name}" มีข้อร้องเรียนพุ่งสูง`,
      summary: `พบโพสต์เชิงลบ/วิกฤตในกลุ่ม "${entry.name}" ${formatRatioText(metric)}`,
      current24h: metric.current24h,
      baselineAvgPerDay: metric.baselineAvgPerDay,
      ratio: metric.ratio,
      severity: metric.ratio >= settings.multiplier * 1.5 ? 'critical' : 'high',
      groupName: entry.name,
      samplePostUrl: toSafeHttpUrl(sample?.postUrl),
      samplePostsCount: entry.posts.length,
    });
  }

  // Topic-level negative/crisis spikes
  for (const rule of PATTERN_TOPIC_RULES) {
    const matchTopic = (p: FbPost) => {
      const hay = `${p.postContent || ''} ${p.aiSummary || ''} ${(p.matchedTags || []).join(' ')}`.toLowerCase();
      return rule.terms.some((t) => hay.includes(t.toLowerCase()));
    };
    const rPosts = recentComplaintPosts.filter(matchTopic);
    if (rPosts.length < settings.minPosts) continue;
    const bCount = baselineComplaintPosts.filter(matchTopic).length;
    const metric = evaluateMetric(rPosts.length, bCount, baselineDays, settings);
    if (!metric.isSpiking) continue;
    const sample = rPosts.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))[0];
    events.push({
      key: `spike:topic:${rule.id}`,
      scope: 'topic',
      title: `หัวข้อ "${rule.label}" ถูกร้องเรียนพุ่งสูง`,
      summary: `หัวข้อ "${rule.label}" ${formatRatioText(metric)}`,
      current24h: metric.current24h,
      baselineAvgPerDay: metric.baselineAvgPerDay,
      ratio: metric.ratio,
      severity: metric.ratio >= settings.multiplier * 1.5 ? 'critical' : 'high',
      topicLabel: rule.label,
      samplePostUrl: toSafeHttpUrl(sample?.postUrl),
      samplePostsCount: rPosts.length,
    });
  }

  events.sort(
    (a, b) =>
      Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
      b.ratio - a.ratio ||
      b.current24h - a.current24h
  );

  return {
    settings,
    checkedAt: new Date(nowMs).toISOString(),
    baselineDays,
    hasActiveSpike: events.length > 0,
    negative,
    crisis,
    events: events.slice(0, 6),
  };
}
