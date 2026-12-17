import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, RefreshCw, TrendingUp } from 'lucide-react';
import { fetchDashboard } from '../api';
import type { DashboardMetrics, FbPost, GroupType } from '../types';

interface DayBucket {
  date: string;
  label: string;
  positive: number;
  neutral: number;
  negative: number;
  pending: number;
  crisis: number;
  total: number;
}

const RANGES = [
  { id: '7d', label: '7 วัน' },
  { id: '15d', label: '15 วัน' },
  { id: '30d', label: '30 วัน' },
  { id: 'all', label: 'ทั้งหมด' },
];

const BKK_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function toDateKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  return BKK_DATE_FORMAT.format(d);
}

function dayLabel(key: string): string {
  const parts = key.split('-');
  if (parts.length !== 3) return key;
  return `${Number(parts[2])}/${Number(parts[1])}`;
}

function buildDateRange(range: string): string[] {
  let days = 7;
  if (range === '15d') days = 15;
  else if (range === '30d') days = 30;
  else if (range === 'all') return [];
  const nowMs = Date.now();
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    out.push(toDateKey(new Date(nowMs - i * 86400000)));
  }
  return Array.from(new Set(out));
}

export function TrendsView({ syncCompletedTick = 0 }: { syncCompletedTick?: number }) {
  const [posts, setPosts] = useState<FbPost[]>([]);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [groupOptions, setGroupOptions] = useState<Array<{ groupId: string; name: string; type: GroupType }>>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [range, setRange] = useState('7d');
  const [groupId, setGroupId] = useState('');

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setFeedback(null);
    try {
      const data = await fetchDashboard({
        range,
        groupId: groupId || undefined,
        lite: true,
        signal,
      });
      setPosts(data.posts);
      setMetrics(data.metrics);
      setGroupOptions(data.groupOptions);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setFeedback(err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูล Trend ได้');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [range, groupId]);

  useEffect(() => {
    const ac = new AbortController();
    void loadData(ac.signal);
    return () => ac.abort();
  }, [loadData, syncCompletedTick]);

  const sentimentSeries = useMemo<DayBucket[]>(() => {
    const map = new Map<string, DayBucket>();
    const ensure = (key: string) => {
      if (!map.has(key)) {
        map.set(key, {
          date: key,
          label: dayLabel(key),
          positive: 0,
          neutral: 0,
          negative: 0,
          pending: 0,
          crisis: 0,
          total: 0,
        });
      }
      return map.get(key)!;
    };

    for (const p of posts) {
      const key = toDateKey(p.postedAt);
      if (!key) continue;
      const b = ensure(key);
      b.total += 1;
      if (p.sentiment === 'Positive') b.positive += 1;
      else if (p.sentiment === 'Neutral') b.neutral += 1;
      else if (p.sentiment === 'Negative') b.negative += 1;
      else b.pending += 1;
      if (p.isCrisis) b.crisis += 1;
    }

    const requestedDays = buildDateRange(range);
    if (requestedDays.length > 0) {
      for (const key of requestedDays) ensure(key);
    }

    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [posts, range]);

  const maxSentimentTotal = useMemo(
    () => Math.max(1, ...sentimentSeries.map((d) => d.total)),
    [sentimentSeries]
  );

  const maxCrisis = useMemo(
    () => Math.max(1, ...sentimentSeries.map((d) => d.crisis)),
    [sentimentSeries]
  );

  const topKeywords = useMemo(() => metrics?.topTags ?? [], [metrics]);
  const maxKeyword = useMemo(
    () => Math.max(1, ...topKeywords.map((t) => t.count)),
    [topKeywords]
  );

  const topGroups = useMemo(() => metrics?.topGroups ?? [], [metrics]);
  const maxGroup = useMemo(
    () => Math.max(1, ...topGroups.map((g) => g.postCount)),
    [topGroups]
  );

  const totals = useMemo(() => {
    const analyzed = posts.filter((p) => p.sentiment !== null).length;
    const crisis = posts.filter((p) => p.isCrisis).length;
    const days = new Set(posts.map((p) => toDateKey(p.postedAt)).filter(Boolean)).size;
    return {
      posts: posts.length,
      analyzed,
      crisis,
      days: days || 1,
      avgPerDay: days > 0 ? (posts.length / days).toFixed(1) : '0.0',
    };
  }, [posts]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-slate-700" />
          <h2 className="text-lg font-semibold text-slate-900">Trend Analytics</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {RANGES.map((r) => (
              <button
                key={r.id}
                onClick={() => setRange(r.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  range === r.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          <select
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            className="px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
          >
            <option value="">ทุกกลุ่ม/เพจ</option>
            {groupOptions.map((g) => (
              <option key={g.groupId} value={g.groupId}>
                {g.name}
              </option>
            ))}
          </select>

          <button
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div className="px-4 py-3 text-xs rounded-lg border bg-red-50 border-red-200 text-red-800">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">โพสต์ในช่วงที่เลือก</div>
          <div className="mt-2 text-3xl font-bold tracking-tight font-mono tabular-nums text-slate-900">
            {totals.posts}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">วิเคราะห์แล้ว</div>
          <div className="mt-2 text-3xl font-bold tracking-tight font-mono tabular-nums text-slate-900">
            {totals.analyzed}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">ประเด็นวิกฤต</div>
          <div className="mt-2 text-3xl font-bold tracking-tight font-mono tabular-nums text-red-700">
            {totals.crisis}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">เฉลี่ยต่อวัน</div>
          <div className="mt-2 text-3xl font-bold tracking-tight font-mono tabular-nums text-slate-900">
            {totals.avgPerDay}
          </div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-slate-900">Sentiment ตามเวลา</h3>
          <div className="flex items-center gap-3 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" />บวก</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-slate-400" />กลาง</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-red-600" />ลบ</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-amber-400" />รอ</span>
          </div>
        </div>

        {loading ? (
          <div className="h-48 flex items-center justify-center text-xs text-slate-500">กำลังโหลด...</div>
        ) : sentimentSeries.length === 0 ? (
          <div className="h-48 flex items-center justify-center text-xs text-slate-500">ยังไม่มีข้อมูลในช่วงที่เลือก</div>
        ) : (
          <div className="flex items-end gap-1.5 h-48 overflow-x-auto pb-2">
            {sentimentSeries.map((d) => {
              const h = (d.total / maxSentimentTotal) * 100;
              const posH = d.total > 0 ? (d.positive / d.total) * h : 0;
              const neuH = d.total > 0 ? (d.neutral / d.total) * h : 0;
              const negH = d.total > 0 ? (d.negative / d.total) * h : 0;
              const penH = d.total > 0 ? (d.pending / d.total) * h : 0;
              return (
                <div
                  key={d.date}
                  className="flex flex-col items-center gap-1 min-w-[28px] h-full"
                  title={`${d.label}: ทั้งหมด ${d.total} (บวก ${d.positive} · กลาง ${d.neutral} · ลบ ${d.negative} · รอ ${d.pending})`}
                >
                  <div className="w-6 flex-1 bg-slate-100 rounded-t flex flex-col-reverse overflow-hidden">
                    <div style={{ height: `${posH}%` }} className="bg-emerald-600" />
                    <div style={{ height: `${neuH}%` }} className="bg-slate-400" />
                    <div style={{ height: `${negH}%` }} className="bg-red-600" />
                    <div style={{ height: `${penH}%` }} className="bg-amber-400" />
                  </div>
                  <span className="text-[10px] text-slate-500 font-mono shrink-0">{d.label}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-4">Crisis Timeline</h3>
        {loading ? (
          <div className="h-32 flex items-center justify-center text-xs text-slate-500">กำลังโหลด...</div>
        ) : sentimentSeries.every((d) => d.crisis === 0) ? (
          <div className="h-32 flex items-center justify-center text-xs text-slate-500">ไม่มีประเด็นวิกฤตในช่วงที่เลือก</div>
        ) : (
          <div className="flex items-end gap-1.5 h-32 overflow-x-auto pb-2">
            {sentimentSeries.map((d) => {
              const h = (d.crisis / maxCrisis) * 100;
              return (
                <div
                  key={d.date}
                  className="flex flex-col items-center gap-1 min-w-[28px] h-full"
                  title={`${d.label}: วิกฤต ${d.crisis} โพสต์`}
                >
                  <div className="w-6 flex-1 bg-slate-100 rounded-t flex items-end">
                    <div style={{ height: `${h}%` }} className="w-full bg-red-600 rounded-t" />
                  </div>
                  <span className="text-[10px] text-slate-500 font-mono shrink-0">{d.label}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <BarChart3 className="w-4 h-4 text-slate-700" />
            <h3 className="text-sm font-semibold text-slate-900">Top Keywords</h3>
          </div>
          {topKeywords.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">ยังไม่พบแท็กคำสำคัญ</p>
          ) : (
            <div className="space-y-2">
              {topKeywords.map((t) => (
                <div key={t.tag} className="flex items-center gap-3">
                  <span className="text-xs text-slate-700 w-40 truncate">{t.tag}</span>
                  <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div style={{ width: `${(t.count / maxKeyword) * 100}%` }} className="h-full bg-blue-600 rounded-full" />
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-500 w-8 text-right">{t.count}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">Top Groups</h3>
          {topGroups.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">ยังไม่มีข้อมูลกลุ่ม</p>
          ) : (
            <div className="space-y-2">
              {topGroups.map((g) => (
                <div key={g.groupId} className="flex items-center gap-3">
                  <span className="text-xs text-slate-700 w-40 truncate" title={g.groupName}>
                    {g.groupName}
                  </span>
                  <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div style={{ width: `${(g.postCount / maxGroup) * 100}%` }} className="h-full bg-slate-700 rounded-full" />
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-500 w-12 text-right">
                    {g.postCount} โพสต์
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
