import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Plus,
  Shield,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  createUserAccount,
  deleteUserAccount,
  exportUsersBackup,
  exportUsersSeed,
  fetchUsersAndPermissions,
  importUsersBackup,
  saveRolePermissions,
  updateUserAccount,
} from '../api';
import type {
  MenuKey,
  PermissionLevel,
  RolePermissionMap,
  UserAccount,
  UserPersistenceDiagnostics,
  UserRole,
} from '../types';

interface UsersPermissionsViewProps {
  canEdit: boolean;
  currentUserId: string;
  onPermissionsUpdated: (nextPermissions: Record<UserRole, RolePermissionMap>) => void;
}

const MENU_ROWS: Array<{ key: MenuKey; label: string; description: string }> = [
  { key: 'dashboard', label: 'Dashboard & Live Feed', description: 'ภาพรวมสถิติ ฟีดโพสต์ วิเคราะห์ AI และ Export' },
  { key: 'new_comments', label: 'คอมเมนต์ใหม่ (New Comments)', description: 'รวมคอมเมนต์ล่าสุดจากทุกโพสต์และเพจเป้าหมาย เรียงตามเวลาที่ตรวจพบเพื่อป้องกันคอมเมนต์ตกหล่น' },
  { key: 'watchlist', label: 'ติดตามโพสต์ร้อนแรง (Watchlist)', description: 'ปักหมุดโพสต์สำคัญให้ดึงอัปเดตคอมเมนต์และยอด Engagement ถี่พิเศษทุก 5 นาที' },
  { key: 'sync_requests', label: 'คำขอดึงข้อมูล (Sync Requests)', description: 'รับคำขอดึงข้อมูลจากบัญชี Viewer ให้ Admin กดอนุมัติหรือเปิดโหมด Auto-Approve อัตโนมัติ' },
  { key: 'trends', label: 'Trend Analytics', description: 'วิเคราะห์แนวโน้ม Sentiment, Crisis Timeline และกลุ่มยอดนิยม' },
  { key: 'insights', label: 'คู่แข่ง & คำชม-คำบ่น (Insight)', description: 'เปรียบเทียบแบรนด์เรา vs คู่แข่ง vs ชุมชน และเจาะลึกหัวข้อคำชม-คำบ่นพร้อมตัวอย่างโพสต์จริง' },
  { key: 'monitor', label: 'ศูนย์ Monitor & สุขภาพกลุ่ม', description: 'ตรวจความครบถ้วนรายกลุ่ม เรดาร์โพสต์พุ่งแรงเร็ว และแผนที่ความร้อนช่วงเวลาโพสต์' },
  { key: 'groups', label: 'จัดการกลุ่มเป้าหมาย', description: 'เพิ่ม แก้ไข ลบ และเปิด-ปิดการดึงข้อมูลกลุ่ม Facebook' },
  { key: 'keywords', label: 'คำสำคัญและกฎ AI', description: 'กำหนดคำสำคัญสำหรับติดแท็กและตรวจจับวิกฤต' },
  { key: 'alerts', label: 'ระบบแจ้งเตือน (Alerts)', description: 'ตั้งค่า LINE OA, Slack, Email Webhook และดู Log' },
  { key: 'extension', label: 'Chrome Extension & Pipeline', description: 'ดาวน์โหลด Extension, ตั้งรอบเวลา และจัดการ Token' },
  { key: 'docs', label: 'เอกสารระบบ & ER Diagram', description: 'โครงสร้างฐานข้อมูล คู่มือติดตั้ง และคู่มือผู้ดูแลระบบ' },
  { key: 'users', label: 'ผู้ใช้งานและสิทธิ์ (RBAC)', description: 'จัดการบัญชีผู้ใช้และการเปิด-ปิดสิทธิ์รายเมนู' },
];

