import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Image as ImageIcon,
  MessageSquare,
  RefreshCw,
  Search,
  Smile,
  X,
} from 'lucide-react';
import { fetchNewComments, type NewCommentsResponse } from '../api';
import type { GroupType, NewCommentItem, SyncRangeFilter } from '../types';
import { filterDisplayMediaUrls, parseMediaDisplayUrl } from '../utils/mediaDisplay';

interface NewCommentsViewProps {
  canEdit: boolean;
  syncCompletedTick?: number;
  onTriggerAllSync?: (filter?: SyncRangeFilter) => void;
  onFilterChange?: (filter: SyncRangeFilter) => void;
  isSyncRunning?: boolean;
  isSyncTriggering?: boolean;
  scraperWindowCount?: number;
  onTodayCountChange?: (todayCount: number) => void;
}

const GROUP_TYPE_LABEL: Record<GroupType, string> = {
  company: 'กลุ่ม/เพจของบริษัท',
  competitor: 'กลุ่มคู่แข่ง',
  community: 'กลุ่มชุมชนทั่วไป',
};

interface LightboxItem {
  url: string;
  kind: 'รูปภาพคอมเมนต์' | 'สติกเกอร์';
  caption: string;
}

function CommentMediaThumb({
  url,
  alt,
  isSticker = false,
  onOpen,
}: {
  url: string;
  alt: string;
  isSticker?: boolean;
  onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const display = useMemo(() => parseMediaDisplayUrl(url), [url]);

  if (display.isJunk) return null;

  if (failed) {
    return (
      <div className="w-20 h-16 rounded-lg border border-slate-200 bg-slate-100 flex flex-col items-center justify-center text-slate-400 text-[11px] gap-1 shrink-0">
        {isSticker ? <Smile className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
        <span>{isSticker ? 'สติกเกอร์' : 'รูปภาพ'}</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      className={`block ${isSticker ? 'w-16 h-16 bg-white p-1' : 'w-24 h-20 bg-slate-100'} rounded-lg overflow-hidden border border-slate-200 hover:border-blue-500 transition-colors shrink-0 cursor-pointer`}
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

const BANGKOK_DAY_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' });

export function NewCommentsView({
  canEdit,
  syncCompletedTick = 0,
  onTriggerAllSync,
  onFilterChange,
  isSyncRunning = false,
  isSyncTriggering = false,
  scraperWindowCount = 3,
  onTodayCountChange,
}: NewCommentsViewProps) {
  const [items, setItems] = useState<NewCommentItem[]>([]);
  const [counts, setCounts] = useState<NewCommentsResponse['counts']>({
    totalMatched: 0,
    totalComments: 0,
    todayCount: 0,
    last24hCount: 0,
    crisisCount: 0,
  });
  const [groupOptions, setGroupOptions] = useState<
    Array<{ groupId: string; name: string; type: GroupType }>
  >([]);

  const [range, setRange] = useState<'today' | '24h' | '7d' | '15d' | 'all'>('all');
  const [groupId, setGroupId] = useState('');
  const [search, setSearch] = useState('');
  const [crisisOnly, setCrisisOnly] = useState(false);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; index: number } | null>(null);
  const feedTopRef = useRef<HTMLDivElement | null>(null);
  const prevSearchRef = useRef(search);

  const PAGE_SIZE = 15;
  const todayKey = useMemo(() => BANGKOK_DAY_FMT.format(new Date()), []);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchNewComments({
        range,
        groupId,
        search,
        crisisOnly,
        from: fromDate,
        to: toDate,
        page: currentPage,
        pageSize: PAGE_SIZE,
        signal,
      });
      setItems(data.items);
      setCounts(data.counts);
      setGroupOptions(data.groupOptions);
      onTodayCountChange?.(data.counts.todayCount);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดรายการคอมเมนต์ใหม่ได้');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [range, groupId, search, crisisOnly, fromDate, toDate, currentPage, onTodayCountChange]);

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

  const totalMatched = counts.totalMatched;
  const totalPages = Math.max(1, Math.ceil(totalMatched / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const paginatedItems = items;

  const pageRangeStart = totalMatched === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const pageRangeEnd = Math.min(totalMatched, safePage * PAGE_SIZE);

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

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {[
            { id: 'today' as const, label: `วันนี้ (${counts.todayCount})` },
            { id: '24h' as const, label: `24 ชั่วโมง (${counts.last24hCount})` },
            { id: '7d' as const, label: '7 วัน' },
            { id: '15d' as const, label: '15 วัน' },
            { id: 'all' as const, label: `ทั้งหมด (${counts.totalComments})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setRange(tab.id);
                setFromDate('');
                setToDate('');
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer font-mono tabular-nums ${
                range === tab.id && !fromDate && !toDate
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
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
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 text-xs rounded-lg border bg-red-50 border-red-200 text-red-800">
          {error}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">คอมเมนต์วันนี้</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold tracking-tight font-mono tabular-nums text-blue-700">
              {counts.todayCount}
            </span>
            <span className="text-xs text-slate-500">เวลาประเทศไทย</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">คอมเมนต์ในรอบ 24 ชั่วโมง</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold tracking-tight font-mono tabular-nums text-slate-900">
              {counts.last24hCount}
            </span>
            <span className="text-xs text-slate-500">เรียงจากเวลาล่าสุด</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">บนโพสต์คีย์เวิร์ดวิกฤต</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold tracking-tight font-mono tabular-nums text-red-700">
              {counts.crisisCount}
            </span>
            <span className="text-xs text-red-700 font-medium">ทุกกลุ่ม/เพจ</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">คอมเมนต์ที่ดึงได้ทั้งหมด</div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-3xl font-bold tracking-tight font-mono tabular-nums text-slate-900">
              {counts.totalComments}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              ตรงเงื่อนไข {counts.totalMatched}
            </span>
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-center">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="ค้นหาข้อความคอมเมนต์, ชื่อผู้คอมเมนต์, เนื้อหาโพสต์..."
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

          <div className="flex items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={crisisOnly}
                onChange={(e) => {
                  setCrisisOnly(e.target.checked);
                  setCurrentPage(1);
                }}
                className="w-4 h-4 rounded border-slate-300 text-red-600 focus:ring-red-500"
              />
              <span>เฉพาะโพสต์ที่มีคีย์เวิร์ดวิกฤต</span>
            </label>

            {(search || groupId || crisisOnly || fromDate || toDate || range !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setGroupId('');
                  setCrisisOnly(false);
                  setFromDate('');
                  setToDate('');
                  setRange('all');
                  setCurrentPage(1);
                }}
                className="text-xs text-blue-700 hover:underline whitespace-nowrap cursor-pointer"
              >
                ล้างตัวกรองทั้งหมด
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-600">
          <span>ช่วงวันที่:</span>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setRange('all');
              setCurrentPage(1);
            }}
            aria-label="ตั้งแต่วันที่"
            className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono tabular-nums text-xs focus:outline-none focus:bg-white focus:border-blue-600"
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
            aria-label="ถึงวันที่"
            className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono tabular-nums text-xs focus:outline-none focus:bg-white focus:border-blue-600"
          />
          {(fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
                setCurrentPage(1);
              }}
              className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800 hover:underline cursor-pointer"
            >
              ล้างวันที่
            </button>
          )}
        </div>
      </div>

      {/* Comments Feed */}
      <div ref={feedTopRef} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900">
            รวมคอมเมนต์ล่าสุดจากทุกโพสต์ (ดึงครบทั้งคอมเมนต์หลักและคอมเมนต์ตอบกลับ เรียงจากใหม่สุดเสมอ)
          </h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {totalMatched === 0
              ? 'แสดง 0 รายการ'
              : `แสดง ${pageRangeStart}–${pageRangeEnd} จากทั้งหมด ${totalMatched} รายการ (หน้า ${safePage}/${totalPages})`}
          </span>
        </div>

        {loading ? (
          <div className="divide-y divide-slate-100">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="p-5 space-y-3 animate-pulse">
                <div className="h-3.5 w-72 bg-slate-200 rounded" />
                <div className="h-4 w-full bg-slate-100 rounded" />
                <div className="h-12 w-full bg-slate-50 rounded" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <p className="text-sm font-medium text-slate-800">
              ยังไม่พบคอมเมนต์ในช่วงเวลาหรือเงื่อนไขที่เลือก
            </p>
            <p className="text-xs text-slate-500 max-w-lg mx-auto">
              ลองเลือกช่วงเวลาเป็น "ทั้งหมด" หรือกดดึงข้อมูลทุกกลุ่ม/เพจเพื่อให้ Chrome Extension ขยายและดึงคอมเมนต์ทั้งหมดเข้ามาล่าสุด
            </p>
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-200">
              {paginatedItems.map((item) => {
                const { comment } = item;
                const key = `${item.postId}:${comment.commentId}`;
                const commentAt = comment.createdAt || comment.firstSeenAt || '';
                const seenAt = comment.firstSeenAt || comment.createdAt;
                const commentDateMs = Date.parse(commentAt);
                const isToday =
                  !Number.isNaN(commentDateMs) &&
                  BANGKOK_DAY_FMT.format(new Date(commentDateMs)) === todayKey;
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
                  <article key={key} className="p-5 hover:bg-slate-50/40 transition-colors space-y-3">
                    {/* Top Metadata Line */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-semibold text-slate-900">{item.groupName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{GROUP_TYPE_LABEL[item.groupType]}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          เวลาคอมเมนต์:{' '}
                          <span className="font-mono tabular-nums text-slate-700 font-medium">
                            {new Date(commentAt).toLocaleString('th-TH')}
                          </span>
                        </span>
                        {seenAt && seenAt !== commentAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              ดึงเข้าระบบ:{' '}
                              <span className="font-mono tabular-nums">
                                {new Date(seenAt).toLocaleString('th-TH')}
                              </span>
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-3">
                        {item.postIsCrisis && (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 whitespace-nowrap shrink-0">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>คีย์เวิร์ดวิกฤต</span>
                          </span>
                        )}
                        {isToday && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 whitespace-nowrap shrink-0">
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>คอมเมนต์วันนี้</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Comment Author & Body */}
                    <div className="space-y-1.5">
                      <div className="text-xs text-slate-600">
                        ผู้คอมเมนต์:{' '}
                        <a
                          href={comment.authorUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-slate-900 hover:text-blue-700 hover:underline"
                        >
                          {comment.authorName}
                        </a>
                      </div>
                      {comment.content && (
                        <p className="text-sm text-slate-900 leading-relaxed whitespace-pre-line">
                          {comment.content}
                        </p>
                      )}
                    </div>

                    {/* Comment Media & Stickers */}
                    {(cleanMedia.length > 0 || cleanStickers.length > 0) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {cleanMedia.map((url, idx) => (
                          <CommentMediaThumb
                            key={`${key}-m-${idx}`}
                            url={url}
                            alt={`รูปภาพคอมเมนต์ของ ${comment.authorName}`}
                            onOpen={() => setLightbox({ items: commentAssets, index: idx })}
                          />
                        ))}
                        {cleanStickers.map((url, idx) => (
                          <div key={`${key}-stk-${idx}`} className="flex flex-col items-center gap-1">
                            <CommentMediaThumb
                              url={url}
                              alt={comment.stickerLabels?.[idx] || `สติกเกอร์ของ ${comment.authorName}`}
                              isSticker
                              onOpen={() =>
                                setLightbox({
                                  items: commentAssets,
                                  index: cleanMedia.length + idx,
                                })
                              }
                            />
                            <span className="text-[10px] text-slate-500">
                              {comment.stickerLabels?.[idx] || 'สติกเกอร์'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Parent Post Context */}
                    <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs text-slate-600 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-800">
                          โพสต์ต้นทางโดย {item.postAuthorName} ·{' '}
                          <span className="font-mono tabular-nums text-slate-500">
                            {new Date(item.postedAt).toLocaleString('th-TH')}
                          </span>
                        </span>
                        {item.postMatchedTags.length > 0 && (
                          <span className="text-slate-500">
                            แท็ก: {item.postMatchedTags.join(' · ')}
                          </span>
                        )}
                      </div>
                      <p className="text-slate-600 line-clamp-2 whitespace-pre-line">
                        {item.postContent}
                      </p>
                    </div>

                    {/* Footer Link */}
                    <div className="flex items-center justify-between pt-1 text-xs">
                      <a
                        href={item.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
                      >
                        <span>เปิดดูโพสต์บน Facebook</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <span className="font-mono text-[11px] text-slate-400">
                        Post ID: {item.fbPostId}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>

            {totalPages > 1 && (
              <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="text-slate-600 font-mono tabular-nums">
                  แสดง {pageRangeStart}–{pageRangeEnd} จากทั้งหมด {totalMatched} รายการ
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => goToPage(safePage - 1)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 rounded-lg text-slate-700 font-medium cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>ก่อนหน้า</span>
                  </button>

                  {pageNumbers.map((p, idx) =>
                    p === 'ellipsis' ? (
                      <span key={`e-${idx}`} className="px-2 text-slate-400">
                        …
                      </span>
                    ) : (
                      <button
                        key={p}
                        type="button"
                        onClick={() => goToPage(p)}
                        className={`min-w-[32px] px-2.5 py-1.5 rounded-lg font-mono tabular-nums font-medium cursor-pointer transition-colors ${
                          p === safePage
                            ? 'bg-slate-900 text-white'
                            : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {p}
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => goToPage(safePage + 1)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 rounded-lg text-slate-700 font-medium cursor-pointer disabled:cursor-not-allowed"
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

      {/* Lightbox Modal */}
      {lightbox && lightbox.items[lightbox.index] && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="relative max-w-4xl w-full bg-white rounded-xl overflow-hidden border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-4 text-xs">
              <div className="min-w-0">
                <span className="font-semibold text-slate-900">
                  {lightbox.items[lightbox.index].kind}
                </span>
                <span className="mx-2 text-slate-300">·</span>
                <span className="text-slate-600 truncate">
                  {lightbox.items[lightbox.index].caption}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="font-mono tabular-nums text-slate-500">
                  {lightbox.index + 1} / {lightbox.items.length}
                </span>
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                  aria-label="ปิดรูปภาพ"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="bg-slate-950 flex items-center justify-center min-h-[320px] max-h-[75vh] p-4 relative">
              {(() => {
                const activeDisplay = parseMediaDisplayUrl(lightbox.items[lightbox.index].url);
                if (activeDisplay.isSprite) {
                  return (
                    <div className="w-60 h-60 rounded-lg overflow-hidden bg-white p-2">
                      <div className="relative w-full h-full overflow-hidden">
                        <img
                          src={activeDisplay.cleanUrl}
                          alt={lightbox.items[lightbox.index].caption}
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
                    alt={lightbox.items[lightbox.index].caption}
                    referrerPolicy="no-referrer"
                    className="max-h-[70vh] max-w-full object-contain"
                  />
                );
              })()}
              {lightbox.items.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setLightbox((prev) =>
                        prev
                          ? { ...prev, index: (prev.index - 1 + prev.items.length) % prev.items.length }
                          : null
                      )
                    }
                    className="absolute left-3 top-1/2 -translate-y-1/2 p-2 rounded-lg bg-white/90 hover:bg-white text-slate-900 cursor-pointer"
                    aria-label="รูปก่อนหน้า"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setLightbox((prev) =>
                        prev ? { ...prev, index: (prev.index + 1) % prev.items.length } : null
                      )
                    }
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-2 rounded-lg bg-white/90 hover:bg-white text-slate-900 cursor-pointer"
                    aria-label="รูปถัดไป"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
