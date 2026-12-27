import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flame,
  Grid3X3,
  MessageSquare,
  Radar,
  RefreshCw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { fetchMonitorOverview } from '../api';
import type {
  FastRisingPostItem,
  GroupCoverageRow,
  GroupHealthStatus,
  GroupType,
  HeatmapCell,
  MonitorOverviewResponse,
  SyncRangeFilter,
} from '../types';

interface MonitorViewProps {
  syncCompletedTick?: number;
  onTriggerSingleGroup?: (
    dbId: string,
    fbGroupId: string,
    groupName: string,
    filter?: SyncRangeFilter
  ) => Promise<void>;
  onTriggerPostSync?: (postIdOrDbId: string, label?: string) => Promise<void>;
  isSyncRunning?: boolean;
  isSyncTriggering?: boolean;
}

const SEGMENT_BADGE: Record<GroupType, { cls: string; label: string }> = {
  company: { cls: 'bg-blue-50 text-blue-700 border-blue-200', label: 'แบรนด์เรา' },
  competitor: { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: 'คู่แข่ง' },
  community: { cls: 'bg-slate-100 text-slate-700 border-slate-200', label: 'ชุมชน' },
};

const HEALTH_META: Record<GroupHealthStatus, { cls: string; label: string }> = {
  failed: { cls: 'bg-red-50 text-red-700 border-red-200', label: 'ดึงไม่สำเร็จ' },
  stale: { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: 'เงียบผิดปกติ' },
  incomplete: { cls: 'bg-orange-50 text-orange-800 border-orange-200', label: 'ข้อมูลไม่ครบ' },
  healthy: { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'ปกติ' },
  inactive: { cls: 'bg-slate-100 text-slate-500 border-slate-200', label: 'ปิดชั่วคราว' },
};

const HEAT_META: Record<FastRisingPostItem['heatLevel'], { cls: string; label: string }> = {
  critical: { cls: 'bg-red-50 text-red-700 border-red-200', label: 'วิกฤตพุ่งแรง' },
  hot: { cls: 'bg-orange-50 text-orange-800 border-orange-200', label: 'ร้อนแรง' },
  rising: { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: 'กำลังขึ้น' },
  watch: { cls: 'bg-slate-100 text-slate-700 border-slate-200', label: 'เฝ้าระวัง' },
};

const DAY_LABELS = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'ยังไม่เคย';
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

function formatAgeMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} นาทีที่แล้ว`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h < 24) return m > 0 ? `${h} ชม. ${m} นาทีที่แล้ว` : `${h} ชม. ที่แล้ว`;
  const d = Math.floor(h / 24);
  return `${d} วันที่แล้ว`;
}

function formatStaleDuration(minutes: number | null): string {
  if (minutes === null) return 'ยังไม่เคยดึง';
  if (minutes < 1) return 'เมื่อสักครู่';
  if (minutes < 60) return `${minutes} นาทีก่อน`;
  const h = Math.floor(minutes / 60);
  if (h < 24) return `${h} ชม. ก่อน`;
  return `${Math.floor(h / 24)} วันก่อน`;
}

function getHeatColor(value: number, max: number, mode: 'all' | 'negative'): string {
  if (value <= 0 || max <= 0) return 'bg-slate-100 text-transparent';
  const ratio = value / max;
  if (mode === 'negative') {
    if (ratio >= 0.75) return 'bg-red-600 text-white';
    if (ratio >= 0.5) return 'bg-red-500 text-white';
    if (ratio >= 0.25) return 'bg-red-300 text-red-950';
    return 'bg-red-100 text-red-800';
  }
  if (ratio >= 0.75) return 'bg-blue-700 text-white';
  if (ratio >= 0.5) return 'bg-blue-500 text-white';
  if (ratio >= 0.25) return 'bg-blue-300 text-blue-950';
  return 'bg-blue-100 text-blue-800';
}

export function MonitorView({
  syncCompletedTick = 0,
  onTriggerSingleGroup,
  onTriggerPostSync,
  isSyncRunning = false,
  isSyncTriggering = false,
}: MonitorViewProps) {
  const [activeTab, setActiveTab] = useState<'coverage' | 'rising' | 'heatmap'>('coverage');
  const [groupType, setGroupType] = useState<GroupType | 'all'>('all');
  const [heatmapRange, setHeatmapRange] = useState<'7d' | '14d'>('14d');
  const [heatmapMode, setHeatmapMode] = useState<'all' | 'negative'>('all');
  const [windowHours, setWindowHours] = useState<number>(48);
  const [healthFilter, setHealthFilter] = useState<'all' | 'attention' | GroupHealthStatus>('all');
  const [selectedCell, setSelectedCell] = useState<HeatmapCell | null>(null);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [busyPostId, setBusyPostId] = useState<string | null>(null);

  const [data, setData] = useState<MonitorOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchMonitorOverview({
        range: heatmapRange,
        groupType,
        windowHours,
        signal,
      });
      setData(res);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูล Monitor Center ได้');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [heatmapRange, groupType, windowHours]);

  useEffect(() => {
    const ac = new AbortController();
    void loadData(ac.signal);
    return () => ac.abort();
  }, [loadData, syncCompletedTick]);

  const filteredCoverage = useMemo(() => {
    const rows = data?.coverageRows ?? [];
    if (healthFilter === 'all') return rows;
    if (healthFilter === 'attention') {
      return rows.filter((r) => r.status === 'active' && r.healthStatus !== 'healthy');
    }
    return rows.filter((r) => r.healthStatus === healthFilter);
  }, [data, healthFilter]);

  const cellMap = useMemo(() => {
    const map = new Map<string, HeatmapCell>();
    for (const c of data?.heatmap.cells ?? []) {
      map.set(`${c.dayIndex}-${c.hour}`, c);
    }
    return map;
  }, [data]);

  const handleSyncGroup = async (row: GroupCoverageRow) => {
    if (!onTriggerSingleGroup) return;
    setBusyGroupId(row.dbId);
    try {
      await onTriggerSingleGroup(row.dbId, row.groupId, row.name);
    } finally {
      setBusyGroupId(null);
    }
  };

  const handleSyncPost = async (item: FastRisingPostItem) => {
    if (!onTriggerPostSync) return;
    setBusyPostId(item.id);
    try {
      await onTriggerPostSync(item.id, item.groupName);
    } finally {
      setBusyPostId(null);
    }
  };

  const attentionCount = data?.coverageSummary.attentionCount ?? 0;
  const criticalRisingCount = data?.fastRisingSummary.criticalCount ?? 0;
  const peakInfo = heatmapMode === 'negative' ? data?.heatmap.peakNegative : data?.heatmap.peakAll;
  const maxHeatVal =
    heatmapMode === 'negative' ? (data?.heatmap.maxNegative ?? 0) : (data?.heatmap.maxTotal ?? 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Radar className="w-5 h-5 text-slate-700" />
            <h2 className="text-lg font-semibold text-slate-900">
              ศูนย์ Monitor & สุขภาพกลุ่มเป้าหมาย
            </h2>
          </div>
          <p className="text-xs text-slate-500">
            ตรวจความครบถ้วนของข้อมูลรายกลุ่ม ติดตามโพสต์ที่กำลังพุ่งแรงเร็ว และดูช่วงเวลาโพสต์ร้อนแรง (เวลาประเทศไทย)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={groupType}
            onChange={(e) => setGroupType(e.target.value as GroupType | 'all')}
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
          >
            <option value="all">ทุกกลุ่มเป้าหมาย</option>
            <option value="company">แบรนด์เรา</option>
            <option value="competitor">คู่แข่ง</option>
            <option value="community">ชุมชน</option>
          </select>

          <button
            type="button"
            onClick={() => void loadData()}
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

      {/* Tabs */}
      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
        <button
          type="button"
          onClick={() => setActiveTab('coverage')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
            activeTab === 'coverage'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>ความครบถ้วนรายกลุ่ม</span>
          {attentionCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-mono tabular-nums text-[10px] font-semibold">
              {attentionCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('rising')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
            activeTab === 'rising'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Flame className="w-3.5 h-3.5" />
          <span>เรดาร์โพสต์พุ่งแรง</span>
          {criticalRisingCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-mono tabular-nums text-[10px] font-semibold">
              {criticalRisingCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('heatmap')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
            activeTab === 'heatmap'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Grid3X3 className="w-3.5 h-3.5" />
          <span>Heatmap เวลาโพสต์</span>
        </button>
      </div>

      {/* TAB 1: Group Coverage & Health */}
      {activeTab === 'coverage' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
              <div className="text-xs font-medium text-slate-500">กลุ่มที่เปิดใช้งาน / ปกติ</div>
              <div className="text-2xl font-semibold text-emerald-700 font-mono tabular-nums">
                {data?.coverageSummary.healthyCount ?? 0}
                <span className="text-base text-slate-400 font-normal">
                  {' '}
                  / {data?.coverageSummary.activeGroups ?? 0}
                </span>
              </div>
              <div className="text-xs text-slate-500">อัปเดตตรงเวลาและข้อมูลครบถ้วน</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
              <div className="text-xs font-medium text-slate-500">ดึงไม่สำเร็จ (Failed)</div>
              <div className="text-2xl font-semibold text-red-700 font-mono tabular-nums">
                {data?.coverageSummary.failedCount ?? 0}
              </div>
              <div className="text-xs text-slate-500">ควรรีเช็คและกดดึงซ่อมเฉพาะกลุ่ม</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
              <div className="text-xs font-medium text-slate-500">เงียบผิดปกติ (Stale)</div>
              <div className="text-2xl font-semibold text-amber-700 font-mono tabular-nums">
                {data?.coverageSummary.staleCount ?? 0}
              </div>
              <div className="text-xs text-slate-500">เกินรอบเวลาหรือยังไม่เคยดึงข้อมูล</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
              <div className="text-xs font-medium text-slate-500">คอมเมนต์ยังไม่ครบ</div>
              <div className="text-2xl font-semibold text-orange-700 font-mono tabular-nums">
                {data?.coverageSummary.totalIncompleteComments ?? 0}
              </div>
              <div className="text-xs text-slate-500">
                รอวิเคราะห์ AI{' '}
                <span className="font-mono tabular-nums font-medium text-slate-700">
                  {data?.coverageSummary.totalPendingAi ?? 0}
                </span>{' '}
                โพสต์
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
                {[
                  { id: 'all', label: `ทั้งหมด (${data?.coverageRows.length ?? 0})` },
                  { id: 'attention', label: `ต้องดูแล (${attentionCount})` },
                  { id: 'failed', label: `ล้มเหลว (${data?.coverageSummary.failedCount ?? 0})` },
                  { id: 'stale', label: `เงียบ (${data?.coverageSummary.staleCount ?? 0})` },
                  { id: 'incomplete', label: `ไม่ครบ (${data?.coverageSummary.incompleteCount ?? 0})` },
                  { id: 'healthy', label: `ปกติ (${data?.coverageSummary.healthyCount ?? 0})` },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setHealthFilter(opt.id as typeof healthFilter)}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer whitespace-nowrap ${
                      healthFilter === opt.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                แสดง {filteredCoverage.length} กลุ่ม
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    <th className="px-5 py-3 font-medium">กลุ่ม / เพจ</th>
                    <th className="px-4 py-3 font-medium">สถานะสุขภาพ</th>
                    <th className="px-4 py-3 font-medium">อัปเดตล่าสุด</th>
                    <th className="px-4 py-3 font-medium text-right">โพสต์ 24 ชม. / 14 วัน</th>
                    <th className="px-4 py-3 font-medium text-right">คอมเมนต์ไม่ครบ</th>
                    <th className="px-4 py-3 font-medium">หมายเหตุ / ปัญหา</th>
                    <th className="px-5 py-3 font-medium text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredCoverage.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-10 text-center text-xs text-slate-500">
                        ไม่พบกลุ่มเป้าหมายตามเงื่อนไขที่เลือก
                      </td>
                    </tr>
                  ) : (
                    filteredCoverage.map((row) => {
                      const hMeta = HEALTH_META[row.healthStatus];
                      const sMeta = SEGMENT_BADGE[row.type];
                      const isRowBusy = busyGroupId === row.dbId;
                      return (
                        <tr key={row.dbId} className="hover:bg-slate-50/70 align-top">
                          <td className="px-5 py-3 min-w-[220px]">
                            <div className="font-medium text-slate-900">{row.name}</div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${sMeta.cls}`}>
                                {sMeta.label}
                              </span>
                              <span className="text-[11px] text-slate-400 font-mono">
                                ทุก {row.frequencyMinutes} นาที
                              </span>
                              {isSafeHttpUrl(row.url) && (
                                <a
                                  href={row.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-0.5 text-[11px] text-blue-700 hover:underline"
                                >
                                  ลิงก์ <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium ${hMeta.cls}`}>
                              {row.healthStatus === 'healthy' ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : row.healthStatus === 'inactive' ? (
                                <Clock className="w-3 h-3" />
                              ) : (
                                <AlertTriangle className="w-3 h-3" />
                              )}
                              {hMeta.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="text-xs font-mono tabular-nums text-slate-800">
                              {formatStaleDuration(row.minutesSinceLastScrape)}
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                              {formatDateTime(row.lastScrapedAt)}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs whitespace-nowrap">
                            <span className="font-semibold text-slate-900">{row.postsCount24h}</span>
                            <span className="text-slate-400"> / {row.postsCount14d}</span>
                            {row.negativeCount24h > 0 && (
                              <div className="text-[11px] text-red-700">ลบ {row.negativeCount24h}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs whitespace-nowrap">
                            <span
                              className={
                                row.incompleteCommentsCount > 0
                                  ? 'text-orange-700 font-semibold'
                                  : 'text-slate-400'
                              }
                            >
                              {row.incompleteCommentsCount}
                            </span>
                            {row.pendingAiCount > 0 && (
                              <div className="text-[11px] text-slate-500">รอ AI {row.pendingAiCount}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 max-w-[260px]">
                            {row.issues.length === 0 ? (
                              <span className="text-xs text-slate-400">
                                {row.status === 'active' ? 'เรียบร้อยดี' : 'ปิดการดึงข้อมูล'}
                              </span>
                            ) : (
                              <div className="space-y-0.5 text-xs text-slate-700">
                                {row.issues.map((iss, idx) => (
                                  <div key={idx} className="truncate" title={iss}>
                                    • {iss}
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            {row.status === 'active' && onTriggerSingleGroup && (
                              <button
                                type="button"
                                disabled={isRowBusy || isSyncRunning || isSyncTriggering}
                                onClick={() => void handleSyncGroup(row)}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 ${
                                  row.healthStatus === 'healthy'
                                    ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-50'
                                    : 'bg-slate-900 text-white hover:bg-slate-800'
                                }`}
                              >
                                <Wrench className="w-3 h-3" />
                                <span>
                                  {isRowBusy
                                    ? 'กำลังส่ง...'
                                    : row.healthStatus === 'healthy'
                                      ? 'ดึงใหม่'
                                      : 'ดึงซ่อม'}
                                </span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Fast-Rising Posts Radar */}
      {activeTab === 'rising' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 flex-1">
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-[11px] text-slate-500">โพสต์ในเรดาร์</div>
                <div className="text-xl font-semibold font-mono tabular-nums text-slate-900">
                  {data?.fastRisingSummary.totalTracked ?? 0}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-[11px] text-slate-500">วิกฤตพุ่งแรง</div>
                <div className="text-xl font-semibold font-mono tabular-nums text-red-700">
                  {data?.fastRisingSummary.criticalCount ?? 0}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-[11px] text-slate-500">ร้อนแรง (Hot)</div>
                <div className="text-xl font-semibold font-mono tabular-nums text-orange-700">
                  {data?.fastRisingSummary.hotCount ?? 0}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-[11px] text-slate-500">โพสต์ใหม่ใน 2 ชม. แรก</div>
                <div className="text-xl font-semibold font-mono tabular-nums text-blue-700">
                  {data?.fastRisingSummary.earlyWindowCount ?? 0}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
              {[
                { h: 6, label: '6 ชม.' },
                { h: 24, label: '24 ชม.' },
                { h: 48, label: '48 ชม.' },
                { h: 72, label: '72 ชม.' },
              ].map((opt) => (
                <button
                  key={opt.h}
                  type="button"
                  onClick={() => setWindowHours(opt.h)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                    windowHours === opt.h ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {!data || data.fastRising.length === 0 ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-xs text-slate-500">
              ยังไม่พบโพสต์ที่ยอดพุ่งแรงผิดปกติในช่วง {windowHours} ชั่วโมงล่าสุด
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {data.fastRising.map((item) => {
                const hMeta = HEAT_META[item.heatLevel];
                const sMeta = SEGMENT_BADGE[item.groupType];
                const missingComments = Math.max(0, item.comments - item.capturedComments);
                const busy = busyPostId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`bg-white border rounded-xl p-4 space-y-3 ${
                      item.heatLevel === 'critical' ? 'border-red-200' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${hMeta.cls}`}>
                          {hMeta.label}
                        </span>
                        {item.isEarlyWindow && (
                          <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-medium">
                            2 ชม. แรก
                          </span>
                        )}
                        <span className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${sMeta.cls}`}>
                          {sMeta.label}
                        </span>
                        <span className="text-xs font-medium text-slate-700 truncate max-w-[180px]">
                          {item.groupName}
                        </span>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                          {item.velocityPerHour.toFixed(1)} คะแนน/ชม.
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                          {formatAgeMinutes(item.ageMinutes)}
                        </div>
                      </div>
                    </div>

                    <p className="text-sm text-slate-800 leading-relaxed break-words">
                      {item.snippet || '(ไม่มีข้อความ)'}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
                      <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                        <span>ถูกใจ {item.likes}</span>
                        <span>คอมเมนต์ {item.comments}</span>
                        <span>แชร์ {item.shares}</span>
                        {missingComments > 0 && (
                          <span className="text-orange-700 font-medium">
                            (ขาด {missingComments})
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {onTriggerPostSync && (
                          <button
                            type="button"
                            disabled={busy || isSyncTriggering}
                            onClick={() => void handleSyncPost(item)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                          >
                            <MessageSquare className="w-3 h-3" />
                            <span>{busy ? 'กำลังส่ง...' : 'ดึงคอมเมนต์'}</span>
                          </button>
                        )}
                        {isSafeHttpUrl(item.postUrl) && (
                          <a
                            href={item.postUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-800 text-[11px] font-medium"
                          >
                            <span>เปิดโพสต์</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Activity Heatmap (Day x Hour) */}
      {activeTab === 'heatmap' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1">
              <div className="text-xs font-medium text-slate-500">
                ช่วงเวลาพีค ({heatmapMode === 'negative' ? 'เชิงลบ / วิกฤต' : 'โพสต์ทั้งหมด'})
              </div>
              <div className="text-xl font-semibold text-slate-900 font-mono tabular-nums">
                {peakInfo
                  ? `${peakInfo.dayLabel} ${String(peakInfo.hour).padStart(2, '0')}:00 น.`
                  : 'ยังไม่มีข้อมูล'}
              </div>
              <div className="text-xs text-slate-500">
                {peakInfo ? `${peakInfo.count} โพสต์ในช่วงชั่วโมงนี้` : 'รอข้อมูลโพสต์ในระบบ'}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1">
              <div className="text-xs font-medium text-slate-500">โพสต์ทั้งหมดในแผนที่</div>
              <div className="text-xl font-semibold text-blue-700 font-mono tabular-nums">
                {(data?.heatmap.totalPosts ?? 0).toLocaleString()}
              </div>
              <div className="text-xs text-slate-500">ช่วง {heatmapRange === '7d' ? '7 วัน' : '14 วัน'} ล่าสุด (เวลาไทย)</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1">
              <div className="text-xs font-medium text-slate-500">โพสต์เชิงลบ / วิกฤต</div>
              <div className="text-xl font-semibold text-red-700 font-mono tabular-nums">
                {(data?.heatmap.negativePosts ?? 0).toLocaleString()}
              </div>
              <div className="text-xs text-slate-500">คลิกหรือชี้แต่ละช่องเพื่อดูตัวเลขรายชั่วโมง</div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  แผนที่ความร้อนช่วงเวลาโพสต์ (วันจันทร์–อาทิตย์ × 00:00–23:00 น.)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  ใช้จัดช่วงเวลาเฝ้าระวังและตั้งรอบดึงข้อมูลให้ตรงกับเวลาที่คนพูดถึงมากที่สุด
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
                  <button
                    type="button"
                    onClick={() => setHeatmapMode('all')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      heatmapMode === 'all' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    ทั้งหมด
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeatmapMode('negative')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      heatmapMode === 'negative' ? 'bg-white text-red-700 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    เชิงลบ / วิกฤต
                  </button>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
                  {(['7d', '14d'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setHeatmapRange(r)}
                      className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                        heatmapRange === r ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      {r === '7d' ? '7 วัน' : '14 วัน'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto pb-2">
              <div className="min-w-[740px] space-y-1.5">
                {/* Hour Headers */}
                <div className="grid grid-cols-[44px_repeat(24,minmax(0,1fr))] gap-1 text-[10px] font-mono text-slate-500 text-center">
                  <div />
                  {Array.from({ length: 24 }, (_, h) => (
                    <div key={h}>{String(h).padStart(2, '0')}</div>
                  ))}
                </div>

                {/* Day Rows */}
                {DAY_LABELS.map((dayLabel, dayIndex) => (
                  <div
                    key={dayLabel}
                    className="grid grid-cols-[44px_repeat(24,minmax(0,1fr))] gap-1 items-center"
                  >
                    <div className="text-xs font-medium text-slate-700 pr-1 text-right">
                      {dayLabel}
                    </div>
                    {Array.from({ length: 24 }, (_, hour) => {
                      const cell = cellMap.get(`${dayIndex}-${hour}`);
                      const val = cell
                        ? heatmapMode === 'negative'
                          ? cell.negativeCount
                          : cell.totalCount
                        : 0;
                      const isSelected =
                        selectedCell?.dayIndex === dayIndex && selectedCell?.hour === hour;
                      return (
                        <button
                          key={hour}
                          type="button"
                          onClick={() => cell && setSelectedCell(cell)}
                          title={`${dayLabel} ${String(hour).padStart(2, '0')}:00 — ทั้งหมด ${cell?.totalCount ?? 0} / เชิงลบ ${cell?.negativeCount ?? 0}`}
                          className={`h-7 rounded text-[10px] font-mono tabular-nums font-semibold transition-transform hover:scale-105 cursor-pointer ${getHeatColor(
                            val,
                            maxHeatVal,
                            heatmapMode
                          )} ${isSelected ? 'ring-2 ring-slate-900' : ''}`}
                        >
                          {val > 0 ? val : ''}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            {selectedCell && (
              <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="font-semibold text-slate-900">
                  วัน{selectedCell.dayLabel} เวลา {String(selectedCell.hour).padStart(2, '0')}:00–
                  {String(selectedCell.hour).padStart(2, '0')}:59 น.
                </div>
                <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
                  <span className="text-slate-700">ทั้งหมด {selectedCell.totalCount}</span>
                  <span className="text-emerald-700">บวก {selectedCell.positiveCount}</span>
                  <span className="text-red-700">ลบ/วิกฤต {selectedCell.negativeCount}</span>
                  <span className="text-red-800 font-semibold">วิกฤต {selectedCell.crisisCount}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
