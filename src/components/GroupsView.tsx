import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  createGroup,
  deleteGroup,
  fetchGroups,
  triggerGroupSync,
  updateGroup,
} from '../api';
import type {
  FbGroup,
  FrequencyMinutes,
  GroupPrivacy,
  GroupStatus,
  GroupType,
  SourceKind,
  SyncRangeFilter,
} from '../types';

interface GroupsViewProps {
  canEdit: boolean;
  syncCompletedTick?: number;
  onTriggerAllSync?: (filter?: SyncRangeFilter) => void;
  onTriggerSingleGroup?: (
    dbId: string,
    fbGroupId: string,
    groupName: string,
    filter?: SyncRangeFilter
  ) => Promise<void>;
  isSyncRunning?: boolean;
  isSyncTriggering?: boolean;
}

const TYPE_LABEL: Record<GroupType, string> = {
  company: 'กลุ่ม/เพจของบริษัท',
  competitor: 'กลุ่มคู่แข่ง',
  community: 'กลุ่มชุมชนทั่วไป',
};

export function GroupsView({
  canEdit,
  syncCompletedTick = 0,
  onTriggerAllSync,
  onTriggerSingleGroup,
  isSyncRunning = false,
  isSyncTriggering = false,
}: GroupsViewProps) {
  const [groups, setGroups] = useState<FbGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [form, setForm] = useState({
    urlOrId: '',
    name: '',
    sourceKind: 'group' as SourceKind,
    type: 'community' as GroupType,
    privacy: 'public' as GroupPrivacy,
    status: 'active' as GroupStatus,
    frequencyMinutes: 15 as FrequencyMinutes,
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchGroups();
      setGroups(res.groups);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดรายการกลุ่มได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, syncCompletedTick]);

  const resetForm = () => {
    setEditingId(null);
    setForm({
      urlOrId: '',
      name: '',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editingId) {
        await updateGroup(editingId, form);
      } else {
        await createGroup(form);
      }
      resetForm();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'บันทึกกลุ่มไม่สำเร็จ');
    }
  };

  const handleToggleStatus = async (group: FbGroup) => {
    setError(null);
    try {
      await updateGroup(group.id, {
        status: group.status === 'active' ? 'inactive' : 'active',
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เปลี่ยนสถานะไม่สำเร็จ');
    }
  };

  const [notice, setNotice] = useState<string | null>(null);

  const handleTrigger = async (group: FbGroup) => {
    setError(null);
    setNotice(null);
    try {
      if (onTriggerSingleGroup) {
        await onTriggerSingleGroup(group.id, group.groupId, group.name);
        await load();
      } else {
        const res = await triggerGroupSync(group.id);
        await load();
        setNotice(
          `ส่งคิวสั่งดึงข้อมูลกลุ่ม "${res.group.name}" ให้ Chrome Extension แล้ว (จะเริ่มซิงค์อัตโนมัติในรอบถัดไปภายใน 1 นาที หรือกด "ซิงค์ทุกกลุ่ม" ที่ Extension)`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'สั่งซิงค์ไม่สำเร็จ');
    }
  };

  const handleDelete = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      window.setTimeout(() => {
        setConfirmDeleteId((cur) => (cur === id ? null : cur));
      }, 4500);
      return;
    }
    setConfirmDeleteId(null);
    setError(null);
    try {
      await deleteGroup(id);
      if (editingId === id) resetForm();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ลบกลุ่มไม่สำเร็จ');
    }
  };

  return (
    <div className="space-y-6">
      {!canEdit && (
        <div className="px-4 py-3 text-xs text-slate-700 bg-slate-100 border border-slate-200 rounded-lg">
          บัญชีของคุณมีสิทธิ์ดูข้อมูลและกดส่งคำขอดึงข้อมูลไปยังคิวเครื่อง Admin ได้ (ไม่สามารถเพิ่ม แก้ไข หรือลบกลุ่มได้)
        </div>
      )}

      {error && (
        <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {notice && (
        <div className="px-4 py-3 text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg">
          {notice}
        </div>
      )}

      {canEdit && (
        <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              {editingId ? 'แก้ไขข้อมูลกลุ่ม/เพจเป้าหมาย' : 'เพิ่ม Facebook Group หรือเพจที่ต้องการติดตาม'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                ยกเลิกการแก้ไข
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                URL กลุ่ม / เพจ หรือ ID
              </label>
              <input
                type="text"
                required
                value={form.urlOrId}
                onChange={(e) => setForm((f) => ({ ...f, urlOrId: e.target.value }))}
                placeholder="https://www.facebook.com/groups/... หรือ profile.php?id=..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                ชื่อกลุ่ม / เพจสำหรับแสดงผล
              </label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="เช่น เสียงจากผู้ค้าไทยมาร์ท"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                ประเภทกลุ่ม
              </label>
              <select
                value={form.type}
                onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as GroupType }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="company">กลุ่มของบริษัท</option>
                <option value="competitor">กลุ่มคู่แข่ง</option>
                <option value="community">กลุ่มชุมชนทั่วไป</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                ลักษณะความเป็นส่วนตัว
              </label>
              <select
                value={form.privacy}
                onChange={(e) => setForm((f) => ({ ...f, privacy: e.target.value as GroupPrivacy }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="public">กลุ่มสาธารณะ (Public Group)</option>
                <option value="private">กลุ่มปิด (Private Group — ดึงผ่าน Chrome Extension)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                รอบเวลาการดึงข้อมูล
              </label>
              <select
                value={form.frequencyMinutes}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    frequencyMinutes: Number(e.target.value) as FrequencyMinutes,
                  }))
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value={15}>ทุก 15 นาที</option>
                <option value={30}>ทุก 30 นาที</option>
                <option value={60}>ทุก 60 นาที</option>
              </select>
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{editingId ? 'บันทึกการแก้ไข' : 'เพิ่มกลุ่มเป้าหมาย'}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Groups Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-900">รายการกลุ่มและเพจ Facebook ที่ติดตาม</h2>
            <span className="text-xs text-slate-500 font-mono tabular-nums">{groups.length} รายการ</span>
          </div>
          {onTriggerAllSync && (
            <button
              type="button"
              onClick={() => onTriggerAllSync()}
              disabled={isSyncTriggering}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncRunning ? 'animate-spin' : ''}`} />
              <span>
                {isSyncRunning
                  ? 'กำลังดึง (คลิกเพื่อปิดแท็บเดิมและดึงใหม่)'
                  : `ดึงข้อมูลทุกกลุ่ม/เพจตอนนี้ (${groups.filter((g) => g.status === 'active').length})`}
              </span>
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                <th className="py-3 px-4">ชื่อกลุ่ม / เพจ · ID</th>
                <th className="py-3 px-4">ชนิด · ประเภท · ความเป็นส่วนตัว</th>
                <th className="py-3 px-4">รอบดึงข้อมูล</th>
                <th className="py-3 px-4">สถานะ</th>
                <th className="py-3 px-4">ซิงค์ล่าสุด</th>
                {(canEdit || onTriggerSingleGroup) && (
                  <th className="py-3 px-4 text-right">{canEdit ? 'จัดการ' : 'ดึงข้อมูล'}</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                    กำลังโหลดรายการกลุ่มและเพจ...
                  </td>
                </tr>
              ) : groups.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                    ยังไม่มีรายการกลุ่มเป้าหมาย
                  </td>
                </tr>
              ) : (
                groups.map((g) => (
                  <tr key={g.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{g.name}</div>
                      <div className="flex items-center gap-2 text-xs text-slate-500 font-mono">
                        <span>{g.groupId}</span>
                        <a
                          href={g.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-700 hover:underline inline-flex items-center gap-0.5"
                        >
                          <span>{g.sourceKind === 'page' ? 'เปิดเพจ' : 'เปิดกลุ่ม'}</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-700">
                      {g.sourceKind === 'page' ? 'เพจ' : 'กลุ่ม'} · {TYPE_LABEL[g.type]} ·{' '}
                      {g.privacy === 'private' ? 'กลุ่มปิด' : 'สาธารณะ'}
                    </td>
                    <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-700">
                      ทุก {g.frequencyMinutes} นาที
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => handleToggleStatus(g)}
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          canEdit ? 'cursor-pointer' : 'cursor-default'
                        } ${g.status === 'active' ? 'text-emerald-700' : 'text-slate-500'}`}
                      >
                        {g.status === 'active' ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Active</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Inactive</span>
                          </>
                        )}
                      </button>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 font-mono tabular-nums">
                      {g.lastScrapedAt
                        ? new Date(g.lastScrapedAt).toLocaleString('th-TH')
                        : 'ยังไม่เคยซิงค์'}
                      {g.forceSyncRequestedAt &&
                        (!g.lastScrapedAt ||
                          Date.parse(g.forceSyncRequestedAt) > Date.parse(g.lastScrapedAt)) && (
                          <div className="text-blue-700 font-sans mt-0.5">
                            อยู่ในคิวรอดึงข้อมูล (Extension)
                          </div>
                        )}
                      {g.lastError && (
                        <div className="text-red-700 font-sans mt-0.5">{g.lastError}</div>
                      )}
                    </td>
                    {(canEdit || onTriggerSingleGroup) && (
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleTrigger(g)}
                            title="สั่ง Chrome Extension (เครื่อง Admin) ดึงข้อมูลกลุ่ม/เพจนี้"
                            className="p-1.5 text-slate-600 hover:text-blue-700 cursor-pointer"
                          >
                            <Play className="w-4 h-4" />
                          </button>
                          {canEdit && (
                            <>
                              <button
                                onClick={() => {
                                  setEditingId(g.id);
                                  setForm({
                                    urlOrId: g.url,
                                    name: g.name,
                                    sourceKind: g.sourceKind || 'group',
                                    type: g.type,
                                    privacy: g.privacy,
                                    status: g.status,
                                    frequencyMinutes: g.frequencyMinutes,
                                  });
                                }}
                                title="แก้ไข"
                                className="p-1.5 text-slate-600 hover:text-slate-900 cursor-pointer"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                              {confirmDeleteId === g.id ? (
                                <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => handleDelete(g.id)}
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
                                  onClick={() => handleDelete(g.id)}
                                  title="ลบกลุ่ม"
                                  className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
