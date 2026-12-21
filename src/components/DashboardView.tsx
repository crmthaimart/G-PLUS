import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Flame,
  Image as ImageIcon,
  MessageSquare,
  MinusCircle,
  RefreshCw,
  Search,
  Share2,
  Smile,
  Sparkles,
  ThumbsUp,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  analyzePendingPosts,
  analyzePost,
  deletePost,
  fetchDashboard,
  updatePostMetrics,
  updatePostWatchlist,
} from '../api';
import type {
  DashboardMetrics,
  FbPost,
  GroupType,
  PostComment,
  SentimentLabel,
  SyncRangeFilter,
} from '../types';
import { exportPostsToCsv, exportPostsToExcel } from '../utils/exportData';
import { filterDisplayMediaUrls, parseMediaDisplayUrl } from '../utils/mediaDisplay';

interface DashboardViewProps {
  canEdit: boolean;
  syncCompletedTick?: number;
  onTriggerAllSync?: (filter?: SyncRangeFilter) => void;
  onTriggerPostSync?: (postId: string, label?: string) => Promise<void> | void;
  onFilterChange?: (filter: SyncRangeFilter) => void;
  isSyncRunning?: boolean;
  isSyncTriggering?: boolean;
  scraperWindowCount?: number;
  onWatchlistChanged?: () => void;
}

const GROUP_TYPE_LABEL: Record<GroupType, string> = {
  company: 'กลุ่ม/เพจของบริษัท',
  competitor: 'กลุ่มคู่แข่ง',
  community: 'กลุ่มชุมชนทั่วไป',
};

interface LightboxItem {
  url: string;
  kind: 'รูปภาพโพสต์' | 'รูปภาพคอมเมนต์' | 'สติกเกอร์';
  caption: string;
}

function formatAiError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return 'โควตา Gemini API (Free Tier) เต็มชั่วคราว — กรุณารอรีเซ็ต หรืออัปเกรดเป็น API Key แบบชำระเงินใน Settings > Secrets ของ AI Studio แล้วกดวิเคราะห์อีกครั้ง';
  }
  return raw;
}

function SentimentStatusText({
  sentiment,
  confidence,
}: {
  sentiment: SentimentLabel | null;
  confidence: number | null;
}) {
  if (sentiment === 'Positive') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0">
        <CheckCircle2 className="w-3.5 h-3.5" />
        <span>เชิงบวก (Positive)</span>
        {confidence !== null && (
          <span className="font-mono tabular-nums text-emerald-600/80">{confidence}%</span>
        )}
      </span>
    );
  }
  if (sentiment === 'Negative') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap shrink-0">
        <XCircle className="w-3.5 h-3.5" />
        <span>เชิงลบ (Negative)</span>
        {confidence !== null && (
          <span className="font-mono tabular-nums text-red-600/80">{confidence}%</span>
        )}
      </span>
    );
  }
  if (sentiment === 'Neutral') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap shrink-0">
        <MinusCircle className="w-3.5 h-3.5" />
        <span>เชิงกลาง (Neutral)</span>
        {confidence !== null && (
          <span className="font-mono tabular-nums text-slate-500">{confidence}%</span>
        )}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap shrink-0">
      <AlertTriangle className="w-3.5 h-3.5" />
      <span>รอวิเคราะห์ AI</span>
    </span>
  );
}

