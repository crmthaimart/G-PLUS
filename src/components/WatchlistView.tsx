import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flame,
  MessageSquare,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Share2,
  ThumbsUp,
} from 'lucide-react';
import { fetchWatchlist, updatePostWatchlist } from '../api';
import type { GroupType, WatchlistPostItem, WatchlistResponse } from '../types';

interface WatchlistViewProps {
  canEdit: boolean;
  syncCompletedTick?: number;
  onTriggerWatchlistSync?: (postId?: string, label?: string) => Promise<void> | void;
  isSyncRunning?: boolean;
  isSyncTriggering?: boolean;
  onWatchCountChange?: (count: number) => void;
}

const GROUP_TYPE_LABEL: Record<GroupType, string> = {
  company: 'กลุ่ม/เพจบริษัท',
  competitor: 'คู่แข่ง',
  community: 'ชุมชนทั่วไป',
};

const INTERVAL_OPTIONS = [5, 10, 15, 30];

function formatCountdown(nextCheckAt: string | null, dueNow: boolean): string {
  if (dueNow || !nextCheckAt) return 'ครบกำหนดรอบนี้';
  const diffSec = Math.max(0, Math.round((Date.parse(nextCheckAt) - Date.now()) / 1000));
  if (diffSec <= 30) return 'กำลังจะถึงรอบ (<1 นาที)';
  const mins = Math.ceil(diffSec / 60);
  return `อีก ~${mins} นาที`;
}

function CommentSparkline({ points }: { points: WatchlistPostItem['watchHistory'] }) {
  if (!points || points.length < 2) {
    return (
      <span className="text-[11px] text-slate-400">รอเก็บข้อมูลรอบถัดไปเพื่อสร้างกราฟความเคลื่อนไหว</span>
    );
  }
  const values = points.map((p) => p.comments);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const recent = points.slice(-16);

  return (
    <div className="flex items-end gap-0.5 h-6" title={`ประวัติ ${points.length} จุดข้อมูล`}>
      {recent.map((pt, idx) => {
        const pct = Math.max(18, Math.round(((pt.comments - min) / span) * 100));
        return (
          <div
            key={`${pt.recordedAt}-${idx}`}
            style={{ height: `${pct}%` }}
            title={`${new Date(pt.recordedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} · ${pt.comments} คอมเมนต์ / ${pt.likes} ไลก์`}
            className="w-1.5 rounded-t-xs bg-amber-500/80 hover:bg-amber-600 transition-colors"
          />
        );
      })}
    </div>
  );
}

