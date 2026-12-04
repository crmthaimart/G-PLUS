import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Plus, Trash2, XCircle } from 'lucide-react';
import { createKeyword, deleteKeyword, fetchKeywords, updateKeyword } from '../api';
import type { KeywordCategory, KeywordRule } from '../types';

interface KeywordsViewProps {
  canEdit: boolean;
}

const CATEGORY_LABEL: Record<KeywordCategory, string> = {
  brand: 'ชื่อแบรนด์',
  product: 'ชื่อสินค้า / รุ่น',
  complaint: 'คำร้องเรียน',
  crisis: 'คำสำคัญวิกฤต (Crisis)',
};

export function KeywordsView({ canEdit }: KeywordsViewProps) {
  const [keywords, setKeywords] = useState<KeywordRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    keyword: '',
    tagLabel: '',
    category: 'brand' as KeywordCategory,
    isCrisis: false,
    isActive: true,
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchKeywords();
      setKeywords(res.keywords);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดคีย์เวิร์ดได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await createKeyword(form);
      setForm({ keyword: '', tagLabel: '', category: 'brand', isCrisis: false, isActive: true });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เพิ่มคำสำคัญไม่สำเร็จ');
    }
  };

  const toggleActive = async (rule: KeywordRule) => {
    setError(null);
    try {
      await updateKeyword(rule.id, { isActive: !rule.isActive });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'อัปเดตสถานะไม่สำเร็จ');
    }
  };

  const toggleCrisis = async (rule: KeywordRule) => {
    setError(null);
    try {
      await updateKeyword(rule.id, { isCrisis: !rule.isCrisis });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'อัปเดต Crisis flag ไม่สำเร็จ');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await deleteKeyword(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ลบคำสำคัญไม่สำเร็จ');
    }
  };

  return (
    <div className="space-y-6">
      {!canEdit && (
        <div className="px-4 py-3 text-xs text-slate-700 bg-slate-100 border border-slate-200 rounded-lg">
          บัญชีของคุณมีสิทธิ์เฉพาะการดูรายการคำสำคัญ (View Only)
        </div>
      )}

      {error && (
        <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {canEdit && (
        <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">
            เพิ่มกฎคำสำคัญ (Keyword Matching & Auto-Tagging)
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                คำสำคัญที่ตรวจจับ
              </label>
              <input
                type="text"
                required
                value={form.keyword}
                onChange={(e) => setForm((f) => ({ ...f, keyword: e.target.value }))}
                placeholder="เช่น ส่งช้า, คืนเงิน"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                ป้ายกำกับ (Tag Label)
              </label>
              <input
                type="text"
                value={form.tagLabel}
                onChange={(e) => setForm((f) => ({ ...f, tagLabel: e.target.value }))}
                placeholder="เช่น ร้องเรียนขนส่ง"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                หมวดหมู่
              </label>
              <select
                value={form.category}
                onChange={(e) => {
                  const cat = e.target.value as KeywordCategory;
                  setForm((f) => ({
                    ...f,
                    category: cat,
                    isCrisis: cat === 'crisis' ? true : f.isCrisis,
                  }));
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="brand">ชื่อแบรนด์</option>
                <option value="product">ชื่อสินค้า / รุ่น</option>
                <option value="complaint">คำร้องเรียน</option>
                <option value="crisis">คำสำคัญวิกฤต (Crisis)</option>
              </select>
            </div>

            <label className="flex items-center gap-2 py-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.isCrisis}
                onChange={(e) => setForm((f) => ({ ...f, isCrisis: e.target.checked }))}
                className="w-4 h-4 rounded border-slate-300"
              />
              <span>แจ้งเตือนทันทีเมื่อพบ (Crisis)</span>
            </label>

            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>เพิ่มคีย์เวิร์ด</span>
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            รายการคำสำคัญสำหรับติดแท็กและตรวจจับวิกฤต
          </h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">{keywords.length} กฎ</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                <th className="py-3 px-4">คำสำคัญ (Keyword)</th>
                <th className="py-3 px-4">ป้ายกำกับ (Tag)</th>
                <th className="py-3 px-4">หมวดหมู่</th>
                <th className="py-3 px-4">แจ้งเตือนวิกฤต</th>
                <th className="py-3 px-4">สถานะ</th>
                {canEdit && <th className="py-3 px-4 text-right">ลบ</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                    กำลังโหลดข้อมูล...
                  </td>
                </tr>
              ) : (
                keywords.map((k) => (
                  <tr key={k.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-semibold text-slate-900">{k.keyword}</td>
                    <td className="py-3 px-4 text-xs text-slate-700">{k.tagLabel}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">{CATEGORY_LABEL[k.category]}</td>
                    <td className="py-3 px-4 text-xs">
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => toggleCrisis(k)}
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          canEdit ? 'cursor-pointer' : 'cursor-default'
                        } ${k.isCrisis ? 'text-red-700' : 'text-slate-400'}`}
                      >
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>{k.isCrisis ? 'Crisis Alert' : 'ปกติ'}</span>
                      </button>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <button
                        type="button"
                        disabled={!canEdit}
                        onClick={() => toggleActive(k)}
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          canEdit ? 'cursor-pointer' : 'cursor-default'
                        } ${k.isActive ? 'text-emerald-700' : 'text-slate-400'}`}
                      >
                        {k.isActive ? (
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
                    {canEdit && (
                      <td className="py-3 px-4 text-right">
                        <button
                          onClick={() => handleDelete(k.id)}
                          className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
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
