import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BookOpen,
  Chrome,
  FolderKanban,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Tag,
  TrendingUp,
  X,
} from 'lucide-react';
import { fetchAuthStatus, fetchNewCommentsCount, setAuthToken } from './api';
import { AlertsView } from './components/AlertsView';
import { AuthGate } from './components/AuthGate';
import { DashboardView } from './components/DashboardView';
import { DocsView } from './components/DocsView';
import { ExtensionView } from './components/ExtensionView';
import { GroupsView } from './components/GroupsView';
import { KeywordsView } from './components/KeywordsView';
import { NewCommentsView } from './components/NewCommentsView';
import { TrendsView } from './components/TrendsView';
import { UsersPermissionsView } from './components/UsersPermissionsView';
import { useExtensionSync } from './hooks/useExtensionSync';
import type { MenuKey, RolePermissionMap, UserAccount, UserRole } from './types';

interface NavItem {
  key: MenuKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'new_comments', label: 'คอมเมนต์ใหม่', icon: MessageSquare },
  { key: 'trends', label: 'Trend Analytics', icon: TrendingUp },
  { key: 'groups', label: 'กลุ่มเป้าหมาย', icon: FolderKanban },
  { key: 'keywords', label: 'คำสำคัญ & AI', icon: Tag },
  { key: 'alerts', label: 'แจ้งเตือน', icon: Bell },
  { key: 'extension', label: 'Chrome Extension', icon: Chrome },
  { key: 'docs', label: 'เอกสาร & ER', icon: BookOpen },
  { key: 'users', label: 'สิทธิ์ผู้ใช้งาน', icon: ShieldCheck },
];

