import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Layers,
  Repeat,
  UserX,
  Users,
} from 'lucide-react';
import type { GroupType, PatternsResponse, RecurringIssueItem, RepeatAuthorItem, TopicSamplePost } from '../types';

const SEGMENT_BADGE: Record<GroupType, { cls: string; label: string }> = {
  company: { cls: 'bg-blue-50 text-blue-700 border-blue-200', label: 'แบรนด์เรา' },
  competitor: { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: 'คู่แข่ง' },
  community: { cls: 'bg-slate-100 text-slate-700 border-slate-200', label: 'ชุมชน' },
};

const ISSUE_CLASS_META: Record<RecurringIssueItem['classification'], { cls: string; label: string; desc: string }> = {
  systemic: {
    cls: 'bg-red-50 text-red-700 border-red-200',
    label: 'ปัญหาเชิงระบบ (หลายคน)',
    desc: 'หลายบัญชีเจอปัญหาเดียวกัน ควรตรวจระบบจริง',
  },
  mixed: {
    cls: 'bg-amber-50 text-amber-800 border-amber-200',
    label: 'ผสม (คนซ้ำ + หลายคน)',
    desc: 'มีทั้งผู้โพสต์ซ้ำและบัญชีอื่นๆ เจอร่วมกัน',
  },
  individual: {
    cls: 'bg-slate-100 text-slate-700 border-slate-200',
    label: 'เฉพาะบุคคล / โพสต์ซ้ำ',
    desc: 'กระจุกตัวอยู่ที่ 1–2 บัญชีเท่านั้น',
  },
};

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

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

