import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Inbox,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  approveAllSyncRequests,
  approveSyncRequest,
  clearSyncRequests,
  deleteSyncRequest,
  dispatchSyncRequest,
  fetchSyncRequests,
  rejectSyncRequest,
  updateSyncRequestSettings,
} from '../api';
import type { SyncRequest, SyncRequestStatus, SyncRequestType } from '../types';

interface SyncRequestsViewProps {
  canEdit: boolean;
  syncCompletedTick: number;
  requestTick: number;
  extensionConnected?: boolean;
  extensionRunning?: boolean;
  extensionVersion?: string | null;
  onPendingCountChange?: (count: number) => void;
  onRequestApproved?: (opts?: { force?: boolean; request?: SyncRequest; requestedAt?: string }) => void;
}

const TYPE_LABEL: Record<SyncRequestType, string> = {
  all: 'ทุกกลุ่ม/เพจ',
  group: 'กลุ่ม/เพจเดี่ยว',
  watchlist: 'โพสต์ปักหมุด',
  post: 'คอมเมนต์รายโพสต์',
};

const STATUS_META: Record<
  SyncRequestStatus,
  { label: string; className: string; icon: React.ComponentType<{ className?: string }> }
> = {
  pending: {
    label: 'รออนุมัติ',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    icon: Clock,
  },
  approved: {
    label: 'อนุมัติแล้ว (รอดึง)',
    className: 'bg-blue-50 text-blue-800 border-blue-200',
    icon: RefreshCw,
  },
  completed: {
    label: 'ดึงข้อมูลเสร็จสิ้น',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    icon: CheckCircle2,
  },
  rejected: {
    label: 'ปฏิเสธแล้ว',
    className: 'bg-red-50 text-red-800 border-red-200',
    icon: XCircle,
  },
  failed: {
    label: 'ไม่สำเร็จ',
    className: 'bg-red-50 text-red-800 border-red-200',
    icon: XCircle,
  },
};