function MediaThumbnail({
  url,
  alt,
  isSticker = false,
  sizeClass = 'w-24 h-20',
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
        className={`${sizeClass} rounded-lg border border-slate-200 bg-slate-100 flex flex-col items-center justify-center text-slate-400 text-[11px] gap-1 shrink-0`}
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

function CommentItemRow({
  comment,
  onOpenLightbox,
}: {
  comment: PostComment;
  onOpenLightbox: (items: LightboxItem[], startIndex: number) => void;
}) {
  const cleanMedia = filterDisplayMediaUrls(comment.mediaUrls);
  const cleanStickers = filterDisplayMediaUrls(comment.stickerUrls);
  const commentAssets: LightboxItem[] = [
    ...cleanMedia.map((url, idx) => ({
      url,
      kind: 'รูปภาพคอมเมนต์' as const,
      caption: `${comment.authorName} · รูปภาพที่ ${idx + 1}`,
    })),
    ...cleanStickers.map((url, idx) => ({
      url,
      kind: 'สติกเกอร์' as const,
      caption: `${comment.authorName} · ${comment.stickerLabels?.[idx] || 'สติกเกอร์'}`,
    })),
  ];

  return (
    <div className="py-2.5 px-3 bg-slate-50 border border-slate-200/80 rounded-lg space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <a
          href={comment.authorUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold text-slate-900 hover:text-blue-700 hover:underline"
        >
          {comment.authorName}
        </a>
        <span className="font-mono tabular-nums text-[11px] text-slate-400">
          {new Date(comment.createdAt).toLocaleString('th-TH')}
        </span>
      </div>

      {comment.content && (
        <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
          {comment.content}
        </p>
      )}

      {(cleanMedia.length > 0 || cleanStickers.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {cleanMedia.map((url, idx) => (
            <MediaThumbnail
              key={`${comment.commentId}-img-${idx}`}
              url={url}
              alt={`รูปภาพคอมเมนต์ของ ${comment.authorName}`}
              sizeClass="w-20 h-16"
              onOpen={() => onOpenLightbox(commentAssets, idx)}
            />
          ))}
          {cleanStickers.map((url, idx) => (
            <div key={`${comment.commentId}-stk-${idx}`} className="flex flex-col items-center gap-1">
              <MediaThumbnail
                url={url}
                alt={comment.stickerLabels?.[idx] || `สติกเกอร์ของ ${comment.authorName}`}
                isSticker
                sizeClass="w-16 h-16"
                onOpen={() => onOpenLightbox(commentAssets, cleanMedia.length + idx)}
              />
              <span className="text-[10px] text-slate-500">
                {comment.stickerLabels?.[idx] || 'สติกเกอร์'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function DashboardView({
  canEdit,
  syncCompletedTick = 0,
  onTriggerAllSync,
  onTriggerPostSync,
  onFilterChange,
  isSyncRunning = false,
  isSyncTriggering = false,
  scraperWindowCount = 3,
  onWatchlistChanged,
}: DashboardViewProps) {
  const [posts, setPosts] = useState<FbPost[]>([]);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [groupOptions, setGroupOptions] = useState<
    Array<{ groupId: string; name: string; type: GroupType }>
  >([]);
  const [tagOptions, setTagOptions] = useState<string[]>([]);

  const [search, setSearch] = useState('');
  const [groupId, setGroupId] = useState('');
  const [groupType, setGroupType] = useState('');
  const [sentiment, setSentiment] = useState('');
  const [tag, setTag] = useState('');
  const [range, setRange] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [totalPostsCount, setTotalPostsCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [busyPostId, setBusyPostId] = useState<string | null>(null);
  const [syncingPostId, setSyncingPostId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [togglingWatchId, setTogglingWatchId] = useState<string | null>(null);
  const [batchAnalyzing, setBatchAnalyzing] = useState(false);
  const [editingMetricsId, setEditingMetricsId] = useState<string | null>(null);
  const [metricsForm, setMetricsForm] = useState({ likes: 0, comments: 0, shares: 0 });
  const [expandedComments, setExpandedComments] = useState<Record<string, boolean>>({});
  const [showAllCommentsMap, setShowAllCommentsMap] = useState<Record<string, boolean>>({});
  const [currentPage, setCurrentPage] = useState(1);
  const feedTopRef = useRef<HTMLDivElement | null>(null);
  const prevSearchRef = useRef(search);
  const confirmDeleteTimerRef = useRef<number | null>(null);
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; index: number } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'info'; message: string } | null>(null);

  useEffect(() => {
    return () => {
      if (confirmDeleteTimerRef.current !== null) {
        window.clearTimeout(confirmDeleteTimerRef.current);
      }
    };
  }, []);

  const PAGE_SIZE = 20;

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const data = await fetchDashboard({
        search,
        groupId,
        groupType,
        sentiment,
        tag,
        range,
        from: fromDate,
        to: toDate,
        page: currentPage,
        pageSize: PAGE_SIZE,
        signal,
      });
      setPosts(data.posts);
      setTotalPostsCount(typeof data.totalPosts === 'number' ? data.totalPosts : data.posts.length);
      setMetrics(data.metrics);
      setGroupOptions(data.groupOptions);
      setTagOptions(data.tagOptions);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูล Dashboard ได้',
      });
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [search, groupId, groupType, sentiment, tag, range, fromDate, toDate, currentPage]);

  useEffect(() => {
    const searchChanged = prevSearchRef.current !== search;
    prevSearchRef.current = search;
    const ac = new AbortController();
    const delayMs = searchChanged ? 280 : 0;
    const timer = window.setTimeout(() => {
      void loadData(ac.signal);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [loadData, syncCompletedTick, search]);

  useEffect(() => {
    onFilterChange?.({
      range: fromDate || toDate ? 'custom' : range,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      groupId: groupId || undefined,
    });
  }, [range, fromDate, toDate, groupId, onFilterChange]);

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

  const handleAnalyzeSingle = async (postId: string) => {
    setBusyPostId(postId);
    setFeedback(null);
    try {
      await analyzePost(postId);
      await loadData();
      setFeedback({ type: 'info', message: 'วิเคราะห์ความรู้สึกด้วย Gemini AI เรียบร้อยแล้ว' });
    } catch (err) {
      await loadData().catch(() => {});
      setFeedback({
        type: 'error',
        message: err instanceof Error ? formatAiError(err.message) : 'เกิดข้อผิดพลาดในการวิเคราะห์ AI',
      });
    } finally {
      setBusyPostId(null);
    }
  };

  const handleAnalyzePending = async () => {
    setBatchAnalyzing(true);
    setFeedback(null);
    try {
      const res = await analyzePendingPosts();
      await loadData();
      setFeedback({
        type: res.analyzed === 0 && res.failed > 0 ? 'error' : 'info',
        message: `วิเคราะห์โพสต์ด้วย AI สำเร็จ ${res.analyzed} รายการ${res.failed > 0 ? ` (รอ/ไม่สำเร็จ ${res.failed})` : ''}${res.message ? ` — ${res.message}` : ''}`,
      });
    } catch (err) {
      await loadData().catch(() => {});
      setFeedback({
        type: 'error',
        message: err instanceof Error ? formatAiError(err.message) : 'ไม่สามารถวิเคราะห์โพสต์ค้างได้',
      });
    } finally {
      setBatchAnalyzing(false);
    }
  };

  const handleSaveMetrics = async (id: string) => {
    setFeedback(null);
    try {
      await updatePostMetrics(id, metricsForm);
      setEditingMetricsId(null);
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'ไม่สามารถอัปเดตยอด Engagement ได้',
      });
    }
  };

  const handleDeletePost = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      if (confirmDeleteTimerRef.current !== null) {
        window.clearTimeout(confirmDeleteTimerRef.current);
      }
      confirmDeleteTimerRef.current = window.setTimeout(() => {
        confirmDeleteTimerRef.current = null;
        setConfirmDeleteId((cur) => (cur === id ? null : cur));
      }, 4500);
      return;
    }
    if (confirmDeleteTimerRef.current !== null) {
      window.clearTimeout(confirmDeleteTimerRef.current);
      confirmDeleteTimerRef.current = null;
    }
    setConfirmDeleteId(null);
    setFeedback(null);
    try {
      await deletePost(id);
      await loadData();
      onWatchlistChanged?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'ไม่สามารถลบโพสต์ได้',
      });
    }
  };

  const handleToggleWatchlist = async (post: FbPost) => {
    const nextState = !post.isWatchlisted;
    const nextInterval = post.watchIntervalMinutes || 5;
    setTogglingWatchId(post.id);
    setFeedback(null);
    try {
      const res = await updatePostWatchlist(post.id, {
        isWatchlisted: nextState,
        watchIntervalMinutes: nextInterval,
      });
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id
            ? {
                ...p,
                isWatchlisted: res.item.isWatchlisted,
                watchIntervalMinutes: res.item.watchIntervalMinutes,
                watchNote: res.item.watchNote,
                watchStartedAt: res.item.watchStartedAt,
                watchLastCheckedAt: res.item.watchLastCheckedAt,
                watchResolvedAt: res.item.watchResolvedAt,
                watchHistory: res.item.watchHistory,
              }
            : p
        )
      );
      onWatchlistChanged?.();
      setFeedback({
        type: 'info',
        message: nextState
          ? `ปักหมุดติดตามโพสต์เรียบร้อยแล้ว (ระบบจะอัปเดตทุก ${nextInterval} นาที)`
          : 'ถอดหมุดออกจาก Watchlist แล้ว',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'ไม่สามารถอัปเดตสถานะ Watchlist ได้',
      });
    } finally {
      setTogglingWatchId(null);
    }
  };

  const handleExport = async (format: 'xlsx' | 'csv') => {
    setExporting(true);
    setFeedback(null);
    try {
      const fullData = await fetchDashboard({
        search,
        groupId,
        groupType,
        sentiment,
        tag,
        range,
        from: fromDate,
        to: toDate,
      });
      if (format === 'xlsx') {
        exportPostsToExcel(fullData.posts);
      } else {
        exportPostsToCsv(fullData.posts);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'ไม่สามารถส่งออกข้อมูลได้',
      });
    } finally {
      setExporting(false);
    }
  };

  const openLightbox = useCallback((items: LightboxItem[], startIndex: number) => {
    if (items.length === 0) return;
    setLightbox({ items, index: Math.max(0, Math.min(startIndex, items.length - 1)) });
  }, []);

  const totalPages = Math.max(1, Math.ceil(totalPostsCount / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedPosts = posts;

  const pageRangeStart = totalPostsCount === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const pageRangeEnd = Math.min(totalPostsCount, safePage * PAGE_SIZE);

  const pageNumbers = useMemo(() => {
    const pages: Array<number | 'ellipsis'> = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
      return pages;
    }
    pages.push(1);
    if (safePage > 3) pages.push('ellipsis');
    const start = Math.max(2, safePage - 1);
    const end = Math.min(totalPages - 1, safePage + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (safePage < totalPages - 2) pages.push('ellipsis');
    pages.push(totalPages);
    return pages;
  }, [totalPages, safePage]);

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    setCurrentPage(clamped);
    feedTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const totalAnalyzed =
    (metrics?.positiveCount ?? 0) + (metrics?.neutralCount ?? 0) + (metrics?.negativeCount ?? 0);
  const posPct = totalAnalyzed > 0 ? Math.round(((metrics?.positiveCount ?? 0) / totalAnalyzed) * 100) : 0;
  const neuPct = totalAnalyzed > 0 ? Math.round(((metrics?.neutralCount ?? 0) / totalAnalyzed) * 100) : 0;
  const negPct = totalAnalyzed > 0 ? Math.max(0, 100 - posPct - neuPct) : 0;

  return (
    <div className="space-y-6">
      {/* Top Action & Time Range Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {[
            { id: '24h', label: '24 ชั่วโมง' },
            { id: '7d', label: '7 วัน' },
            { id: '15d', label: '15 วัน' },
            { id: '30d', label: '30 วัน' },
            { id: 'all', label: 'ทั้งหมด' },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => {
                setRange(item.id);
                setFromDate('');
                setToDate('');
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                range === item.id && !fromDate && !toDate
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit && onTriggerAllSync && (
            <button
              type="button"
              onClick={() =>
                onTriggerAllSync({
                  range: fromDate || toDate ? 'custom' : range,
                  fromDate: fromDate || undefined,
                  toDate: toDate || undefined,
                  groupId: groupId || undefined,
                })
              }
              disabled={isSyncTriggering}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title={`ดึงโพสต์และคอมเมนต์ครบทุกอันตามช่วงเวลา/กลุ่มที่กรองไว้ (เปิด ${scraperWindowCount} จอเบื้องหลังทำงานพร้อมกัน · ปิดจอเดิมอัตโนมัติ)`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncRunning ? 'animate-spin' : ''}`} />
              <span>
                {isSyncRunning
                  ? 'กำลังดึง (คลิกเพื่อดึงใหม่)'
                  : groupId
                    ? 'ดึงเฉพาะกลุ่มที่กรอง'
                    : fromDate || toDate || range !== 'all'
                      ? 'ดึงข้อมูลครบตามช่วงที่กรอง'
                      : 'ดึงข้อมูลทุกกลุ่ม/เพจ'}
              </span>
            </button>
          )}
          {canEdit && (metrics?.unanalyzedCount ?? 0) > 0 && (
            <button
              onClick={handleAnalyzePending}
              disabled={batchAnalyzing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                {batchAnalyzing
                  ? 'กำลังวิเคราะห์ AI...'
                  : `วิเคราะห์ AI (${metrics?.unanalyzedCount})`}
              </span>
            </button>
          )}
          <button
            onClick={() => void handleExport('xlsx')}
            disabled={totalPostsCount === 0 || exporting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            <span>{exporting ? 'กำลังส่งออก...' : 'ส่งออก Excel (.xlsx)'}</span>
          </button>
          <button
            onClick={() => void handleExport('csv')}
            disabled={totalPostsCount === 0 || exporting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-slate-700" />
            <span>ส่งออก CSV</span>
          </button>
          <button
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 text-xs rounded-lg border flex items-center justify-between gap-3 ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-blue-50 border-blue-200 text-blue-800'
          }`}
        >
          <span>{feedback.message}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100 shrink-0 cursor-pointer"
            aria-label="ปิดข้อความ"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Overview KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">โพสต์ที่ตรงตามเงื่อนไข</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold tracking-tight font-mono tabular-nums text-slate-900">
              {metrics?.totalPosts ?? 0}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {metrics?.activeGroupsCount ?? 0} กลุ่ม/เพจที่ติดตาม
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">สัดส่วน Sentiment</div>
          <div className="mt-2 flex items-baseline gap-3 font-mono tabular-nums">
            <span className="text-lg font-bold text-emerald-700">{posPct}% บวก</span>
            <span className="text-sm font-semibold text-slate-600">{neuPct}% กลาง</span>
            <span className="text-lg font-bold text-red-700">{negPct}% ลบ</span>
          </div>
          <div className="mt-2.5 h-2 w-full bg-slate-100 rounded-full overflow-hidden flex">
            <div style={{ width: `${posPct}%` }} className="bg-emerald-600 h-full" />
            <div style={{ width: `${neuPct}%` }} className="bg-slate-400 h-full" />
            <div style={{ width: `${negPct}%` }} className="bg-red-600 h-full" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">ประเด็นวิกฤต & เชิงลบ</div>
          <div className="mt-2 flex items-baseline justify-between font-mono tabular-nums">
            <span className="text-3xl font-bold tracking-tight text-red-700">
              {metrics?.negativeCount ?? 0}
            </span>
            <span className="text-xs text-amber-700 font-medium">
              คีย์เวิร์ดวิกฤต {metrics?.crisisCount ?? 0} โพสต์
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Engagement รวม</div>
          <div className="mt-2 flex items-baseline gap-4 font-mono tabular-nums text-slate-900">
            <div>
              <span className="text-xl font-bold">{metrics?.totalLikes ?? 0}</span>
              <span className="ml-1 text-xs text-slate-500">Likes</span>
            </div>
            <div>
              <span className="text-xl font-bold">{metrics?.totalComments ?? 0}</span>
              <span className="ml-1 text-xs text-slate-500">Comments</span>
            </div>
            <div>
              <span className="text-xl font-bold">{metrics?.totalShares ?? 0}</span>
              <span className="ml-1 text-xs text-slate-500">Shares</span>
            </div>
          </div>
        </div>
      </div>

      {/* Analytics Split: Most Active Groups + Top Keyword Tags */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-900">กลุ่ม/เพจที่มีความเคลื่อนไหวสูงสุด</h2>
            {groupId && (
              <button
                onClick={() => {
                  setGroupId('');
                  setCurrentPage(1);
                }}
                className="text-xs text-blue-700 hover:underline cursor-pointer"
              >
                ล้างตัวกรองกลุ่ม
              </button>
            )}
          </div>
          {!metrics || metrics.topGroups.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">ยังไม่มีข้อมูลโพสต์ในช่วงเวลาที่เลือก</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {metrics.topGroups.map((g) => (
                <button
                  key={g.groupId}
                  onClick={() => {
                    setGroupId(groupId === g.groupId ? '' : g.groupId);
                    setCurrentPage(1);
                  }}
                  className={`w-full py-2.5 px-2 flex items-center justify-between gap-4 text-left hover:bg-slate-50 rounded-md transition-colors cursor-pointer ${
                    groupId === g.groupId ? 'bg-blue-50/70' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 truncate">{g.groupName}</div>
                    <div className="text-xs text-slate-500">
                      {GROUP_TYPE_LABEL[g.groupType]} · ID: {g.groupId}
                    </div>
                  </div>
                  <div className="flex items-center gap-5 shrink-0 font-mono tabular-nums text-xs">
                    <span className="text-slate-800 font-semibold">{g.postCount} โพสต์</span>
                    <span className={g.negativeCount > 0 ? 'text-red-700 font-medium' : 'text-slate-400'}>
                      {g.negativeCount} ลบ
                    </span>
                    <span className="text-slate-500">{g.engagementTotal} Eng.</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-900">แท็กคำสำคัญที่พบบ่อย</h2>
            {tag && (
              <button
                onClick={() => {
                  setTag('');
                  setCurrentPage(1);
                }}
                className="text-xs text-blue-700 hover:underline cursor-pointer"
              >
                ล้างแท็ก
              </button>
            )}
          </div>
          {!metrics || metrics.topTags.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">ยังไม่พบแท็กคำสำคัญ</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {metrics.topTags.map((t) => (
                <button
                  key={t.tag}
                  onClick={() => {
                    setTag(tag === t.tag ? '' : t.tag);
                    setCurrentPage(1);
                  }}
                  className={`w-full py-2 px-2 flex items-center justify-between text-xs hover:bg-slate-50 rounded-md transition-colors cursor-pointer ${
                    tag === t.tag ? 'bg-blue-50/70 font-semibold text-blue-800' : 'text-slate-700'
                  }`}
                >
                  <span className="truncate">{t.tag}</span>
                  <span className="font-mono tabular-nums text-slate-500">{t.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="ค้นหาข้อความโพสต์, คอมเมนต์, ชื่อผู้โพสต์, Post ID..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
            />
          </div>

          <select
            value={groupId}
            onChange={(e) => {
              setGroupId(e.target.value);
              setCurrentPage(1);
            }}
            className="px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
          >
            <option value="">ทุกกลุ่มและเพจเป้าหมาย</option>
            {groupOptions.map((g) => (
              <option key={g.groupId} value={g.groupId}>
                {g.name}
              </option>
            ))}
          </select>

          <select
            value={groupType}
            onChange={(e) => {
              setGroupType(e.target.value);
              setCurrentPage(1);
            }}
            className="px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
          >
            <option value="">ทุกประเภทกลุ่ม</option>
            <option value="company">กลุ่ม/เพจของบริษัท</option>
            <option value="competitor">กลุ่มคู่แข่ง</option>
            <option value="community">กลุ่มชุมชนทั่วไป</option>
          </select>

          <select
            value={tag}
            onChange={(e) => {
              setTag(e.target.value);
              setCurrentPage(1);
            }}
            className="px-3 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-blue-600"
          >
            <option value="">ทุก Tag คำสำคัญ</option>
            {tagOptions.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {[
              { id: '', label: 'ทุก Sentiment' },
              { id: 'Positive', label: 'เชิงบวก' },
              { id: 'Neutral', label: 'เชิงกลาง' },
              { id: 'Negative', label: 'เชิงลบ' },
              { id: 'Pending', label: 'รอวิเคราะห์' },
            ].map((s) => (
              <button
                key={s.id || 'all'}
                onClick={() => {
                  setSentiment(s.id);
                  setCurrentPage(1);
                }}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sentiment === s.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>ช่วงวันที่:</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setRange('all');
                setCurrentPage(1);
              }}
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono text-xs"
            />
            <span>ถึง</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setRange('all');
                setCurrentPage(1);
              }}
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono text-xs"
            />
            {(search || groupId || groupType || sentiment || tag || fromDate || toDate) && (
              <button
                onClick={() => {
                  setSearch('');
                  setGroupId('');
                  setGroupType('');
                  setSentiment('');
                  setTag('');
                  setFromDate('');
                  setToDate('');
                  setRange('all');
                  setCurrentPage(1);
                }}
                className="px-2.5 py-1.5 text-xs text-blue-700 hover:underline cursor-pointer"
              >
                ล้างตัวกรองทั้งหมด
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Live Feed */}
      <div ref={feedTopRef} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Live Feed โพสต์ คอมเมนต์ รูปภาพ และสติกเกอร์จากกลุ่ม/เพจเป้าหมาย
          </h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {totalPostsCount === 0
              ? 'แสดง 0 รายการ'
              : `แสดง ${pageRangeStart}–${pageRangeEnd} จากทั้งหมด ${totalPostsCount} รายการ (หน้า ${safePage}/${totalPages})`}
          </span>
        </div>

        {loading ? (
          <div className="divide-y divide-slate-100">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="p-5 space-y-3 animate-pulse">
                <div className="h-3.5 w-64 bg-slate-200 rounded" />
                <div className="h-4 w-full bg-slate-100 rounded" />
                <div className="h-4 w-3/4 bg-slate-100 rounded" />
              </div>
            ))}
          </div>
        ) : posts.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <p className="text-sm font-medium text-slate-800">ยังไม่มีโพสต์ที่ดึงเข้ามาในระบบ</p>
            <p className="text-xs text-slate-500 max-w-lg mx-auto">
              ไปที่เมนู Chrome Extension เพื่อดาวน์โหลดส่วนขยายและเริ่มดึงโพสต์ คอมเมนต์ รูปภาพ และสติกเกอร์จากกลุ่มและเพจ Facebook ทั้ง 19 เป้าหมาย
            </p>
          </div>
        ) : (
          <>
          <div className="divide-y divide-slate-200">
            {paginatedPosts.map((post) => {
              const ageHours = (Date.now() - Date.parse(post.postedAt)) / 3600000;
              const within24h = ageHours <= 24;
              const postMedia = filterDisplayMediaUrls(post.mediaUrls);
              const postStickers = filterDisplayMediaUrls(post.stickerUrls);
              const postComments = post.comments || [];
              const isCommentsExpanded =
                expandedComments[post.id] ?? postComments.length <= 2;
              const showAllComments = Boolean(showAllCommentsMap[post.id]);
              const visibleComments =
                !showAllComments && postComments.length > 25
                  ? postComments.slice(0, 25)
                  : postComments;

              const postAssets: LightboxItem[] = [
                ...postMedia.map((url, idx) => ({
                  url,
                  kind: 'รูปภาพโพสต์' as const,
                  caption: `${post.authorName} · รูปภาพที่ ${idx + 1}`,
                })),
                ...postStickers.map((url, idx) => ({
                  url,
                  kind: 'สติกเกอร์' as const,
                  caption: `${post.authorName} · ${post.stickerLabels?.[idx] || 'สติกเกอร์โพสต์'}`,
                })),
              ];

              return (
                <article key={post.id} className="p-5 hover:bg-slate-50/40 transition-colors space-y-3">
                  {/* Top Metadata Line (Zero-Pill Clean Text) */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-slate-900">{post.groupName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{GROUP_TYPE_LABEL[post.groupType]}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {new Date(post.postedAt).toLocaleString('th-TH')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        ID: {post.postId}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      {post.isCrisis && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 whitespace-nowrap shrink-0">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>คีย์เวิร์ดวิกฤต</span>
                        </span>
                      )}
                      <SentimentStatusText
                        sentiment={post.sentiment}
                        confidence={post.sentimentConfidence}
                      />
                    </div>
                  </div>

                  {/* Author + Content */}
                  <div className="space-y-1.5">
                    <div className="text-xs text-slate-600">
                      ผู้โพสต์:{' '}
                      <a
                        href={post.authorUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-slate-900 hover:text-blue-700 hover:underline"
                      >
                        {post.authorName}
                      </a>
                    </div>
                    <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-line">
                      {post.postContent}
                    </p>
                  </div>

                  {/* Post Photos & Stickers */}
                  {(postMedia.length > 0 || postStickers.length > 0) && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[11px] font-medium text-slate-500">
                        สื่อในโพสต์ ({postMedia.length} รูป · {postStickers.length} สติกเกอร์ — คลิกเพื่อดูขนาดเต็ม)
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {postMedia.map((m, idx) => (
                          <MediaThumbnail
                            key={`${post.id}-m-${idx}`}
                            url={m}
                            alt={`รูปภาพโพสต์ที่ ${idx + 1}`}
                            sizeClass="w-28 h-24"
                            onOpen={() => openLightbox(postAssets, idx)}
                          />
                        ))}
                        {postStickers.map((s, idx) => (
                          <MediaThumbnail
                            key={`${post.id}-stk-${idx}`}
                            url={s}
                            alt={post.stickerLabels?.[idx] || `สติกเกอร์โพสต์ที่ ${idx + 1}`}
                            isSticker
                            sizeClass="w-20 h-20"
                            onOpen={() => openLightbox(postAssets, postMedia.length + idx)}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {/* AI Summary */}
                  {post.aiSummary && (
                    <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                      <span className="font-semibold text-slate-800">สรุปโดย AI: </span>
                      {post.aiSummary}
                    </div>
                  )}

                  {post.sentimentError && (
                    <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      AI Error: {formatAiError(post.sentimentError)}
                    </div>
                  )}

                  {/* Comments Thread (Text + Images + Stickers) */}
                  {(postComments.length > 0 || post.engagementMetrics.comments > 0) && (
                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {postComments.length > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedComments((prev) => ({
                                  ...prev,
                                  [post.id]: !isCommentsExpanded,
                                }))
                              }
                              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
                            >
                              <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                              <span>ความคิดเห็นที่ดึงได้ ({postComments.length} รายการ)</span>
                              {isCommentsExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                              <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                              <span>ยังไม่ได้ดึงความคิดเห็น</span>
                            </span>
                          )}
                          {post.engagementMetrics.comments > postComments.length && (
                            <span className="text-[11px] font-medium text-amber-700 font-mono tabular-nums">
                              · ต้นทาง {post.engagementMetrics.comments} รายการ
                            </span>
                          )}
                        </div>
                        {canEdit && onTriggerPostSync && post.engagementMetrics.comments > postComments.length && (
                          <button
                            type="button"
                            disabled={syncingPostId === post.id || isSyncTriggering}
                            onClick={async () => {
                              setSyncingPostId(post.id);
                              try {
                                await onTriggerPostSync(post.id, post.groupName);
                              } finally {
                                setSyncingPostId((cur) => (cur === post.id ? null : cur));
                              }
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 hover:text-amber-900 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`w-3 h-3 ${syncingPostId === post.id ? 'animate-spin' : ''}`}
                            />
                            <span>{syncingPostId === post.id ? 'กำลังสั่งดึง...' : 'ดึงคอมเมนต์ให้ครบ'}</span>
                          </button>
                        )}
                      </div>

                      {isCommentsExpanded && (
                        <div className="space-y-2 pl-1">
                          {visibleComments.map((cmt) => (
                            <CommentItemRow
                              key={cmt.commentId}
                              comment={cmt}
                              onOpenLightbox={openLightbox}
                            />
                          ))}
                          {!showAllComments && postComments.length > 25 && (
                            <button
                              type="button"
                              onClick={() =>
                                setShowAllCommentsMap((prev) => ({ ...prev, [post.id]: true }))
                              }
                              className="w-full py-2 text-xs font-medium text-blue-700 bg-blue-50/70 hover:bg-blue-100/80 border border-blue-200 rounded-lg transition-colors cursor-pointer"
                            >
                              แสดงความคิดเห็นเพิ่มเติม (อีก {postComments.length - 25} รายการ · ทั้งหมด {postComments.length})
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inline 24h Engagement Editor */}
                  {editingMetricsId === post.id && (
                    <div className="flex flex-wrap items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                      <label className="flex items-center gap-1.5">
                        <span>Likes</span>
                        <input
                          type="number"
                          min={0}
                          value={metricsForm.likes}
                          onChange={(e) =>
                            setMetricsForm((f) => ({ ...f, likes: Number(e.target.value) }))
                          }
                          className="w-20 px-2 py-1 border border-slate-300 rounded bg-white font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex items-center gap-1.5">
                        <span>Comments</span>
                        <input
                          type="number"
                          min={0}
                          value={metricsForm.comments}
                          onChange={(e) =>
                            setMetricsForm((f) => ({ ...f, comments: Number(e.target.value) }))
                          }
                          className="w-20 px-2 py-1 border border-slate-300 rounded bg-white font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex items-center gap-1.5">
                        <span>Shares</span>
                        <input
                          type="number"
                          min={0}
                          value={metricsForm.shares}
                          onChange={(e) =>
                            setMetricsForm((f) => ({ ...f, shares: Number(e.target.value) }))
                          }
                          className="w-20 px-2 py-1 border border-slate-300 rounded bg-white font-mono tabular-nums"
                        />
                      </label>
                      <button
                        onClick={() => handleSaveMetrics(post.id)}
                        className="px-3 py-1 bg-slate-900 text-white rounded font-medium cursor-pointer"
                      >
                        บันทึกยอด
                      </button>
                      <button
                        onClick={() => setEditingMetricsId(null)}
                        className="px-2 py-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        ยกเลิก
                      </button>
                    </div>
                  )}

                  {/* Bottom Metrics & Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
                    <div className="flex flex-wrap items-center gap-4 text-slate-600">
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <ThumbsUp className="w-3.5 h-3.5 text-slate-400" />
                        {post.engagementMetrics.likes}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-mono tabular-nums ${
                          post.engagementMetrics.comments > postComments.length ? 'text-amber-700 font-medium' : ''
                        }`}
                        title={
                          post.engagementMetrics.comments > postComments.length
                            ? `ดึงได้ ${postComments.length} จากต้นทาง ${post.engagementMetrics.comments} รายการ`
                            : 'จำนวนความคิดเห็น'
                        }
                      >
                        <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                        {post.engagementMetrics.comments > postComments.length
                          ? `${postComments.length}/${post.engagementMetrics.comments}`
                          : post.engagementMetrics.comments}
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                        <Share2 className="w-3.5 h-3.5 text-slate-400" />
                        {post.engagementMetrics.shares}
                      </span>
                      {post.matchedTags.length > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">
                            |
                          </span>
                          <span className="text-slate-600">
                            แท็ก: {post.matchedTags.join(' · ')}
                          </span>
                        </>
                      )}
                      {post.alertDispatched && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">
                            |
                          </span>
                          <span className="text-amber-700 font-medium">แจ้งเตือนแล้ว</span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {canEdit && within24h && (
                        <button
                          onClick={() => {
                            setEditingMetricsId(post.id);
                            setMetricsForm({ ...post.engagementMetrics });
                          }}
                          className="text-slate-600 hover:text-slate-900 font-medium whitespace-nowrap cursor-pointer"
                        >
                          อัปเดตยอด (24h)
                        </button>
                      )}
                      {canEdit && onTriggerPostSync && (
                        <button
                          type="button"
                          onClick={async () => {
                            setSyncingPostId(post.id);
                            try {
                              await onTriggerPostSync(post.id, post.groupName);
                            } finally {
                              setSyncingPostId((cur) => (cur === post.id ? null : cur));
                            }
                          }}
                          disabled={syncingPostId === post.id || isSyncTriggering}
                          className="inline-flex items-center gap-1 text-slate-700 hover:text-blue-700 font-medium whitespace-nowrap cursor-pointer disabled:opacity-50"
                          title="สั่งดึงคอมเมนต์และอัปเดตยอดจริงของโพสต์นี้ใหม่จาก Facebook"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${syncingPostId === post.id ? 'animate-spin' : ''}`}
                          />
                          <span>{syncingPostId === post.id ? 'กำลังดึง...' : 'ดึงคอมเมนต์'}</span>
                        </button>
                      )}
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => handleToggleWatchlist(post)}
                          disabled={togglingWatchId === post.id}
                          className={`inline-flex items-center gap-1 font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                            post.isWatchlisted
                              ? 'text-amber-700 hover:text-amber-900'
                              : 'text-slate-600 hover:text-amber-700'
                          }`}
                          title={
                            post.isWatchlisted
                              ? 'คลิกเพื่อถอดหมุดออกจาก Watchlist'
                              : 'ปักหมุดให้ระบบติดตามคอมเมนต์และยอดอัปเดตทุก 5 นาที'
                          }
                        >
                          <Flame className="w-3.5 h-3.5" />
                          <span>
                            {togglingWatchId === post.id
                              ? 'กำลังบันทึก...'
                              : post.isWatchlisted
                                ? `ติดตาม (${post.watchIntervalMinutes || 5}น.)`
                                : 'ปักหมุดติดตาม'}
                          </span>
                        </button>
                      )}
                      {canEdit && (
                        <button
                          onClick={() => handleAnalyzeSingle(post.id)}
                          disabled={busyPostId === post.id}
                          className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-900 font-medium whitespace-nowrap cursor-pointer disabled:opacity-50"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>{busyPostId === post.id ? 'กำลังวิเคราะห์...' : 'วิเคราะห์ AI'}</span>
                        </button>
                      )}
                      <a
                        href={post.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-slate-900 hover:text-blue-700 whitespace-nowrap"
                      >
                        <span>ดูโพสต์ต้นทาง</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      {canEdit && (
                        confirmDeleteId === post.id ? (
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleDeletePost(post.id)}
                              className="text-red-700 hover:text-red-900 font-semibold cursor-pointer"
                            >
                              ยืนยันลบ
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="text-slate-500 hover:text-slate-800 cursor-pointer"
                            >
                              ยกเลิก
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleDeletePost(post.id)}
                            title="ลบโพสต์ออกจากฐานข้อมูล"
                            className="text-slate-400 hover:text-red-700 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {totalPages > 1 && (
            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600 font-mono tabular-nums">
                แสดง {pageRangeStart}–{pageRangeEnd} จากทั้งหมด {totalPostsCount} โพสต์ (หน้าละ {PAGE_SIZE} โพสต์)
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => goToPage(safePage - 1)}
                  disabled={safePage <= 1}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-45 cursor-pointer disabled:cursor-default whitespace-nowrap"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>ก่อนหน้า</span>
                </button>

                {pageNumbers.map((item, idx) =>
                  item === 'ellipsis' ? (
                    <span key={`el-${idx}`} className="px-1.5 text-xs text-slate-400">
                      ...
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      onClick={() => goToPage(item)}
                      className={`min-w-[30px] h-7 px-2 text-xs font-mono tabular-nums rounded-md border transition-colors cursor-pointer ${
                        safePage === item
                          ? 'bg-slate-900 text-white border-slate-900 font-semibold'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {item}
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={() => goToPage(safePage + 1)}
                  disabled={safePage >= totalPages}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-45 cursor-pointer disabled:cursor-default whitespace-nowrap"
                >
                  <span>ถัดไป</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          </>
        )}
      </div>

      {/* Full-Size Image & Sticker Lightbox Modal */}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="relative max-w-4xl w-full bg-white rounded-xl overflow-hidden border border-slate-700 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="text-xs text-slate-700 min-w-0 truncate">
                <span className="font-semibold text-slate-900">
                  {lightbox.items[lightbox.index]?.kind}
                </span>
                <span className="mx-2 text-slate-300">·</span>
                <span>{lightbox.items[lightbox.index]?.caption}</span>
                <span className="ml-2 font-mono text-slate-400">
                  ({lightbox.index + 1}/{lightbox.items.length})
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <a
                  href={parseMediaDisplayUrl(lightbox.items[lightbox.index]?.url || '').cleanUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-medium text-blue-700 hover:underline inline-flex items-center gap-1"
                >
                  <span>เปิดลิงก์ต้นฉบับ</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                  aria-label="ปิดหน้าต่าง"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="relative bg-slate-900 flex items-center justify-center min-h-[320px] max-h-[75vh] p-4">
              {lightbox.items.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightbox((prev) =>
                      prev
                        ? {
                            ...prev,
                            index: (prev.index - 1 + prev.items.length) % prev.items.length,
                          }
                        : null
                    )
                  }
                  className="absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/90 text-slate-900 hover:bg-white cursor-pointer"
                  aria-label="ภาพก่อนหน้า"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}

              {(() => {
                const activeDisplay = parseMediaDisplayUrl(lightbox.items[lightbox.index]?.url || '');
                if (activeDisplay.isSprite) {
                  return (
                    <div className="w-60 h-60 rounded-lg overflow-hidden bg-white p-2">
                      <div className="relative w-full h-full overflow-hidden">
                        <img
                          src={activeDisplay.cleanUrl}
                          alt={lightbox.items[lightbox.index]?.caption}
                          referrerPolicy="no-referrer"
                          className={`max-w-none block ${activeDisplay.wClass} ${activeDisplay.hClass} object-fill`}
                        />
                      </div>
                    </div>
                  );
                }
                return (
                  <img
                    src={activeDisplay.cleanUrl}
                    alt={lightbox.items[lightbox.index]?.caption}
                    referrerPolicy="no-referrer"
                    className="max-h-[68vh] max-w-full object-contain rounded"
                  />
                );
              })()}

              {lightbox.items.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightbox((prev) =>
                      prev ? { ...prev, index: (prev.index + 1) % prev.items.length } : null
                    )
                  }
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/90 text-slate-900 hover:bg-white cursor-pointer"
                  aria-label="ภาพถัดไป"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