export default function App() {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [envPasscodeConfigured, setEnvPasscodeConfigured] = useState(false);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [permissions, setPermissions] = useState<RolePermissionMap | null>(null);
  const [activeMenu, setActiveMenu] = useState<MenuKey>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [todayCommentCount, setTodayCommentCount] = useState(0);
  const {
    bridge,
    triggering,
    actionNotice,
    syncCompletedTick,
    triggerAllSync,
    triggerSingleGroupSync,
    dismissNotice,
  } = useExtensionSync();

  useEffect(() => {
    fetchAuthStatus()
      .then((status) => {
        setBootError(null);
        setNeedsSetup(status.needsSetup);
        setEnvPasscodeConfigured(status.envPasscodeConfigured);
        if (status.authenticated && status.user && status.permissions) {
          setUser(status.user);
          setPermissions(status.permissions);
        }
      })
      .catch((err) => {
        setNeedsSetup(false);
        setBootError(
          err instanceof Error
            ? `ไม่สามารถเชื่อมต่อระบบหลังบ้านได้ (${err.message})`
            : 'ไม่สามารถเชื่อมต่อระบบหลังบ้านได้'
        );
      })
      .finally(() => {
        setBooting(false);
      });
  }, []);

  useEffect(() => {
    if (!user || !permissions || permissions.new_comments === 'hidden') {
      setTodayCommentCount(0);
      return;
    }
    fetchNewCommentsCount()
      .then((res) => setTodayCommentCount(res.todayCount))
      .catch(() => {});
  }, [user, permissions, syncCompletedTick]);

  const visibleNavItems = useMemo(() => {
    if (!permissions) return [];
    return NAV_ITEMS.filter((item) => permissions[item.key] !== 'hidden');
  }, [permissions]);

  useEffect(() => {
    if (permissions && permissions[activeMenu] === 'hidden' && visibleNavItems.length > 0) {
      setActiveMenu(visibleNavItems[0].key);
    }
  }, [permissions, activeMenu, visibleNavItems]);

  const handleAuthenticated = (nextUser: UserAccount, nextPermissions: RolePermissionMap) => {
    setUser(nextUser);
    setPermissions(nextPermissions);
    setNeedsSetup(false);
    const firstVisible = NAV_ITEMS.find((item) => nextPermissions[item.key] !== 'hidden');
    if (firstVisible) setActiveMenu(firstVisible.key);
  };

  const handleLogout = () => {
    setAuthToken(null);
    setUser(null);
    setPermissions(null);
  };

  const handlePermissionsUpdated = (nextAll: Record<UserRole, RolePermissionMap>) => {
    if (!user) return;
    setPermissions(nextAll[user.role]);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        กำลังเตรียมระบบ G-PLUS...
      </div>
    );
  }

  if (!user || !permissions) {
    return (
      <AuthGate
        needsSetup={needsSetup}
        envPasscodeConfigured={envPasscodeConfigured}
        initialError={bootError}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const currentPermission = permissions[activeMenu] ?? 'hidden';
  const canEdit = currentPermission === 'edit';
  const canTriggerAnySync =
    permissions.dashboard === 'edit' ||
    permissions.groups === 'edit' ||
    permissions.extension === 'edit';
  const isSyncRunning = triggering || bridge.syncState === 'running';
  const currentNav = NAV_ITEMS.find((n) => n.key === activeMenu);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            G-PLUS
          </span>
        </div>

        <nav className="flex-1 p-4 space-y-1">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeMenu === item.key;
            const showTodayCount = item.key === 'new_comments' && todayCommentCount > 0;
            return (
              <button
                key={item.key}
                onClick={() => setActiveMenu(item.key)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
                {showTodayCount && (
                  <span
                    className={`ml-auto px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold shrink-0 ${
                      active ? 'bg-white text-slate-900' : 'bg-blue-700 text-white'
                    }`}
                  >
                    {todayCommentCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="text-xs">
            <div className="font-semibold text-slate-900 truncate">{user.name}</div>
            <div className="text-slate-500 truncate">
              {user.email} · {user.role === 'admin' ? 'Admin' : 'Viewer'}
            </div>
          </div>
          <button
            onClick={handleLogout}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>ออกจากระบบ</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-white h-full border-r border-slate-200 flex flex-col z-10">
            <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="font-display text-lg font-bold text-slate-900">G-PLUS</span>
              <button
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-4 space-y-1">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = activeMenu === item.key;
                const showTodayCount = item.key === 'new_comments' && todayCommentCount > 0;
                return (
                  <button
                    key={item.key}
                    onClick={() => {
                      setActiveMenu(item.key);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg ${
                      active ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                    {showTodayCount && (
                      <span
                        className={`ml-auto px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold shrink-0 ${
                          active ? 'bg-white text-slate-900' : 'bg-blue-700 text-white'
                        }`}
                      >
                        {todayCommentCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200">
              <button
                onClick={handleLogout}
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>ออกจากระบบ</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb / Section Title + Single Role/Logout Action */}
        <header className="h-16 px-4 sm:px-6 bg-white border-b border-slate-200 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
              aria-label="เปิดเมนู"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline">G-PLUS</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-semibold text-slate-900 truncate">
                {currentNav?.label || 'Dashboard'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 text-xs text-slate-600">
            <div
              className="hidden md:flex items-center gap-1.5 whitespace-nowrap"
              title={
                bridge.connected
                  ? `Chrome Extension v${bridge.version || '1.3.5'} เชื่อมต่อแล้ว`
                  : 'ยังไม่ตรวจพบ Extension Bridge (ดาวน์โหลด v1.3.5 และ Reload ใน chrome://extensions)'
              }
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  bridge.connected ? 'bg-emerald-600' : 'bg-slate-400'
                }`}
              />
              <span className="text-slate-600">
                {bridge.connected ? 'Extension พร้อมสั่งงาน' : 'Extension ยังไม่เชื่อม'}
              </span>
            </div>

            {canTriggerAnySync && (
              <button
                type="button"
                onClick={triggerAllSync}
                disabled={isSyncRunning}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="สั่ง Chrome Extension ดึงโพสต์ คอมเมนต์ และรูปภาพจากทุกกลุ่มและเพจที่เปิดใช้งานทันที"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncRunning ? 'animate-spin' : ''}`} />
                <span>
                  {isSyncRunning ? 'กำลังดึงข้อมูล...' : 'ดึงข้อมูลทุกกลุ่ม/เพจ'}
                </span>
              </button>
            )}

            <span className="hidden lg:inline whitespace-nowrap text-slate-500">
              {user.role === 'admin' ? 'Admin' : 'Viewer'} ·{' '}
              {canEdit ? 'แก้ไขได้' : 'ดูได้อย่างเดียว'}
            </span>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1320px] w-full mx-auto space-y-4">
          {(bridge.syncState === 'running' || actionNotice || bridge.lastError) && (
            <div
              className={`px-4 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-3 ${
                bridge.lastError && !actionNotice && bridge.syncState !== 'running'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : actionNotice?.type === 'error'
                    ? 'bg-red-50 border-red-200 text-red-800'
                    : actionNotice?.type === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-blue-50 border-blue-200 text-blue-900'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <RefreshCw
                  className={`w-3.5 h-3.5 shrink-0 ${
                    bridge.syncState === 'running' ? 'animate-spin' : ''
                  }`}
                />
                <span className="truncate">
                  {bridge.syncState === 'running'
                    ? bridge.syncProgress || 'Chrome Extension กำลังดึงข้อมูลจาก Facebook...'
                    : actionNotice?.message || `Extension แจ้งเตือน: ${bridge.lastError}`}
                </span>
              </div>
              {actionNotice && (
                <button
                  type="button"
                  onClick={dismissNotice}
                  className="text-current opacity-70 hover:opacity-100 shrink-0 cursor-pointer"
                  aria-label="ปิดข้อความ"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {currentPermission === 'hidden' ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-600">
              บัญชีของคุณไม่มีสิทธิ์เข้าถึงเมนูนี้
            </div>
          ) : (
            <>
              {activeMenu === 'dashboard' && (
                <DashboardView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  onTriggerAllSync={canTriggerAnySync ? triggerAllSync : undefined}
                  isSyncRunning={isSyncRunning}
                />
              )}
              {activeMenu === 'new_comments' && (
                <NewCommentsView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  onTriggerAllSync={canTriggerAnySync ? triggerAllSync : undefined}
                  isSyncRunning={isSyncRunning}
                  onTodayCountChange={setTodayCommentCount}
                />
              )}
              {activeMenu === 'trends' && <TrendsView syncCompletedTick={syncCompletedTick} />}
              {activeMenu === 'groups' && (
                <GroupsView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  onTriggerAllSync={canTriggerAnySync ? triggerAllSync : undefined}
                  onTriggerSingleGroup={triggerSingleGroupSync}
                  isSyncRunning={isSyncRunning}
                />
              )}
              {activeMenu === 'keywords' && <KeywordsView canEdit={canEdit} />}
              {activeMenu === 'alerts' && <AlertsView canEdit={canEdit} />}
              {activeMenu === 'extension' && (
                <ExtensionView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  bridge={bridge}
                  onTriggerAllSync={canTriggerAnySync ? triggerAllSync : undefined}
                  isSyncRunning={isSyncRunning}
                />
              )}
              {activeMenu === 'docs' && <DocsView />}
              {activeMenu === 'users' && (
                <UsersPermissionsView
                  canEdit={canEdit}
                  currentUserId={user.id}
                  onPermissionsUpdated={handlePermissionsUpdated}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
