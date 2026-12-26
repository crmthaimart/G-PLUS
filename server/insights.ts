import type {
  FbGroup,
  FbPost,
  GroupInsightRow,
  GroupType,
  InsightsResponse,
  KeywordRule,
  SegmentInsight,
  TagInsightRow,
  TopicInsight,
  TopicSamplePost,
  WeeklySegmentPoint,
} from '../src/types.js';

interface TopicRule {
  id: string;
  label: string;
  description: string;
  terms: string[];
}

const TOPIC_RULES: TopicRule[] = [
  {
    id: 'price',
    label: 'ราคาและค่าธรรมเนียม',
    description: 'ราคาสินค้า ค่าคอมมิชชั่น ค่าธรรมเนียม ความคุ้มค่า',
    terms: ['ราคา', 'แพง', 'ถูก', 'ค่าคอม', 'ค่าธรรมเนียม', 'หักเปอร์เซ็นต์', 'คุ้ม', 'เกินไป', 'ต้นทุน', 'เรทราคา', 'commission', 'fee', 'price'],
  },
  {
    id: 'shipping',
    label: 'การจัดส่งและโลจิสติกส์',
    description: 'ความเร็วขนส่ง พัสดุตกค้าง ตีกลับ ของเสียหายระหว่างส่ง',
    terms: ['ส่งช้า', 'ส่งไว', 'ขนส่ง', 'พัสดุ', 'ของถึง', 'ค้างส่ง', 'ตีกลับ', 'ตามของ', 'จัดส่ง', 'ส่งของ', 'kerry', 'flash', 'j&t', 'shipping', 'delivery'],
  },
  {
    id: 'finance',
    label: 'การเงินและถอนเงิน',
    description: 'การโอนเงิน ถอนเงิน ยอดไม่เข้า คืนเงิน ค่าปรับ เงินค้าง',
    terms: ['ถอนเงิน', 'โอนเงิน', 'จ่ายช้า', 'ยอดไม่เข้า', 'เงินค้าง', 'คืนเงิน', 'ตัดยอด', 'จ่ายเงิน', 'งวดจ่าย', 'บัญชีธนาคาร', 'สลิป', 'เงินไม่เข้า', 'refund', 'payout', 'withdraw'],
  },
  {
    id: 'quality',
    label: 'คุณภาพสินค้าและร้านค้า',
    description: 'ของปลอม ของพัง ตรงปกหรือไม่ คุณภาพสินค้าและรีวิว',
    terms: ['คุณภาพ', 'ตรงปก', 'ไม่ตรงปก', 'ของปลอม', 'ปลอม', 'พัง', 'ชำรุด', 'ดีมาก', 'ใช้ดี', 'แนะนำ', 'ของแท้', 'สินค้าดี', 'สินค้าเสีย', 'defect', 'fake'],
  },
  {
    id: 'service',
    label: 'บริการหลังการขาย / แอดมิน',
    description: 'ความเร็วตอบกลับแอดมิน ซัพพอร์ต การเคลมและแก้ปัญหา',
    terms: ['แอดมิน', 'ซัพพอร์ต', 'ติดต่อ', 'ตอบช้า', 'ตอบไว', 'บริการ', 'ช่วยเหลือ', 'แก้ปัญหา', 'เคลม', 'คอลเซ็นเตอร์', 'admin', 'support', 'service'],
  },
  {
    id: 'promo',
    label: 'โปรโมชั่น / Affiliate / ยอดขาย',
    description: 'คูปอง โค้ดส่วนลด ค่าคอมมิชชั่น แคมเปญ การเติบโตยอดขาย',
    terms: ['โปรโมชั่น', 'โปร', 'ส่วนลด', 'คูปอง', 'โค้ด', 'affiliate', 'แอฟฟิลิเอท', 'ครีเอเตอร์', 'ยอดขาย', 'ขายดี', 'ยอดตก', 'แคมเปญ', 'โบนัส', 'แจก', 'promo', 'voucher', 'campaign'],
  },
  {
    id: 'app',
    label: 'ระบบแอปและบัญชี',
    description: 'แอปล่ม เข้าสู่ระบบไม่ได้ บั๊ก บัญชีถูกระงับ/แบน ยืนยันตัวตน',
    terms: ['แอปล่ม', 'ล่ม', 'เข้าไม่ได้', 'บั๊ก', 'ค้าง', 'ระบบพัง', 'ระบบล่ม', 'ระงับ', 'แบน', 'โดนแบน', 'ลงทะเบียน', 'ยืนยันตัวตน', 'สมัครไม่ได้', 'otp', 'login', 'bug', 'error'],
  },
  {
    id: 'trust',
    label: 'ความน่าเชื่อถือและความเสี่ยง',
    description: 'ข้อร้องเรียน โกง หลอกลวง ผู้เสียหาย ความมั่นใจในแพลตฟอร์ม',
    terms: ['โกง', 'หลอก', 'ผู้เสียหาย', 'ร้องเรียน', 'แจ้งความ', 'สคบ', 'มิจฉาชีพ', 'ไม่น่าเชื่อถือ', 'เชื่อถือ', 'มั่นใจ', 'ปลอดภัย', 'โปร่งใส', 'scam', 'fraud'],
  },
];

