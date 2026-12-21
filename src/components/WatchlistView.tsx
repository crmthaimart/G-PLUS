import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  Flame,
  Image as ImageIcon,
  MessageSquare,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Share2,
  Smile,
  ThumbsUp,
  X,
} from 'lucide-react';
import { fetchPostComments, fetchWatchlist, updatePostWatchlist } from '../api';
import type {
  GroupType,
  PostComment,
  PostCommentsResponse,
  WatchlistPostItem,
  WatchlistResponse,
} from '../types';
import { filterDisplayMediaUrls, parseMediaDisplayUrl } from '../utils/mediaDisplay';

interface WatchlistViewProps {
  canEdit: boolean;
  syncCompletedTick?: number;
  onTriggerWatchlistSync?: (postId?: string, label?: string) => Promise<void> | void;
  onTriggerPostSync?: (postId: string, label?: string) => Promise<void> | void;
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

interface LightboxItem {
  url: string;
  kind: 'รูปภาพคอมเมนต์' | 'สติกเกอร์';
  caption: string;
}

function CommentMediaThumb({
  url,
  alt,
  isSticker = false,
  sizeClass = 'w-20 h-16',
  onOpen,
}: {
  url: string;
  alt: string;
  isSticker?: boolean;
  sizeClass?: string;
  onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const display = useMemo(() => parseMediaDisplayUrl(url), [url]);

  if (display.isJunk) return null;

  if (failed) {
    return (
      <div
        className={`${sizeClass} rounded-lg border border-slate-200 bg-slate-100 flex flex-col items-center justify-center text-slate-400 text-[10px] gap-1 shrink-0`}
      >
        {isSticker ? <Smile className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
        <span>{isSticker ? 'สติกเกอร์' : 'รูปภาพ'}</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      className={`block ${sizeClass} rounded-lg overflow-hidden border border-slate-200 ${
        isSticker ? 'bg-white p-1' : 'bg-slate-100'
      } hover:border-blue-500 transition-colors shrink-0 cursor-pointer`}
      title="คลิกเพื่อดูขนาดเต็ม"
    >
      {display.isSprite ? (
        <div className="relative w-full h-full overflow-hidden">
          <img
            src={display.cleanUrl}
            alt={alt}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className={`max-w-none block ${display.wClass} ${display.hClass} object-fill`}
          />
        </div>
      ) : (
        <img
          src={display.cleanUrl}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className={`w-full h-full ${isSticker ? 'object-contain' : 'object-cover'}`}
        />
      )}
    </button>
  );
}

function WatchlistCommentsPanel({
  item,
  entry,
  loading,
  error,
  canEdit,
  isSyncTriggering,
  onReload,
  onTriggerSync,
  onOpenLightbox,
}: {
  item: WatchlistPostItem;
  entry?: PostCommentsResponse;
  loading: boolean;
  error?: string;
  canEdit: boolean;
  isSyncTriggering: boolean;
  onReload: () => void;
  onTriggerSync?: (postId: string, label?: string) => Promise<void> | void;
  onOpenLightbox: (items: LightboxItem[], startIndex: number) => void;
}) {
  const [commentQuery, setCommentQuery] = useState('');
  const [onlyNewSincePin, setOnlyNewSincePin] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const comments = entry?.comments ?? item.comments ?? [];
  const watchStartedMs = item.isWatchlisted && item.watchStartedAt ? Date.parse(item.watchStartedAt) : 0;

  const isCommentNew = useCallback(
    (cmt: PostComment) => {
      if (!watchStartedMs || Number.isNaN(watchStartedMs)) return false;
      const seenMs = Date.parse(cmt.firstSeenAt || cmt.createdAt || '');
      return !Number.isNaN(seenMs) && seenMs >= watchStartedMs;
    },
    [watchStartedMs]
  );

  const newSincePinCount = useMemo(
    () => (watchStartedMs > 0 ? comments.filter(isCommentNew).length : 0),
    [comments, isCommentNew, watchStartedMs]
  );

  const filteredComments = useMemo(() => {
    const q = commentQuery.trim().toLowerCase();
    return comments.filter((cmt) => {
      if (onlyNewSincePin && !isCommentNew(cmt)) return false;
      if (!q) return true;
      return `${cmt.authorName} ${cmt.content || ''}`.toLowerCase().includes(q);
    });
  }, [comments, commentQuery, onlyNewSincePin, isCommentNew]);

  const visibleComments = !showAll && filteredComments.length > 25
    ? filteredComments.slice(0, 25)
    : filteredComments;

  return (
    <div className="pt-3 border-t border-slate-200 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[11px] text-slate-500">เรียงจากล่าสุดก่อน</span>
          {(entry?.expectedComments ?? item.engagementMetrics.comments) > comments.length && (
            <span className="text-[11px] text-slate-400">
              · ต้นทาง {entry?.expectedComments ?? item.engagementMetrics.comments} รายการ
            </span>
          )}
          {newSincePinCount > 0 && (
            <button
              type="button"
              onClick={() => setOnlyNewSincePin((v) => !v)}
              className={`text-[11px] font-medium cursor-pointer transition-colors ${
                onlyNewSincePin
                  ? 'text-amber-900 underline'
                  : 'text-amber-700 hover:text-amber-900'
              }`}
            >
              {onlyNewSincePin
                ? `แสดงเฉพาะใหม่หลังปักหมุด (${newSincePinCount}) · คลิกเพื่อดูทั้งหมด`
                : `· ใหม่หลังปักหมุด ${newSincePinCount} รายการ`}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={onReload}
          disabled={loading}
          className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          <span>รีโหลดคอมเมนต์</span>
        </button>
      </div>

      {comments.length > 5 && (
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={commentQuery}
            onChange={(e) => setCommentQuery(e.target.value)}
            placeholder="กรองความคิดเห็นด้วยชื่อผู้โพสต์หรือข้อความ..."
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
          />
        </div>
      )}

      {loading && !entry ? (
        <div className="py-5 text-center text-xs text-slate-500">กำลังโหลดความคิดเห็น...</div>
      ) : error ? (
        <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700 flex items-center justify-between gap-2">
          <span>ไม่สามารถโหลดความคิดเห็นได้: {error}</span>
          <button
            type="button"
            onClick={onReload}
            className="font-medium underline shrink-0 cursor-pointer"
          >
            ลองใหม่
          </button>
        </div>
      ) : comments.length === 0 ? (
        <div className="py-4 px-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
          <span>
            {item.engagementMetrics.comments > 0
              ? `ยังไม่มีข้อความคอมเมนต์ที่ดึงเก็บไว้ (ยอดบน Facebook ${item.engagementMetrics.comments} รายการ)`
              : 'โพสต์นี้ยังไม่มีความคิดเห็น'}
          </span>
          {canEdit && onTriggerSync && item.engagementMetrics.comments > 0 && (
            <button
              type="button"
              disabled={isSyncTriggering}
              onClick={() => void onTriggerSync(item.postId, item.groupName)}
              className="inline-flex items-center gap-1 text-amber-700 hover:text-amber-900 font-medium cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className="w-3 h-3" />
              <span>ดึงคอมเมนต์ทันที</span>
            </button>
          )}
        </div>
      ) : filteredComments.length === 0 ? (
        <div className="py-4 text-center text-xs text-slate-500">
          ไม่พบความคิดเห็นที่ตรงกับเงื่อนไขการกรอง
        </div>
      ) : (
        <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
          {visibleComments.map((cmt) => {
            const isNew = isCommentNew(cmt);
            const cleanMedia = filterDisplayMediaUrls(cmt.mediaUrls);
            const cleanStickers = filterDisplayMediaUrls(cmt.stickerUrls);
            const commentAssets: LightboxItem[] = [
              ...cleanMedia.map((url, idx) => ({
                url,
                kind: 'รูปภาพคอมเมนต์' as const,
                caption: `${cmt.authorName} · รูปภาพที่ ${idx + 1}`,
              })),
              ...cleanStickers.map((url, idx) => ({
                url,
                kind: 'สติกเกอร์' as const,
                caption: `${cmt.authorName} · ${cmt.stickerLabels?.[idx] || 'สติกเกอร์'}`,
              })),
            ];
            return (
              <div
                key={cmt.commentId}
                className={`py-2.5 px-3 rounded-lg border space-y-1.5 ${
                  isNew
                    ? 'bg-amber-50/60 border-amber-200'
                    : 'bg-slate-50 border-slate-200/80'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={cmt.authorUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-slate-900 hover:text-blue-700 hover:underline"
                    >
                      {cmt.authorName}
                    </a>
                    {isNew && (
                      <span className="text-[10px] font-semibold text-amber-800">
                        ใหม่หลังปักหมุด
                      </span>
                    )}
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-slate-400">
                    {new Date(cmt.createdAt).toLocaleString('th-TH')}
                  </span>
                </div>

                {cmt.content && (
                  <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                    {cmt.content}
                  </p>
                )}

                {(cleanMedia.length > 0 || cleanStickers.length > 0) && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {cleanMedia.map((url, idx) => (
                      <CommentMediaThumb
                        key={`${cmt.commentId}-img-${idx}`}
                        url={url}
                        alt={`รูปภาพคอมเมนต์ของ ${cmt.authorName}`}
                        sizeClass="w-20 h-16"
                        onOpen={() => onOpenLightbox(commentAssets, idx)}
                      />
                    ))}
                    {cleanStickers.map((url, idx) => (
                      <div key={`${cmt.commentId}-stk-${idx}`} className="flex flex-col items-center gap-1">
                        <CommentMediaThumb
                          url={url}
                          alt={cmt.stickerLabels?.[idx] || `สติกเกอร์ของ ${cmt.authorName}`}
                          isSticker
                          sizeClass="w-16 h-16"
                          onOpen={() => onOpenLightbox(commentAssets, cleanMedia.length + idx)}
                        />
                        <span className="text-[10px] text-slate-500">
                          {cmt.stickerLabels?.[idx] || 'สติกเกอร์'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {!showAll && filteredComments.length > 25 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="w-full py-2 text-xs font-medium text-blue-700 bg-blue-50/70 hover:bg-blue-100/80 border border-blue-200 rounded-lg transition-colors cursor-pointer"
            >
              แสดงความคิดเห็นเพิ่มเติม (อีก {filteredComments.length - 25} รายการ · ทั้งหมด{' '}
              {filteredComments.length})
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function WatchlistView({
  canEdit,
  syncCompletedTick = 0,
  onTriggerWatchlistSync,
  onTriggerPostSync,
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
  const [expandedCommentIds, setExpandedCommentIds] = useState<Record<string, boolean>>({});
  const expandedIdsRef = useRef<Record<string, boolean>>({});
  const [commentsCache, setCommentsCache] = useState<Record<string, PostCommentsResponse>>({});
  const [commentsLoading, setCommentsLoading] = useState<Record<string, boolean>>({});
  const [commentsError, setCommentsError] = useState<Record<string, string>>({});
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; index: number } | null>(null);

  useEffect(() => {
    expandedIdsRef.current = expandedCommentIds;
  }, [expandedCommentIds]);

  const loadCommentsForPost = useCallback(async (postDbId: string) => {
    setCommentsLoading((prev) => ({ ...prev, [postDbId]: true }));
    setCommentsError((prev) => {
      if (!prev[postDbId]) return prev;
      const next = { ...prev };
      delete next[postDbId];
      return next;
    });
    try {
      const res = await fetchPostComments(postDbId);
      setCommentsCache((prev) => ({ ...prev, [postDbId]: res }));
    } catch (err) {
      setCommentsError((prev) => ({
        ...prev,
        [postDbId]: err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการโหลดข้อมูล',
      }));
    } finally {
      setCommentsLoading((prev) => ({ ...prev, [postDbId]: false }));
    }
  }, []);

  const toggleComments = useCallback(
    (item: WatchlistPostItem) => {
      const currentComments = commentsCache[item.id]?.comments ?? item.comments ?? [];
      const currentlyOpen = expandedIdsRef.current[item.id] ?? currentComments.length <= 2;
      const nextOpen = !currentlyOpen;
      expandedIdsRef.current = { ...expandedIdsRef.current, [item.id]: nextOpen };
      setExpandedCommentIds((prev) => ({ ...prev, [item.id]: nextOpen }));
      if (nextOpen && !commentsCache[item.id] && !item.comments && !commentsLoading[item.id]) {
        void loadCommentsForPost(item.id);
      }
    },
    [commentsCache, commentsLoading, loadCommentsForPost]
  );

  const openLightbox = useCallback((items: LightboxItem[], startIndex: number) => {
    if (items.length === 0) return;
    setLightbox({ items, index: Math.max(0, Math.min(startIndex, items.length - 1)) });
  }, []);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null);
      if (e.key === 'ArrowRight') {
        setLightbox((prev) =>
          prev ? { ...prev, index: (prev.index + 1) % prev.items.length } : null
        );
      }
      if (e.key === 'ArrowLeft') {
        setLightbox((prev) =>
          prev ? { ...prev, index: (prev.index - 1 + prev.items.length) % prev.items.length } : null
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await fetchWatchlist(search, signal);
        setData(res);
        onWatchCountChange?.(res.summary.activeWatchCount);
        const visibleIds = new Set([
          ...res.watchlisted.map((i) => i.id),
          ...res.trending.map((i) => i.id),
        ]);
        const openIds = Object.keys(expandedIdsRef.current).filter(
          (id) => expandedIdsRef.current[id] && visibleIds.has(id)
        );
        if (openIds.length > 0) {
          for (const id of openIds) {
            void loadCommentsForPost(id);
          }
        }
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
    [search, onWatchCountChange, loadCommentsForPost]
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
            {watchlisted.map((item) => {
              const itemComments = commentsCache[item.id]?.comments ?? item.comments ?? [];
              const itemCommentCount = itemComments.length || item.capturedComments;
              const isExpanded = expandedCommentIds[item.id] ?? itemComments.length <= 2;
              return (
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

                {/* Latest comment preview */}
                {item.latestComment && !isExpanded && (
                  <button
                    type="button"
                    onClick={() => toggleComments(item)}
                    className="w-full text-left bg-slate-50/80 hover:bg-slate-100/80 border border-slate-200/80 rounded-lg px-3 py-2 text-xs transition-colors cursor-pointer"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-0.5">
                      <span className="font-medium text-slate-800">
                        คอมเมนต์ล่าสุด · {item.latestComment.authorName}
                      </span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-400">
                        {new Date(item.latestComment.createdAt).toLocaleString('th-TH')}
                      </span>
                    </div>
                    <p className="text-slate-600 line-clamp-2">
                      {item.latestComment.content ||
                        (item.latestComment.mediaCount > 0 || item.latestComment.stickerCount > 0
                          ? `[แนบ ${item.latestComment.mediaCount} รูปภาพ · ${item.latestComment.stickerCount} สติกเกอร์]`
                          : 'ไม่มีข้อความ')}
                    </p>
                  </button>
                )}

                {/* Inline comments toggle & thread (same as Dashboard) */}
                {(itemCommentCount > 0 || isExpanded) && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <button
                      type="button"
                      onClick={() => toggleComments(item)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                      <span>ความคิดเห็นที่ดึงได้ ({itemCommentCount} รายการ)</span>
                      {isExpanded ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {isExpanded && (
                      <WatchlistCommentsPanel
                        item={item}
                        entry={commentsCache[item.id]}
                        loading={Boolean(commentsLoading[item.id])}
                        error={commentsError[item.id]}
                        canEdit={canEdit}
                        isSyncTriggering={isSyncTriggering}
                        onReload={() => void loadCommentsForPost(item.id)}
                        onTriggerSync={onTriggerPostSync || onTriggerWatchlistSync}
                        onOpenLightbox={openLightbox}
                      />
                    )}
                  </div>
                )}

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
                      <button
                        type="button"
                        onClick={() => toggleComments(item)}
                        className="inline-flex items-center gap-1 hover:text-blue-700 cursor-pointer"
                        title="คลิกเพื่อเปิด/ปิดความคิดเห็นทั้งหมด"
                      >
                        <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                        <span className="underline decoration-slate-300 underline-offset-2">
                          {itemCommentCount}/{item.engagementMetrics.comments}
                        </span>
                        {item.deltaComments > 0 && (
                          <span className="text-emerald-700 font-semibold">(+{item.deltaComments})</span>
                        )}
                      </button>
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
                    {canEdit && (onTriggerPostSync || onTriggerWatchlistSync) && (
                      <button
                        type="button"
                        disabled={isSyncTriggering}
                        onClick={() =>
                          void (onTriggerPostSync || onTriggerWatchlistSync)?.(item.postId, item.groupName)
                        }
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
              );
            })}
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
            {trending.map((item) => {
              const itemComments = commentsCache[item.id]?.comments ?? item.comments ?? [];
              const itemCommentCount = itemComments.length || item.capturedComments;
              const isExpanded = expandedCommentIds[item.id] ?? itemComments.length <= 2;
              return (
              <div
                key={item.id}
                className="p-4 space-y-3 hover:bg-slate-50/50 transition-colors"
              >
                <div className="flex flex-wrap items-center justify-between gap-4">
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
                    <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums text-slate-500">
                      <span>{item.engagementMetrics.likes} ไลก์</span>
                      <button
                        type="button"
                        onClick={() => toggleComments(item)}
                        className="text-blue-700 hover:text-blue-900 underline decoration-blue-200 underline-offset-2 cursor-pointer"
                      >
                        {itemCommentCount}/{item.engagementMetrics.comments} คอมเมนต์
                      </button>
                      <span>{item.engagementMetrics.shares} แชร์</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleComments(item)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>
                        {isExpanded
                          ? 'ซ่อนคอมเมนต์'
                          : `ความคิดเห็น (${itemCommentCount})`}
                      </span>
                    </button>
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

                {isExpanded && (
                  <WatchlistCommentsPanel
                    item={item}
                    entry={commentsCache[item.id]}
                    loading={Boolean(commentsLoading[item.id])}
                    error={commentsError[item.id]}
                    canEdit={canEdit}
                    isSyncTriggering={isSyncTriggering}
                    onReload={() => void loadCommentsForPost(item.id)}
                    onTriggerSync={onTriggerPostSync}
                    onOpenLightbox={openLightbox}
                  />
                )}
              </div>
              );
            })}
          </div>
        )}
      </section>

      {lightbox && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
        >
          <button
            type="button"
            onClick={() => setLightbox(null)}
            className="absolute top-4 right-4 p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
            aria-label="ปิดภาพขนาดเต็ม"
          >
            <X className="w-5 h-5" />
          </button>

          {lightbox.items.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightbox((prev) =>
                    prev
                      ? { ...prev, index: (prev.index - 1 + prev.items.length) % prev.items.length }
                      : null
                  );
                }}
                className="absolute left-4 p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                aria-label="ภาพก่อนหน้า"
              >
                <ChevronLeft className="w-6 h-6" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightbox((prev) =>
                    prev ? { ...prev, index: (prev.index + 1) % prev.items.length } : null
                  );
                }}
                className="absolute right-4 p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                aria-label="ภาพถัดไป"
              >
                <ChevronRight className="w-6 h-6" />
              </button>
            </>
          )}

          <div
            className="max-w-4xl w-full flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={parseMediaDisplayUrl(lightbox.items[lightbox.index].url).cleanUrl}
              alt={lightbox.items[lightbox.index].caption}
              referrerPolicy="no-referrer"
              className="max-h-[80vh] w-auto object-contain rounded-lg bg-white/5"
            />
            <div className="text-center text-xs text-slate-200 space-y-0.5">
              <div className="font-medium">
                {lightbox.items[lightbox.index].kind} ({lightbox.index + 1}/{lightbox.items.length})
              </div>
              <div className="text-slate-300">{lightbox.items[lightbox.index].caption}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
