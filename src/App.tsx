import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Chrome,
  Flame,
  FolderKanban,
  Inbox,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Radar,
  RefreshCw,
  Scale,
  ShieldCheck,
  Tag,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react';
import {
  fetchAuthStatus,
  fetchNewCommentsCount,
  fetchSyncRequestsCount,
  fetchWatchlistCount,
  setAuthToken,
  setOnUnauthorizedHandler,
} from './api';
import { AlertsView } from './components/AlertsView';
import { AuthGate } from './components/AuthGate';
import { DashboardView } from './components/DashboardView';
import { DocsView } from './components/DocsView';
import { ExtensionView } from './components/ExtensionView';
import { GroupsView } from './components/GroupsView';
import { InsightsView } from './components/InsightsView';
import { KeywordsView } from './components/KeywordsView';
import { MonitorView } from './components/MonitorView';
import { NewCommentsView } from './components/NewCommentsView';
import { SyncRequestsView } from './components/SyncRequestsView';
import { TrendsView } from './components/TrendsView';
import { UsersPermissionsView } from './components/UsersPermissionsView';
import { WatchlistView } from './components/WatchlistView';
import { useExtensionSync } from './hooks/useExtensionSync';
import type { MenuKey, RolePermissionMap, SyncRangeFilter, UserAccount, UserRole } from './types';

const GPLUS_LOGO_SRC = '/assets/aistudio/Glossy_G-Plus_Logo_with_Red_Orbit_3e64a903.png';

