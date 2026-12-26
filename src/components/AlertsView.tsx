import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Bell, CheckCircle2, Plus, RefreshCw, Send, Trash2, XCircle } from 'lucide-react';
import {
  type AlertChannelView,
  createAlertChannel,
  deleteAlertChannel,
  fetchAlerts,
  fetchSpikeStatus,
  runSpikeCheck,
  testAlertChannel,
  updateAlertChannel,
  updateSpikeSettings,
} from '../api';
import type { AlertChannelConfig, AlertLog, SpikeAlertSettings, SpikeStatusResponse } from '../types';

interface AlertsViewProps {
  canEdit: boolean;
}

const CHANNEL_LABEL: Record<AlertChannelConfig['channelType'], string> = {
  line_oa: 'LINE OA (Messaging API)',
  line_notify: 'LINE Notify / Webhook',
  slack: 'Slack Incoming Webhook',
  lark: 'Lark (Custom Bot Webhook)',
  email_webhook: 'Email / Automation Webhook',
};

export function AlertsView({ canEdit }: AlertsViewProps) {
  const [channels, setChannels] = useState<AlertChannelView[]>([]);
  const [logs, setLogs] = useState<AlertLog[]>([]);
  const [spikeStatus, setSpikeStatus] = useState<SpikeStatusResponse | null>(null);
  const [spikeForm, setSpikeForm] = useState<SpikeAlertSettings>({
    enabled: true,
    multiplier: 2,
    minPosts: 3,
    cooldownHours: 6,
  });
  const [savingSpike, setSavingSpike] = useState(false);
  const [checkingSpike, setCheckingSpike] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: '',
    channelType: 'slack' as AlertChannelConfig['channelType'],
    webhookUrl: '',
    authToken: '',
    targetId: '',
    triggerOnNegative: true,
    triggerOnCrisisKeyword: true,
    triggerOnPipelineFailure: true,
    isActive: true,
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, spikeRes] = await Promise.all([
        fetchAlerts(),
        fetchSpikeStatus().catch(() => null),
      ]);
      setChannels(res.channels);
      setLogs(res.logs);
      if (spikeRes) {
        setSpikeStatus(spikeRes);
        setSpikeForm(spikeRes.settings);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดการตั้งค่าแจ้งเตือนได้');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleSaveSpikeSettings = async (nextOverride?: Partial<SpikeAlertSettings>) => {
    setSavingSpike(true);
    setError(null);
    setNotice(null);
    try {
      const payload = { ...spikeForm, ...(nextOverride ?? {}) };
      const res = await updateSpikeSettings(payload);
      setSpikeForm(res.settings);
      setSpikeStatus(res.status);
      setNotice('บันทึกเกณฑ์แจ้งเตือนความผิดปกติ (Spike Alert) เรียบร้อยแล้ว');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'บันทึกเกณฑ์ Spike Alert ไม่สำเร็จ');
    } finally {
      setSavingSpike(false);
    }
  };

  const handleCheckSpikeNow = async () => {
    setCheckingSpike(true);
    setError(null);
    setNotice(null);
    try {
      const res = await runSpikeCheck(true);
      setSpikeStatus(res.status);
      await load();
      if (res.dispatchedCount > 0) {
        setNotice(`ตรวจพบความผิดปกติและส่งแจ้งเตือนแล้ว ${res.dispatchedCount} รายการ`);
      } else if (res.status.hasActiveSpike) {
        setNotice('ตรวจพบความผิดปกติ แต่ยังไม่มีช่องทางแจ้งเตือนที่เปิดรับ Negative/Crisis');
      } else {
        setNotice('ตรวจสอบเรียบร้อย: ปริมาณโพสต์เชิงลบ/วิกฤตใน 24 ชม. ล่าสุดยังอยู่ในเกณฑ์ปกติ');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถตรวจสอบความผิดปกติได้');
    } finally {
      setCheckingSpike(false);
    }
  };

  useEffect(() => {
    load();
  }, [load]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await createAlertChannel(form);
      setForm({
        name: '',
        channelType: 'slack',
        webhookUrl: '',
        authToken: '',
        targetId: '',
        triggerOnNegative: true,
        triggerOnCrisisKeyword: true,
        triggerOnPipelineFailure: true,
        isActive: true,
      });
      await load();
      setNotice('เพิ่มช่องทางแจ้งเตือนเรียบร้อยแล้ว');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เพิ่มช่องทางไม่สำเร็จ');
    }
  };

  const handleTest = async (id: string) => {
    setError(null);
    setNotice(null);
    try {
      const res = await testAlertChannel(id);
      await load();
      if (res.log?.status === 'sent') {
        setNotice(`ส่งทดสอบสำเร็จ (HTTP ${res.log.responseCode})`);
      } else {
        setError(`ส่งทดสอบไม่สำเร็จ: ${res.log?.errorMessage || 'กรุณาตรวจสอบ Webhook URL / Token'}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ทดสอบไม่สำเร็จ');
    }
  };

  const handleToggleActive = async (ch: AlertChannelView) => {
    setError(null);
    try {
      await updateAlertChannel(ch.id, { isActive: !ch.isActive });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เปลี่ยนสถานะช่องทางไม่สำเร็จ');
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await deleteAlertChannel(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ลบช่องทางไม่สำเร็จ');
    }
  };

  return (
    <div className="space-y-6">
      {!canEdit && (
        <div className="px-4 py-3 text-xs text-slate-700 bg-slate-100 border border-slate-200 rounded-lg">
          บัญชีของคุณมีสิทธิ์เฉพาะการดูช่องทางและประวัติการแจ้งเตือน (View Only)
        </div>
      )}

      {error && (
        <div className="px-4 py-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {notice && (
        <div className="px-4 py-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
          {notice}
        </div>
      )}

      {/* Spike Alert Settings & Live Status */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Activity className={`w-4 h-4 ${spikeStatus?.hasActiveSpike ? 'text-red-600' : 'text-slate-700'}`} />
              <h2 className="text-sm font-semibold text-slate-900">
                แจ้งเตือนความผิดปกติอัตโนมัติ (Spike Alert)
              </h2>
              <span
                className={`px-2 py-0.5 rounded border text-[11px] font-medium ${
                  spikeStatus?.hasActiveSpike
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : spikeForm.enabled
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-slate-100 border-slate-200 text-slate-600'
                }`}
              >
                {spikeStatus?.hasActiveSpike
                  ? `พบความผิดปกติ (${spikeStatus.events.length})`
                  : spikeForm.enabled
                    ? 'เปิดเฝ้าระวังอยู่'
                    : 'ปิดใช้งาน'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              เทียบจำนวนโพสต์เชิงลบและวิกฤตใน 24 ชม. ล่าสุดกับค่าเฉลี่ยรายวันย้อนหลัง (สูงสุด 13 วันก่อนหน้า) แล้วแจ้งไปยังช่องทางที่เปิดรับ Negative/Crisis อัตโนมัติ
            </p>
          </div>

          {canEdit && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={spikeForm.enabled}
                disabled={savingSpike}
                onClick={() => void handleSaveSpikeSettings({ enabled: !spikeForm.enabled })}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                  spikeForm.enabled ? 'bg-emerald-600' : 'bg-slate-300'
                } disabled:opacity-60`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                    spikeForm.enabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
              <button
                type="button"
                disabled={checkingSpike}
                onClick={() => void handleCheckSpikeNow()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingSpike ? 'animate-spin' : ''}`} />
                <span>{checkingSpike ? 'กำลังตรวจ...' : 'ตรวจสอบทันที'}</span>
              </button>
            </div>
          )}
        </div>

        {/* Live 24h vs Baseline Snapshots */}
        {spikeStatus && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              { label: 'โพสต์เชิงลบ (24 ชม. ล่าสุด)', data: spikeStatus.negative },
              { label: 'โพสต์วิกฤต / Crisis (24 ชม. ล่าสุด)', data: spikeStatus.crisis },
            ].map((item) => (
              <div
                key={item.label}
                className={`p-3.5 rounded-lg border space-y-1.5 ${
                  item.data.isSpiking ? 'border-red-200 bg-red-50/50' : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700">{item.label}</span>
                  <span
                    className={`font-mono tabular-nums font-semibold ${
                      item.data.isSpiking ? 'text-red-700' : 'text-slate-600'
                    }`}
                  >
                    {item.data.current24h} โพสต์
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                  <span>เฉลี่ยเดิม: {item.data.baselineAvgPerDay.toFixed(1)}/วัน ({spikeStatus.baselineDays} วัน)</span>
                  <span>เกณฑ์แจ้งเตือน: ≥ {item.data.thresholdCount} โพสต์</span>
                </div>
              </div>
            ))}
          </div>
        )}

        {spikeStatus?.hasActiveSpike && spikeStatus.events.length > 0 && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 space-y-1">
            {spikeStatus.events.map((ev) => (
              <div key={ev.key}>• <span className="font-semibold">{ev.title}</span> — {ev.summary}</div>
            ))}
          </div>
        )}

        {canEdit && (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">เกณฑ์พุ่งสูง (เท่า)</label>
              <select
                value={spikeForm.multiplier}
                onChange={(e) => setSpikeForm((s) => ({ ...s, multiplier: Number(e.target.value) }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono tabular-nums"
              >
                <option value={1.5}>1.5 เท่าของค่าเฉลี่ย</option>
                <option value={2}>2.0 เท่า (แนะนำ)</option>
                <option value={2.5}>2.5 เท่า</option>
                <option value={3}>3.0 เท่า</option>
                <option value={4}>4.0 เท่า</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">จำนวนขั้นต่ำ (โพสต์/24 ชม.)</label>
              <input
                type="number"
                min={2}
                max={50}
                value={spikeForm.minPosts}
                onChange={(e) => setSpikeForm((s) => ({ ...s, minPosts: Number(e.target.value) || 2 }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ระยะพักส่งซ้ำ (Cooldown)</label>
              <select
                value={spikeForm.cooldownHours}
                onChange={(e) => setSpikeForm((s) => ({ ...s, cooldownHours: Number(e.target.value) }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono tabular-nums"
              >
                <option value={3}>ทุก 3 ชั่วโมง</option>
                <option value={6}>ทุก 6 ชั่วโมง (แนะนำ)</option>
                <option value={12}>ทุก 12 ชั่วโมง</option>
                <option value={24}>ทุก 24 ชั่วโมง</option>
              </select>
            </div>
            <button
              type="button"
              disabled={savingSpike}
              onClick={() => void handleSaveSpikeSettings()}
              className="py-2 px-4 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-60 h-[38px]"
            >
              {savingSpike ? 'กำลังบันทึก...' : 'บันทึกเกณฑ์ Spike Alert'}
            </button>
          </div>
        )}
      </div>

      {canEdit && (
        <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-slate-800" />
            <h2 className="text-sm font-semibold text-slate-900">
              เพิ่มช่องทางแจ้งเตือน Real-time Alert (LINE OA / LINE Notify / Slack / Lark / Email)
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ชื่อช่องทาง</label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="เช่น กลุ่มผู้บริหาร LINE OA"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ประเภทช่องทาง</label>
              <select
                value={form.channelType}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    channelType: e.target.value as AlertChannelConfig['channelType'],
                    webhookUrl:
                      e.target.value === 'line_oa'
                        ? 'https://api.line.me/v2/bot/message/push'
                        : '',
                  }))
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="slack">Slack Incoming Webhook</option>
                <option value="lark">Lark (Custom Bot Webhook)</option>
                <option value="line_oa">LINE OA (Messaging API Push)</option>
                <option value="line_notify">LINE Notify / Custom Webhook</option>
                <option value="email_webhook">Email Relay Webhook</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Webhook URL (HTTPS)
              </label>
              <input
                type="url"
                required={form.channelType !== 'line_oa'}
                value={form.webhookUrl}
                onChange={(e) => setForm((f) => ({ ...f, webhookUrl: e.target.value }))}
                placeholder={
                  form.channelType === 'lark'
                    ? 'https://open.larksuite.com/open-apis/bot/v2/hook/...'
                    : 'https://hooks.slack.com/services/...'
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {form.channelType === 'lark'
                  ? 'Signing Secret (ไม่บังคับ · สำหรับ Lark)'
                  : 'Bearer Token (สำหรับ LINE OA / LINE Notify)'}
              </label>
              <input
                type="password"
                value={form.authToken}
                onChange={(e) => setForm((f) => ({ ...f, authToken: e.target.value }))}
                placeholder={
                  form.channelType === 'lark'
                    ? 'ใส่เฉพาะกรณีเปิด Signature verification ใน Lark'
                    : 'Channel Access Token'
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Target ID / Email ปลายทาง
              </label>
              <input
                type="text"
                disabled={form.channelType === 'lark'}
                value={form.targetId}
                onChange={(e) => setForm((f) => ({ ...f, targetId: e.target.value }))}
                placeholder={
                  form.channelType === 'lark'
                    ? 'ไม่ต้องระบุสำหรับ Lark Webhook'
                    : 'LINE Group ID หรือ Email ปลายทาง'
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono text-xs disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>บันทึกช่องทาง</span>
              </button>
            </div>
          </div>

          {form.channelType === 'lark' && (
            <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
              วิธีสร้าง Lark Webhook: เปิดกลุ่มใน Lark → Settings → Bots → Add Bot → Custom Bot → คัดลอก Webhook URL มาวาง (รองรับทั้ง Lark และ Feishu · หากตั้งค่า Custom Keyword ให้ใช้คำว่า <span className="font-mono font-medium text-slate-800">G-PLUS</span> · กรณีต้องการให้รูปโพสต์แสดงในการ์ดโดยตรง ให้ตั้งค่า <span className="font-mono font-medium text-slate-800">LARK_APP_ID</span> และ <span className="font-mono font-medium text-slate-800">LARK_APP_SECRET</span> บนเซิร์ฟเวอร์ มิฉะนั้นจะแสดงเป็นลิงก์รูปแทน)
            </div>
          )}

          <div className="flex flex-wrap items-center gap-6 pt-1 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.triggerOnNegative}
                onChange={(e) => setForm((f) => ({ ...f, triggerOnNegative: e.target.checked }))}
              />
              <span>แจ้งเตือนเมื่อพบ Sentiment เชิงลบ (Negative)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.triggerOnCrisisKeyword}
                onChange={(e) =>
                  setForm((f) => ({ ...f, triggerOnCrisisKeyword: e.target.checked }))
                }
              />
              <span>แจ้งเตือนเมื่อพบคีย์เวิร์ดวิกฤต (Crisis Keywords)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.triggerOnPipelineFailure}
                onChange={(e) =>
                  setForm((f) => ({ ...f, triggerOnPipelineFailure: e.target.checked }))
                }
              />
              <span>แจ้งเตือน Admin เมื่อการดึงข้อมูลล้มเหลว</span>
            </label>
          </div>
        </form>
      )}

      {/* Configured Channels */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">ช่องทางแจ้งเตือนที่ตั้งค่าไว้</h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">{channels.length} ช่องทาง</span>
        </div>

        <div className="divide-y divide-slate-200">
          {loading ? (
            <div className="p-6 text-center text-xs text-slate-500">กำลังโหลด...</div>
          ) : channels.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">ยังไม่มีช่องทางแจ้งเตือน</div>
          ) : (
            channels.map((ch) => (
              <div
                key={ch.id}
                className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50/70"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2.5">
                    <span className="text-sm font-semibold text-slate-900">{ch.name}</span>
                    <span className="text-xs text-slate-500">{CHANNEL_LABEL[ch.channelType]}</span>
                  </div>
                  <div className="text-xs text-slate-500 font-mono truncate max-w-xl">
                    {ch.webhookUrl || 'ยังไม่ได้ระบุ Webhook URL'}
                    {ch.targetId ? ` · Target: ${ch.targetId}` : ''}
                  </div>
                  <div className="text-xs text-slate-600">
                    เงื่อนไข:{' '}
                    {[
                      ch.triggerOnNegative ? 'Negative' : null,
                      ch.triggerOnCrisisKeyword ? 'Crisis Keyword' : null,
                      ch.triggerOnPipelineFailure ? 'Pipeline Failure' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={() => handleToggleActive(ch)}
                    className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                      canEdit ? 'cursor-pointer' : 'cursor-default'
                    } ${ch.isActive ? 'text-emerald-700' : 'text-slate-400'}`}
                  >
                    {ch.isActive ? (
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

                  {canEdit && (
                    <>
                      <button
                        onClick={() => handleTest(ch.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>ทดสอบส่งแจ้งเตือน</span>
                      </button>
                      <button
                        onClick={() => handleDelete(ch.id)}
                        className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Alert Dispatch Logs */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">ประวัติการส่งข้อความแจ้งเตือน</h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">{logs.length} รายการ</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                <th className="py-3 px-4">เวลา</th>
                <th className="py-3 px-4">ช่องทาง</th>
                <th className="py-3 px-4">สาเหตุ</th>
                <th className="py-3 px-4">กลุ่ม / สรุปข้อความ</th>
                <th className="py-3 px-4">สถานะการส่ง</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    ยังไม่มีประวัติการส่งแจ้งเตือน
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString('th-TH')}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900">{log.channelName}</td>
                    <td className="py-3 px-4 text-slate-700">
                      {log.triggerType === 'spike_alert' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-medium whitespace-nowrap">
                          Spike Alert
                        </span>
                      ) : (
                        log.triggerType
                      )}
                    </td>
                    <td className="py-3 px-4 max-w-md">
                      <div className="font-medium text-slate-900">{log.groupName}</div>
                      <div className="text-slate-600 truncate">{log.summary}</div>
                    </td>
                    <td className="py-3 px-4">
                      {log.status === 'sent' ? (
                        <span className="text-emerald-700 font-medium">
                          ส่งสำเร็จ (HTTP {log.responseCode})
                        </span>
                      ) : (
                        <span className="text-red-700 font-medium">
                          ล้มเหลว ({log.attempts} ครั้ง): {log.errorMessage}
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