export function SyncRequestsView({
  canEdit,
  syncCompletedTick,
  requestTick,
  extensionConnected = false,
  extensionRunning = false,
  extensionVersion = null,
  onPendingCountChange,
  onRequestApproved,
}: SyncRequestsViewProps) {
  const [requests, setRequests] = useState<SyncRequest[]>([]);
  const [autoApproveEnabled, setAutoApproveEnabled] = useState(false);
  const [canApprove, setCanApprove] = useState(canEdit);
  const [filterStatus, setFilterStatus] = useState<'all' | SyncRequestStatus>('all');
  const [loading, setLoading] = useState(true);
  const [savingAutoApprove, setSavingAutoApprove] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [approvingAll, setApprovingAll] = useState(false);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState<{ type: 'info' | 'error'; message: string } | null>(null);

  const loadRequests = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetchSyncRequests();
        setRequests(res.requests);
        setAutoApproveEnabled(Boolean(res.autoApproveEnabled));
        setCanApprove(Boolean(res.canApprove));
        onPendingCountChange?.(res.pendingCount);
      } catch (err) {
        if (!silent) {
          setNotice({
            type: 'error',
            message: err instanceof Error ? err.message : 'ไม่สามารถโหลดรายการคำขอได้',
          });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onPendingCountChange]
  );

  useEffect(() => {
    void loadRequests(false);
  }, [loadRequests]);

  useEffect(() => {
    if (syncCompletedTick > 0 || requestTick > 0) {
      void loadRequests(true);
    }
  }, [syncCompletedTick, requestTick, loadRequests]);

  useEffect(() => {
    const timer = window.setInterval(() => void loadRequests(true), 4000);
    return () => window.clearInterval(timer);
  }, [loadRequests]);

  const counts = useMemo(() => {
    const c = { all: requests.length, pending: 0, approved: 0, completed: 0, rejected: 0, failed: 0 };
    for (const r of requests) {
      c[r.status] = (c[r.status] || 0) + 1;
    }
    return c;
  }, [requests]);

  const filteredRequests = useMemo(() => {
    if (filterStatus === 'all') return requests;
    return requests.filter((r) => r.status === filterStatus);
  }, [requests, filterStatus]);

  const handleToggleAutoApprove = async () => {
    setSavingAutoApprove(true);
    setNotice(null);
    const next = !autoApproveEnabled;
    try {
      const res = await updateSyncRequestSettings(next);
      setAutoApproveEnabled(res.autoApproveEnabled);
      setNotice({
        type: 'info',
        message: next
          ? res.autoApprovedPendingCount > 0
            ? `เปิดระบบ Auto-Approve แล้ว — อนุมัติคำขอที่ค้างอยู่ ${res.autoApprovedPendingCount} รายการและส่งเข้าคิวเครื่อง Admin ทันที`
            : 'เปิดระบบ Auto-Approve แล้ว — คำขอใหม่จาก Viewer จะถูกอนุมัติและส่งให้ Chrome Extension ดึงข้อมูลอัตโนมัติ'
          : 'ปิดระบบ Auto-Approve แล้ว — คำขอใหม่จาก Viewer จะรอให้ Admin กดอนุมัติก่อนดึงข้อมูล',
      });
      await loadRequests(true);
      if (next && res.autoApprovedPendingCount > 0) {
        if (res.approvedRequests && res.approvedRequests.length === 1) {
          onRequestApproved?.({
            force: true,
            request: res.approvedRequests[0],
            requestedAt: res.requestedAt,
          });
        } else {
          onRequestApproved?.({ force: true });
        }
      }
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'ไม่สามารถอัปเดตการตั้งค่า Auto-Approve ได้',
      });
    } finally {
      setSavingAutoApprove(false);
    }
  };

  const handleApprove = async (item: SyncRequest) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const res = await approveSyncRequest(item.id);
      setNotice({
        type: 'info',
        message: `อนุมัติคำขอ "${item.targetLabel}" แล้ว — กำลังสั่ง Chrome Extension ดึงข้อมูลทันที`,
      });
      await loadRequests(true);
      onRequestApproved?.({ force: true, request: res.request, requestedAt: res.requestedAt });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'อนุมัติคำขอไม่สำเร็จ',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDispatchNow = async (item: SyncRequest) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const res = await dispatchSyncRequest(item.id);
      setNotice({
        type: 'info',
        message: extensionConnected
          ? `ส่งคำสั่งดึงข้อมูล "${item.targetLabel}" ไปที่ Chrome Extension ทันทีแล้ว`
          : `รีเฟรชคิว "${item.targetLabel}" แล้ว — แต่ยังไม่พบ Chrome Extension บนหน้านี้ กรุณารีเฟรชหน้าเว็บ (F5) บนเครื่อง Admin`,
      });
      await loadRequests(true);
      onRequestApproved?.({ force: true, request: res.request, requestedAt: res.requestedAt });
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'สั่งดึงข้อมูลไม่สำเร็จ',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveAll = async () => {
    setApprovingAll(true);
    setNotice(null);
    try {
      const res = await approveAllSyncRequests();
      setNotice({
        type: 'info',
        message: `อนุมัติคำขอทั้งหมด ${res.approvedCount} รายการแล้ว — กำลังสั่ง Chrome Extension ดึงข้อมูลทันที`,
      });
      await loadRequests(true);
      if (res.approvedCount > 0) {
        if (res.approvedRequests && res.approvedRequests.length === 1) {
          onRequestApproved?.({
            force: true,
            request: res.approvedRequests[0],
            requestedAt: res.requestedAt,
          });
        } else {
          onRequestApproved?.({ force: true });
        }
      }
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'อนุมัติทั้งหมดไม่สำเร็จ',
      });
    } finally {
      setApprovingAll(false);
    }
  };

  const handleConfirmReject = async (id: string) => {
    setBusyId(id);
    setNotice(null);
    try {
      await rejectSyncRequest(id, rejectReason);
      setRejectingId(null);
      setRejectReason('');
      setNotice({ type: 'info', message: 'ปฏิเสธคำขอเรียบร้อยแล้ว' });
      await loadRequests(true);
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'ปฏิเสธคำขอไม่สำเร็จ',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setNotice(null);
    try {
      await deleteSyncRequest(id);
      setRequests((prev) => {
        const next = prev.filter((r) => r.id !== id);
        onPendingCountChange?.(next.filter((r) => r.status === 'pending').length);
        return next;
      });
      setNotice({ type: 'info', message: 'ลบคำขอเรียบร้อยแล้ว' });
      await loadRequests(true);
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'ลบรายการไม่สำเร็จ',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleClear = async (scope: 'finished' | 'all') => {
    setClearing(true);
    setNotice(null);
    try {
      const res = await clearSyncRequests(scope);
      setConfirmClearAll(false);
      setNotice({
        type: 'info',
        message:
          res.deletedCount > 0
            ? `ลบรายการคำขอแล้ว ${res.deletedCount} รายการ`
            : 'ไม่มีรายการคำขอที่ต้องลบในหมวดนี้',
      });
      await loadRequests(true);
    } catch (err) {
      setNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'ล้างรายการคำขอไม่สำเร็จ',
      });
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Auto-Approve Policy Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
              autoApproveEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
            }`}
          >
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                ระบบอนุมัติคำขอดึงข้อมูลอัตโนมัติ (Auto-Approve)
              </h2>
              <span
                className={`px-2 py-0.5 text-[11px] font-medium rounded border ${
                  autoApproveEnabled
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {autoApproveEnabled ? 'เปิดใช้งาน' : 'รออนุมัติด้วยตนเอง'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              {autoApproveEnabled
                ? 'เมื่อ Viewer กดดึงข้อมูล ระบบจะอนุมัติให้อัตโนมัติและส่งให้ Chrome Extension บนเครื่อง Admin ดึงข้อมูลทันที'
                : 'เมื่อ Viewer กดดึงข้อมูล คำขอจะเข้ามาแสดงด้านล่างเพื่อรอ Admin กดอนุมัติก่อนสั่ง Chrome Extension ดึงข้อมูล'}
            </p>
            {canApprove && (
              <div className="flex items-center gap-1.5 text-[11px] pt-0.5">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    extensionRunning
                      ? 'bg-blue-600 animate-pulse'
                      : extensionConnected
                        ? 'bg-emerald-600'
                        : 'bg-amber-500'
                  }`}
                />
                <span
                  className={
                    extensionRunning
                      ? 'text-blue-700 font-medium'
                      : extensionConnected
                        ? 'text-emerald-700 font-medium'
                        : 'text-amber-700 font-medium'
                  }
                >
                  {extensionRunning
                    ? 'Extension กำลังดึงข้อมูลอยู่ในขณะนี้'
                    : extensionConnected
                      ? `Chrome Extension พร้อมรับคำสั่งทันที${extensionVersion ? ` (v${extensionVersion})` : ''}`
                      : 'ยังไม่พบ Chrome Extension บนหน้านี้ (กรุณารีเฟรช F5 หรือเปิดเครื่อง Admin)'}
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canApprove && (
            <button
              type="button"
              disabled={savingAutoApprove}
              onClick={() => void handleToggleAutoApprove()}
              className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60 ${
                autoApproveEnabled ? 'bg-emerald-600' : 'bg-slate-300'
              }`}
              role="switch"
              aria-checked={autoApproveEnabled}
              aria-label="เปิดปิดระบบ Auto-Approve"
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                  autoApproveEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          )}
          {canApprove && counts.pending > 0 && (
            <button
              type="button"
              disabled={approvingAll}
              onClick={() => void handleApproveAll()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{approvingAll ? 'กำลังอนุมัติ...' : `อนุมัติทั้งหมด (${counts.pending})`}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadRequests(false)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>รีเฟรช</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`px-4 py-3 text-xs rounded-lg border ${
            notice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-blue-50 border-blue-200 text-blue-900'
          }`}
        >
          {notice.message}
        </div>
      )}

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { key: 'all', label: 'ทั้งหมด' },
            { key: 'pending', label: 'รออนุมัติ' },
            { key: 'approved', label: 'อนุมัติแล้ว' },
            { key: 'completed', label: 'เสร็จสิ้น' },
            { key: 'rejected', label: 'ปฏิเสธแล้ว' },
            ...(counts.failed > 0 ? [{ key: 'failed' as const, label: 'ไม่สำเร็จ' }] : []),
          ] as Array<{ key: 'all' | SyncRequestStatus; label: string }>
        ).map((tab) => {
          const active = filterStatus === tab.key;
          const cnt = counts[tab.key];
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilterStatus(tab.key)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                active
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`font-mono tabular-nums ${
                  active ? 'text-slate-200' : 'text-slate-400'
                }`}
              >
                {cnt}
              </span>
            </button>
          );
        })}
      </div>

      {/* Requests Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Inbox className="w-4 h-4 text-slate-500" />
            <h3 className="text-sm font-semibold text-slate-900">
              {canApprove ? 'รายการคำขอดึงข้อมูลจากผู้ใช้งาน' : 'ประวัติคำขอดึงข้อมูลของคุณ'}
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canApprove && requests.length > 0 && (
              confirmClearAll ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={clearing}
                    onClick={() => void handleClear('all')}
                    className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md cursor-pointer disabled:opacity-60"
                  >
                    {clearing ? 'กำลังลบ...' : 'ยืนยันล้างทั้งหมด'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    ยกเลิก
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => setConfirmClearAll(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md cursor-pointer disabled:opacity-60"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>ล้างทั้งหมด</span>
                </button>
              )
            )}
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {filteredRequests.length} รายการ
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                <th className="py-3 px-4">เวลาที่ขอ</th>
                <th className="py-3 px-4">ผู้ขอ</th>
                <th className="py-3 px-4">ประเภท · เป้าหมาย</th>
                <th className="py-3 px-4">สถานะ</th>
                {canApprove && <th className="py-3 px-4 text-right">จัดการ</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {loading ? (
                <tr>
                  <td colSpan={canApprove ? 5 : 4} className="py-10 text-center text-xs text-slate-500">
                    กำลังโหลดรายการคำขอ...
                  </td>
                </tr>
              ) : filteredRequests.length === 0 ? (
                <tr>
                  <td colSpan={canApprove ? 5 : 4} className="py-10 text-center text-xs text-slate-500">
                    ยังไม่มีคำขอดึงข้อมูลในหมวดนี้
                  </td>
                </tr>
              ) : (
                filteredRequests.map((item) => {
                  const meta = STATUS_META[item.status];
                  const StatusIcon = meta.icon;
                  const isBusy = busyId === item.id;
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/60 align-top">
                      <td className="py-3 px-4 text-xs text-slate-600 font-mono tabular-nums whitespace-nowrap">
                        {new Date(item.requestedAt).toLocaleString('th-TH')}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <div className="font-medium text-slate-900">{item.requestedByName}</div>
                        <div className="text-slate-500">{item.requestedByEmail}</div>
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <div className="font-medium text-slate-900">{item.targetLabel}</div>
                        <div className="text-slate-500 mt-0.5">
                          {TYPE_LABEL[item.type]}
                          {item.syncWindow?.label ? ` · ${item.syncWindow.label}` : ''}
                        </div>
                        {item.rejectReason && (
                          <div className="text-red-700 mt-1">เหตุผล: {item.rejectReason}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-medium whitespace-nowrap ${meta.className}`}
                        >
                          <StatusIcon
                            className={`w-3 h-3 ${item.status === 'approved' ? 'animate-spin' : ''}`}
                          />
                          <span>
                            {item.status === 'approved'
                              ? item.dispatchedAt
                                ? 'กำลังดึงข้อมูล...'
                                : item.autoApproved
                                  ? 'อนุมัติอัตโนมัติ (รอส่งเข้า Extension)'
                                  : meta.label
                              : meta.label}
                          </span>
                        </span>
                        {item.reviewedByName && (
                          <div className="text-[11px] text-slate-400 mt-1">
                            โดย {item.reviewedByName}
                            {item.status === 'approved' && item.dispatchedAt ? ' · ส่งเข้า Extension แล้ว' : ''}
                          </div>
                        )}
                        {item.completedAt && (
                          <div
                            className={`text-[11px] font-mono mt-0.5 ${
                              item.status === 'failed' ? 'text-red-700' : 'text-emerald-700'
                            }`}
                          >
                            {item.status === 'failed' ? 'จบงาน (พบปัญหา)' : 'เสร็จ'}{' '}
                            {new Date(item.completedAt).toLocaleTimeString('th-TH', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        )}
                        {item.note && (
                          <div
                            className={`text-[11px] mt-0.5 max-w-[260px] leading-snug ${
                              item.status === 'failed'
                                ? 'text-red-700'
                                : item.note.includes('ไม่สำเร็จ') || item.note.includes('ค้าง ')
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {item.note}
                          </div>
                        )}
                      </td>
                      {canApprove && (
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {item.status === 'pending' ? (
                            rejectingId === item.id ? (
                              <div className="inline-flex items-center gap-1.5 justify-end">
                                <input
                                  type="text"
                                  value={rejectReason}
                                  onChange={(e) => setRejectReason(e.target.value)}
                                  placeholder="เหตุผล (ไม่บังคับ)"
                                  className="px-2 py-1 text-xs border border-slate-300 rounded w-36 focus:outline-none focus:border-red-500"
                                />
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleConfirmReject(item.id)}
                                  className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer disabled:opacity-60"
                                >
                                  ยืนยัน
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRejectingId(null);
                                    setRejectReason('');
                                  }}
                                  className="px-2 py-1 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                                >
                                  ยกเลิก
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1.5 justify-end">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleApprove(item)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer disabled:opacity-60"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>อนุมัติและดึง</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setRejectingId(item.id);
                                    setRejectReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg cursor-pointer disabled:opacity-60"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>ปฏิเสธ</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDelete(item.id)}
                                  title="ลบคำขอนี้"
                                  aria-label="ลบคำขอนี้"
                                  className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            )
                          ) : (
                            <div className="inline-flex items-center gap-1.5 justify-end">
                              {item.status === 'approved' && (
                                item.dispatchedAt && extensionRunning ? (
                                  <span className="text-[11px] font-medium text-blue-700 px-2 py-1">
                                    กำลังทำงานอัตโนมัติ
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleDispatchNow(item)}
                                    title="ส่งคำสั่งให้ Chrome Extension ดึงข้อมูลซ้ำอีกครั้ง"
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg cursor-pointer disabled:opacity-60"
                                  >
                                    <Play className="w-3 h-3" />
                                    <span>{isBusy ? 'กำลังส่ง...' : 'ดึงซ้ำ'}</span>
                                  </button>
                                )
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDelete(item.id)}
                                title="ลบคำขอนี้"
                                aria-label="ลบคำขอนี้"
                                className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
