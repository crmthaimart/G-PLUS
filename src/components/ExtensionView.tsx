import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Play,
  RefreshCw,
  Send,
} from 'lucide-react';
import {
  downloadExtensionZip,
  type ExtensionFileItem,
  fetchExtensionConfig,
  rotateExtensionToken,
  testIngestPipeline,
  updateExtensionSettings,
} from '../api';
import type { ExtensionBridgeStatus } from '../hooks/useExtensionSync';
import type { FrequencyMinutes, IngestionRun, PipelineSettings, SyncRangeFilter } from '../types';

interface ExtensionViewProps {
  canEdit: boolean;
  syncCompletedTick?: number;
  bridge?: ExtensionBridgeStatus;
  onTriggerAllSync?: (filter?: SyncRangeFilter) => void;
  onSettingsUpdated?: () => void;
  isSyncRunning?: boolean;
  isSyncTriggering?: boolean;
}

export function ExtensionView({
  canEdit,
  syncCompletedTick = 0,
  bridge,
  onTriggerAllSync,
  onSettingsUpdated,
  isSyncRunning = false,
  isSyncTriggering = false,
}: ExtensionViewProps) {
  const [serverOrigin, setServerOrigin] = useState('');
  const [settings, setSettings] = useState<PipelineSettings | null>(null);
  const [runs, setRuns] = useState<IngestionRun[]>([]);
  const [files, setFiles] = useState<ExtensionFileItem[]>([]);
  const [showInspector, setShowInspector] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [activeFile, setActiveFile] = useState('manifest.json');
  const [copied, setCopied] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'info'; message: string } | null>(null);

  const [testForm, setTestForm] = useState({
    groupId: '772038022637456',
    authorName: '',
    postContent: '',
    likes: 0,
    comments: 0,
    shares: 0,
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchExtensionConfig({ includeFiles: showInspector });
      setServerOrigin(res.serverOrigin);
      setSettings(res.settings);
      setRuns(res.runs);
      if (showInspector) {
        setFiles(res.files);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูล Pipeline ได้',
      });
    } finally {
      setLoading(false);
      setLoadingFiles(false);
    }
  }, [showInspector]);

  const handleToggleInspector = () => {
    const nextOpen = !showInspector;
    if (nextOpen && files.length === 0) {
      setLoadingFiles(true);
    }
    setShowInspector(nextOpen);
  };

  useEffect(() => {
    load();
  }, [load, syncCompletedTick]);

  const handleDownload = async () => {
    setDownloading(true);
    setFeedback(null);
    try {
      await downloadExtensionZip();
      setFeedback({
        type: 'info',
        message:
          'ดาวน์โหลดไฟล์ g-plus-chrome-extension.zip สำเร็จ (ตั้งค่า URL และ Token ให้อัตโนมัติแล้ว)',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'ดาวน์โหลดไม่สำเร็จ',
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setFeedback(null);
    try {
      const windowCount = Math.max(
        1,
        Math.min(15, Math.round(Number(settings.scraperWindowCount) || 3))
      );
      const res = await updateExtensionSettings({
        globalFrequencyMinutes: settings.globalFrequencyMinutes,
        historyDays: settings.historyDays ?? 15,
        engagementUpdateWindowHours: settings.engagementUpdateWindowHours,
        maxRetries: settings.maxRetries,
        scraperWindowCount: windowCount,
      });
      setSettings(res.settings);
      await load();
      onSettingsUpdated?.();
      setFeedback({
        type: 'info',
        message: `บันทึกการตั้งค่า Data Pipeline เรียบร้อยแล้ว (เปิดทำงานเบื้องหลัง ${
          res.settings.scraperWindowCount ?? windowCount
        } จอพร้อมกัน)`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'บันทึกไม่สำเร็จ',
      });
    }
  };

  const handleRotateToken = async () => {
    setFeedback(null);
    try {
      const res = await rotateExtensionToken();
      setSettings((s) => (s ? { ...s, extensionToken: res.extensionToken } : s));
      await load();
      onSettingsUpdated?.();
      setFeedback({
        type: 'info',
        message: 'สร้าง Extension Token ใหม่และซิงค์เข้าส่วนขยายบนหน้านี้แล้ว (หากใช้งานบนเครื่องอื่น กรุณาดาวน์โหลดหรืออัปเดต Token ใหม่)',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'รีเซ็ต Token ไม่สำเร็จ',
      });
    }
  };

  const handleTestIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    setTesting(true);
    setFeedback(null);
    try {
      const res = await testIngestPipeline(testForm);
      await load();
      const post = res.posts[0];
      setFeedback({
        type: 'info',
        message: `ส่งเข้า Pipeline สำเร็จ (เพิ่มใหม่ ${res.inserted}, อัปเดต ${res.updated}) · Sentiment: ${
          post?.sentiment || post?.sentimentError || 'Pending'
        }`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'ทดสอบ Pipeline ไม่สำเร็จ',
      });
    } finally {
      setTesting(false);
    }
  };

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      setFeedback({
        type: 'error',
        message: 'เบราว์เซอร์ไม่อนุญาตให้คัดลอกอัตโนมัติ กรุณากดคัดลอกจากช่องข้อความโดยตรง',
      });
    }
  };

  const currentFile = files.find((f) => f.filename === activeFile) || files[0];

  return (
    <div className="space-y-6">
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

      {/* Hero Setup Card for Free Chrome Extension */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-2 max-w-2xl">
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/Glossy_G-Plus_Logo_with_Red_Orbit_3e64a903.png"
              alt="G-PLUS"
              className="h-9 w-auto object-contain shrink-0"
            />
            <h2 className="text-base font-bold text-slate-900">
              G-PLUS Chrome Extension (ฟรี · รองรับทั้งกลุ่มปิดและกลุ่มสาธารณะ)
            </h2>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            ดึงโพสต์จากหน้าฟีดกลุ่ม Facebook ที่คุณเป็นสมาชิก (Private Group) และกลุ่มสาธารณะ (Public Group)
            โดยตรงผ่าน Chrome Browser ของผู้ใช้โดยไม่ต้องเสียค่าเช่า Scraping API รายเดือน พร้อมระบบ Retry และอัปเดตยอด Engagement ภายใน 24 ชั่วโมงแรก
          </p>
          <div className="text-xs text-slate-500 pt-1">
            วิธีติดตั้ง: แตกไฟล์ ZIP → เปิด <span className="font-mono text-slate-800">chrome://extensions</span> → เปิด{' '}
            <span className="font-medium text-slate-800">Developer mode</span> → กด{' '}
            <span className="font-medium text-slate-800">Load unpacked</span> แล้วเลือกโฟลเดอร์ที่แตกไฟล์ไว้
            (เมื่ออัปเดตเวอร์ชันใหม่ ให้กดปุ่มอัปเดต/Reload ใน <span className="font-mono text-slate-800">chrome://extensions</span> และเปิดหน้าเว็บ G-PLUS ไว้ 1 แท็บหากใช้งานบน Preview URL)
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {canEdit && onTriggerAllSync && (
            <button
              type="button"
              onClick={() => onTriggerAllSync()}
              disabled={isSyncTriggering}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isSyncRunning ? 'animate-spin' : ''}`} />
              <span>
                {isSyncRunning
                  ? bridge?.syncProgress || 'กำลังซิงค์ทุกกลุ่ม...'
                  : 'สั่ง Extension ดึงทุกกลุ่มทันที'}
              </span>
            </button>
          )}
          <button
            onClick={handleDownload}
            disabled={downloading || loading}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>{downloading ? 'กำลังสร้างไฟล์ ZIP...' : 'ดาวน์โหลด Chrome Extension (.zip)'}</span>
          </button>
        </div>
      </div>

      {/* Pipeline Settings & Token */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleSaveSettings}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-slate-900">ตั้งค่ารอบเวลาและความเสถียร Pipeline</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                รอบเวลาดึงข้อมูลอัตโนมัติ
              </label>
              <select
                disabled={!canEdit || !settings}
                value={settings?.globalFrequencyMinutes ?? 15}
                onChange={(e) =>
                  setSettings((s) =>
                    s ? { ...s, globalFrequencyMinutes: Number(e.target.value) as FrequencyMinutes } : s
                  )
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value={15}>ทุก 15 นาที</option>
                <option value={30}>ทุก 30 นาที</option>
                <option value={60}>ทุก 60 นาที</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                ช่วงดึงข้อมูลเริ่มต้น (วัน)
              </label>
              <select
                disabled={!canEdit || !settings}
                value={settings?.historyDays ?? 15}
                onChange={(e) =>
                  setSettings((s) => (s ? { ...s, historyDays: Number(e.target.value) } : s))
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono tabular-nums"
              >
                <option value={1}>24 ชั่วโมงล่าสุด (1 วัน)</option>
                <option value={7}>ย้อนหลัง 7 วัน</option>
                <option value={15}>ย้อนหลัง 15 วัน</option>
                <option value={30}>ย้อนหลัง 30 วัน</option>
                <option value={60}>ย้อนหลัง 60 วัน</option>
                <option value={90}>ย้อนหลัง 90 วัน</option>
                <option value={3650}>ทั้งหมดเท่าที่มีในกลุ่ม/เพจ</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                จำนวนจอดึงข้อมูลพร้อมกัน (จอ)
              </label>
              <select
                disabled={!canEdit || !settings}
                value={settings?.scraperWindowCount ?? 3}
                onChange={(e) =>
                  setSettings((s) =>
                    s ? { ...s, scraperWindowCount: Number(e.target.value) } : s
                  )
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono tabular-nums"
              >
                <option value={1}>1 จอ (ประหยัดทรัพยากร)</option>
                <option value={2}>2 จอ (เบา · เสถียร)</option>
                <option value={3}>3 จอ (ค่าเริ่มต้น · แนะนำ)</option>
                <option value={4}>4 จอ</option>
                <option value={5}>5 จอ</option>
                <option value={6}>6 จอ</option>
                <option value={7}>7 จอ</option>
                <option value={8}>8 จอ</option>
                <option value={9}>9 จอ</option>
                <option value={10}>10 จอ</option>
                <option value={11}>11 จอ</option>
                <option value={12}>12 จอ</option>
                <option value={13}>13 จอ</option>
                <option value={14}>14 จอ</option>
                <option value={15}>15 จอ (สูงสุด · ละเอียดเต็มรูปแบบ)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                อัปเดต Engagement (ชม.)
              </label>
              <input
                type="number"
                min={1}
                max={72}
                disabled={!canEdit || !settings}
                value={settings?.engagementUpdateWindowHours ?? 24}
                onChange={(e) =>
                  setSettings((s) =>
                    s ? { ...s, engagementUpdateWindowHours: Number(e.target.value) } : s
                  )
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                จำนวนครั้ง Retry สูงสุด
              </label>
              <input
                type="number"
                min={1}
                max={5}
                disabled={!canEdit || !settings}
                value={settings?.maxRetries ?? 3}
                onChange={(e) =>
                  setSettings((s) => (s ? { ...s, maxRetries: Number(e.target.value) } : s))
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="text-[11px] text-slate-500">
            * ระบบจะเปิดหน้าต่างเบื้องหลังแยกตามจำนวนจอที่กำหนดทำงานพร้อมกัน (ปิดจอเดิมอัตโนมัติเมื่อเริ่มรอบใหม่) — หากเครื่องช้าให้ลดเหลือ 1–2 จอ
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-2">
            <div className="text-xs font-medium text-slate-700">Endpoint และ Extension Token</div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={`${serverOrigin}/api/ingest`}
                className="flex-1 px-3 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg"
              />
              <button
                type="button"
                onClick={() => copyText('url', `${serverOrigin}/api/ingest`)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                {copied === 'url' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={settings?.extensionToken || ''}
                className="flex-1 px-3 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg"
              />
              <button
                type="button"
                onClick={() => copyText('token', settings?.extensionToken || '')}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                {copied === 'token' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
              {canEdit && (
                <button
                  type="button"
                  onClick={handleRotateToken}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>รีเซ็ต Token</span>
                </button>
              )}
            </div>
          </div>

          {canEdit && (
            <button
              type="submit"
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg cursor-pointer"
            >
              บันทึกการตั้งค่า Pipeline
            </button>
          )}
        </form>

        {/* Live Pipeline Test (Deduplication + AI + Alert) */}
        <form
          onSubmit={handleTestIngest}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              ทดสอบส่งโพสต์เข้า Data Pipeline (จำลอง Extension Payload)
            </h3>
            <Play className="w-4 h-4 text-slate-500" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Group ID</label>
              <input
                type="text"
                required
                disabled={!canEdit}
                value={testForm.groupId}
                onChange={(e) => setTestForm((f) => ({ ...f, groupId: e.target.value }))}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ชื่อผู้โพสต์</label>
              <input
                type="text"
                required
                disabled={!canEdit}
                value={testForm.authorName}
                onChange={(e) => setTestForm((f) => ({ ...f, authorName: e.target.value }))}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              ข้อความโพสต์ (ระบบจะทำ Keyword Matching + Gemini AI Sentiment + Alert อัตโนมัติ)
            </label>
            <textarea
              rows={3}
              required
              disabled={!canEdit}
              value={testForm.postContent}
              onChange={(e) => setTestForm((f) => ({ ...f, postContent: e.target.value }))}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          {canEdit && (
            <button
              type="submit"
              disabled={testing}
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{testing ? 'กำลังประมวลผล Pipeline & AI...' : 'ส่งข้อมูลทดสอบเข้า /api/ingest'}</span>
            </button>
          )}
        </form>
      </div>

      {/* Extension Source Code Inspector */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-900">
              ซอร์สโค้ด Chrome Extension (Manifest V3)
            </h3>
            <button
              type="button"
              onClick={handleToggleInspector}
              className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors cursor-pointer"
            >
              {showInspector ? 'ซ่อนซอร์สโค้ด' : 'ดูซอร์สโค้ด'}
            </button>
          </div>
          {showInspector && (
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {files.map((f) => (
                <button
                  key={f.filename}
                  onClick={() => setActiveFile(f.filename)}
                  className={`px-2.5 py-1 text-xs font-mono rounded-md transition-colors cursor-pointer ${
                    activeFile === f.filename
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.filename}
                </button>
              ))}
            </div>
          )}
        </div>

        {showInspector && loadingFiles && files.length === 0 && (
          <div className="p-6 text-center text-xs text-slate-500">กำลังโหลดซอร์สโค้ด Extension...</div>
        )}

        {showInspector && currentFile && (
          <div>
            <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span>{currentFile.description}</span>
              <button
                onClick={() => copyText(currentFile.filename, currentFile.content)}
                className="inline-flex items-center gap-1.5 text-slate-800 font-medium hover:text-blue-700 cursor-pointer"
              >
                {copied === currentFile.filename ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-700" />
                    <span>คัดลอกแล้ว</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>คัดลอกโค้ด</span>
                  </>
                )}
              </button>
            </div>
            <pre className="p-4 text-xs font-mono bg-slate-950 text-slate-100 overflow-x-auto max-h-96 leading-relaxed">
              <code>{currentFile.content}</code>
            </pre>
          </div>
        )}
      </div>

      {/* Ingestion Runs History */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">ประวัติการทำงานของ Data Pipeline</h3>
          <button
            onClick={load}
            className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>รีเฟรช</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                <th className="py-3 px-4">เวลา</th>
                <th className="py-3 px-4">แหล่งข้อมูล</th>
                <th className="py-3 px-4">กลุ่ม</th>
                <th className="py-3 px-4">ผลลัพธ์ (พบ / ใหม่ / อัปเดต)</th>
                <th className="py-3 px-4">สถานะ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500">
                    ยังไม่มีประวัติการทำงาน
                  </td>
                </tr>
              ) : (
                runs.map((run) => (
                  <tr key={run.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {new Date(run.createdAt).toLocaleString('th-TH')}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-700">{run.source}</td>
                    <td className="py-3 px-4 font-medium text-slate-900">{run.groupName}</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700">
                      <div>
                        {run.postsFound} / +{run.postsInserted} / ~{run.postsUpdated}
                      </div>
                      {(run.postsExpectedDom != null ||
                        run.uncapturedDomCards != null ||
                        run.incompleteCommentsCount != null ||
                        run.deepSyncVerifiedCount != null ||
                        run.completenessNote) && (
                        <div className="mt-1 font-sans text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          {run.postsExpectedDom != null && (
                            <span>การ์ดบนหน้า {run.postsExpectedDom}</span>
                          )}
                          {typeof run.uncapturedDomCards === 'number' && run.uncapturedDomCards > 0 && (
                            <span className="text-amber-700 font-medium">
                              หลุด {run.uncapturedDomCards}
                            </span>
                          )}
                          {typeof run.deepSyncVerifiedCount === 'number' && run.deepSyncVerifiedCount > 0 && (
                            <span className="text-emerald-700">
                              ตรวจเม้นครบ {run.deepSyncVerifiedCount}
                            </span>
                          )}
                          {typeof run.incompleteCommentsCount === 'number' && run.incompleteCommentsCount > 0 && (
                            <span className="text-amber-700">
                              เม้นยังไม่ครบ {run.incompleteCommentsCount}
                            </span>
                          )}
                          {run.completenessNote && <span>· {run.completenessNote}</span>}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {run.status === 'success' ? (
                        <span className="text-emerald-700 font-medium">
                          สำเร็จ ({run.durationMs} ms)
                        </span>
                      ) : (
                        <span className="text-red-700 font-medium">
                          ล้มเหลว ({run.attempts} ครั้ง): {run.errorMessage}
                        </span>
                      )}
                    </td>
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
