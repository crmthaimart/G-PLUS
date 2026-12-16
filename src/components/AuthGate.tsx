import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { loginAccount, setupAdminAccount } from '../api';
import type { RolePermissionMap, UserAccount } from '../types';

interface AuthGateProps {
  needsSetup: boolean;
  envPasscodeConfigured: boolean;
  serverlessNoRemoteDb?: boolean;
  initialError?: string | null;
  onRetryConnection?: () => Promise<void> | void;
  onAuthenticated: (user: UserAccount, permissions: RolePermissionMap) => void;
}

export function AuthGate({
  needsSetup,
  envPasscodeConfigured,
  serverlessNoRemoteDb = false,
  initialError = null,
  onRetryConnection,
  onAuthenticated,
}: AuthGateProps) {
  const [name, setName] = useState('System Admin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  useEffect(() => {
    setError(initialError);
  }, [initialError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (needsSetup) {
        const res = await setupAdminAccount({ name, email, password });
        onAuthenticated(res.user, res.permissions);
      } else {
        const res = await loginAccount({ email, password });
        onAuthenticated(res.user, res.permissions);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถยืนยันตัวตนได้');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center px-4 py-12">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
        <div className="mb-6">
          <div className="flex items-center justify-between gap-3 mb-3">
            <img
              src="/assets/aistudio/Glossy_G-Plus_Logo_with_Red_Orbit_3e64a903.png"
              alt="G-PLUS"
              className="h-14 w-auto object-contain shrink-0"
            />
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 text-xs font-medium">
              {needsSetup ? (
                <ShieldCheck className="w-3.5 h-3.5 text-blue-700" />
              ) : (
                <Lock className="w-3.5 h-3.5 text-slate-600" />
              )}
              <span>{needsSetup ? 'ตั้งค่า Admin' : 'เข้าสู่ระบบ'}</span>
            </span>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            {needsSetup
              ? 'ตั้งค่าผู้ดูแลระบบ (Admin) คนแรกเพื่อเริ่มใช้งานระบบรวบรวมและวิเคราะห์โพสต์ Facebook Group'
              : 'เข้าสู่ระบบเพื่อดู Dashboard วิเคราะห์ความรู้สึก และจัดการกลุ่มเป้าหมาย'}
          </p>
        </div>

        {serverlessNoRemoteDb && (
          <div className="mb-5 p-3.5 text-xs bg-amber-50 border border-amber-200 rounded-lg text-amber-900 space-y-1.5">
            <div className="flex items-center gap-1.5 font-semibold text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>ยังไม่ได้เชื่อมต่อฐานข้อมูลถาวรบน Vercel Serverless</span>
            </div>
            <p className="leading-relaxed text-amber-900/90">
              โหมด Serverless แยกการทำงานคนละ Instance และล้างข้อมูลชั่วคราวเมื่อรีสตาร์ท หากสร้าง Admin ตอนนี้คำขอถัดไปอาจขึ้น{' '}
              <span className="font-semibold">Unauthorized</span> หรือข้อมูลหายเมื่อ Deploy ใหม่
            </p>
            <p className="leading-relaxed text-amber-900/90">
              แนะนำให้เชื่อมฐานข้อมูล <span className="font-semibold">Neon Postgres</span> หรือ{' '}
              <span className="font-semibold">Upstash Redis</span> ในหน้า{' '}
              <span className="font-semibold">Vercel Storage</span> แล้ว Redeploy เพื่อใช้งานได้เสถียร 100%
            </p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {needsSetup && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                ชื่อผู้ดูแลระบบ
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="เช่น ธนวินทร์ ฝ่ายวิเคราะห์ข้อมูล"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              {envPasscodeConfigured && !needsSetup ? 'อีเมลผู้ใช้งาน (หรือเว้นว่างหากใช้ Admin Passcode)' : 'อีเมลผู้ใช้งาน'}
            </label>
            <input
              type="email"
              required={needsSetup || !envPasscodeConfigured}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.co.th"
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              รหัสผ่าน {needsSetup ? '(อย่างน้อย 6 ตัวอักษร)' : ''}
            </label>
            <input
              type="password"
              required
              minLength={needsSetup ? 6 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          {(error || initialError) && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg space-y-2">
              <div>{error || initialError}</div>
              {onRetryConnection && initialError && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => onRetryConnection()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white border border-red-200 text-red-800 hover:bg-red-100 font-medium cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>ลองเชื่อมต่อใหม่</span>
                </button>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>{loading ? 'กำลังดำเนินการ...' : needsSetup ? 'สร้างบัญชี Admin และเริ่มใช้งาน' : 'เข้าสู่ระบบ'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-slate-200 text-xs text-slate-500 leading-relaxed">
          {needsSetup
            ? 'บัญชี Admin นี้สามารถเพิ่มบัญชี Viewer และกำหนดสิทธิ์การมองเห็นหรือซ่อนเมนูแต่ละหน้าได้ทันทีหลังเข้าสู่ระบบ'
            : 'รองรับสิทธิ์ระดับ Admin และ Viewer พร้อมการควบคุมสิทธิ์รายเมนู'}
        </div>
      </div>
    </div>
  );
}
