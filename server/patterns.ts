import type {
  FbPost,
  GroupType,
  PatternsResponse,
  RecurringIssueItem,
  RepeatAuthorItem,
  TopicSamplePost,
} from '../src/types.js';

export const PATTERN_TOPIC_RULES: Array<{ id: string; label: string; terms: string[] }> = [
  {
    id: 'price',
    label: 'ราคาและค่าธรรมเนียม',
    terms: ['ราคา', 'แพง', 'ถูก', 'ค่าคอม', 'ค่าธรรมเนียม', 'หักเปอร์เซ็นต์', 'คุ้ม', 'ต้นทุน', 'เรทราคา', 'commission', 'fee', 'price'],
  },
  {
    id: 'shipping',
    label: 'การจัดส่งและโลจิสติกส์',
    terms: ['ส่งช้า', 'ส่งไว', 'ขนส่ง', 'พัสดุ', 'ของถึง', 'ค้างส่ง', 'ตีกลับ', 'ตามของ', 'จัดส่ง', 'ส่งของ', 'kerry', 'flash', 'j&t', 'shipping', 'delivery'],
  },
  {
    id: 'finance',
    label: 'การเงินและถอนเงิน',
    terms: ['ถอนเงิน', 'โอนเงิน', 'จ่ายช้า', 'ยอดไม่เข้า', 'เงินค้าง', 'คืนเงิน', 'ตัดยอด', 'จ่ายเงิน', 'งวดจ่าย', 'บัญชีธนาคาร', 'สลิป', 'เงินไม่เข้า', 'refund', 'payout', 'withdraw'],
  },
  {
    id: 'quality',
    label: 'คุณภาพสินค้าและร้านค้า',
    terms: ['คุณภาพ', 'ตรงปก', 'ไม่ตรงปก', 'ของปลอม', 'ปลอม', 'พัง', 'ชำรุด', 'ของแท้', 'สินค้าเสีย', 'defect', 'fake'],
  },
  {
    id: 'service',
    label: 'บริการหลังการขาย / แอดมิน',
    terms: ['แอดมิน', 'ซัพพอร์ต', 'ติดต่อ', 'ตอบช้า', 'ตอบไว', 'บริการ', 'ช่วยเหลือ', 'แก้ปัญหา', 'เคลม', 'คอลเซ็นเตอร์', 'admin', 'support', 'service'],
  },
  {
    id: 'promo',
    label: 'โปรโมชั่น / Affiliate / ยอดขาย',
    terms: ['โปรโมชั่น', 'โปร', 'ส่วนลด', 'คูปอง', 'โค้ด', 'affiliate', 'แอฟฟิลิเอท', 'ครีเอเตอร์', 'ยอดขาย', 'ยอดตก', 'แคมเปญ', 'โบนัส', 'promo', 'voucher', 'campaign'],
  },
  {
    id: 'app',
    label: 'ระบบแอปและบัญชี',
    terms: ['แอปล่ม', 'ล่ม', 'เข้าไม่ได้', 'บั๊ก', 'ค้าง', 'ระบบพัง', 'ระบบล่ม', 'ระงับ', 'แบน', 'โดนแบน', 'ลงทะเบียน', 'ยืนยันตัวตน', 'สมัครไม่ได้', 'otp', 'login', 'bug', 'error'],
  },
  {
    id: 'trust',
    label: 'ความน่าเชื่อถือและความเสี่ยง',
    terms: ['โกง', 'หลอก', 'ผู้เสียหาย', 'ร้องเรียน', 'แจ้งความ', 'สคบ', 'มิจฉาชีพ', 'ไม่น่าเชื่อถือ', 'scam', 'fraud'],
  },
];

const PLACEHOLDER_AUTHORS = new Set([
  '',
  'สมาชิกกลุ่ม/เพจ facebook',
  'anonymous participant',
  'anonymous member',
  'ผู้ไม่ระบุชื่อ',
  'สมาชิกไม่ระบุตัวตน',
  'unknown',
  'facebook user',
]);