export function WatchlistView({
  canEdit,
  syncCompletedTick = 0,
  onTriggerWatchlistSync,
  isSyncRunning = false,
  isSyncTriggering = false,
  onWatchCountChange,
}: WatchlistViewProps) {
  const [data, setData] = useState<WatchlistResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'info' | 'error'; message: string } | null>(null);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await fetchWatchlist(search, signal);
        setData(res);
        onWatchCountChange?.(res.summary.activeWatchCount);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setFeedback({
          type: 'error',
          message: err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูล Watchlist ได้',
        });
      } finally {
        setLoading(false);
      }
    },
    [search, onWatchCountChange]
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        void loadData(controller.signal);
      },
      search ? 250 : 0
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadData, syncCompletedTick, search]);

  const handleTogglePin = async (item: WatchlistPostItem, pin: boolean, interval = 5) => {
    setBusyId(item.id);
    setFeedback(null);
    try {
      await updatePostWatchlist(item.id, {
        isWatchlisted: pin,
        watchIntervalMinutes: interval,
      });
      await loadData();
      setFeedback({
        type: 'info',
        message: pin
          ? `ปักหมุดติดตาม "${item.groupName}" ทุก ${interval} นาทีแล้ว`
          : `ถอดหมุด "${item.groupName}" เรียบร้อย (สถานการณ์สงบ)`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'อัปเดตสถานะการติดตามไม่สำเร็จ',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleChangeInterval = async (item: WatchlistPostItem, minutes: number) => {
    setBusyId(item.id);
    setFeedback(null);
    try {
      await updatePostWatchlist(item.id, {
        isWatchlisted: true,
        watchIntervalMinutes: minutes,
      });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'เปลี่ยนความถี่ไม่สำเร็จ',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveNote = async (item: WatchlistPostItem) => {
    setBusyId(item.id);
    setFeedback(null);
    try {
      await updatePostWatchlist(item.id, {
        isWatchlisted: true,
        watchNote: noteDraft,
      });
      setEditingNoteId(null);
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'บันทึกโน้ตไม่สำเร็จ',
      });
    } finally {
      setBusyId(null);
    }
  };

  const watchlisted = data?.watchlisted ?? [];
  const trending = data?.trending ?? [];
  const summary = data?.summary;

  return (
    <div className="space-y-6">
      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">โพสต์ที่กำลังติดตาม</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold font-mono tabular-nums text-amber-600">
              {summary?.activeWatchCount ?? 0}
            </span>
            <Flame className="w-5 h-5 text-amber-500" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">ครบกำหนดดึงรอบนี้</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold font-mono tabular-nums text-blue-700">
              {summary?.dueNowCount ?? 0}
            </span>
            <Clock className="w-5 h-5 text-blue-500" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">คอมเมนต์เพิ่มหลังปักหมุด</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold font-mono tabular-nums text-emerald-700">
              +{summary?.totalNewCommentsSincePin ?? 0}
            </span>
            <MessageSquare className="w-5 h-5 text-emerald-600" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">เคสวิกฤต / เชิงลบที่ติดตาม</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold font-mono tabular-nums text-red-700">
              {summary?.crisisWatchCount ?? 0}
            </span>
            <AlertTriangle className="w-5 h-5 text-red-500" />
          </div>
        </div>
      </div>

      {/* Action Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาโพสต์ที่ติดตาม, โน้ตทีม, กลุ่ม, หรือชื่อผู้โพสต์..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && onTriggerWatchlistSync && watchlisted.length > 0 && (
            <button
              type="button"
              disabled={isSyncTriggering}
              onClick={() => void onTriggerWatchlistSync(undefined, `${watchlisted.length} โพสต์ที่ปักหมุด`)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncRunning ? 'animate-spin' : ''}`} />
              <span>อัปเดตโพสต์ที่ปักหมุดทันที</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 text-xs rounded-lg border ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-blue-50 border-blue-200 text-blue-800'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {/* Section 1: Active Watchlist */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Flame className="w-4 h-4 text-amber-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              โพสต์ที่กำลังเฝ้าระวัง ({watchlisted.length})
            </h2>
          </div>
          <span className="text-xs text-slate-500">
            Chrome Extension จะดึงอัปเดตคอมเมนต์และยอด Engagement อัตโนมัติตามรอบที่ตั้งไว้
          </span>
        </div>

        {loading && watchlisted.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">กำลังโหลดรายการติดตาม...</div>
        ) : watchlisted.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            ยังไม่มีโพสต์ที่ปักหมุดติดตาม กดปักหมุดจากรายการโพสต์ร้อนแรงด้านล่างหรือจากหน้า Dashboard ได้เลยครับ
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {watchlisted.map((item) => (
              <article key={item.id} className="p-5 space-y-3 hover:bg-slate-50/40 transition-colors">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-slate-900">{item.groupName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{GROUP_TYPE_LABEL[item.groupType]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {new Date(item.postedAt).toLocaleString('th-TH')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className={item.dueNow ? 'text-blue-700 font-medium' : 'text-slate-500'}>
                      {formatCountdown(item.nextCheckAt, item.dueNow)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {item.isCrisis && (
                      <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>วิกฤต</span>
                      </span>
                    )}
                    {item.sentiment === 'Negative' && !item.isCrisis && (
                      <span className="font-semibold text-red-600">เชิงลบ</span>
                    )}
                    {item.sentiment === 'Positive' && (
                      <span className="font-semibold text-emerald-700">เชิงบวก</span>
                    )}
                    {canEdit ? (
                      <select
                        value={item.watchIntervalMinutes}
                        disabled={busyId === item.id}
                        onChange={(e) => void handleChangeInterval(item, Number(e.target.value))}
                        className="px-2 py-1 text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded-md focus:outline-none cursor-pointer"
                        aria-label="ความถี่ในการดึงอัปเดต"
                      >
                        {INTERVAL_OPTIONS.map((m) => (
                          <option key={m} value={m}>
                            ทุก {m} นาที
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-amber-800 font-medium">
                        ทุก {item.watchIntervalMinutes} นาที
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-xs text-slate-600">
                    ผู้โพสต์: <span className="font-medium text-slate-900">{item.authorName}</span>
                  </div>
                  <p className="text-sm text-slate-800 leading-relaxed line-clamp-3 whitespace-pre-line">
                    {item.postContent}
                  </p>
                </div>

                {/* Team note */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs">
                  {editingNoteId === item.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        placeholder="เช่น รอแอดมินตอบเคลม / แจ้งผู้จัดการสาขาแล้ว"
                        className="flex-1 min-w-[200px] px-2.5 py-1.5 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                      />
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void handleSaveNote(item)}
                        className="px-3 py-1.5 bg-slate-900 text-white rounded-md font-medium cursor-pointer"
                      >
                        บันทึก
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingNoteId(null)}
                        className="px-2.5 py-1.5 text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        ยกเลิก
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-600">
                        <span className="font-medium text-slate-800">โน้ตทีม: </span>
                        {item.watchNote || 'ยังไม่มีบันทึกเพิ่มเติม'}
                      </span>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteId(item.id);
                            setNoteDraft(item.watchNote || '');
                          }}
                          className="text-blue-700 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          แก้ไขโน้ต
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Metrics + Sparkline + Actions */}
                <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                  <div className="flex flex-wrap items-center gap-5">
                    <div className="flex items-center gap-4 text-xs font-mono tabular-nums text-slate-700">
                      <span className="inline-flex items-center gap-1">
                        <ThumbsUp className="w-3.5 h-3.5 text-slate-400" />
                        <span>{item.engagementMetrics.likes}</span>
                        {item.deltaLikes > 0 && (
                          <span className="text-emerald-700 font-semibold">(+{item.deltaLikes})</span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                        <span>
                          {item.capturedComments}/{item.engagementMetrics.comments}
                        </span>
                        {item.deltaComments > 0 && (
                          <span className="text-emerald-700 font-semibold">(+{item.deltaComments})</span>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Share2 className="w-3.5 h-3.5 text-slate-400" />
                        <span>{item.engagementMetrics.shares}</span>
                        {item.deltaShares > 0 && (
                          <span className="text-emerald-700 font-semibold">(+{item.deltaShares})</span>
                        )}
                      </span>
                    </div>
                    <CommentSparkline points={item.watchHistory} />
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    {item.watchLastCheckedAt && (
                      <span className="text-slate-400 font-mono">
                        ตรวจล่าสุด{' '}
                        {new Date(item.watchLastCheckedAt).toLocaleTimeString('th-TH', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    )}
                    {canEdit && onTriggerWatchlistSync && (
                      <button
                        type="button"
                        disabled={isSyncTriggering}
                        onClick={() => void onTriggerWatchlistSync(item.postId, item.groupName)}
                        className="inline-flex items-center gap-1 text-amber-700 hover:text-amber-900 font-medium cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>อัปเดตทันที</span>
                      </button>
                    )}
                    <a
                      href={item.postUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-slate-800 hover:text-blue-700 font-medium"
                    >
                      <span>ดูโพสต์</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                    {canEdit && (
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void handleTogglePin(item, false)}
                        className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-900 font-medium cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>สถานการณ์สงบ (ถอดหมุด)</span>
                      </button>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Section 2: Trending Auto-Detected Posts */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Pin className="w-4 h-4 text-slate-700" />
            <h2 className="text-sm font-semibold text-slate-900">
              โพสต์กำลังร้อนแรง (แนะนำให้ปักหมุด)
            </h2>
          </div>
          <span className="text-xs text-slate-500">
            จัดอันดับจากความสดใหม่ ยอดคอมเมนต์/แชร์ และความเสี่ยงเชิงลบหรือคีย์เวิร์ดวิกฤต
          </span>
        </div>

        {trending.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">ไม่พบโพสต์แนะนำเพิ่มเติมในขณะนี้</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {trending.map((item) => (
              <div
                key={item.id}
                className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50/50 transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono font-semibold text-amber-700">
                      คะแนนร้อนแรง {item.trendingScore}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-slate-800">{item.groupName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{new Date(item.postedAt).toLocaleString('th-TH')}</span>
                    {item.isCrisis && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-red-700 font-semibold">คีย์เวิร์ดวิกฤต</span>
                      </>
                    )}
                    {!item.isCrisis && item.sentiment === 'Negative' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-red-600 font-semibold">เชิงลบ</span>
                      </>
                    )}
                  </div>
                  <p className="text-sm text-slate-800 line-clamp-2">{item.postContent}</p>
                  <div className="flex items-center gap-4 text-xs font-mono tabular-nums text-slate-500">
                    <span>{item.engagementMetrics.likes} ไลก์</span>
                    <span>{item.engagementMetrics.comments} คอมเมนต์</span>
                    <span>{item.engagementMetrics.shares} แชร์</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <a
                    href={item.postUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>ดูโพสต์</span>
                  </a>
                  {canEdit && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleTogglePin(item, true, 5)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      {busyId === item.id ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <PinOff className="w-3.5 h-3.5 rotate-45" />
                      )}
                      <span>ปักหมุดทุก 5 นาที</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