interface NavItem {
  key: MenuKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'new_comments', label: 'คอมเมนต์ใหม่', icon: MessageSquare },
  { key: 'watchlist', label: 'Watchlist ร้อนแรง', icon: Flame },
  { key: 'sync_requests', label: 'คำขอดึงข้อมูล', icon: Inbox },
  { key: 'trends', label: 'Trend Analytics', icon: TrendingUp },
  { key: 'insights', label: 'คู่แข่ง & คำชม-บ่น', icon: Scale },
  { key: 'monitor', label: 'ศูนย์ Monitor', icon: Radar },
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
  const [serverlessNoRemoteDb, setServerlessNoRemoteDb] = useState(false);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [permissions, setPermissions] = useState<RolePermissionMap | null>(null);
  const [activeMenu, setActiveMenu] = useState<MenuKey>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [todayCommentCount, setTodayCommentCount] = useState(0);
  const [watchlistCount, setWatchlistCount] = useState(0);
  const [pendingRequestCount, setPendingRequestCount] = useState(0);
  const [activeViewFilter, setActiveViewFilter] = useState<SyncRangeFilter | undefined>(undefined);
  const [extPopoverOpen, setExtPopoverOpen] = useState(false);
  const [savingWindowCount, setSavingWindowCount] = useState(false);
  const extPopoverRef = useRef<HTMLDivElement | null>(null);
  const canSyncBridgeConfig = Boolean(user && permissions && permissions.extension !== 'hidden');
  const {
    bridge,
    connectionDiagnostics,
    configuredWindowCount,
    updateScraperWindowCount,
    triggering,
    actionNotice,
    syncCompletedTick,
    requestTick,
    triggerRemoteQueuePoll,
    triggerAllSync,
    triggerSingleGroupSync,
    triggerWatchlistSync,
    triggerPostSync,
    dismissNotice,
    clearBridgeError,
    recheckConnection,
  } = useExtensionSync({ canSyncConfig: canSyncBridgeConfig, enabled: Boolean(user) });

  useEffect(() => {
    if (!extPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (extPopoverRef.current && !extPopoverRef.current.contains(e.target as Node)) {
        setExtPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExtPopoverOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [extPopoverOpen]);

  useEffect(() => {
    setOnUnauthorizedHandler((msg) => {
      setUser(null);
      setPermissions(null);
      setBootError(`${msg} — เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่อีกครั้ง`);
      fetchAuthStatus()
        .then((status) => {
          setNeedsSetup(status.needsSetup);
          setEnvPasscodeConfigured(status.envPasscodeConfigured);
          setServerlessNoRemoteDb(Boolean(status.serverlessNoRemoteDb));
        })
        .catch(() => {});
    });
    return () => setOnUnauthorizedHandler(null);
  }, []);

  const checkBootAuth = async () => {
    setBooting(true);
    try {
      const status = await fetchAuthStatus();
      setBootError(null);
      setNeedsSetup(status.needsSetup);
      setEnvPasscodeConfigured(status.envPasscodeConfigured);
      setServerlessNoRemoteDb(Boolean(status.serverlessNoRemoteDb));
      if (status.authenticated && status.user && status.permissions) {
        setUser(status.user);
        setPermissions(status.permissions);
      } else {
        setAuthToken(null);
        setUser(null);
        setPermissions(null);
      }
    } catch (err) {
      setNeedsSetup(false);
      setBootError(
        err instanceof Error
          ? `ไม่สามารถเชื่อมต่อระบบหลังบ้านได้ (${err.message})`
          : 'ไม่สามารถเชื่อมต่อระบบหลังบ้านได้'
      );
    } finally {
      setBooting(false);
    }
  };

  useEffect(() => {
    void checkBootAuth();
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

  useEffect(() => {
    if (!user || !permissions || permissions.watchlist === 'hidden') {
      setWatchlistCount(0);
      return;
    }
    fetchWatchlistCount()
      .then((res) => setWatchlistCount(res.activeCount))
      .catch(() => {});
  }, [user, permissions, syncCompletedTick]);

  useEffect(() => {
    if (!user || !permissions || permissions.sync_requests === 'hidden') {
      setPendingRequestCount(0);
      return;
    }
    const loadCount = () => {
      fetchSyncRequestsCount()
        .then((res) => setPendingRequestCount(res.pendingCount))
        .catch(() => {});
    };
    loadCount();
    const timer = window.setInterval(loadCount, 15000);
    return () => window.clearInterval(timer);
  }, [user, permissions, syncCompletedTick, requestTick]);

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
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center gap-3 text-sm text-slate-600">
        <img
          src={GPLUS_LOGO_SRC}
          alt="G-PLUS"
          className="h-16 w-auto object-contain animate-pulse"
        />
        <span>กำลังเตรียมระบบ G-PLUS...</span>
      </div>
    );
  }

  if (!user || !permissions) {
    return (
      <AuthGate
        needsSetup={needsSetup}
        envPasscodeConfigured={envPasscodeConfigured}
        serverlessNoRemoteDb={serverlessNoRemoteDb}
        initialError={bootError}
        onRetryConnection={checkBootAuth}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const currentPermission = permissions[activeMenu] ?? 'hidden';
  const canEdit = currentPermission === 'edit';
  const canTriggerAnySync =
    permissions.dashboard === 'view' ||
    permissions.dashboard === 'edit' ||
    permissions.watchlist === 'view' ||
    permissions.watchlist === 'edit' ||
    permissions.groups === 'view' ||
    permissions.groups === 'edit' ||
    permissions.extension === 'view' ||
    permissions.extension === 'edit';
  const isSyncRunning = triggering || bridge.syncState === 'running';
  const currentNav = NAV_ITEMS.find((n) => n.key === activeMenu);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-200">
          <img
            src={GPLUS_LOGO_SRC}
            alt="G-PLUS"
            className="h-11 w-auto object-contain shrink-0"
          />
          <div className="min-w-0 leading-tight border-l border-slate-200 pl-3">
            <div className="text-xs font-semibold text-slate-800 truncate">Social Monitor</div>
            <div className="text-[11px] text-slate-400 truncate">Group & Page AI</div>
          </div>
        </div>

        <nav className="flex-1 p-4 space-y-1">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeMenu === item.key;
            const showTodayCount = item.key === 'new_comments' && todayCommentCount > 0;
            const showWatchCount = item.key === 'watchlist' && watchlistCount > 0;
            const showRequestCount = item.key === 'sync_requests' && pendingRequestCount > 0;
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
                {showWatchCount && (
                  <span
                    className={`ml-auto px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold shrink-0 ${
                      active ? 'bg-white text-slate-900' : 'bg-amber-600 text-white'
                    }`}
                  >
                    {watchlistCount}
                  </span>
                )}
                {showRequestCount && (
                  <span
                    className={`ml-auto px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold shrink-0 ${
                      active ? 'bg-white text-slate-900' : 'bg-amber-500 text-white'
                    }`}
                  >
                    {pendingRequestCount}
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
              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src={GPLUS_LOGO_SRC}
                  alt="G-PLUS"
                  className="h-9 w-auto object-contain shrink-0"
                />
                <span className="text-xs font-medium text-slate-500 truncate">Social Monitor</span>
              </div>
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
                const showWatchCount = item.key === 'watchlist' && watchlistCount > 0;
                const showRequestCount = item.key === 'sync_requests' && pendingRequestCount > 0;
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
                    {showWatchCount && (
                      <span
                        className={`ml-auto px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold shrink-0 ${
                          active ? 'bg-white text-slate-900' : 'bg-amber-600 text-white'
                        }`}
                      >
                        {watchlistCount}
                      </span>
                    )}
                    {showRequestCount && (
                      <span
                        className={`ml-auto px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums font-semibold shrink-0 ${
                          active ? 'bg-white text-slate-900' : 'bg-amber-500 text-white'
                        }`}
                      >
                        {pendingRequestCount}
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
              <img
                src={GPLUS_LOGO_SRC}
                alt="G-PLUS"
                className="h-7 w-auto object-contain shrink-0 lg:hidden"
              />
              <span className="text-slate-400 hidden sm:inline">G-PLUS</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-semibold text-slate-900 truncate">
                {currentNav?.label || 'Dashboard'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0 text-xs text-slate-600">
            <div className="relative" ref={extPopoverRef}>
              <button
                type="button"
                onClick={() => setExtPopoverOpen((open) => !open)}
                className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  connectionDiagnostics.overallState === 'error'
                    ? 'bg-red-50 border-red-200 text-red-800 hover:bg-red-100'
                    : connectionDiagnostics.overallState === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
                      : connectionDiagnostics.overallState === 'running'
                        ? 'bg-blue-50 border-blue-200 text-blue-800 hover:bg-blue-100'
                        : connectionDiagnostics.overallState === 'ok'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                          : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200/70'
                }`}
                title={connectionDiagnostics.detailText}
                aria-expanded={extPopoverOpen}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    connectionDiagnostics.overallState === 'error'
                      ? 'bg-red-600'
                      : connectionDiagnostics.overallState === 'warning'
                        ? 'bg-amber-500'
                        : connectionDiagnostics.overallState === 'running'
                          ? 'bg-blue-600 animate-pulse'
                          : connectionDiagnostics.overallState === 'ok'
                            ? 'bg-emerald-600'
                            : 'bg-slate-400'
                  }`}
                />
                <span className="hidden sm:inline">{connectionDiagnostics.shortLabel}</span>
                <span className="sm:hidden">
                  {connectionDiagnostics.overallState === 'ok'
                    ? 'Ext'
                    : connectionDiagnostics.overallState === 'error'
                      ? 'Ext!'
                      : 'Ext'}
                </span>
                <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
              </button>

              {extPopoverOpen && (
                <div className="absolute right-0 top-full mt-2 w-72 sm:w-80 bg-white border border-slate-200 rounded-xl shadow-lg p-3 z-50 text-xs text-slate-700 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                      <Chrome className="w-3.5 h-3.5 text-slate-600" />
                      <span>สถานะ Chrome Extension</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setExtPopoverOpen(false)}
                      className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                      aria-label="ปิดสถานะ Extension"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 flex items-center gap-1.5">
                        {bridge.connected ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        การเชื่อมต่อ
                      </span>
                      <span
                        className={`font-medium text-right ${
                          bridge.connected ? 'text-emerald-700' : 'text-slate-600'
                        }`}
                      >
                        {bridge.connected
                          ? `เชื่อมอยู่ (v${bridge.version || '?'})`
                          : 'ยังไม่พบ Bridge'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 flex items-center gap-1.5">
                        {connectionDiagnostics.tokenMatch === true ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        ) : connectionDiagnostics.tokenMatch === false ? (
                          <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        Extension Token
                      </span>
                      <span
                        className={`font-medium text-right ${
                          connectionDiagnostics.tokenMatch === true
                            ? 'text-emerald-700'
                            : connectionDiagnostics.tokenMatch === false
                              ? 'text-red-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {!bridge.connected
                          ? '-'
                          : connectionDiagnostics.tokenMatch === true
                            ? `ตรงกัน${
                                bridge.tokenTail ? ` (••••${bridge.tokenTail})` : ''
                              }`
                            : connectionDiagnostics.tokenMatch === false
                              ? `ไม่ตรง (${
                                  bridge.tokenTail ? `••••${bridge.tokenTail}` : 'ว่าง'
                                } ≠ ••••${connectionDiagnostics.serverTokenTail || '?'})`
                              : bridge.version === '2.1.0'
                                ? 'ซิงค์อัตโนมัติ (v2.1.0)'
                                : 'รอตรวจสอบ'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 flex items-center gap-1.5">
                        {connectionDiagnostics.urlMatch === true ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        ) : connectionDiagnostics.urlMatch === false ? (
                          <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        Server URL
                      </span>
                      <span
                        className={`font-medium text-right ${
                          connectionDiagnostics.urlMatch === true
                            ? 'text-emerald-700'
                            : connectionDiagnostics.urlMatch === false
                              ? 'text-red-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {!bridge.connected
                          ? '-'
                          : connectionDiagnostics.urlMatch === true
                            ? 'ตรงกับเว็บนี้'
                            : connectionDiagnostics.urlMatch === false
                              ? 'ไม่ตรงกับเว็บนี้'
                              : 'รอตรวจสอบ'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500 flex items-center gap-1.5">
                        {connectionDiagnostics.serverOk === true ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        ) : connectionDiagnostics.serverOk === false ? (
                          <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        เชื่อมต่อ API
                      </span>
                      <span
                        className={`font-medium text-right ${
                          connectionDiagnostics.serverOk === true
                            ? 'text-emerald-700'
                            : connectionDiagnostics.serverOk === false
                              ? 'text-red-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {!bridge.connected
                          ? '-'
                          : connectionDiagnostics.serverOk === true
                            ? 'ปกติ'
                            : connectionDiagnostics.serverOk === false
                              ? 'มีข้อผิดพลาด'
                              : 'รอทดสอบ'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100">
                      <span className="text-slate-500">จำนวนจอดึงข้อมูล</span>
                      {permissions.extension === 'edit' ? (
                        <select
                          aria-label="จำนวนจอดึงข้อมูลพร้อมกัน"
                          disabled={savingWindowCount}
                          value={configuredWindowCount}
                          onChange={async (e) => {
                            const nextVal = Number(e.target.value) || 3;
                            setSavingWindowCount(true);
                            try {
                              await updateScraperWindowCount(nextVal);
                            } finally {
                              setSavingWindowCount(false);
                            }
                          }}
                          className="px-2 py-0.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-800 font-mono tabular-nums cursor-pointer disabled:opacity-60"
                        >
                          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => (
                            <option key={n} value={n}>
                              {n} จอ{n === 3 ? ' (แนะนำ)' : n === 15 ? ' (สูงสุด)' : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-medium text-slate-700 font-mono tabular-nums">
                          {configuredWindowCount} จอ
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className={`p-2 rounded-lg text-[11px] leading-relaxed border ${
                      connectionDiagnostics.overallState === 'error'
                        ? 'bg-red-50 border-red-200 text-red-800'
                        : connectionDiagnostics.overallState === 'warning'
                          ? 'bg-amber-50 border-amber-200 text-amber-800'
                          : connectionDiagnostics.overallState === 'ok'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-slate-50 border-slate-200 text-slate-600'
                    }`}
                  >
                    {connectionDiagnostics.detailText}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => void recheckConnection()}
                      disabled={connectionDiagnostics.checking}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${
                          connectionDiagnostics.checking ? 'animate-spin' : ''
                        }`}
                      />
                      <span>{connectionDiagnostics.checking ? 'กำลังเช็ก...' : 'ตรวจสอบใหม่'}</span>
                    </button>

                    {permissions.extension !== 'hidden' && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveMenu('extension');
                          setExtPopoverOpen(false);
                        }}
                        className="px-2 py-1 rounded-md text-blue-700 hover:bg-blue-50 font-medium cursor-pointer"
                      >
                        ตั้งค่า / โหลด v{connectionDiagnostics.expectedVersion}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {canTriggerAnySync && (
              <button
                type="button"
                onClick={() =>
                  triggerAllSync(
                    activeMenu === 'dashboard' || activeMenu === 'new_comments'
                      ? activeViewFilter
                      : undefined
                  )
                }
                disabled={triggering}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title={`สั่ง Chrome Extension ดึงโพสต์ คอมเมนต์ และตอบกลับครบตามช่วงที่กรอง (เปิด ${configuredWindowCount} จอเบื้องหลังทำงานพร้อมกัน · ปิดจอเดิมอัตโนมัติ)`}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncRunning ? 'animate-spin' : ''}`} />
                <span>
                  {isSyncRunning ? 'กำลังดึง (คลิกเพื่อดึงใหม่)' : 'ดึงข้อมูลทุกกลุ่ม/เพจ'}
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
          {(bridge.syncState === 'running' || (bridge.manualCommentActiveCount ?? 0) > 0 || actionNotice || bridge.lastError) && (
            <div
              className={`px-4 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-3 ${
                bridge.lastError && !actionNotice && bridge.syncState !== 'running' && (bridge.manualCommentActiveCount ?? 0) === 0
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
                    bridge.syncState === 'running' || (bridge.manualCommentActiveCount ?? 0) > 0
                      ? 'animate-spin'
                      : ''
                  }`}
                />
                <span className="truncate">
                  {bridge.syncState === 'running' && (bridge.manualCommentActiveCount ?? 0) > 0
                    ? `${bridge.syncProgress || 'กำลังดึงข้อมูลปกติ...'} · ${bridge.manualCommentProgress || 'แยกจอดึงคอมเมนต์...'}`
                    : bridge.syncState === 'running'
                      ? bridge.syncProgress || 'Chrome Extension กำลังดึงข้อมูลจาก Facebook...'
                      : (bridge.manualCommentActiveCount ?? 0) > 0
                        ? bridge.manualCommentProgress || 'กำลังแยกจอดึงคอมเมนต์...'
                        : actionNotice?.message || `Extension แจ้งเตือน: ${bridge.lastError}`}
                </span>
              </div>
              {(actionNotice || (bridge.lastError && bridge.syncState !== 'running' && (bridge.manualCommentActiveCount ?? 0) === 0)) && (
                <button
                  type="button"
                  onClick={actionNotice ? dismissNotice : clearBridgeError}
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
                  onTriggerPostSync={canTriggerAnySync ? triggerPostSync : undefined}
                  onFilterChange={setActiveViewFilter}
                  isSyncRunning={isSyncRunning}
                  isSyncTriggering={triggering}
                  scraperWindowCount={configuredWindowCount}
                  onWatchlistChanged={() => {
                    fetchWatchlistCount()
                      .then((res) => setWatchlistCount(res.activeCount))
                      .catch(() => {});
                  }}
                />
              )}
              {activeMenu === 'new_comments' && (
                <NewCommentsView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  onTriggerAllSync={canTriggerAnySync ? triggerAllSync : undefined}
                  onFilterChange={setActiveViewFilter}
                  isSyncRunning={isSyncRunning}
                  isSyncTriggering={triggering}
                  scraperWindowCount={configuredWindowCount}
                  onTodayCountChange={setTodayCommentCount}
                />
              )}
              {activeMenu === 'watchlist' && (
                <WatchlistView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  onTriggerWatchlistSync={canTriggerAnySync ? triggerWatchlistSync : undefined}
                  onTriggerPostSync={canTriggerAnySync ? triggerPostSync : undefined}
                  isSyncRunning={isSyncRunning}
                  isSyncTriggering={triggering}
                  onWatchCountChange={setWatchlistCount}
                />
              )}
              {activeMenu === 'sync_requests' && (
                <SyncRequestsView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  requestTick={requestTick}
                  extensionConnected={bridge.connected}
                  extensionRunning={bridge.syncState === 'running'}
                  extensionVersion={bridge.version}
                  onPendingCountChange={setPendingRequestCount}
                  onRequestApproved={triggerRemoteQueuePoll}
                />
              )}
              {activeMenu === 'trends' && <TrendsView syncCompletedTick={syncCompletedTick} />}
              {activeMenu === 'insights' && <InsightsView syncCompletedTick={syncCompletedTick} />}
              {activeMenu === 'monitor' && (
                <MonitorView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  onTriggerSingleGroup={canTriggerAnySync ? triggerSingleGroupSync : undefined}
                  onTriggerPostSync={canTriggerAnySync ? triggerPostSync : undefined}
                  onQueueUpdated={triggerRemoteQueuePoll}
                  isSyncRunning={isSyncRunning}
                  isSyncTriggering={triggering}
                />
              )}
              {activeMenu === 'groups' && (
                <GroupsView
                  canEdit={canEdit}
                  syncCompletedTick={syncCompletedTick}
                  onTriggerAllSync={canTriggerAnySync ? triggerAllSync : undefined}
                  onTriggerSingleGroup={triggerSingleGroupSync}
                  isSyncRunning={isSyncRunning}
                  isSyncTriggering={triggering}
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
                  onSettingsUpdated={() => void recheckConnection()}
                  isSyncRunning={isSyncRunning}
                  isSyncTriggering={triggering}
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