function toSafeHttpUrl(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function normalizeAuthorKey(name: string, url: string): string | null {
  const cleanName = (name || '').trim();
  if (PLACEHOLDER_AUTHORS.has(cleanName.toLowerCase())) {
    return null;
  }
  const safeUrl = toSafeHttpUrl(url);
  if (safeUrl) {
    try {
      const parsed = new URL(safeUrl);
      const userId = parsed.searchParams.get('id');
      if (userId) return `uid:${userId}`;
      const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
      if (cleanPath && cleanPath !== '/' && !cleanPath.startsWith('/groups/')) {
        return `path:${cleanPath}`;
      }
      const userMatch = cleanPath.match(/\/user\/([^/]+)/);
      if (userMatch) return `user:${userMatch[1]}`;
    } catch {
      // Fallback to name below
    }
  }
  return `name:${cleanName.toLowerCase()}`;
}

function buildSnippet(text: string, maxLen = 170): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen).trim()}…`;
}

function matchTopicsForText(text: string): string[] {
  const lower = text.toLowerCase();
  const matched: string[] = [];
  for (const rule of PATTERN_TOPIC_RULES) {
    if (rule.terms.some((term) => lower.includes(term.toLowerCase()))) {
      matched.push(rule.label);
    }
  }
  return matched;
}

export interface ComputePatternsOptions {
  range?: string;
  groupType?: string;
  minRepeats?: number;
  nowMs?: number;
}

export function computeRepeatAndRecurring(
  allPosts: FbPost[],
  options: ComputePatternsOptions = {}
): PatternsResponse {
  const rawRange = (options.range || '7d').trim();
  const range = rawRange === '3d' ? '3d' : rawRange === '1d' ? '1d' : '7d';
  const groupTypeFilter =
    options.groupType === 'company' ||
    options.groupType === 'competitor' ||
    options.groupType === 'community'
      ? options.groupType
      : 'all';
  const minRepeats = Math.max(2, Math.min(10, Math.round(options.minRepeats ?? 2)));
  const nowMs = options.nowMs ?? Date.now();

  let cutoffMs = 0;
  if (range === '1d') cutoffMs = nowMs - 1 * 24 * 3600 * 1000;
  else if (range === '3d') cutoffMs = nowMs - 3 * 24 * 3600 * 1000;
  else cutoffMs = nowMs - 7 * 24 * 3600 * 1000;

  const scopedPosts = allPosts.filter((p) => {
    const t = Date.parse(p.postedAt);
    if (Number.isNaN(t) || t < cutoffMs) return false;
    if (groupTypeFilter !== 'all' && p.groupType !== groupTypeFilter) return false;
    return true;
  });

  const totalByAuthor = new Map<string, number>();
  for (const p of scopedPosts) {
    const key = normalizeAuthorKey(p.authorName, p.authorUrl);
    if (!key) continue;
    totalByAuthor.set(key, (totalByAuthor.get(key) || 0) + 1);
  }

  const complaintPosts = scopedPosts.filter((p) => p.sentiment === 'Negative' || p.isCrisis);

  // 1. Repeat Authors
  const authorMap = new Map<
    string,
    {
      authorKey: string;
      authorName: string;
      authorUrl: string;
      complaintCount: number;
      crisisCount: number;
      firstSeenMs: number;
      lastSeenMs: number;
      groups: Map<string, { groupId: string; groupName: string; groupType: GroupType; count: number }>;
      topics: Map<string, number>;
      samples: TopicSamplePost[];
    }
  >();

  // 2. Recurring Issues (topics + matched tags)
  const issueMap = new Map<
    string,
    {
      id: string;
      label: string;
      kind: 'topic' | 'tag';
      complaintCount: number;
      crisisCount: number;
      companyCount: number;
      competitorCount: number;
      communityCount: number;
      authorCounts: Map<string, number>;
      groups: Set<string>;
      samples: TopicSamplePost[];
    }
  >();

  for (const p of complaintPosts) {
    const t = Date.parse(p.postedAt);
    const eng = (p.engagementMetrics?.likes || 0) + (p.engagementMetrics?.comments || 0) + (p.engagementMetrics?.shares || 0);
    const combinedText = `${p.postContent || ''} ${p.aiSummary || ''} ${(p.matchedTags || []).join(' ')}`;
    const matchedTopics = matchTopicsForText(combinedText);
    const safeUrl = toSafeHttpUrl(p.postUrl);

    const sample: TopicSamplePost = {
      id: p.id,
      postId: p.postId,
      groupName: p.groupName,
      groupType: p.groupType,
      authorName: p.authorName,
      postedAt: p.postedAt,
      snippet: buildSnippet(p.aiSummary || p.postContent || ''),
      sentiment: p.sentiment,
      isCrisis: p.isCrisis,
      engagementTotal: eng,
      postUrl: safeUrl,
      sourceKind: 'post',
    };

    const authorKey = normalizeAuthorKey(p.authorName, p.authorUrl);
    if (authorKey) {
      let entry = authorMap.get(authorKey);
      if (!entry) {
        entry = {
          authorKey,
          authorName: p.authorName.trim(),
          authorUrl: toSafeHttpUrl(p.authorUrl),
          complaintCount: 0,
          crisisCount: 0,
          firstSeenMs: t,
          lastSeenMs: t,
          groups: new Map(),
          topics: new Map(),
          samples: [],
        };
        authorMap.set(authorKey, entry);
      }
      entry.complaintCount += 1;
      if (p.isCrisis) entry.crisisCount += 1;
      if (!entry.authorUrl) entry.authorUrl = toSafeHttpUrl(p.authorUrl);
      if (t < entry.firstSeenMs) entry.firstSeenMs = t;
      if (t > entry.lastSeenMs) entry.lastSeenMs = t;

      const gKey = p.groupId.toLowerCase();
      const gRow = entry.groups.get(gKey) ?? {
        groupId: p.groupId,
        groupName: p.groupName,
        groupType: p.groupType,
        count: 0,
      };
      gRow.count += 1;
      entry.groups.set(gKey, gRow);

      for (const topicLabel of matchedTopics) {
        entry.topics.set(topicLabel, (entry.topics.get(topicLabel) || 0) + 1);
      }
      entry.samples.push(sample);
    }

    const issueKeys: Array<{ id: string; label: string; kind: 'topic' | 'tag' }> = [
      ...matchedTopics.map((label) => ({ id: `topic:${label}`, label, kind: 'topic' as const })),
      ...(p.matchedTags || [])
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0)
        .map((tag) => ({ id: `tag:${tag.toLowerCase()}`, label: tag, kind: 'tag' as const })),
    ];

    const distinctIssueIds = new Set<string>();
    for (const issue of issueKeys) {
      if (distinctIssueIds.has(issue.id)) continue;
      distinctIssueIds.add(issue.id);
      let row = issueMap.get(issue.id);
      if (!row) {
        row = {
          id: issue.id,
          label: issue.label,
          kind: issue.kind,
          complaintCount: 0,
          crisisCount: 0,
          companyCount: 0,
          competitorCount: 0,
          communityCount: 0,
          authorCounts: new Map(),
          groups: new Set(),
          samples: [],
        };
        issueMap.set(issue.id, row);
      }
      row.complaintCount += 1;
      if (p.isCrisis) row.crisisCount += 1;
      if (p.groupType === 'company') row.companyCount += 1;
      else if (p.groupType === 'competitor') row.competitorCount += 1;
      else row.communityCount += 1;
      row.groups.add(p.groupId.toLowerCase());
      const countAuthorKey = authorKey || `anon:${p.id}`;
      row.authorCounts.set(countAuthorKey, (row.authorCounts.get(countAuthorKey) || 0) + 1);
      row.samples.push(sample);
    }
  }

  const repeatAuthors: RepeatAuthorItem[] = Array.from(authorMap.values())
    .filter((a) => a.complaintCount >= minRepeats)
    .map((a) => {
      const groupList = Array.from(a.groups.values()).sort((x, y) => y.count - x.count);
      const topTopics = Array.from(a.topics.entries())
        .sort((x, y) => y[1] - x[1])
        .slice(0, 4)
        .map(([label, count]) => ({ label, count }));
      const samples = a.samples
        .sort((x, y) => Date.parse(y.postedAt) - Date.parse(x.postedAt))
        .slice(0, 4);

      return {
        authorKey: a.authorKey,
        authorName: a.authorName,
        authorUrl: a.authorUrl,
        totalPosts: totalByAuthor.get(a.authorKey) || a.complaintCount,
        complaintCount: a.complaintCount,
        crisisCount: a.crisisCount,
        groupCount: groupList.length,
        groups: groupList,
        topTopics,
        classification: (groupList.length >= 2 ? 'cross_group_repeat' : 'single_group_repeat') as RepeatAuthorItem['classification'],
        firstSeenAt: new Date(a.firstSeenMs).toISOString(),
        lastSeenAt: new Date(a.lastSeenMs).toISOString(),
        samples,
      };
    })
    .sort((a, b) => b.complaintCount - a.complaintCount || b.groupCount - a.groupCount || b.crisisCount - a.crisisCount);

  const recurringIssues: RecurringIssueItem[] = Array.from(issueMap.values())
    .filter((row) => row.complaintCount >= 2)
    .map((row) => {
      const authorVals = Array.from(row.authorCounts.values());
      const distinctAuthors = authorVals.length;
      const repeatAuthorsCount = authorVals.filter((c) => c >= 2).length;
      const maxAuthorPosts = authorVals.length > 0 ? Math.max(...authorVals) : 0;
      const topAuthorSharePercent =
        row.complaintCount > 0 ? Math.round((maxAuthorPosts / row.complaintCount) * 1000) / 10 : 0;

      let classification: RecurringIssueItem['classification'];
      if (distinctAuthors >= 3 && topAuthorSharePercent <= 50) {
        classification = 'systemic';
      } else if (distinctAuthors <= 2) {
        classification = 'individual';
      } else {
        classification = 'mixed';
      }

      const samples = row.samples
        .sort((x, y) => Number(y.isCrisis) - Number(x.isCrisis) || Date.parse(y.postedAt) - Date.parse(x.postedAt))
        .slice(0, 4);

      return {
        id: row.id,
        label: row.label,
        kind: row.kind,
        complaintCount: row.complaintCount,
        crisisCount: row.crisisCount,
        distinctAuthors,
        repeatAuthorsCount,
        groupCount: row.groups.size,
        topAuthorSharePercent,
        companyCount: row.companyCount,
        competitorCount: row.competitorCount,
        communityCount: row.communityCount,
        classification,
        samples,
      };
    })
    .sort((a, b) => b.complaintCount - a.complaintCount || b.distinctAuthors - a.distinctAuthors);

  return {
    range,
    groupType: groupTypeFilter,
    generatedAt: new Date(nowMs).toISOString(),
    summary: {
      totalComplaintPosts: complaintPosts.length,
      repeatAuthorCount: repeatAuthors.length,
      crossGroupRepeatAuthorCount: repeatAuthors.filter((a) => a.classification === 'cross_group_repeat').length,
      systemicIssueCount: recurringIssues.filter((i) => i.classification === 'systemic').length,
      individualIssueCount: recurringIssues.filter((i) => i.classification === 'individual').length,
    },
    repeatAuthors,
    recurringIssues,
  };
}