export function UsersPermissionsView({
  canEdit,
  currentUserId,
  onPermissionsUpdated,
}: UsersPermissionsViewProps) {
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [rolePermissions, setRolePermissions] = useState<Record<UserRole, RolePermissionMap> | null>(
    null
  );
  const [persistence, setPersistence] = useState<UserPersistenceDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingMatrix, setSavingMatrix] = useState(false);
  const [seedBusy, setSeedBusy] = useState(false);
  const [seedCopied, setSeedCopied] = useState(false);
  const [latestSeedPreview, setLatestSeedPreview] = useState<string | null>(null);
  const [editingPasswordUserId, setEditingPasswordUserId] = useState<string | null>(null);
  const [nextPassword, setNextPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'viewer' as UserRole,
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchUsersAndPermissions();
      setUsers(res.users);
      setRolePermissions(res.rolePermissions);
      setPersistence(res.persistence ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถโหลดข้อมูลผู้ใช้งานได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await createUserAccount(form);
      setForm({ name: '', email: '', password: '', role: 'viewer' });
      await load();
      setNotice('สร้างบัญชีผู้ใช้งานใหม่เรียบร้อยแล้ว (อย่าลืมอัปเดต GPLUS_USERS_SEED ใน Secrets ก่อน Deploy ใหม่)');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'สร้างบัญชีไม่สำเร็จ');
    }
  };

  const handlePermissionChange = (role: UserRole, menu: MenuKey, level: PermissionLevel) => {
    if (!rolePermissions) return;
    setRolePermissions({
      ...rolePermissions,
      [role]: {
        ...rolePermissions[role],
        [menu]: role === 'admin' && menu === 'users' ? 'edit' : level,
      },
    });
  };

  const handleSaveMatrix = async () => {
    if (!rolePermissions) return;
    setSavingMatrix(true);
    setError(null);
    setNotice(null);
    try {
      const res = await saveRolePermissions(rolePermissions);
      setRolePermissions(res.rolePermissions);
      onPermissionsUpdated(res.rolePermissions);
      setNotice('บันทึกสิทธิ์การมองเห็นและการแก้ไขรายเมนูเรียบร้อยแล้ว');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'บันทึกสิทธิ์ไม่สำเร็จ');
    } finally {
      setSavingMatrix(false);
    }
  };

  const handleToggleUserRole = async (u: UserAccount) => {
    setError(null);
    try {
      await updateUserAccount(u.id, { role: u.role === 'admin' ? 'viewer' : 'admin' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เปลี่ยนระดับสิทธิ์ไม่สำเร็จ');
    }
  };

  const handleToggleActive = async (u: UserAccount) => {
    setError(null);
    try {
      await updateUserAccount(u.id, { isActive: !u.isActive });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เปลี่ยนสถานะบัญชีไม่สำเร็จ');
    }
  };

  const handleDeleteUser = async (id: string) => {
    setError(null);
    try {
      await deleteUserAccount(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ลบบัญชีไม่สำเร็จ');
    }
  };

  const handleSavePassword = async (userId: string) => {
    if (nextPassword.length < 6) {
      setError('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร');
      return;
    }
    setSavingPassword(true);
    setError(null);
    setNotice(null);
    try {
      await updateUserAccount(userId, { password: nextPassword });
      setEditingPasswordUserId(null);
      setNextPassword('');
      await load();
      setNotice('อัปเดตรหัสผ่านเรียบร้อยแล้ว');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
    } finally {
      setSavingPassword(false);
    }
  };

  const handleCopySeed = async () => {
    setSeedBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await exportUsersSeed();
      setPersistence(res.persistence);
      setLatestSeedPreview(res.usersSeed);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.usersSeed);
        setSeedCopied(true);
        setTimeout(() => setSeedCopied(false), 3000);
      }
      setNotice(
        `คัดลอก GPLUS_USERS_SEED (${res.userCount} บัญชี) แล้ว — นำไปวางใน AI Studio Settings -> Secrets เพื่อให้บัญชีและรหัสผ่านทั้งหมดอยู่ครบเมื่อ Deploy`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ไม่สามารถสร้าง Seed ได้');
    } finally {
      setSeedBusy(false);
    }
  };

  const handleDownloadBackup = async () => {
    setError(null);
    try {
      const backup = await exportUsersBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gplus-users-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice('ดาวน์โหลดไฟล์สำรองบัญชีผู้ใช้และสิทธิ์เรียบร้อยแล้ว');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ดาวน์โหลดไฟล์สำรองไม่สำเร็จ');
    }
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const res = await importUsersBackup({ backup: parsed });
      setUsers(res.users);
      setRolePermissions(res.rolePermissions);
      setPersistence(res.persistence);
      onPermissionsUpdated(res.rolePermissions);
      setNotice(`นำเข้าข้อมูลสำเร็จ (เพิ่มใหม่ ${res.importedCount} บัญชี, อัปเดต ${res.updatedCount} บัญชี)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'นำเข้าไฟล์สำรองไม่สำเร็จ');
    }
  };

  const isRemotePersistent = Boolean(persistence?.remoteDbConfigured);
  const isDeployProtected = Boolean(
    persistence &&
      (isRemotePersistent ||
        (persistence.envUsersSeedConfigured && !persistence.outOfSyncUsers) ||
        (persistence.envAdminConfigured && !persistence.outOfSyncUsers))
  );

  const storageDriverLabel =
    persistence?.storageDriver === 'postgres'
      ? 'PostgreSQL (ถาวรข้าม Instance & Deploy)'
      : persistence?.storageDriver === 'upstash_kv'
        ? 'Upstash Redis / Vercel KV (ถาวรข้าม Instance & Deploy)'
        : persistence?.serverlessNoRemoteDb
          ? 'Serverless /tmp (ชั่วคราว · ยังไม่เชื่อมฐานข้อมูลถาวร)'
          : persistence?.storageMode === 'custom_path'
            ? 'SQLite (Custom Path)'
            : 'Local SQLite';

  return (
    <div className="space-y-6">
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

      {/* Deploy Persistence Panel */}
      {canEdit && persistence && (
        <div
          className={`border rounded-xl p-5 space-y-3 ${
            isDeployProtected ? 'bg-emerald-50/50 border-emerald-200' : 'bg-amber-50/60 border-amber-200'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-2.5 max-w-2xl">
              {isDeployProtected ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              )}
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  {isRemotePersistent
                    ? 'เชื่อมต่อฐานข้อมูลถาวรเรียบร้อยแล้ว (ข้อมูลไม่หายเมื่อ Deploy ใหม่)'
                    : isDeployProtected
                      ? 'บัญชีผู้ใช้และรหัสผ่านพร้อมคงอยู่ข้ามการ Deploy แล้ว'
                      : persistence.serverlessNoRemoteDb
                        ? 'กำลังรันบน Vercel Serverless โดยยังไม่เชื่อมฐานข้อมูลถาวร'
                        : 'ป้องกันบัญชี Admin และ User หายเมื่อ Deploy ใหม่'}
                </h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  {isRemotePersistent
                    ? 'บัญชี Admin, User ที่สร้างเพิ่ม, รหัสผ่าน, กลุ่มเป้าหมาย และโพสต์ทั้งหมดถูกบันทึกในฐานข้อมูลกลางที่ซิงก์ตรงกันทุก Instance และอยู่ครบถ้วนเมื่อ Deploy ใหม่'
                    : isDeployProtected
                      ? 'ระบบตรวจพบข้อมูลบัญชีใน Secrets ตรงกับฐานข้อมูลปัจจุบัน เมื่อกด Deploy ใหม่บัญชีและรหัสผ่านทั้งหมดจะถูกกู้คืนอัตโนมัติ'
                      : persistence.serverlessNoRemoteDb
                        ? 'Vercel Serverless แยกหน่วยความจำต่อคำขอและล้าง /tmp เมื่อ Deploy ใหม่ — แนะนำให้เชื่อม Neon Postgres หรือ Upstash Redis ใน Vercel Storage แล้ว Redeploy (หรือนำ GPLUS_USERS_SEED + GPLUS_SESSION_SECRET ไปใส่ใน Vercel Environment Variables)'
                        : 'พื้นที่เก็บไฟล์บน Cloud Deploy จะถูกรีเซ็ตทุกครั้งที่ Deploy ใหม่ — กดคัดลอก GPLUS_USERS_SEED แล้วนำไปวางใน Settings -> Environment Variables / Secrets เพื่อให้บัญชีและรหัสผ่านอยู่ครบถาวร'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopySeed}
                disabled={seedBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                {seedCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{seedCopied ? 'คัดลอกแล้ว' : 'คัดลอก GPLUS_USERS_SEED'}</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadBackup}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>สำรองไฟล์ (.json)</span>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>นำเข้าไฟล์สำรอง</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={handleImportBackupFile}
                className="hidden"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-600 pt-1 border-t border-slate-200/80">
            <span>
              ฐานข้อมูล:{' '}
              <strong className={isRemotePersistent ? 'text-emerald-700' : persistence.serverlessNoRemoteDb ? 'text-amber-700' : 'text-slate-900'}>
                {storageDriverLabel}
              </strong>
            </span>
            <span>
              บัญชีในระบบ: <strong className="font-mono text-slate-900">{persistence.totalUserCount}</strong>
            </span>
            <span>
              GPLUS_USERS_SEED:{' '}
              <strong className={persistence.envUsersSeedConfigured ? 'text-emerald-700' : 'text-slate-700'}>
                {persistence.envUsersSeedConfigured
                  ? persistence.outOfSyncUsers
                    ? `ตั้งค่าแล้ว (${persistence.seedUserCount} บัญชี · มีการแก้ไขใหม่)`
                    : `ซิงก์แล้ว (${persistence.seedUserCount} บัญชี)`
                  : isRemotePersistent
                    ? 'ใช้ฐานข้อมูลถาวรแล้ว (สำรองเพิ่มได้)'
                    : 'ยังไม่ตั้งค่า'}
              </strong>
            </span>
            <span>
              GPLUS_ADMIN_PASSCODE:{' '}
              <strong className={persistence.envAdminConfigured ? 'text-emerald-700' : 'text-slate-700'}>
                {persistence.envAdminConfigured
                  ? persistence.envAdminEmail
                    ? `ตั้งค่าแล้ว (${persistence.envAdminEmail})`
                    : 'ตั้งค่าแล้ว'
                  : 'ยังไม่ตั้งค่า'}
              </strong>
            </span>
            <span>
              GPLUS_EXTENSION_TOKEN:{' '}
              <strong className={persistence.envExtensionTokenConfigured ? 'text-emerald-700' : 'text-slate-700'}>
                {persistence.envExtensionTokenConfigured ? 'คงที่ข้าม Deploy' : isRemotePersistent ? 'เก็บถาวรใน DB' : 'สุ่มใหม่เมื่อรีเซ็ต'}
              </strong>
            </span>
          </div>

          {latestSeedPreview && (
            <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1.5">
              <div className="text-[11px] font-medium text-slate-700">
                นำค่าด้านล่างไปตั้งใน AI Studio Settings → Secrets ชื่อตัวแปร{' '}
                <code className="font-mono text-slate-900">GPLUS_USERS_SEED</code> แล้วกด Deploy ใหม่:
              </div>
              <textarea
                readOnly
                rows={2}
                value={latestSeedPreview}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full text-[11px] font-mono text-slate-700 bg-slate-50 border border-slate-200 rounded p-2 focus:outline-none"
              />
            </div>
          )}
        </div>
      )}

      {/* Granular Role Permission Matrix */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-slate-800" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                ตารางกำหนดสิทธิ์รายเมนู (เปิด/ปิดการมองเห็น · ดูได้อย่างเดียว · แก้ไขได้)
              </h2>
              <p className="text-xs text-slate-500">
                เลือกได้ 3 ระดับต่อเมนู: แก้ไขได้ (Edit) · ดูได้อย่างเดียว (View Only) · ปิดเมนูไม่ให้เห็น (Hidden)
              </p>
            </div>
          </div>

          {canEdit && (
            <button
              onClick={handleSaveMatrix}
              disabled={savingMatrix || !rolePermissions}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              {savingMatrix ? 'กำลังบันทึก...' : 'บันทึกตารางสิทธิ์'}
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                <th className="py-3 px-5">เมนูในระบบ G-PLUS</th>
                <th className="py-3 px-4 w-56">สิทธิ์ระดับ Admin</th>
                <th className="py-3 px-4 w-56">สิทธิ์ระดับ Viewer</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {rolePermissions &&
                MENU_ROWS.map((row) => (
                  <tr key={row.key} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-5">
                      <div className="font-semibold text-slate-900">{row.label}</div>
                      <div className="text-slate-500 mt-0.5">{row.description}</div>
                    </td>
                    <td className="py-3.5 px-4">
                      <select
                        disabled={!canEdit || row.key === 'users'}
                        value={rolePermissions.admin[row.key]}
                        onChange={(e) =>
                          handlePermissionChange('admin', row.key, e.target.value as PermissionLevel)
                        }
                        className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                      >
                        <option value="edit">ดูและแก้ไขได้ (Edit)</option>
                        <option value="view">ดูได้อย่างเดียว (View Only)</option>
                        <option value="hidden">ปิดเมนูไม่ให้เห็น (Hidden)</option>
                      </select>
                    </td>
                    <td className="py-3.5 px-4">
                      <select
                        disabled={!canEdit}
                        value={rolePermissions.viewer[row.key]}
                        onChange={(e) =>
                          handlePermissionChange('viewer', row.key, e.target.value as PermissionLevel)
                        }
                        className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                      >
                        <option value="edit">ดูและแก้ไขได้ (Edit)</option>
                        <option value="view">ดูได้อย่างเดียว (View Only)</option>
                        <option value="hidden">ปิดเมนูไม่ให้เห็น (Hidden)</option>
                      </select>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add User Form */}
      {canEdit && (
        <form
          onSubmit={handleCreateUser}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <h2 className="text-sm font-semibold text-slate-900">เพิ่มบัญชีผู้ใช้งานใหม่</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ชื่อ-นามสกุล</label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="เช่น คุณสุดา ฝ่ายการตลาด"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">อีเมล</label>
              <input
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                placeholder="user@company.co.th"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                รหัสผ่าน (6+ ตัวอักษร)
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                placeholder="••••••"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ระดับสิทธิ์</label>
              <select
                value={form.role}
                onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as UserRole }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="viewer">Viewer (ผู้ดูข้อมูล / Export)</option>
                <option value="admin">Admin (ผู้ดูแลระบบ)</option>
              </select>
            </div>

            <button
              type="submit"
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>สร้างผู้ใช้งาน</span>
            </button>
          </div>
        </form>
      )}

      {/* Users Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">รายชื่อผู้ใช้งานระบบ</h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">{users.length} บัญชี</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                <th className="py-3 px-4">ชื่อผู้ใช้งาน</th>
                <th className="py-3 px-4">อีเมล</th>
                <th className="py-3 px-4">ระดับสิทธิ์</th>
                <th className="py-3 px-4">สถานะ</th>
                <th className="py-3 px-4">เข้าสู่ระบบล่าสุด</th>
                {canEdit && <th className="py-3 px-4 text-right">จัดการ</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500">
                    กำลังโหลดรายชื่อ...
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <React.Fragment key={u.id}>
                    <tr className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {u.name} {u.id === currentUserId ? '(คุณ)' : ''}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600">{u.email}</td>
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          disabled={!canEdit || u.id === currentUserId}
                          onClick={() => handleToggleUserRole(u)}
                          className="font-medium text-slate-900 hover:text-blue-700 disabled:hover:text-slate-900 cursor-pointer disabled:cursor-default"
                        >
                          {u.role === 'admin' ? 'Admin' : 'Viewer'}
                        </button>
                      </td>
                      <td className="py-3 px-4">
                        <button
                          type="button"
                          disabled={!canEdit || u.id === currentUserId}
                          onClick={() => handleToggleActive(u)}
                          className={`inline-flex items-center gap-1 font-medium cursor-pointer disabled:cursor-default ${
                            u.isActive ? 'text-emerald-700' : 'text-slate-400'
                          }`}
                        >
                          {u.isActive ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Active</span>
                            </>
                          ) : (
                            <>
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Suspended</span>
                            </>
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-500">
                        {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('th-TH') : '-'}
                      </td>
                      {canEdit && (
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title="เปลี่ยนรหัสผ่าน"
                              onClick={() => {
                                setEditingPasswordUserId(editingPasswordUserId === u.id ? null : u.id);
                                setNextPassword('');
                              }}
                              className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
                            >
                              <KeyRound className="w-4 h-4" />
                            </button>
                            {u.id !== currentUserId && (
                              <button
                                type="button"
                                title="ลบบัญชี"
                                onClick={() => handleDeleteUser(u.id)}
                                className="p-1.5 text-slate-400 hover:text-red-700 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                    {canEdit && editingPasswordUserId === u.id && (
                      <tr className="bg-slate-50/90">
                        <td colSpan={6} className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2 justify-end">
                            <span className="text-xs text-slate-600">
                              ตั้งรหัสผ่านใหม่ให้ <strong>{u.email}</strong>:
                            </span>
                            <input
                              type="password"
                              minLength={6}
                              value={nextPassword}
                              onChange={(e) => setNextPassword(e.target.value)}
                              placeholder="อย่างน้อย 6 ตัวอักษร"
                              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg w-52"
                            />
                            <button
                              type="button"
                              disabled={savingPassword}
                              onClick={() => handleSavePassword(u.id)}
                              className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg cursor-pointer"
                            >
                              {savingPassword ? 'กำลังบันทึก...' : 'บันทึกรหัสผ่าน'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingPasswordUserId(null);
                                setNextPassword('');
                              }}
                              className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs rounded-lg cursor-pointer"
                            >
                              ยกเลิก
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