function MiniSample({ sample }: { sample: TopicSamplePost }) {
  const seg = SEGMENT_BADGE[sample.groupType] ?? SEGMENT_BADGE.community;
  return (
    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className={`px-1.5 py-0.5 rounded border font-medium ${seg.cls}`}>{seg.label}</span>
          <span className="font-medium text-slate-700 truncate max-w-[180px]">{sample.groupName}</span>
          {sample.isCrisis && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-red-50 border border-red-200 text-red-700 font-medium">
              <AlertTriangle className="w-2.5 h-2.5" />
              วิกฤต
            </span>
          )}
        </div>
        <span className="text-slate-500 font-mono tabular-nums shrink-0">{formatDateTime(sample.postedAt)}</span>
      </div>
      <p className="text-xs text-slate-700 leading-relaxed break-words">{sample.snippet || '(ไม่มีข้อความ)'}</p>
      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
        <span className="truncate">โดย {sample.authorName}</span>
        {isSafeHttpUrl(sample.postUrl) && (
          <a
            href={sample.postUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-800 font-medium shrink-0"
          >
            <span>เปิดโพสต์</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>
    </div>
  );
}

export function RepeatIssuesPanel({ data }: { data: PatternsResponse | null }) {
  const [issueFilter, setIssueFilter] = useState<'all' | RecurringIssueItem['classification']>('all');
  const [authorFilter, setAuthorFilter] = useState<'all' | RepeatAuthorItem['classification']>('all');
  const [expandedAuthorKey, setExpandedAuthorKey] = useState<string | null>(null);
  const [expandedIssueId, setExpandedIssueId] = useState<string | null>(null);

  const filteredIssues = useMemo(() => {
    const list = data?.recurringIssues ?? [];
    if (issueFilter === 'all') return list;
    return list.filter((i) => i.classification === issueFilter);
  }, [data, issueFilter]);

  const filteredAuthors = useMemo(() => {
    const list = data?.repeatAuthors ?? [];
    if (authorFilter === 'all') return list;
    return list.filter((a) => a.classification === authorFilter);
  }, [data, authorFilter]);

  return (
    <div className="space-y-6">
      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
          <div className="text-xs font-medium text-slate-500">โพสต์ร้องเรียน / วิกฤต</div>
          <div className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {(data?.summary.totalComplaintPosts ?? 0).toLocaleString()}
          </div>
          <div className="text-xs text-slate-500">รวมโพสต์เชิงลบและโพสต์เข้าข่ายวิกฤต</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
          <div className="text-xs font-medium text-slate-500">ผู้โพสต์ร้องเรียนซ้ำ (≥ 2 ครั้ง)</div>
          <div className="text-2xl font-semibold text-amber-700 font-mono tabular-nums">
            {(data?.summary.repeatAuthorCount ?? 0).toLocaleString()}
          </div>
          <div className="text-xs text-slate-500">
            โพสต์ข้ามหลายกลุ่ม{' '}
            <span className="font-mono tabular-nums font-semibold text-slate-800">
              {data?.summary.crossGroupRepeatAuthorCount ?? 0}
            </span>{' '}
            บัญชี
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
          <div className="text-xs font-medium text-slate-500">ปัญหาเชิงระบบ (หลายคน)</div>
          <div className="text-2xl font-semibold text-red-700 font-mono tabular-nums">
            {(data?.summary.systemicIssueCount ?? 0).toLocaleString()}
          </div>
          <div className="text-xs text-slate-500">≥ 3 บัญชีเจอปัญหาเดียวกัน ไม่กระจุกคนเดียว</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
          <div className="text-xs font-medium text-slate-500">ปัญหาเฉพาะบุคคล</div>
          <div className="text-2xl font-semibold text-slate-800 font-mono tabular-nums">
            {(data?.summary.individualIssueCount ?? 0).toLocaleString()}
          </div>
          <div className="text-xs text-slate-500">พบเฉพาะ 1–2 บัญชีโพสต์ร้องเรียนซ้ำ</div>
        </div>
      </div>

      {/* Main Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Recurring Issues */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-slate-700" />
                <h3 className="text-sm font-semibold text-slate-900">
                  แยกปัญหาเชิงระบบ vs ปัญหาเฉพาะบุคคล
                </h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                คลิกแต่ละรายการเพื่อดูตัวอย่างโพสต์ร้องเรียนที่เกี่ยวข้อง
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg text-[11px]">
              {[
                { id: 'all', label: 'ทั้งหมด' },
                { id: 'systemic', label: 'เชิงระบบ' },
                { id: 'mixed', label: 'ผสม' },
                { id: 'individual', label: 'เฉพาะบุคคล' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setIssueFilter(opt.id as typeof issueFilter)}
                  className={`px-2 py-1 rounded-md font-medium cursor-pointer whitespace-nowrap ${
                    issueFilter === opt.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {filteredIssues.length === 0 ? (
            <div className="min-h-[200px] flex items-center justify-center text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg text-center px-6">
              ยังไม่พบหัวข้อที่ถูกร้องเรียนซ้ำในช่วงเวลาที่เลือก
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredIssues.map((issue) => {
                const meta = ISSUE_CLASS_META[issue.classification];
                const expanded = expandedIssueId === issue.id;
                return (
                  <div key={issue.id} className="rounded-lg border border-slate-200 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setExpandedIssueId(expanded ? null : issue.id)}
                      className="w-full text-left p-3.5 hover:bg-slate-50/80 transition-colors cursor-pointer space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">{issue.label}</span>
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-medium ${meta.cls}`}>
                              {meta.label}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">{meta.desc}</div>
                        </div>
                        <div className="text-right shrink-0 font-mono tabular-nums">
                          <div className="text-xs font-semibold text-slate-900">{issue.complaintCount} โพสต์</div>
                          <div className="text-[11px] text-slate-500">{issue.distinctAuthors} บัญชี</div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 font-mono tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Users className="w-3 h-3 text-slate-400" />
                          ผู้โพสต์ไม่ซ้ำ {issue.distinctAuthors}
                        </span>
                        <span>สัดส่วนคนอันดับ 1: {issue.topAuthorSharePercent.toFixed(0)}%</span>
                        <span>{issue.groupCount} กลุ่ม</span>
                        {issue.crisisCount > 0 && (
                          <span className="text-red-700 font-semibold">วิกฤต {issue.crisisCount}</span>
                        )}
                      </div>
                    </button>

                    {expanded && issue.samples.length > 0 && (
                      <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-100 space-y-2 bg-white">
                        {issue.samples.map((s) => (
                          <MiniSample key={`${issue.id}-${s.id}`} sample={s} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Repeat Authors */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5">
                <Repeat className="w-4 h-4 text-slate-700" />
                <h3 className="text-sm font-semibold text-slate-900">
                  บัญชีที่โพสต์ร้องเรียนซ้ำบ่อย (Repeat Authors)
                </h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                ตรวจจับผู้โพสต์เดิมที่ร้องเรียน ≥ 2 ครั้งในช่วง 14 วัน เพื่อติดตามดูแลเฉพาะราย
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-[11px]">
              {[
                { id: 'all', label: 'ทั้งหมด' },
                { id: 'cross_group_repeat', label: 'ข้ามกลุ่ม' },
                { id: 'single_group_repeat', label: 'กลุ่มเดียว' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAuthorFilter(opt.id as typeof authorFilter)}
                  className={`px-2 py-1 rounded-md font-medium cursor-pointer whitespace-nowrap ${
                    authorFilter === opt.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {filteredAuthors.length === 0 ? (
            <div className="min-h-[200px] flex flex-col items-center justify-center gap-2 text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg text-center px-6">
              <UserX className="w-5 h-5 text-slate-400" />
              <span>ยังไม่พบบัญชีที่โพสต์ร้องเรียนซ้ำ ≥ 2 ครั้งในช่วงเวลาที่เลือก</span>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredAuthors.map((author) => {
                const expanded = expandedAuthorKey === author.authorKey;
                return (
                  <div key={author.authorKey} className="rounded-lg border border-slate-200 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setExpandedAuthorKey(expanded ? null : author.authorKey)}
                      className="w-full text-left p-3.5 hover:bg-slate-50/80 transition-colors cursor-pointer space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 truncate max-w-[240px]">
                              {author.authorName}
                            </span>
                            {author.classification === 'cross_group_repeat' ? (
                              <span className="px-2 py-0.5 rounded border border-red-200 bg-red-50 text-red-700 text-[11px] font-medium">
                                โพสต์ข้าม {author.groupCount} กลุ่ม
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-800 text-[11px] font-medium">
                                ร้องเรียนซ้ำกลุ่มเดิม
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            พบล่าสุด {formatDateTime(author.lastSeenAt)} · โพสต์ทั้งหมด {author.totalPosts} โพสต์
                          </div>
                        </div>

                        <div className="text-right shrink-0 font-mono tabular-nums">
                          <div className="text-xs font-semibold text-red-700">{author.complaintCount} ครั้ง</div>
                          {author.crisisCount > 0 && (
                            <div className="text-[11px] text-red-600">วิกฤต {author.crisisCount}</div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {author.topTopics.map((t) => (
                          <span
                            key={t.label}
                            className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium"
                          >
                            {t.label} ({t.count})
                          </span>
                        ))}
                        {author.groups.slice(0, 2).map((g) => (
                          <span key={g.groupId} className="text-slate-500">
                            • {g.groupName} ({g.count})
                          </span>
                        ))}
                      </div>
                    </button>

                    {expanded && (
                      <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-100 space-y-2 bg-white">
                        {isSafeHttpUrl(author.authorUrl) && (
                          <div className="flex justify-end">
                            <a
                              href={author.authorUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] text-blue-700 hover:text-blue-800 font-medium"
                            >
                              <span>ดูโปรไฟล์ผู้โพสต์</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        )}
                        {author.samples.map((s) => (
                          <MiniSample key={`${author.authorKey}-${s.id}`} sample={s} />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