const SEGMENT_LABELS: Record<GroupType, string> = {
  company: 'แบรนด์เรา',
  competitor: 'คู่แข่ง',
  community: 'ชุมชน / เสียงตลาด',
};

const BKK_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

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

function getBangkokDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return BKK_DATE_FORMAT.format(d);
}

/** Returns Monday date key (YYYY-MM-DD) in Asia/Bangkok for weekly buckets. */
function getWeekStartKey(iso: string): string {
  const dateKey = getBangkokDateKey(iso);
  if (!dateKey) return '';
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return '';
  const utc = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = utc.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  utc.setUTCDate(utc.getUTCDate() + diffToMonday);
  return utc.toISOString().slice(0, 10);
}

function formatWeekLabel(weekKey: string): string {
  const parts = weekKey.split('-');
  if (parts.length !== 3) return weekKey;
  return `${Number(parts[2])}/${Number(parts[1])}`;
}

function buildSnippet(text: string, maxLen = 180): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen).trim()}…`;
}

function calcNetSentiment(positive: number, negative: number, analyzed: number): number {
  if (analyzed <= 0) return 0;
  return Math.round(((positive - negative) / analyzed) * 100);
}

function calcRate(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

export interface ComputeInsightsOptions {
  range?: string;
  groupType?: string;
  nowMs?: number;
}

export function computeInsights(
  allPosts: FbPost[],
  allGroups: FbGroup[],
  allKeywords: KeywordRule[],
  options: ComputeInsightsOptions = {}
): InsightsResponse {
  const range = (options.range || '30d').trim();
  const groupTypeFilter =
    options.groupType === 'company' ||
    options.groupType === 'competitor' ||
    options.groupType === 'community'
      ? options.groupType
      : 'all';
  const nowMs = options.nowMs ?? Date.now();

  let cutoffMs = 0;
  if (range === '7d') cutoffMs = nowMs - 7 * 24 * 3600 * 1000;
  else if (range === '15d') cutoffMs = nowMs - 15 * 24 * 3600 * 1000;
  else if (range === '30d') cutoffMs = nowMs - 30 * 24 * 3600 * 1000;
  else if (range === '90d') cutoffMs = nowMs - 90 * 24 * 3600 * 1000;

  const timePosts = allPosts.filter((p) => {
    if (!cutoffMs) return true;
    const t = Date.parse(p.postedAt);
    return !Number.isNaN(t) && t >= cutoffMs;
  });

  // Segment comparison always uses all posts in the selected date window so share-of-voice stays meaningful.
  const groupCountsByType: Record<GroupType, number> = {
    company: 0,
    competitor: 0,
    community: 0,
  };
  for (const g of allGroups) {
    if (g.status === 'active') {
      groupCountsByType[g.type] += 1;
    }
  }

  const segmentBuckets: Record<GroupType, SegmentInsight> = {
    company: {
      type: 'company',
      label: SEGMENT_LABELS.company,
      groupCount: groupCountsByType.company,
      postCount: 0,
      sharePercent: 0,
      positiveCount: 0,
      neutralCount: 0,
      negativeCount: 0,
      pendingCount: 0,
      crisisCount: 0,
      netSentiment: 0,
      negativeRate: 0,
      totalLikes: 0,
      totalComments: 0,
      totalShares: 0,
      totalEngagement: 0,
      avgEngagement: 0,
    },
    competitor: {
      type: 'competitor',
      label: SEGMENT_LABELS.competitor,
      groupCount: groupCountsByType.competitor,
      postCount: 0,
      sharePercent: 0,
      positiveCount: 0,
      neutralCount: 0,
      negativeCount: 0,
      pendingCount: 0,
      crisisCount: 0,
      netSentiment: 0,
      negativeRate: 0,
      totalLikes: 0,
      totalComments: 0,
      totalShares: 0,
      totalEngagement: 0,
      avgEngagement: 0,
    },
    community: {
      type: 'community',
      label: SEGMENT_LABELS.community,
      groupCount: groupCountsByType.community,
      postCount: 0,
      sharePercent: 0,
      positiveCount: 0,
      neutralCount: 0,
      negativeCount: 0,
      pendingCount: 0,
      crisisCount: 0,
      netSentiment: 0,
      negativeRate: 0,
      totalLikes: 0,
      totalComments: 0,
      totalShares: 0,
      totalEngagement: 0,
      avgEngagement: 0,
    },
  };

  const weeklyMap = new Map<string, WeeklySegmentPoint>();
  const groupMap = new Map<string, GroupInsightRow>();

  for (const p of timePosts) {
    const seg = segmentBuckets[p.groupType] ?? segmentBuckets.community;
    const likes = p.engagementMetrics?.likes || 0;
    const comments = p.engagementMetrics?.comments || 0;
    const shares = p.engagementMetrics?.shares || 0;
    const eng = likes + comments + shares;

    seg.postCount += 1;
    seg.totalLikes += likes;
    seg.totalComments += comments;
    seg.totalShares += shares;
    seg.totalEngagement += eng;
    if (p.sentiment === 'Positive') seg.positiveCount += 1;
    else if (p.sentiment === 'Neutral') seg.neutralCount += 1;
    else if (p.sentiment === 'Negative') seg.negativeCount += 1;
    else seg.pendingCount += 1;
    if (p.isCrisis) seg.crisisCount += 1;

    const wk = getWeekStartKey(p.postedAt);
    if (wk) {
      let bucket = weeklyMap.get(wk);
      if (!bucket) {
        bucket = {
          weekKey: wk,
          label: formatWeekLabel(wk),
          companyCount: 0,
          competitorCount: 0,
          communityCount: 0,
          totalCount: 0,
          positiveCount: 0,
          neutralCount: 0,
          negativeCount: 0,
          negativeRate: 0,
        };
        weeklyMap.set(wk, bucket);
      }
      bucket.totalCount += 1;
      if (p.groupType === 'company') bucket.companyCount += 1;
      else if (p.groupType === 'competitor') bucket.competitorCount += 1;
      else bucket.communityCount += 1;
      if (p.sentiment === 'Positive') bucket.positiveCount += 1;
      else if (p.sentiment === 'Neutral') bucket.neutralCount += 1;
      else if (p.sentiment === 'Negative') bucket.negativeCount += 1;
    }

    const gKey = p.groupId.toLowerCase();
    let gRow = groupMap.get(gKey);
    if (!gRow) {
      gRow = {
        groupId: p.groupId,
        groupName: p.groupName,
        groupType: p.groupType,
        postCount: 0,
        positiveCount: 0,
        neutralCount: 0,
        negativeCount: 0,
        pendingCount: 0,
        crisisCount: 0,
        negativeRate: 0,
        netSentiment: 0,
        totalEngagement: 0,
        avgEngagement: 0,
      };
      groupMap.set(gKey, gRow);
    }
    gRow.postCount += 1;
    gRow.totalEngagement += eng;
    if (p.sentiment === 'Positive') gRow.positiveCount += 1;
    else if (p.sentiment === 'Neutral') gRow.neutralCount += 1;
    else if (p.sentiment === 'Negative') gRow.negativeCount += 1;
    else gRow.pendingCount += 1;
    if (p.isCrisis) gRow.crisisCount += 1;
  }

  const totalTimePosts = timePosts.length;
  const segments: SegmentInsight[] = (['company', 'competitor', 'community'] as GroupType[]).map((type) => {
    const seg = segmentBuckets[type];
    const analyzed = seg.positiveCount + seg.neutralCount + seg.negativeCount;
    seg.sharePercent = calcRate(seg.postCount, totalTimePosts);
    seg.netSentiment = calcNetSentiment(seg.positiveCount, seg.negativeCount, analyzed);
    seg.negativeRate = calcRate(seg.negativeCount, analyzed);
    seg.avgEngagement = seg.postCount > 0 ? Math.round((seg.totalEngagement / seg.postCount) * 10) / 10 : 0;
    return seg;
  });

  const weeklyTrend = Array.from(weeklyMap.values())
    .sort((a, b) => a.weekKey.localeCompare(b.weekKey))
    .map((wk) => {
      const analyzed = wk.positiveCount + wk.neutralCount + wk.negativeCount;
      wk.negativeRate = calcRate(wk.negativeCount, analyzed);
      return wk;
    });

  const groupRows = Array.from(groupMap.values())
    .filter((row) => groupTypeFilter === 'all' || row.groupType === groupTypeFilter)
    .map((row) => {
      const analyzed = row.positiveCount + row.neutralCount + row.negativeCount;
      row.negativeRate = calcRate(row.negativeCount, analyzed);
      row.netSentiment = calcNetSentiment(row.positiveCount, row.negativeCount, analyzed);
      row.avgEngagement = row.postCount > 0 ? Math.round((row.totalEngagement / row.postCount) * 10) / 10 : 0;
      return row;
    })
    .sort((a, b) => b.postCount - a.postCount || b.negativeCount - a.negativeCount);

  // Topics & tags respect the active segment filter so user can drill into Company vs Competitor vs Community.
  const scopedPosts =
    groupTypeFilter === 'all'
      ? timePosts
      : timePosts.filter((p) => p.groupType === groupTypeFilter);

  const topicAccum = new Map<
    string,
    {
      rule: TopicRule;
      totalMentions: number;
      positiveCount: number;
      neutralCount: number;
      negativeCount: number;
      pendingCount: number;
      crisisCount: number;
      companyMentions: number;
      competitorMentions: number;
      communityMentions: number;
      praiseSamples: TopicSamplePost[];
      complaintSamples: TopicSamplePost[];
      otherSamples: TopicSamplePost[];
    }
  >();

  for (const rule of TOPIC_RULES) {
    topicAccum.set(rule.id, {
      rule,
      totalMentions: 0,
      positiveCount: 0,
      neutralCount: 0,
      negativeCount: 0,
      pendingCount: 0,
      crisisCount: 0,
      companyMentions: 0,
      competitorMentions: 0,
      communityMentions: 0,
      praiseSamples: [],
      complaintSamples: [],
      otherSamples: [],
    });
  }

  const keywordCategoryByTag = new Map<string, string>();
  for (const kw of allKeywords) {
    if (kw.tagLabel) {
      keywordCategoryByTag.set(kw.tagLabel.trim().toLowerCase(), kw.category);
    }
  }

  const tagMap = new Map<string, TagInsightRow>();
  let totalAnalyzed = 0;
  let totalEngagement = 0;
  let totalCrisis = 0;

  for (const p of scopedPosts) {
    const likes = p.engagementMetrics?.likes || 0;
    const comments = p.engagementMetrics?.comments || 0;
    const shares = p.engagementMetrics?.shares || 0;
    const eng = likes + comments + shares;
    totalEngagement += eng;
    if (p.sentiment !== null) totalAnalyzed += 1;
    if (p.isCrisis) totalCrisis += 1;

    const commentsText = (p.comments || [])
      .slice(0, 60)
      .map((c) => c.content || '')
      .join(' ');
    const postText = `${p.postContent || ''} ${p.aiSummary || ''} ${(p.matchedTags || []).join(' ')}`.toLowerCase();
    const combinedText = `${postText} ${commentsText}`.toLowerCase();

    for (const acc of topicAccum.values()) {
      const matchedTerm = acc.rule.terms.find((term) => combinedText.includes(term.toLowerCase()));
      if (!matchedTerm) continue;

      acc.totalMentions += 1;
      if (p.groupType === 'company') acc.companyMentions += 1;
      else if (p.groupType === 'competitor') acc.competitorMentions += 1;
      else acc.communityMentions += 1;

      if (p.sentiment === 'Positive') acc.positiveCount += 1;
      else if (p.sentiment === 'Neutral') acc.neutralCount += 1;
      else if (p.sentiment === 'Negative') acc.negativeCount += 1;
      else acc.pendingCount += 1;
      if (p.isCrisis) acc.crisisCount += 1;

      const postHasTerm = postText.includes(matchedTerm.toLowerCase());
      const matchingComment = !postHasTerm
        ? (p.comments || []).find((c) => (c.content || '').toLowerCase().includes(matchedTerm.toLowerCase()))
        : undefined;

      const sample: TopicSamplePost = {
        id: p.id,
        postId: p.postId,
        groupName: p.groupName,
        groupType: p.groupType,
        authorName: matchingComment?.authorName || p.authorName,
        postedAt: matchingComment?.createdAt || p.postedAt,
        snippet: buildSnippet(matchingComment?.content || p.aiSummary || p.postContent || ''),
        sentiment: p.sentiment,
        isCrisis: p.isCrisis,
        engagementTotal: eng,
        postUrl: toSafeHttpUrl(p.postUrl),
        sourceKind: matchingComment ? 'comment' : 'post',
      };

      if (p.sentiment === 'Positive') {
        acc.praiseSamples.push(sample);
      } else if (p.sentiment === 'Negative' || p.isCrisis) {
        acc.complaintSamples.push(sample);
      } else {
        acc.otherSamples.push(sample);
      }
    }

    for (const rawTag of p.matchedTags || []) {
      const tag = rawTag.trim();
      if (!tag) continue;
      let tRow = tagMap.get(tag);
      if (!tRow) {
        tRow = {
          tag,
          category: keywordCategoryByTag.get(tag.toLowerCase()) || 'general',
          count: 0,
          positiveCount: 0,
          neutralCount: 0,
          negativeCount: 0,
          crisisCount: 0,
        };
        tagMap.set(tag, tRow);
      }
      tRow.count += 1;
      if (p.sentiment === 'Positive') tRow.positiveCount += 1;
      else if (p.sentiment === 'Neutral') tRow.neutralCount += 1;
      else if (p.sentiment === 'Negative') tRow.negativeCount += 1;
      if (p.isCrisis) tRow.crisisCount += 1;
    }
  }

  const sortSamples = (list: TopicSamplePost[]) =>
    list
      .sort((a, b) => Number(b.isCrisis) - Number(a.isCrisis) || b.engagementTotal - a.engagementTotal)
      .slice(0, 4);

  const topics: TopicInsight[] = Array.from(topicAccum.values())
    .map((acc) => {
      const analyzed = acc.positiveCount + acc.neutralCount + acc.negativeCount;
      return {
        id: acc.rule.id,
        label: acc.rule.label,
        description: acc.rule.description,
        totalMentions: acc.totalMentions,
        positiveCount: acc.positiveCount,
        neutralCount: acc.neutralCount,
        negativeCount: acc.negativeCount,
        pendingCount: acc.pendingCount,
        crisisCount: acc.crisisCount,
        praiseRate: calcRate(acc.positiveCount, analyzed),
        complaintRate: calcRate(acc.negativeCount, analyzed),
        netSentiment: calcNetSentiment(acc.positiveCount, acc.negativeCount, analyzed),
        companyMentions: acc.companyMentions,
        competitorMentions: acc.competitorMentions,
        communityMentions: acc.communityMentions,
        praiseSamples: sortSamples(acc.praiseSamples),
        complaintSamples: sortSamples(acc.complaintSamples),
        otherSamples: sortSamples(acc.otherSamples),
      };
    })
    .sort((a, b) => b.totalMentions - a.totalMentions || b.negativeCount - a.negativeCount);

  const topTags = Array.from(tagMap.values())
    .sort((a, b) => b.count - a.count || b.negativeCount - a.negativeCount)
    .slice(0, 12);

  const topComplaintTopic =
    topics
      .filter((t) => t.negativeCount > 0)
      .sort((a, b) => b.negativeCount - a.negativeCount || b.complaintRate - a.complaintRate)[0] || null;
  const topPraiseTopic =
    topics
      .filter((t) => t.positiveCount > 0)
      .sort((a, b) => b.positiveCount - a.positiveCount || b.praiseRate - a.praiseRate)[0] || null;

  return {
    range,
    groupType: groupTypeFilter,
    totalPosts: scopedPosts.length,
    totalAllSegmentsPosts: totalTimePosts,
    totalAnalyzed,
    totalEngagement,
    totalCrisis,
    generatedAt: new Date(nowMs).toISOString(),
    segments,
    weeklyTrend,
    topics,
    groups: groupRows,
    topTags,
    topComplaintTopic: topComplaintTopic
      ? { id: topComplaintTopic.id, label: topComplaintTopic.label, count: topComplaintTopic.negativeCount, rate: topComplaintTopic.complaintRate }
      : null,
    topPraiseTopic: topPraiseTopic
      ? { id: topPraiseTopic.id, label: topPraiseTopic.label, count: topPraiseTopic.positiveCount, rate: topPraiseTopic.praiseRate }
      : null,
  };
}
