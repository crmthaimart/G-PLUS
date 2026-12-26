import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  Repeat,
  Scale,
  ThumbsDown,
  ThumbsUp,
  TrendingUp,
} from 'lucide-react';
import { fetchInsights, fetchInsightsPatterns, fetchSpikeStatus } from '../api';
import { RepeatIssuesPanel } from './RepeatIssuesPanel';
import type { GroupType, InsightsResponse, PatternsResponse, SpikeStatusResponse, TopicInsight, TopicSamplePost } from '../types';

const RANGES = [
  { id: '3d', label: '3 วัน' },
  { id: '7d', label: '7 วัน' },
  { id: '14d', label: '14 วัน' },
];

const SEGMENT_FILTERS: Array<{ id: GroupType | 'all'; label: string }> = [
  { id: 'all', label: 'ทุกกลุ่มเป้าหมาย' },
  { id: 'company', label: 'แบรนด์เรา' },
  { id: 'competitor', label: 'คู่แข่ง' },
  { id: 'community', label: 'ชุมชน' },
];

const SEGMENT_STYLE: Record<GroupType, { bar: string; badge: string; dot: string; label: string }> = {
  company: {
    bar: 'bg-blue-600',
    badge: 'bg-blue-50 text-blue-700 border-blue-200',
    dot: 'bg-blue-600',
    label: 'แบรนด์เรา',
  },
  competitor: {
    bar: 'bg-amber-500',
    badge: 'bg-amber-50 text-amber-800 border-amber-200',
    dot: 'bg-amber-500',
    label: 'คู่แข่ง',
  },
  community: {
    bar: 'bg-slate-500',
    badge: 'bg-slate-100 text-slate-700 border-slate-200',
    dot: 'bg-slate-500',
    label: 'ชุมชน',
  },
};

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString('th-TH', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isSafeExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function SampleCard({ sample }: { sample: TopicSamplePost }) {
  const seg = SEGMENT_STYLE[sample.groupType] ?? SEGMENT_STYLE.community;
  return (
    <div className="p-3.5 rounded-lg border border-slate-200 bg-white space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className={`px-2 py-0.5 rounded border text-[11px] font-medium ${seg.badge}`}>
            {seg.label}
          </span>
          <span className="font-medium text-slate-800 truncate max-w-[200px]">
            {sample.groupName}
          </span>
          {sample.sourceKind === 'comment' && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px]">
              <MessageSquare className="w-3 h-3" />
              คอมเมนต์
            </span>
          )}
          {sample.isCrisis && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-50 border border-red-200 text-red-700 text-[11px] font-medium">
              <AlertTriangle className="w-3 h-3" />
              วิกฤต
            </span>
          )}
        </div>
        <span className="text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
          {formatDateTime(sample.postedAt)}
        </span>
      </div>

      <p className="text-sm text-slate-700 leading-relaxed break-words">
        {sample.snippet || '(ไม่มีข้อความ)'}
      </p>

      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 pt-1">
        <span className="truncate">
          โดย <span className="font-medium text-slate-700">{sample.authorName || 'ไม่ระบุชื่อ'}</span>
          {' · '}Engagement{' '}
          <span className="font-mono tabular-nums font-medium text-slate-700">
            {sample.engagementTotal.toLocaleString()}
          </span>
        </span>
        {isSafeExternalUrl(sample.postUrl) && (
          <a
            href={sample.postUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-800 font-medium shrink-0"
          >
            <span>เปิดโพสต์</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </div>
    </div>
  );
}

export function InsightsView({ syncCompletedTick = 0 }: { syncCompletedTick?: number }) {
  const [activeTab, setActiveTab] = useState<'overview' | 'patterns'>('overview');
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [patterns, setPatterns] = useState<PatternsResponse | null>(null);
  const [spikeStatus, setSpikeStatus] = useState<SpikeStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState('14d');
  const [groupType, setGroupType] = useState<GroupType | 'all'>('all');
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
  const [sampleTab, setSampleTab] = useState<'complaint' | 'praise'>('complaint');
  const [groupSort, setGroupSort] = useState<'posts' | 'negativeRate' | 'engagement'>('posts');

  const loadInsights = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const [res, patternRes, spikeRes] = await Promise.all([
        fetchInsights({ range, groupType, signal }),
        fetchInsightsPatterns({ range, groupType, signal }),
        fetchSpikeStatus(signal).catch(() => null),
      ]);
      setData(res);
      setPatterns(patternRes);
      if (spikeRes) setSpikeStatus(spikeRes);
      setSelectedTopicId((prev) => {
        if (prev && res.topics.some((t) => t.id === prev && t.totalMentions > 0)) {
          return prev;
        }
        const firstActive = res.topics.find((t) => t.totalMentions > 0);
        return firstActive?.id ?? null;
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูลเปรียบเทียบคู่แข่งได้');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [range, groupType]);

  useEffect(() => {
    const ac = new AbortController();
    void loadInsights(ac.signal);
    return () => ac.abort();
  }, [loadInsights, syncCompletedTick]);

  const companySegment = useMemo(
    () => data?.segments.find((s) => s.type === 'company') ?? null,
    [data]
  );

  const selectedTopic: TopicInsight | null = useMemo(() => {
    if (!data || !selectedTopicId) return null;
    return data.topics.find((t) => t.id === selectedTopicId) ?? null;
  }, [data, selectedTopicId]);

  const sortedGroups = useMemo(() => {
    const list = [...(data?.groups ?? [])];
    if (groupSort === 'negativeRate') {
      return list.sort((a, b) => b.negativeRate - a.negativeRate || b.negativeCount - a.negativeCount);
    }
    if (groupSort === 'engagement') {
      return list.sort((a, b) => b.totalEngagement - a.totalEngagement || b.postCount - a.postCount);
    }
    return list.sort((a, b) => b.postCount - a.postCount || b.negativeCount - a.negativeCount);
  }, [data, groupSort]);

  const maxWeeklyTotal = useMemo(
    () => Math.max(1, ...(data?.weeklyTrend.map((w) => w.totalCount) ?? [1])),
    [data]
  );

  const maxTopicMentions = useMemo(
    () => Math.max(1, ...(data?.topics.map((t) => t.totalMentions) ?? [1])),
    [data]
  );

  const activeSamples = useMemo(() => {
    if (!selectedTopic) return [];
    if (sampleTab === 'praise') return selectedTopic.praiseSamples;
    return selectedTopic.complaintSamples;
  }, [selectedTopic, sampleTab]);

  const handleSelectTopic = (topic: TopicInsight) => {
    setSelectedTopicId(topic.id);
    if (topic.negativeCount > 0) setSampleTab('complaint');
    else if (topic.positiveCount > 0) setSampleTab('praise');
    else setSampleTab('complaint');
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Scale className="w-5 h-5 text-slate-700" />
            <h2 className="text-lg font-semibold text-slate-900">
              เปรียบเทียบคู่แข่งและเจาะลึกคำชม-คำบ่น
            </h2>
          </div>
          <p className="text-xs text-slate-500">
            วิเคราะห์สัดส่วนการพูดถึง (Share of Voice) เทียบแบรนด์เรา คู่แข่ง และชุมชน พร้อมเจาะลึกหัวข้อคำชมและข้อร้องเรียน (เก็บข้อมูลย้อนหลังสูงสุด 14 วัน)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRange(r.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  range === r.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          <select
            value={groupType}
            onChange={(e) => setGroupType(e.target.value as GroupType | 'all')}
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
          >
            {SEGMENT_FILTERS.map((seg) => (
              <option key={seg.id} value={seg.id}>
                {seg.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void loadInsights()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {/* Live Spike Alert Banner */}
      {spikeStatus?.hasActiveSpike && spikeStatus.events.length > 0 && (
        <div className="p-4 rounded-xl border border-red-200 bg-red-50 flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-red-800">
              <Activity className="w-4 h-4 text-red-700" />
              <span>ตรวจพบความผิดปกติ (Spike Alert) ใน 24 ชั่วโมงล่าสุด</span>
            </div>
            <div className="space-y-0.5 text-xs text-red-700">
              {spikeStatus.events.slice(0, 3).map((ev) => (
                <div key={ev.key}>• <span className="font-semibold">{ev.title}:</span> {ev.summary}</div>
              ))}
            </div>
          </div>
          <span className="px-2.5 py-1 rounded-md bg-red-100 text-red-800 text-[11px] font-semibold shrink-0">
            {spikeStatus.events.length} สัญญาณเตือน
          </span>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
        <button
          type="button"
          onClick={() => setActiveTab('overview')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
            activeTab === 'overview'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Scale className="w-3.5 h-3.5" />
          <span>ภาพรวมคู่แข่ง & คำชม-บ่น</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('patterns')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
            activeTab === 'patterns'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Repeat className="w-3.5 h-3.5" />
          <span>ผู้โพสต์ซ้ำ & ปัญหาเชิงระบบ</span>
          {(patterns?.summary.repeatAuthorCount ?? 0) > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-mono tabular-nums text-[10px] font-semibold">
              {patterns?.summary.repeatAuthorCount}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'patterns' ? (
        <RepeatIssuesPanel data={patterns} />
      ) : (
      <>

      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
          <div className="text-xs font-medium text-slate-500">โพสต์ที่นำมาวิเคราะห์</div>
          <div className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {(data?.totalPosts ?? 0).toLocaleString()}
          </div>
          <div className="text-xs text-slate-500">
            วิเคราะห์ AI แล้ว{' '}
            <span className="font-mono tabular-nums font-medium text-slate-700">
              {(data?.totalAnalyzed ?? 0).toLocaleString()}
            </span>{' '}
            โพสต์ · วิกฤต{' '}
            <span className="font-mono tabular-nums font-medium text-red-700">
              {(data?.totalCrisis ?? 0).toLocaleString()}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
          <div className="text-xs font-medium text-slate-500">สัดส่วนพูดถึงแบรนด์เรา (SoV)</div>
          <div className="text-2xl font-semibold text-blue-700 font-mono tabular-nums">
            {(companySegment?.sharePercent ?? 0).toFixed(1)}%
          </div>
          <div className="text-xs text-slate-500">
            {(companySegment?.postCount ?? 0).toLocaleString()} จาก {(data?.totalAllSegmentsPosts ?? 0).toLocaleString()} โพสต์ทั้งหมด
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
          <div className="text-xs font-medium text-slate-500">Net Sentiment แบรนด์เรา</div>
          <div
            className={`text-2xl font-semibold font-mono tabular-nums ${
              (companySegment?.netSentiment ?? 0) > 0
                ? 'text-emerald-700'
                : (companySegment?.netSentiment ?? 0) < 0
                  ? 'text-red-700'
                  : 'text-slate-900'
            }`}
          >
            {(companySegment?.netSentiment ?? 0) > 0 ? '+' : ''}
            {companySegment?.netSentiment ?? 0}
          </div>
          <div className="text-xs text-slate-500">
            เชิงลบ{' '}
            <span className="font-mono tabular-nums font-medium text-slate-700">
              {(companySegment?.negativeRate ?? 0).toFixed(1)}%
            </span>{' '}
            · Engagement เฉลี่ย {(companySegment?.avgEngagement ?? 0).toFixed(1)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
          <div className="text-xs font-medium text-slate-500">หัวข้อร้องเรียนอันดับ 1</div>
          <div className="text-base font-semibold text-slate-900 truncate">
            {data?.topComplaintTopic?.label || 'ยังไม่พบข้อร้องเรียน'}
          </div>
          <div className="text-xs text-slate-500">
            {data?.topComplaintTopic ? (
              <>
                <span className="font-mono tabular-nums font-medium text-red-700">
                  {data.topComplaintTopic.count}
                </span>{' '}
                โพสต์ลบ ({data.topComplaintTopic.rate.toFixed(1)}%)
              </>
            ) : data?.topPraiseTopic ? (
              <>
                คำชมเด่น: <span className="text-emerald-700 font-medium">{data.topPraiseTopic.label}</span>
              </>
            ) : (
              'รอข้อมูลโพสต์และผลวิเคราะห์ AI'
            )}
          </div>
        </div>
      </div>

      {/* Share of Voice & Weekly Trend */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                สัดส่วนการพูดถึงและ Sentiment แยกตามกลุ่ม
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                เปรียบเทียบปริมาณโพสต์ อัตราเชิงบวก/ลบ และยอด Engagement ระหว่างแบรนด์เรา คู่แข่ง และชุมชน
              </p>
            </div>
          </div>

          <div className="space-y-4">
            {(data?.segments ?? []).map((seg) => {
              const style = SEGMENT_STYLE[seg.type];
              const analyzed = seg.positiveCount + seg.neutralCount + seg.negativeCount;
              const posPct = analyzed > 0 ? (seg.positiveCount / analyzed) * 100 : 0;
              const neuPct = analyzed > 0 ? (seg.neutralCount / analyzed) * 100 : 0;
              const negPct = analyzed > 0 ? (seg.negativeCount / analyzed) * 100 : 0;

              return (
                <div key={seg.type} className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`w-2.5 h-2.5 rounded-full ${style.dot}`} />
                      <span className="text-sm font-semibold text-slate-900">{seg.label}</span>
                      <span className="text-xs text-slate-500">
                        ({seg.groupCount} กลุ่มที่เปิดใช้งาน)
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
                      <span className="font-semibold text-slate-900">
                        {seg.postCount.toLocaleString()} โพสต์ ({seg.sharePercent.toFixed(1)}%)
                      </span>
                      <span
                        className={`font-semibold ${
                          seg.netSentiment > 0
                            ? 'text-emerald-700'
                            : seg.netSentiment < 0
                              ? 'text-red-700'
                              : 'text-slate-600'
                        }`}
                      >
                        Net {seg.netSentiment > 0 ? '+' : ''}
                        {seg.netSentiment}
                      </span>
                    </div>
                  </div>

                  {/* Sentiment split bar */}
                  <div className="h-2.5 rounded-full bg-slate-200 overflow-hidden flex">
                    {posPct > 0 && (
                      <div className="bg-emerald-500 h-full" style={{ width: `${posPct}%` }} title={`เชิงบวก ${seg.positiveCount}`} />
                    )}
                    {neuPct > 0 && (
                      <div className="bg-slate-400 h-full" style={{ width: `${neuPct}%` }} title={`เป็นกลาง ${seg.neutralCount}`} />
                    )}
                    {negPct > 0 && (
                      <div className="bg-red-500 h-full" style={{ width: `${negPct}%` }} title={`เชิงลบ ${seg.negativeCount}`} />
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                      <span className="text-emerald-700">บวก {seg.positiveCount}</span>
                      <span className="text-slate-600">กลาง {seg.neutralCount}</span>
                      <span className="text-red-700">ลบ {seg.negativeCount}</span>
                      {seg.pendingCount > 0 && (
                        <span className="text-slate-400">รอ AI {seg.pendingCount}</span>
                      )}
                    </div>
                    <div className="font-mono tabular-nums text-slate-500">
                      Eng รวม {seg.totalEngagement.toLocaleString()} (เฉลี่ย {seg.avgEngagement.toFixed(1)}/โพสต์)
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Weekly Comparison */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-slate-600" />
                <h3 className="text-sm font-semibold text-slate-900">แนวโน้มรายสัปดาห์</h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                เปรียบเทียบปริมาณโพสต์ตามกลุ่มเป้าหมาย (เวลาไทย)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" /> แบรนด์เรา
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" /> คู่แข่ง
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-slate-500" /> ชุมชน
            </span>
          </div>

          {!data || data.weeklyTrend.length === 0 ? (
            <div className="flex-1 min-h-[180px] flex items-center justify-center text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg">
              ยังไม่มีข้อมูลโพสต์ในช่วงเวลาที่เลือก
            </div>
          ) : (
            <div className="space-y-3 flex-1">
              {data.weeklyTrend.map((wk) => {
                const companyW = (wk.companyCount / maxWeeklyTotal) * 100;
                const compW = (wk.competitorCount / maxWeeklyTotal) * 100;
                const commW = (wk.communityCount / maxWeeklyTotal) * 100;
                return (
                  <div key={wk.weekKey} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 font-mono tabular-nums">
                        สัปดาห์ {wk.label}
                      </span>
                      <span className="text-slate-500 font-mono tabular-nums">
                        {wk.totalCount} โพสต์
                        {wk.negativeRate > 0 && (
                          <span className="text-red-700 ml-1.5">ลบ {wk.negativeRate.toFixed(0)}%</span>
                        )}
                      </span>
                    </div>
                    <div className="h-5 bg-slate-100 rounded-md overflow-hidden flex">
                      {companyW > 0 && (
                        <div
                          className="bg-blue-600 h-full"
                          style={{ width: `${companyW}%` }}
                          title={`แบรนด์เรา ${wk.companyCount}`}
                        />
                      )}
                      {compW > 0 && (
                        <div
                          className="bg-amber-500 h-full"
                          style={{ width: `${compW}%` }}
                          title={`คู่แข่ง ${wk.competitorCount}`}
                        />
                      )}
                      {commW > 0 && (
                        <div
                          className="bg-slate-500 h-full"
                          style={{ width: `${commW}%` }}
                          title={`ชุมชน ${wk.communityCount}`}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Topic Praise vs Complaint Matrix + Drill-Down */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              หัวข้อคำชม vs คำบ่น (คลิกเพื่อดูตัวอย่างโพสต์)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              จำแนกจากเนื้อหาโพสต์ คอมเมนต์ สรุป AI และแท็กคำสำคัญ
            </p>
          </div>

          <div className="space-y-2">
            {(data?.topics ?? []).map((topic) => {
              const selected = selectedTopicId === topic.id;
              const analyzed = topic.positiveCount + topic.neutralCount + topic.negativeCount;
              const posPct = analyzed > 0 ? (topic.positiveCount / analyzed) * 100 : 0;
              const neuPct = analyzed > 0 ? (topic.neutralCount / analyzed) * 100 : 0;
              const negPct = analyzed > 0 ? (topic.negativeCount / analyzed) * 100 : 0;
              const volPct = (topic.totalMentions / maxTopicMentions) * 100;

              return (
                <button
                  key={topic.id}
                  type="button"
                  onClick={() => handleSelectTopic(topic)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer space-y-2 ${
                    selected
                      ? 'border-blue-600 bg-blue-50/40'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 truncate">
                        {topic.label}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {topic.description}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                        {topic.totalMentions} โพสต์
                      </div>
                      <div className="flex items-center justify-end gap-2 text-[11px] font-mono tabular-nums">
                        <span className="text-emerald-700">+{topic.positiveCount}</span>
                        <span className="text-red-700">-{topic.negativeCount}</span>
                      </div>
                    </div>
                  </div>

                  {topic.totalMentions > 0 ? (
                    <div className="space-y-1">
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div className="h-full bg-slate-300 flex" style={{ width: `${Math.max(4, volPct)}%` }}>
                          {posPct > 0 && <div className="bg-emerald-500 h-full" style={{ width: `${posPct}%` }} />}
                          {neuPct > 0 && <div className="bg-slate-400 h-full" style={{ width: `${neuPct}%` }} />}
                          {negPct > 0 && <div className="bg-red-500 h-full" style={{ width: `${negPct}%` }} />}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 font-mono tabular-nums">
                        <span>แบรนด์เรา {topic.companyMentions}</span>
                        <span>คู่แข่ง {topic.competitorMentions}</span>
                        <span>ชุมชน {topic.communityMentions}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400">ยังไม่มีโพสต์ที่ตรงกับหัวข้อนี้</div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Drill-down Panel */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 flex flex-col space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900">
                {selectedTopic ? `ตัวอย่างจริง: ${selectedTopic.label}` : 'ตัวอย่างโพสต์คำชม / คำบ่น'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {selectedTopic
                  ? `พบ ${selectedTopic.totalMentions} โพสต์ (คำชม ${selectedTopic.positiveCount} · ข้อร้องเรียน ${selectedTopic.negativeCount})`
                  : 'คลิกเลือกหัวข้อทางด้านซ้ายเพื่อดูข้อความจริง'}
              </p>
            </div>

            {selectedTopic && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
                <button
                  type="button"
                  onClick={() => setSampleTab('complaint')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                    sampleTab === 'complaint'
                      ? 'bg-white text-red-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ThumbsDown className="w-3.5 h-3.5" />
                  <span>คำบ่น ({selectedTopic.complaintSamples.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSampleTab('praise')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                    sampleTab === 'praise'
                      ? 'bg-white text-emerald-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ThumbsUp className="w-3.5 h-3.5" />
                  <span>คำชม ({selectedTopic.praiseSamples.length})</span>
                </button>
              </div>
            )}
          </div>

          {!selectedTopic || selectedTopic.totalMentions === 0 ? (
            <div className="flex-1 min-h-[240px] flex items-center justify-center text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg text-center px-6">
              ยังไม่มีโพสต์ในช่วงเวลาที่เลือก เมื่อมีการดึงโพสต์และวิเคราะห์ AI แล้วระบบจะแสดงตัวอย่างคำชม-คำบ่นที่นี่ทันที
            </div>
          ) : activeSamples.length > 0 ? (
            <div className="space-y-3">
              {activeSamples.map((s) => (
                <SampleCard key={`${s.id}-${s.sourceKind}-${s.postedAt}`} sample={s} />
              ))}
            </div>
          ) : selectedTopic.otherSamples.length > 0 ? (
            <div className="space-y-3">
              <div className="text-xs text-slate-500">
                ไม่มีตัวอย่างที่จัดเป็น{sampleTab === 'praise' ? 'คำชม' : 'คำบ่น'}ชัดเจน แสดงโพสต์ที่เกี่ยวข้องแทน:
              </div>
              {selectedTopic.otherSamples.map((s) => (
                <SampleCard key={`${s.id}-${s.sourceKind}-${s.postedAt}`} sample={s} />
              ))}
            </div>
          ) : (
            <div className="flex-1 min-h-[180px] flex items-center justify-center text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg">
              ไม่พบตัวอย่างโพสต์ประเภทนี้ในหัวข้อ {selectedTopic.label}
            </div>
          )}

          {/* Top Matched Tags */}
          {data && data.topTags.length > 0 && (
            <div className="pt-3 border-t border-slate-200 space-y-2">
              <div className="text-xs font-semibold text-slate-700">แท็กคำสำคัญที่พบบ่อย</div>
              <div className="flex flex-wrap gap-2">
                {data.topTags.map((t) => (
                  <div
                    key={t.tag}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs"
                  >
                    <span className="font-medium text-slate-800">{t.tag}</span>
                    <span className="font-mono tabular-nums text-slate-500">{t.count}</span>
                    {t.negativeCount > 0 && (
                      <span className="font-mono tabular-nums text-red-700">-{t.negativeCount}</span>
                    )}
                    {t.positiveCount > 0 && (
                      <span className="font-mono tabular-nums text-emerald-700">+{t.positiveCount}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Group / Competitor Leaderboard */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              ตารางเปรียบเทียบรายกลุ่ม / เพจ ({sortedGroups.length} รายการ)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              เรียงลำดับตามปริมาณโพสต์ อัตราเชิงลบ หรือยอด Engagement เพื่อดูจุดเสี่ยงและจุดแข็งของแต่ละกลุ่ม
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
            <button
              type="button"
              onClick={() => setGroupSort('posts')}
              className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                groupSort === 'posts' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              โพสต์มากสุด
            </button>
            <button
              type="button"
              onClick={() => setGroupSort('negativeRate')}
              className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                groupSort === 'negativeRate' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              ลบสูงสุด
            </button>
            <button
              type="button"
              onClick={() => setGroupSort('engagement')}
              className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                groupSort === 'engagement' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Engagement
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="px-5 py-3 font-medium">กลุ่ม / เพจ</th>
                <th className="px-4 py-3 font-medium">ประเภท</th>
                <th className="px-4 py-3 font-medium text-right">โพสต์</th>
                <th className="px-4 py-3 font-medium text-right">บวก / กลาง / ลบ</th>
                <th className="px-4 py-3 font-medium text-right">อัตราเชิงลบ</th>
                <th className="px-4 py-3 font-medium text-right">Net</th>
                <th className="px-4 py-3 font-medium text-right">วิกฤต</th>
                <th className="px-5 py-3 font-medium text-right">Engagement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sortedGroups.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-xs text-slate-500">
                    ยังไม่มีข้อมูลกลุ่มที่มีโพสต์ในช่วงเวลาที่เลือก
                  </td>
                </tr>
              ) : (
                sortedGroups.map((g) => {
                  const style = SEGMENT_STYLE[g.groupType] ?? SEGMENT_STYLE.community;
                  return (
                    <tr key={g.groupId} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3 font-medium text-slate-900 max-w-[260px] truncate">
                        {g.groupName}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap ${style.badge}`}>
                          {style.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
                        {g.postCount.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-xs whitespace-nowrap">
                        <span className="text-emerald-700">{g.positiveCount}</span>
                        <span className="text-slate-400"> / </span>
                        <span className="text-slate-600">{g.neutralCount}</span>
                        <span className="text-slate-400"> / </span>
                        <span className="text-red-700">{g.negativeCount}</span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <span className={g.negativeRate >= 30 ? 'text-red-700 font-semibold' : 'text-slate-700'}>
                          {g.negativeRate.toFixed(1)}%
                        </span>
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums font-medium ${
                          g.netSentiment > 0
                            ? 'text-emerald-700'
                            : g.netSentiment < 0
                              ? 'text-red-700'
                              : 'text-slate-600'
                        }`}
                      >
                        {g.netSentiment > 0 ? '+' : ''}
                        {g.netSentiment}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <span className={g.crisisCount > 0 ? 'text-red-700 font-semibold' : 'text-slate-400'}>
                          {g.crisisCount}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-700">
                        {g.totalEngagement.toLocaleString()}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}
    </div>
  );
}
