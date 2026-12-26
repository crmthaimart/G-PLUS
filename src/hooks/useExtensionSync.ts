import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  completeSyncRequestRound,
  type ExtensionStatusResponse,
  fetchExtensionConfig,
  fetchExtensionStatus,
  forceWatchlistCheck,
  getAuthToken,
  markSyncRequestsDispatched,
  triggerAllGroupsSync,
  triggerGroupSync,
  triggerSinglePostSync,
  updateExtensionSettings,
} from '../api';
import type { ActiveSyncWindow, SyncRangeFilter, SyncRequest } from '../types';

export interface ExtensionBridgeStatus {
  connected: boolean;
  version: string | null;
  serverUrl?: string | null;
  hasToken?: boolean;
  tokenTail?: string | null;
  tokenFingerprint?: string | null;
  serverVerifiedOk?: boolean | null;
  serverVerifyError?: string | null;
  syncState: 'idle' | 'running';
  syncProgress: string;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
  lastError: string | null;
  manualCommentActiveCount?: number;
  manualCommentProgress?: string;
  lastManualCommentAt?: string | null;
  lastManualCommentSummary?: string | null;
  lastManualCommentError?: string | null;
  autoEnabled: boolean;
  frequencyMinutes: number;
  scraperWindowCount?: number;
}

export interface ExtensionConnectionDiagnostics {
  overallState: 'running' | 'ok' | 'warning' | 'error' | 'disconnected';
  shortLabel: string;
  detailText: string;
  versionOk: boolean | null;
  urlMatch: boolean | null;
  tokenMatch: boolean | null;
  serverOk: boolean | null;
  expectedVersion: string;
  serverOrigin: string;
  serverTokenTail: string;
  checking: boolean;
}

const INITIAL_BRIDGE: ExtensionBridgeStatus = {
  connected: false,
  version: null,
  serverUrl: null,
  hasToken: undefined,
  tokenTail: null,
  tokenFingerprint: null,
  serverVerifiedOk: null,
  serverVerifyError: null,
  syncState: 'idle',
  syncProgress: '',
  lastSyncAt: null,
  lastSyncSummary: null,
  lastError: null,
  manualCommentActiveCount: 0,
  manualCommentProgress: '',
  lastManualCommentAt: null,
  lastManualCommentSummary: null,
  lastManualCommentError: null,
  autoEnabled: true,
  frequencyMinutes: 15,
  scraperWindowCount: 3,
};

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function useExtensionSync(options?: { canSyncConfig?: boolean; enabled?: boolean }) {
  const canSyncConfig = Boolean(options?.canSyncConfig);
  const enabled = options?.enabled ?? canSyncConfig;
  const [bridge, setBridge] = useState<ExtensionBridgeStatus>(INITIAL_BRIDGE);
  const [serverStatus, setServerStatus] = useState<ExtensionStatusResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [triggering, setTriggering] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    type: 'info' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [syncCompletedTick, setSyncCompletedTick] = useState(0);
  const [requestTick, setRequestTick] = useState(0);

  const prevSyncStateRef = useRef<'idle' | 'running'>('idle');
  const prevManualCommentAtRef = useRef<string | null>(null);
  const manualCommentRefInitialized = useRef(false);
  const pendingAckResolvers = useRef(
    new Map<string, (ack: { ok: boolean; error: string | null }) => void>()
  );
  const lastConfigSyncAtRef = useRef(0);
  const lastBridgeReplyAtRef = useRef(0);
  const bridgeStateRef = useRef<ExtensionBridgeStatus>(INITIAL_BRIDGE);
  const remoteDispatchBusyRef = useRef(false);
  const pendingForcedPollRef = useRef(false);
  const dispatchRetryStateRef = useRef<Map<string, { lastTryMs: number; retries: number }>>(new Map());
  const remoteBaselineReadyRef = useRef(false);
  const remotePollTriggerRef = useRef<
    ((opts?: { force?: boolean; request?: SyncRequest; requestedAt?: string }) => void) | null
  >(null);
  const dispatchedRemoteRef = useRef<{
    syncAllAt: string | null;
    watchlistAt: string | null;
    groups: Record<string, string>;
    posts: Record<string, string>;
  }>((() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('gplus_admin_remote_dispatched_v1') : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            syncAllAt: typeof parsed.syncAllAt === 'string' ? parsed.syncAllAt : null,
            watchlistAt: typeof parsed.watchlistAt === 'string' ? parsed.watchlistAt : null,
            groups: parsed.groups && typeof parsed.groups === 'object' ? parsed.groups : {},
            posts: parsed.posts && typeof parsed.posts === 'object' ? parsed.posts : {},
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return { syncAllAt: null, watchlistAt: null, groups: {}, posts: {} };
  })());

  const persistDispatchedRemote = useCallback(() => {
    try {
      const cur = dispatchedRemoteRef.current;
      const trimMap = (m: Record<string, string>, max = 80) => {
        const entries = Object.entries(m);
        return entries.length > max ? Object.fromEntries(entries.slice(entries.length - max)) : m;
      };
      cur.groups = trimMap(cur.groups, 80);
      cur.posts = trimMap(cur.posts, 80);
      window.localStorage.setItem('gplus_admin_remote_dispatched_v1', JSON.stringify(cur));
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    bridgeStateRef.current = bridge;
  }, [bridge]);

  const refreshServerStatus = useCallback(async () => {
    if (!enabled) return;
    try {
      const status = await fetchExtensionStatus();
      setServerStatus(status);
    } catch {
      // ignore background status fetch failure
    }
  }, [enabled]);

  const pushConfigToBridge = useCallback(async (force = false) => {
    if (!canSyncConfig) return;
    const now = Date.now();
    if (!force && now - lastConfigSyncAtRef.current < 15000) return;
    lastConfigSyncAtRef.current = now;
    try {
      const cfg = await fetchExtensionConfig({ metaOnly: true });
      const token = cfg?.settings?.extensionToken;
      const scraperWindowCount = Math.max(
        1,
        Math.min(15, Math.round(Number(cfg?.settings?.scraperWindowCount) || 3))
      );
      if (token) {
        window.postMessage(
          {
            source: 'GPLUS_WEB_APP',
            type: 'SYNC_BRIDGE_CONFIG',
            serverUrl: window.location.origin,
            extensionToken: token,
            scraperWindowCount,
          },
          window.location.origin
        );
      }
    } catch {
      lastConfigSyncAtRef.current = 0;
    }
  }, [canSyncConfig]);

  const pingBridge = useCallback((verifyServer = false) => {
    window.postMessage(
      { source: 'GPLUS_WEB_APP', type: 'PING_EXTENSION', verifyServer },
      window.location.origin
    );
  }, []);

  useEffect(() => {
    if (enabled) {
      void refreshServerStatus();
    }
  }, [enabled, syncCompletedTick, refreshServerStatus]);

  useEffect(() => {
    if (canSyncConfig) {
      void pushConfigToBridge(true);
    }
  }, [canSyncConfig, pushConfigToBridge]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || !event.data) return;
      const data = event.data as {
        source?: string;
        type?: string;
        payload?: Partial<ExtensionBridgeStatus>;
        requestId?: string | null;
        ok?: boolean;
        error?: string | null;
      };
      if (data.source !== 'GPLUS_EXTENSION_BRIDGE') return;

      if (data.type === 'REQUEST_CONFIG_REFRESH') {
        void pushConfigToBridge(true);
        return;
      }

      if (data.type === 'BRIDGE_STATE' && data.payload) {
        lastBridgeReplyAtRef.current = Date.now();
        const nextState: 'idle' | 'running' =
          data.payload.syncState === 'running' ? 'running' : 'idle';
        if (prevSyncStateRef.current === 'running' && nextState === 'idle') {
          setSyncCompletedTick((t) => t + 1);
          const summary = typeof data.payload.lastSyncSummary === 'string' ? data.payload.lastSyncSummary.trim() : '';
          const lastErr = typeof data.payload.lastError === 'string' ? data.payload.lastError.trim() : '';
          if (canSyncConfig) {
            void completeSyncRequestRound({
              kind: 'feed',
              summary: summary || undefined,
              error: lastErr || undefined,
              lastSyncAt: typeof data.payload.lastSyncAt === 'string' ? data.payload.lastSyncAt : undefined,
            })
              .then(() => setRequestTick((t) => t + 1))
              .catch(() => {})
              .finally(() => {
                window.setTimeout(() => remotePollTriggerRef.current?.(), 300);
              });
          } else {
            window.setTimeout(() => remotePollTriggerRef.current?.(), 400);
          }
          if (lastErr) {
            setActionNotice({ type: 'error', message: `ซิงก์ไม่สำเร็จ: ${lastErr}` });
          } else if (summary) {
            const isIncompleteDiag =
              summary.includes('ตัวกรองยังเป็น') ||
              summary.includes('พบปุ่มขยาย') ||
              summary.includes('พบในหน้าโพสต์') ||
              summary.includes('แสดงในหน้าโพสต์จริงเพียง') ||
              summary.includes('ค้าง ') ||
              summary.includes('ไม่สำเร็จ');
            setActionNotice({
              type: isIncompleteDiag ? 'warning' : 'info',
              message: summary,
            });
          }
        }
        prevSyncStateRef.current = nextState;

        const nextManualAt =
          typeof data.payload.lastManualCommentAt === 'string' && data.payload.lastManualCommentAt
            ? data.payload.lastManualCommentAt
            : null;
        if (!manualCommentRefInitialized.current) {
          manualCommentRefInitialized.current = true;
          prevManualCommentAtRef.current = nextManualAt;
        } else if (nextManualAt && nextManualAt !== prevManualCommentAtRef.current) {
          prevManualCommentAtRef.current = nextManualAt;
          setSyncCompletedTick((t) => t + 1);
          const mSummary =
            typeof data.payload.lastManualCommentSummary === 'string'
              ? data.payload.lastManualCommentSummary.trim()
              : '';
          const mErr =
            typeof data.payload.lastManualCommentError === 'string'
              ? data.payload.lastManualCommentError.trim()
              : '';
          if (canSyncConfig) {
            void completeSyncRequestRound({
              kind: 'manual_post',
              summary: mSummary || undefined,
              error: mErr || undefined,
              lastSyncAt: nextManualAt,
            })
              .then(() => setRequestTick((t) => t + 1))
              .catch(() => {});
          }
          if (mErr) {
            setActionNotice({ type: 'error', message: `แยกจอดึงคอมเมนต์ไม่สำเร็จ: ${mErr}` });
          } else if (mSummary) {
            const isIncompleteDiag =
              mSummary.includes('ตัวกรองยังเป็น') ||
              mSummary.includes('พบปุ่มขยาย') ||
              mSummary.includes('พบในหน้าโพสต์') ||
              mSummary.includes('แสดงในหน้าโพสต์จริงเพียง');
            setActionNotice({
              type: isIncompleteDiag ? 'warning' : 'info',
              message: mSummary,
            });
          }
        }

        setBridge((prev) => {
          const candidate: ExtensionBridgeStatus = {
            ...prev,
            ...data.payload,
            connected: true,
            syncState: nextState,
          };
          const unchanged =
            prev.connected === candidate.connected &&
            prev.version === candidate.version &&
            prev.serverUrl === candidate.serverUrl &&
            prev.hasToken === candidate.hasToken &&
            prev.tokenTail === candidate.tokenTail &&
            prev.tokenFingerprint === candidate.tokenFingerprint &&
            prev.serverVerifiedOk === candidate.serverVerifiedOk &&
            prev.serverVerifyError === candidate.serverVerifyError &&
            prev.syncState === candidate.syncState &&
            prev.syncProgress === candidate.syncProgress &&
            prev.lastSyncAt === candidate.lastSyncAt &&
            prev.lastSyncSummary === candidate.lastSyncSummary &&
            prev.lastError === candidate.lastError &&
            prev.manualCommentActiveCount === candidate.manualCommentActiveCount &&
            prev.manualCommentProgress === candidate.manualCommentProgress &&
            prev.lastManualCommentAt === candidate.lastManualCommentAt &&
            prev.lastManualCommentSummary === candidate.lastManualCommentSummary &&
            prev.lastManualCommentError === candidate.lastManualCommentError &&
            prev.autoEnabled === candidate.autoEnabled &&
            prev.frequencyMinutes === candidate.frequencyMinutes &&
            prev.scraperWindowCount === candidate.scraperWindowCount;
          return unchanged ? prev : candidate;
        });
        setChecking(false);
        const currentOrigin = window.location.origin.replace(/\/+$/, '');
        const extOrigin = (data.payload.serverUrl || '').replace(/\/+$/, '');
        const needsBridgeConfigSync =
          data.payload.hasToken === false ||
          !extOrigin ||
          extOrigin !== currentOrigin;
        if (canSyncConfig && needsBridgeConfigSync) {
          void pushConfigToBridge(false);
        }
      }

      if (data.type === 'CMD_ACK' && data.requestId) {
        lastBridgeReplyAtRef.current = Date.now();
        const resolver = pendingAckResolvers.current.get(data.requestId);
        if (resolver) {
          pendingAckResolvers.current.delete(data.requestId);
          resolver({ ok: Boolean(data.ok), error: data.error || null });
        }
      }
    };

    window.addEventListener('message', onMessage);
    pingBridge(true);
    const timer = window.setInterval(() => pingBridge(false), 8000);

    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
    };
  }, [pingBridge, canSyncConfig, pushConfigToBridge]);

  const recheckConnection = useCallback(async () => {
    setChecking(true);
    try {
      await refreshServerStatus();
      if (canSyncConfig) {
        await pushConfigToBridge(true);
      }
      pingBridge(true);
    } finally {
      window.setTimeout(() => setChecking(false), 900);
    }
  }, [refreshServerStatus, canSyncConfig, pushConfigToBridge, pingBridge]);

  const connectionDiagnostics = useMemo<ExtensionConnectionDiagnostics>(() => {
    const expectedVersion = serverStatus?.expectedVersion || '2.2.21';
    const minCompatVersion = serverStatus?.minCompatibleVersion || '2.1.0';
    const currentOrigin =
      typeof window !== 'undefined' ? window.location.origin.replace(/\/+$/, '') : '';
    const serverOrigin = (serverStatus?.serverOrigin || currentOrigin).replace(/\/+$/, '');
    const serverTokenTail = serverStatus?.tokenTail || '';

    const extUrl = bridge.serverUrl ? bridge.serverUrl.replace(/\/+$/, '') : null;
    const urlMatch =
      !bridge.connected || !extUrl || !currentOrigin ? null : extUrl === currentOrigin;

    let tokenMatch: boolean | null = null;
    if (bridge.connected) {
      if (bridge.hasToken === false) {
        tokenMatch = false;
      } else if (bridge.tokenFingerprint && serverStatus?.tokenFingerprint) {
        tokenMatch = bridge.tokenFingerprint === serverStatus.tokenFingerprint;
      } else if (
        (bridge.lastError && /token|401|ไม่ตรง/i.test(bridge.lastError)) ||
        (bridge.serverVerifyError && /token|401|ไม่ตรง/i.test(bridge.serverVerifyError))
      ) {
        tokenMatch = false;
      }
    }

    const versionOk =
      !bridge.connected || !bridge.version
        ? null
        : compareSemver(bridge.version, minCompatVersion) >= 0;

    const serverOk = !bridge.connected
      ? null
      : typeof bridge.serverVerifiedOk === 'boolean'
        ? bridge.serverVerifiedOk
        : bridge.lastError
          ? false
          : null;

    let overallState: ExtensionConnectionDiagnostics['overallState'] = 'disconnected';
    let shortLabel = 'Extension ยังไม่เชื่อม';
    let detailText = `ยังไม่พบ Extension บนหน้านี้ (ติดตั้งหรือ Reload v${expectedVersion} แล้วรีเฟรชหน้าเว็บ)`;

    if (bridge.syncState === 'running') {
      overallState = 'running';
      shortLabel = 'กำลังดึงข้อมูล...';
      detailText = bridge.syncProgress || 'Chrome Extension กำลังดึงข้อมูลจาก Facebook';
    } else if ((bridge.manualCommentActiveCount ?? 0) > 0) {
      overallState = 'running';
      shortLabel = `แยกจอดึงคอมเมนต์ (${bridge.manualCommentActiveCount})`;
      detailText = bridge.manualCommentProgress || 'กำลังเปิดหน้าต่างแยกเพื่อดึงคอมเมนต์รายโพสต์';
    } else if (!bridge.connected) {
      overallState = 'disconnected';
    } else if (tokenMatch === false) {
      overallState = 'error';
      shortLabel = 'Token ไม่ตรง';
      detailText = `Token ของ Extension (${
        bridge.tokenTail ? '••••' + bridge.tokenTail : 'ยังไม่ได้ตั้งค่า'
      }) ไม่ตรงกับเซิร์ฟเวอร์ (${serverTokenTail ? '••••' + serverTokenTail : 'ไม่ทราบ'})`;
    } else if (urlMatch === false) {
      overallState = 'error';
      shortLabel = 'URL ไม่ตรง';
      detailText = `Extension ตั้งค่า Server URL เป็น ${extUrl} (เว็บนี้คือ ${currentOrigin})`;
    } else if (bridge.serverVerifiedOk === false) {
      overallState = 'error';
      shortLabel = 'เชื่อมต่อไม่สำเร็จ';
      detailText = bridge.serverVerifyError || 'Extension ยังไม่สามารถติดต่อเซิร์ฟเวอร์ได้';
    } else if (bridge.lastError) {
      overallState = 'error';
      shortLabel = 'พบข้อผิดพลาด';
      detailText = bridge.lastError;
    } else if (versionOk === false) {
      overallState = 'warning';
      shortLabel = `เวอร์ชันเก่า (v${bridge.version})`;
      detailText = `Extension เป็น v${bridge.version} แนะนำอัปเดตเป็น v${expectedVersion}`;
    } else {
      overallState = 'ok';
      shortLabel = 'Extension เชื่อมต่อแล้ว';
      const tokenNote =
        tokenMatch === true && serverTokenTail ? ` · Token ••••${serverTokenTail} ตรงกัน` : '';
      detailText = `เชื่อมต่อ v${bridge.version || expectedVersion} แล้ว${tokenNote}`;
    }

    return {
      overallState,
      shortLabel,
      detailText,
      versionOk,
      urlMatch,
      tokenMatch,
      serverOk,
      expectedVersion,
      serverOrigin,
      serverTokenTail,
      checking,
    };
  }, [bridge, serverStatus, checking]);

  const configuredWindowCount = Math.max(
    1,
    Math.min(
      15,
      Math.round(Number(serverStatus?.scraperWindowCount ?? bridge.scraperWindowCount) || 3)
    )
  );

  const updateScraperWindowCount = useCallback(
    async (nextCount: number) => {
      const clamped = Math.max(1, Math.min(15, Math.round(Number(nextCount) || 3)));
      const res = await updateExtensionSettings({ scraperWindowCount: clamped });
      const saved = Math.max(
        1,
        Math.min(15, Math.round(Number(res.settings?.scraperWindowCount) || clamped))
      );
      setServerStatus((prev) => (prev ? { ...prev, scraperWindowCount: saved } : prev));
      setBridge((prev) => ({ ...prev, scraperWindowCount: saved }));
      window.postMessage(
        {
          source: 'GPLUS_WEB_APP',
          type: 'SYNC_BRIDGE_CONFIG',
          serverUrl: window.location.origin,
          extensionToken: res.settings?.extensionToken || '',
          scraperWindowCount: saved,
        },
        window.location.origin
      );
      await refreshServerStatus();
      return saved;
    },
    [refreshServerStatus]
  );

  const sendBridgeCommand = useCallback(
    (
      payload:
        | {
            type: 'CMD_SYNC_ALL';
            syncWindow?: ActiveSyncWindow;
            targetGroupId?: string;
            scraperWindowCount?: number;
          }
        | {
            type: 'CMD_SYNC_GROUP';
            groupId: string;
            syncWindow?: ActiveSyncWindow;
            scraperWindowCount?: number;
          }
        | {
            type: 'CMD_SYNC_WATCHLIST';
            postId?: string;
            includeAny?: boolean;
            scraperWindowCount?: number;
          }
    ) => {
      return new Promise<{ delivered: boolean; ok: boolean; error: string | null }>((resolve) => {
        const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const postOnce = () => {
          window.postMessage(
            {
              source: 'GPLUS_WEB_APP',
              ...payload,
              requestId,
            },
            window.location.origin
          );
        };
        const retryTimer = window.setTimeout(() => {
          if (pendingAckResolvers.current.has(requestId)) {
            postOnce();
          }
        }, 450);
        const timeout = window.setTimeout(() => {
          window.clearTimeout(retryTimer);
          pendingAckResolvers.current.delete(requestId);
          resolve({ delivered: false, ok: false, error: null });
        }, 3500);

        pendingAckResolvers.current.set(requestId, (ack) => {
          window.clearTimeout(retryTimer);
          window.clearTimeout(timeout);
          resolve({ delivered: true, ok: ack.ok, error: ack.error });
        });

        postOnce();
      });
    },
    []
  );

  const triggerAllSync = useCallback(async (filter?: SyncRangeFilter) => {
    setTriggering(true);
    setActionNotice(null);
    try {
      const serverRes = await triggerAllGroupsSync(filter);
      const reqRangeLabel = serverRes.syncWindow?.label ? ` (${serverRes.syncWindow.label})` : '';
      if (serverRes.requiresApproval) {
        setRequestTick((t) => t + 1);
        setActionNotice({
          type: 'info',
          message: `ส่งคำขอดึงข้อมูลทุกกลุ่ม/เพจ${reqRangeLabel} ไปที่เมนู "คำขอดึงข้อมูล" แล้ว — รอ Admin อนุมัติหรือเปิดโหมด Auto-Approve`,
        });
        return;
      }
      if (serverRes.autoApproved) {
        setRequestTick((t) => t + 1);
        if (!canSyncConfig) {
          setActionNotice({
            type: 'info',
            message: `อนุมัติอัตโนมัติแล้ว — ส่งคำขอดึงข้อมูลทุกกลุ่ม/เพจ${reqRangeLabel} ไปยังคิวเครื่อง Admin แล้ว ระบบจะเริ่มดึงข้อมูลภายใน ~10 วินาที - 1 นาที`,
          });
          return;
        }
      }
      if (serverRes.queuedCount === 0) {
        setActionNotice({
          type: 'warning',
          message: filter?.groupId
            ? 'ไม่พบกลุ่ม/เพจที่กรองหรือกลุ่มถูกปิดใช้งานอยู่'
            : 'ไม่มีกลุ่มหรือเพจที่เปิดสถานะ Active อยู่ในระบบ',
        });
        return;
      }

      if (serverRes.requestedAt) {
        dispatchedRemoteRef.current.syncAllAt = serverRes.requestedAt;
        if (!filter?.groupId) {
          // Mark current direct click so the 10s remote poller won't double-fire it
          persistDispatchedRemote();
        }
      }
      await pushConfigToBridge(true);
      const targetGroupId = filter?.groupId ? String(filter.groupId).trim() : undefined;
      const usedWindowCount = Math.max(
        1,
        Math.min(15, Math.round(Number(serverRes.scraperWindowCount) || configuredWindowCount))
      );
      const cmdRes = await sendBridgeCommand({
        type: 'CMD_SYNC_ALL',
        syncWindow: serverRes.syncWindow,
        targetGroupId,
        scraperWindowCount: usedWindowCount,
      });
      const rangeLabel = serverRes.syncWindow?.label ? ` (${serverRes.syncWindow.label})` : '';
      if (cmdRes.delivered && cmdRes.ok) {
        setActionNotice({
          type: 'info',
          message: `สั่ง Chrome Extension ดึงข้อมูล (${usedWindowCount} จอเบื้องหลังทำงานพร้อมกัน · ปิดจอเดิมอัตโนมัติ)${rangeLabel} (${serverRes.queuedCount} เป้าหมาย) แล้ว ระบบจะเจาะคอมเมนต์และตอบกลับที่ยังไม่ครบให้โดยอัตโนมัติ...`,
        });
      } else if (cmdRes.delivered && !cmdRes.ok) {
        setActionNotice({
          type: 'error',
          message: `ไม่สามารถสั่ง Chrome Extension ได้: ${cmdRes.error || 'กรุณา Reload Extension แล้วรีเฟรชหน้าเว็บ 1 ครั้ง'}`,
        });
      } else {
        const wasConnectedRecently = lastBridgeReplyAtRef.current > 0;
        const ver = serverStatus?.expectedVersion || '2.2.21';
        setActionNotice({
          type: wasConnectedRecently ? 'warning' : 'info',
          message: wasConnectedRecently
            ? `ส่งคำขอดึงข้อมูล${rangeLabel} ${serverRes.queuedCount} รายการเข้าคิวแล้ว แต่การเชื่อมต่อ Extension บนหน้านี้ถูกตัดหลัง Reload — กรุณารีเฟรชหน้าเว็บ (F5) หรือรอระบบเครื่อง Admin ดึงอัตโนมัติ`
            : `ส่งคำขอดึงข้อมูล${rangeLabel} (${serverRes.queuedCount} เป้าหมาย) ไปยังคิวเครื่อง Admin แล้ว — หากหน้าเว็บ G-PLUS บนเครื่อง Admin เปิดอยู่ ระบบจะรับคำขอและเริ่มดึงข้อมูลให้อัตโนมัติภายใน ~10 วินาที (หรือภายใน 1 นาทีเมื่อทำงานเบื้องหลัง · หากเครื่องนี้เป็นเครื่อง Admin กรุณา Reload Extension v${ver} แล้วรีเฟรชหน้าเว็บ F5)`,
        });
      }
      setSyncCompletedTick((t) => t + 1);
    } catch (err) {
      setActionNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'สั่งดึงข้อมูลทั้งหมดไม่สำเร็จ',
      });
    } finally {
      setTriggering(false);
    }
  }, [sendBridgeCommand, pushConfigToBridge, persistDispatchedRemote, configuredWindowCount, serverStatus?.expectedVersion, canSyncConfig]);

  const triggerSingleGroupSync = useCallback(
    async (dbId: string, fbGroupId: string, groupName: string, filter?: SyncRangeFilter) => {
      setTriggering(true);
      setActionNotice(null);
      try {
        const serverRes = await triggerGroupSync(dbId, filter);
        const reqRangeLabel = serverRes.syncWindow?.label ? ` (${serverRes.syncWindow.label})` : '';
        if (serverRes.requiresApproval) {
          setRequestTick((t) => t + 1);
          setActionNotice({
            type: 'info',
            message: `ส่งคำขอดึงข้อมูล "${groupName}"${reqRangeLabel} ไปที่เมนู "คำขอดึงข้อมูล" แล้ว — รอ Admin อนุมัติหรือเปิดโหมด Auto-Approve`,
          });
          return;
        }
        if (serverRes.autoApproved) {
          setRequestTick((t) => t + 1);
          if (!canSyncConfig) {
            setActionNotice({
              type: 'info',
              message: `อนุมัติอัตโนมัติแล้ว — ส่งคำขอดึงข้อมูล "${groupName}"${reqRangeLabel} ไปยังคิวเครื่อง Admin แล้ว ระบบจะเริ่มดึงข้อมูลภายใน ~10 วินาที - 1 นาที`,
            });
            return;
          }
        }
        await pushConfigToBridge(true);
        if (serverRes.requestedAt) {
          dispatchedRemoteRef.current.groups[fbGroupId] = serverRes.requestedAt;
          persistDispatchedRemote();
        }
        const usedWindowCount = Math.max(
          1,
          Math.min(15, Math.round(Number(serverRes.scraperWindowCount) || configuredWindowCount))
        );
        const cmdRes = await sendBridgeCommand({
          type: 'CMD_SYNC_GROUP',
          groupId: fbGroupId,
          syncWindow: serverRes.syncWindow,
          scraperWindowCount: usedWindowCount,
        });
        const rangeLabel = serverRes.syncWindow?.label ? ` (${serverRes.syncWindow.label})` : '';
        if (cmdRes.delivered && cmdRes.ok) {
          setActionNotice({
            type: 'info',
            message: `สั่ง Chrome Extension ดึงข้อมูล "${groupName}" (${usedWindowCount} จอ)${rangeLabel} ทันทีแล้ว...`,
          });
        } else {
          const ver = serverStatus?.expectedVersion || '2.2.21';
          setActionNotice({
            type: 'info',
            message: `ส่งคำขอดึงข้อมูล "${groupName}"${rangeLabel} ไปยังคิวเครื่อง Admin แล้ว — ระบบจะรับคำขอและดึงข้อมูลให้อัตโนมัติภายใน ~10 วินาที - 1 นาที (หากเครื่องนี้เป็นเครื่อง Admin กรุณา Reload Extension v${ver})`,
          });
        }
        setSyncCompletedTick((t) => t + 1);
      } catch (err) {
        setActionNotice({
          type: 'error',
          message: err instanceof Error ? err.message : 'สั่งดึงข้อมูลไม่สำเร็จ',
        });
      } finally {
        setTriggering(false);
      }
    },
    [sendBridgeCommand, pushConfigToBridge, persistDispatchedRemote, configuredWindowCount, serverStatus?.expectedVersion, canSyncConfig]
  );

  const triggerWatchlistSync = useCallback(
    async (postId?: string, label?: string) => {
      setTriggering(true);
      setActionNotice(null);
      try {
        const serverRes = await forceWatchlistCheck(postId);
        const targetLabel = label ? `"${label}"` : 'โพสต์ที่ปักหมุด Watchlist';
        if (serverRes.requiresApproval) {
          setRequestTick((t) => t + 1);
          setActionNotice({
            type: 'info',
            message: `ส่งคำขออัปเดต ${targetLabel} ไปที่เมนู "คำขอดึงข้อมูล" แล้ว — รอ Admin อนุมัติหรือเปิดโหมด Auto-Approve`,
          });
          return;
        }
        if (serverRes.autoApproved) {
          setRequestTick((t) => t + 1);
          if (!canSyncConfig) {
            setActionNotice({
              type: 'info',
              message: `อนุมัติอัตโนมัติแล้ว — ส่งคำขออัปเดต ${targetLabel} ไปยังคิวเครื่อง Admin แล้ว ระบบจะเริ่มดึงข้อมูลภายใน ~10 วินาที - 1 นาที`,
            });
            return;
          }
        }
        await pushConfigToBridge(true);
        if (serverRes.requestedAt) {
          if (postId) {
            dispatchedRemoteRef.current.posts[postId] = serverRes.requestedAt;
          } else {
            dispatchedRemoteRef.current.watchlistAt = serverRes.requestedAt;
          }
          persistDispatchedRemote();
        }
        if (serverRes.queuedCount === 0) {
          setActionNotice({
            type: 'warning',
            message: 'ไม่มีโพสต์ที่กำลังปักหมุดติดตามอยู่',
          });
          return;
        }
        const usedWindowCount = Math.max(
          1,
          Math.min(15, Math.round(Number(serverRes.scraperWindowCount) || configuredWindowCount))
        );
        const cmdRes = await sendBridgeCommand({
          type: 'CMD_SYNC_WATCHLIST',
          postId,
          scraperWindowCount: usedWindowCount,
        });
        const targetText = label ? `"${label}"` : `${serverRes.queuedCount} โพสต์ที่ปักหมุด`;
        if (cmdRes.delivered && cmdRes.ok) {
          setActionNotice({
            type: 'info',
            message: `สั่ง Chrome Extension ดึงอัปเดตคอมเมนต์และยอด Engagement ของ ${targetText} ทันทีแล้ว...`,
          });
        } else {
          const ver = serverStatus?.expectedVersion || '2.2.21';
          setActionNotice({
            type: 'info',
            message: `ส่งคำขออัปเดต ${targetText} ไปยังคิวเครื่อง Admin แล้ว — ระบบจะรับคำขอและดึงข้อมูลให้อัตโนมัติภายใน ~10 วินาที - 1 นาที (หากเครื่องนี้เป็นเครื่อง Admin กรุณา Reload Extension v${ver} และรีเฟรชหน้าเว็บ)`,
          });
        }
        setSyncCompletedTick((t) => t + 1);
      } catch (err) {
        setActionNotice({
          type: 'error',
          message: err instanceof Error ? err.message : 'สั่งอัปเดตโพสต์ที่ติดตามไม่สำเร็จ',
        });
      } finally {
        setTriggering(false);
      }
    },
    [sendBridgeCommand, pushConfigToBridge, persistDispatchedRemote, configuredWindowCount, serverStatus?.expectedVersion, canSyncConfig]
  );

  const triggerPostSync = useCallback(
    async (postIdOrDbId: string, label?: string) => {
      setTriggering(true);
      setActionNotice(null);
      try {
        const serverRes = await triggerSinglePostSync(postIdOrDbId);
        const reqTargetText = label ? `"${label}"` : `"${serverRes.groupName}"`;
        if (serverRes.requiresApproval) {
          setRequestTick((t) => t + 1);
          setActionNotice({
            type: 'info',
            message: `ส่งคำขอดึงคอมเมนต์โพสต์ ${reqTargetText} ไปที่เมนู "คำขอดึงข้อมูล" แล้ว — รอ Admin อนุมัติหรือเปิดโหมด Auto-Approve`,
          });
          return;
        }
        if (serverRes.autoApproved) {
          setRequestTick((t) => t + 1);
          if (!canSyncConfig) {
            setActionNotice({
              type: 'info',
              message: `อนุมัติอัตโนมัติแล้ว — ส่งคำขอดึงคอมเมนต์โพสต์ ${reqTargetText} ไปยังคิวเครื่อง Admin แล้ว ระบบจะเริ่มดึงข้อมูลภายใน ~10 วินาที - 1 นาที`,
            });
            return;
          }
        }
        await pushConfigToBridge(true);
        if (serverRes.requestedAt) {
          dispatchedRemoteRef.current.posts[serverRes.postId] = serverRes.requestedAt;
          persistDispatchedRemote();
        }
        const cmdRes = await sendBridgeCommand({
          type: 'CMD_SYNC_WATCHLIST',
          postId: serverRes.postId,
          includeAny: true,
          scraperWindowCount: 1,
        });
        const targetText = label ? `"${label}"` : `"${serverRes.groupName}"`;
        if (cmdRes.delivered && cmdRes.ok) {
          setActionNotice({
            type: 'info',
            message: `เปิดหน้าต่างแยกสำหรับดึงคอมเมนต์โพสต์ ${targetText} แล้ว — การดึงโพสต์และคอมเมนต์ปกติยังคงทำงานต่อได้ตามปกติ`,
          });
        } else if (cmdRes.delivered && !cmdRes.ok) {
          setActionNotice({
            type: 'error',
            message: `ไม่สามารถสั่ง Chrome Extension ดึงโพสต์นี้ได้: ${cmdRes.error || 'กรุณา Reload Extension แล้วรีเฟรชหน้าเว็บ 1 ครั้ง'}`,
          });
        } else {
          const ver = serverStatus?.expectedVersion || '2.2.21';
          setActionNotice({
            type: 'info',
            message: `ส่งคำขอดึงคอมเมนต์โพสต์ ${targetText} ไปยังคิวเครื่อง Admin แล้ว — ระบบจะรับคำขอและดึงคอมเมนต์ให้อัตโนมัติภายใน ~10 วินาที - 1 นาที (หากเครื่องนี้เป็นเครื่อง Admin กรุณา Reload Extension v${ver} และรีเฟรชหน้าเว็บ F5)`,
          });
        }
        setSyncCompletedTick((t) => t + 1);
      } catch (err) {
        setActionNotice({
          type: 'error',
          message: err instanceof Error ? err.message : 'สั่งดึงคอมเมนต์โพสต์นี้ไม่สำเร็จ',
        });
      } finally {
        setTriggering(false);
      }
    },
    [sendBridgeCommand, pushConfigToBridge, persistDispatchedRemote, serverStatus?.expectedVersion, canSyncConfig]
  );

  // Instant Admin-side remote queue watcher: picks up Viewer sync requests within ~10s
  // directly over bridge.js (works even if Chrome MV3 alarms sleep or auto-sync is off)
  useEffect(() => {
    if (!enabled || !canSyncConfig) return;

    const ensureBridgeReady = async (waitIfOffline: boolean): Promise<boolean> => {
      if (bridgeStateRef.current.connected) return true;
      if (!waitIfOffline) return false;
      pingBridge(true);
      const deadline = Date.now() + 1600;
      while (Date.now() < deadline) {
        await new Promise((r) => window.setTimeout(r, 150));
        if (bridgeStateRef.current.connected) return true;
      }
      return bridgeStateRef.current.connected;
    };

    const dispatchSpecificRequest = async (reqItem: SyncRequest, requestedAtOverride?: string) => {
      const ready = await ensureBridgeReady(true);
      if (!ready) {
        setActionNotice({
          type: 'warning',
          message: `อนุมัติคำขอ "${reqItem.targetLabel}" แล้ว แต่ยังไม่พบ Chrome Extension บนหน้านี้ — กรุณารีเฟรชหน้าเว็บ (F5) หรือเปิดเว็บนี้บนเครื่อง Admin ที่ติดตั้ง Extension`,
        });
        return;
      }
      await pushConfigToBridge(true);
      const stamp = requestedAtOverride || reqItem.reviewedAt || reqItem.requestedAt || new Date().toISOString();
      const dispatched = dispatchedRemoteRef.current;
      let cmdRes: { delivered: boolean; ok: boolean; error: string | null };

      if (reqItem.type === 'post' && reqItem.postId) {
        dispatched.posts[reqItem.postId] = stamp;
        persistDispatchedRemote();
        cmdRes = await sendBridgeCommand({
          type: 'CMD_SYNC_WATCHLIST',
          postId: reqItem.postId,
          includeAny: true,
          scraperWindowCount: 1,
        });
      } else if (reqItem.type === 'group' && reqItem.groupId) {
        const srvWin = reqItem.syncWindow;
        const safeWin = srvWin && !(Number(srvWin.untilMs) > 0) ? srvWin : undefined;
        dispatched.groups[reqItem.groupId] = stamp;
        persistDispatchedRemote();
        cmdRes = await sendBridgeCommand({
          type: 'CMD_SYNC_GROUP',
          groupId: reqItem.groupId,
          syncWindow: safeWin,
          scraperWindowCount: configuredWindowCount,
        });
      } else if (reqItem.type === 'watchlist') {
        if (reqItem.postId) {
          dispatched.posts[reqItem.postId] = stamp;
        } else {
          dispatched.watchlistAt = stamp;
        }
        persistDispatchedRemote();
        cmdRes = await sendBridgeCommand({
          type: 'CMD_SYNC_WATCHLIST',
          postId: reqItem.postId || undefined,
          scraperWindowCount: configuredWindowCount,
        });
      } else {
        const srvWin = reqItem.syncWindow;
        const safeWin =
          srvWin && !srvWin.groupId && !(Number(srvWin.untilMs) > 0) ? srvWin : undefined;
        dispatched.syncAllAt = stamp;
        persistDispatchedRemote();
        cmdRes = await sendBridgeCommand({
          type: 'CMD_SYNC_ALL',
          syncWindow: safeWin,
          scraperWindowCount: configuredWindowCount,
        });
      }

      if (cmdRes.delivered && cmdRes.ok) {
        dispatchRetryStateRef.current.set(`syncAll:${stamp}`, { lastTryMs: Date.now(), retries: 0 });
        void markSyncRequestsDispatched({ requestId: reqItem.id }).catch(() => {});
        setRequestTick((t) => t + 1);
        setActionNotice({
          type: 'info',
          message: `สั่ง Chrome Extension ดึงข้อมูล "${reqItem.targetLabel}" (${configuredWindowCount} จอ${reqItem.syncWindow?.label ? ' · ' + reqItem.syncWindow.label : ''}) ทันทีแล้ว`,
        });
      } else if (cmdRes.delivered && !cmdRes.ok) {
        setActionNotice({
          type: 'error',
          message: `ไม่สามารถสั่ง Chrome Extension ดึง "${reqItem.targetLabel}" ได้: ${cmdRes.error || 'กรุณา Reload Extension แล้วรีเฟรชหน้าเว็บ 1 ครั้ง'}`,
        });
      } else {
        setActionNotice({
          type: 'warning',
          message: `ส่งคำสั่งดึง "${reqItem.targetLabel}" ไปที่ Extension ไม่สำเร็จ — กรุณารีเฟรชหน้าเว็บ (F5) หรือกดปุ่ม "ดึงทันที" อีกครั้ง`,
        });
      }
    };

    const pollRemoteQueue = async (opts?: { force?: boolean; request?: SyncRequest; requestedAt?: string }) => {
      if (opts?.request) {
        remoteDispatchBusyRef.current = true;
        try {
          await dispatchSpecificRequest(opts.request, opts.requestedAt);
        } finally {
          remoteDispatchBusyRef.current = false;
          if (pendingForcedPollRef.current) {
            pendingForcedPollRef.current = false;
            void pollRemoteQueue({ force: true });
          }
        }
        return;
      }

      const force = Boolean(opts?.force);
      if (remoteDispatchBusyRef.current) {
        if (force) pendingForcedPollRef.current = true;
        return;
      }

      const ready = await ensureBridgeReady(force);
      if (!ready) {
        if (force) {
          setActionNotice({
            type: 'warning',
            message: 'อนุมัติคำขอแล้ว แต่ยังไม่พบ Chrome Extension บนหน้านี้ — บันทึกเข้าคิวไว้แล้ว กรุณารีเฟรชหน้าเว็บ (F5) หรือเปิดเครื่อง Admin ที่ติดตั้ง Extension',
          });
        }
        return;
      }

      remoteDispatchBusyRef.current = true;
      try {
        if (force) {
          await pushConfigToBridge(true);
        }
        const status = await fetchExtensionStatus();
        setServerStatus(status);
        const nowMs = Date.now();
        const dispatched = dispatchedRemoteRef.current;

        const pendingPosts = Array.isArray(status.pendingPostSyncs) ? status.pendingPostSyncs : [];
        const pendingGroups = Array.isArray(status.pendingGroupSyncs) ? status.pendingGroupSyncs : [];
        const serverSyncAllAt = status.syncAllRequestedAt || null;
        const serverWatchlistAt = status.watchlistForceRequestedAt || null;
        const lastBridgeSyncMs = bridgeStateRef.current.lastSyncAt
          ? Date.parse(bridgeStateRef.current.lastSyncAt)
          : 0;

        const canRetryStamp = (key: string, stamp: string, reqMs: number): boolean => {
          if (force) return true;
          if (bridgeStateRef.current.syncState === 'running') return false;
          if (lastBridgeSyncMs && lastBridgeSyncMs >= reqMs) return false;
          const prev = dispatchRetryStateRef.current.get(`${key}:${stamp}`);
          if (!prev) {
            // Was dispatched in a previous session/reload; wait 90s then retry once
            dispatchRetryStateRef.current.set(`${key}:${stamp}`, { lastTryMs: nowMs, retries: 0 });
            return false;
          }
          if (prev.retries >= 2) return false;
          return nowMs - prev.lastTryMs >= 90 * 1000;
        };

        const markDispatchedAttempt = (key: string, stamp: string, isRetry: boolean) => {
          const prev = dispatchRetryStateRef.current.get(`${key}:${stamp}`);
          dispatchRetryStateRef.current.set(`${key}:${stamp}`, {
            lastTryMs: nowMs,
            retries: isRetry ? (prev?.retries ?? 0) + 1 : 0,
          });
        };

        // First poll after load only skips stale timestamps (>30m for watchlist/syncAll)
        if (!remoteBaselineReadyRef.current) {
          remoteBaselineReadyRef.current = true;
          if (!force && !dispatched.syncAllAt && serverSyncAllAt) {
            const ageMs = nowMs - Date.parse(serverSyncAllAt);
            if (!Number.isFinite(ageMs) || ageMs > 30 * 60 * 1000 || pendingGroups.length === 0) {
              dispatched.syncAllAt = serverSyncAllAt;
            }
          }
          if (!force && !dispatched.watchlistAt && serverWatchlistAt) {
            const ageMs = nowMs - Date.parse(serverWatchlistAt);
            if (!Number.isFinite(ageMs) || ageMs > 30 * 60 * 1000) {
              dispatched.watchlistAt = serverWatchlistAt;
            }
          }
          persistDispatchedRemote();
        }

        // 1. Dispatch single-post comment requests immediately in parallel (never waits on feed sync!)
        for (const pItem of pendingPosts) {
          if (!pItem.postId || !pItem.requestedAt) continue;
          const reqMs = Date.parse(pItem.requestedAt);
          if (!Number.isFinite(reqMs) || nowMs - reqMs > 24 * 60 * 60 * 1000) continue;
          const alreadyDispatched = dispatched.posts[pItem.postId] === pItem.requestedAt;
          if (alreadyDispatched && !force) continue;

          dispatched.posts[pItem.postId] = pItem.requestedAt;
          persistDispatchedRemote();
          await pushConfigToBridge(true);
          const cmdRes = await sendBridgeCommand({
            type: 'CMD_SYNC_WATCHLIST',
            postId: pItem.postId,
            includeAny: true,
            scraperWindowCount: 1,
          });
          if (cmdRes.delivered && cmdRes.ok) {
            void markSyncRequestsDispatched({ type: 'post', postId: pItem.postId }).catch(() => {});
            setRequestTick((t) => t + 1);
            setActionNotice({
              type: 'info',
              message: `รับคำขอดึงคอมเมนต์โพสต์ "${pItem.groupName || 'Facebook'}" จากคิวแล้ว — กำลังเปิดหน้าต่างแยกดึงข้อมูล...`,
            });
          } else {
            delete dispatched.posts[pItem.postId];
            persistDispatchedRemote();
          }
          return;
        }

        // Don't interrupt an already-running feed/watchlist sync on passive background polls
        if (!force && bridgeStateRef.current.syncState === 'running') return;

        // 2. Dispatch queued "Sync All" request if groups are still pending
        if (serverSyncAllAt && pendingGroups.length > 0) {
          const reqMs = Date.parse(serverSyncAllAt);
          const alreadySent = serverSyncAllAt === dispatched.syncAllAt;
          const shouldRetry =
            alreadySent &&
            Number.isFinite(reqMs) &&
            nowMs - reqMs <= 2 * 60 * 60 * 1000 &&
            canRetryStamp('syncAll', serverSyncAllAt, reqMs);
          if (
            (!alreadySent || shouldRetry) &&
            Number.isFinite(reqMs) &&
            nowMs - reqMs <= 2 * 60 * 60 * 1000
          ) {
            const srvWin = status.activeSyncWindow;
            const safeWin =
              srvWin && !srvWin.groupId && !(Number(srvWin.untilMs) > 0) ? srvWin : undefined;
            const usedWindowCount = Math.max(
              1,
              Math.min(15, Math.round(Number(status.scraperWindowCount) || configuredWindowCount))
            );
            await pushConfigToBridge(true);
            dispatched.syncAllAt = serverSyncAllAt;
            for (const g of pendingGroups) {
              dispatched.groups[g.groupId] = g.requestedAt;
            }
            persistDispatchedRemote();
            markDispatchedAttempt('syncAll', serverSyncAllAt, shouldRetry);
            const cmdRes = await sendBridgeCommand({
              type: 'CMD_SYNC_ALL',
              syncWindow: safeWin,
              scraperWindowCount: usedWindowCount,
            });
            if (cmdRes.delivered && cmdRes.ok) {
              void markSyncRequestsDispatched({ type: 'all' }).catch(() => {});
              setRequestTick((t) => t + 1);
              setActionNotice({
                type: 'info',
                message: `รับคำขอดึงข้อมูลทุกกลุ่ม/เพจจากคิว (${pendingGroups.length} เป้าหมาย${safeWin?.label ? ' · ' + safeWin.label : ''}) แล้ว — สั่ง Chrome Extension เริ่มทำงานทันที`,
              });
            } else {
              dispatched.syncAllAt = null;
              persistDispatchedRemote();
              if (force) {
                setActionNotice({
                  type: 'error',
                  message: `ไม่สามารถสั่ง Chrome Extension เริ่มทำงานได้: ${cmdRes.error || 'กรุณา Reload Extension แล้วรีเฟรชหน้าเว็บ F5'}`,
                });
              }
            }
            return;
          }
        }

        // 3. Dispatch queued single-group (or filtered subset) requests
        const unstartedGroups = pendingGroups.filter((g) => {
          const reqMs = Date.parse(g.requestedAt);
          if (!Number.isFinite(reqMs) || nowMs - reqMs > 6 * 60 * 60 * 1000) return false;
          if (dispatched.groups[g.groupId] !== g.requestedAt) return true;
          return canRetryStamp(`grp:${g.groupId}`, g.requestedAt, reqMs);
        });
        if (unstartedGroups.length > 0) {
          const usedWindowCount = Math.max(
            1,
            Math.min(15, Math.round(Number(status.scraperWindowCount) || configuredWindowCount))
          );
          await pushConfigToBridge(true);
          if (unstartedGroups.length === 1) {
            const g = unstartedGroups[0];
            const isRetry = dispatched.groups[g.groupId] === g.requestedAt;
            dispatched.groups[g.groupId] = g.requestedAt;
            persistDispatchedRemote();
            markDispatchedAttempt(`grp:${g.groupId}`, g.requestedAt, isRetry);
            const cmdRes = await sendBridgeCommand({
              type: 'CMD_SYNC_GROUP',
              groupId: g.groupId,
              scraperWindowCount: usedWindowCount,
            });
            if (cmdRes.delivered && cmdRes.ok) {
              void markSyncRequestsDispatched({ type: 'group', groupId: g.groupId }).catch(() => {});
              setRequestTick((t) => t + 1);
              setActionNotice({
                type: 'info',
                message: `รับคำขอดึงข้อมูลกลุ่ม/เพจ "${g.name}" จากคิวแล้ว — สั่ง Chrome Extension เริ่มทำงานทันที`,
              });
            } else {
              delete dispatched.groups[g.groupId];
              persistDispatchedRemote();
            }
            return;
          }
          for (const g of unstartedGroups) {
            const isRetry = dispatched.groups[g.groupId] === g.requestedAt;
            dispatched.groups[g.groupId] = g.requestedAt;
            markDispatchedAttempt(`grp:${g.groupId}`, g.requestedAt, isRetry);
          }
          persistDispatchedRemote();
          const cmdRes = await sendBridgeCommand({
            type: 'CMD_SYNC_ALL',
            scraperWindowCount: usedWindowCount,
          });
          if (cmdRes.delivered && cmdRes.ok) {
            void markSyncRequestsDispatched({ type: 'all' }).catch(() => {});
            setRequestTick((t) => t + 1);
            setActionNotice({
              type: 'info',
              message: `รับคำขอดึงข้อมูลจากคิว (${unstartedGroups.length} กลุ่ม/เพจ) แล้ว — สั่ง Chrome Extension เริ่มทำงานทันที`,
            });
          } else {
            for (const g of unstartedGroups) {
              delete dispatched.groups[g.groupId];
            }
            persistDispatchedRemote();
          }
          return;
        }

        // 4. Dispatch queued watchlist force-check request
        if (serverWatchlistAt && (serverWatchlistAt !== dispatched.watchlistAt || force)) {
          const reqMs = Date.parse(serverWatchlistAt);
          if (Number.isFinite(reqMs) && nowMs - reqMs <= 30 * 60 * 1000) {
            const usedWindowCount = Math.max(
              1,
              Math.min(15, Math.round(Number(status.scraperWindowCount) || configuredWindowCount))
            );
            await pushConfigToBridge(true);
            dispatched.watchlistAt = serverWatchlistAt;
            persistDispatchedRemote();
            const cmdRes = await sendBridgeCommand({
              type: 'CMD_SYNC_WATCHLIST',
              scraperWindowCount: usedWindowCount,
            });
            if (cmdRes.delivered && cmdRes.ok) {
              void markSyncRequestsDispatched({ type: 'watchlist' }).catch(() => {});
              setRequestTick((t) => t + 1);
              setActionNotice({
                type: 'info',
                message: 'รับคำขออัปเดตโพสต์ที่ปักหมุดจากคิวแล้ว — สั่ง Chrome Extension เริ่มทำงานทันที',
              });
            } else {
              dispatched.watchlistAt = null;
              persistDispatchedRemote();
            }
          }
        }
      } catch {
        // ignore transient poll errors
      } finally {
        remoteDispatchBusyRef.current = false;
        if (pendingForcedPollRef.current) {
          pendingForcedPollRef.current = false;
          void pollRemoteQueue({ force: true });
        }
      }
    };

    remotePollTriggerRef.current = (opts) => {
      void pollRemoteQueue(opts);
    };
    const timer = window.setInterval(() => void pollRemoteQueue(), 3000);
    const onFocus = () => void pollRemoteQueue();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void pollRemoteQueue();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    const initTimer = window.setTimeout(() => void pollRemoteQueue(), 250);

    // Real-time SSE stream for instant (<0.5s) Auto-Approve dispatch on Admin browser
    let streamDisposed = false;
    let streamAbort: AbortController | null = null;
    let reconnectTimer: number | null = null;
    const connectStream = async () => {
      if (streamDisposed) return;
      const token = getAuthToken();
      if (!token) return;
      streamAbort = new AbortController();
      try {
        const res = await fetch('/api/sync-requests/stream', {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
          signal: streamAbort.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`stream_${res.status}`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!streamDisposed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split('\n\n');
          buffer = chunks.pop() || '';
          for (const chunk of chunks) {
            const dataLine = chunk
              .split('\n')
              .find((l) => l.startsWith('data:'));
            if (!dataLine) continue;
            try {
              const evt = JSON.parse(dataLine.slice(5).trim()) as {
                type?: string;
                requestedAt?: string;
                request?: SyncRequest;
              };
              if (evt.type === 'auto_approved' || evt.type === 'approved') {
                const stamp = evt.requestedAt || evt.request?.reviewedAt || evt.request?.requestedAt || '';
                const d = dispatchedRemoteRef.current;
                const alreadySent =
                  (evt.request?.type === 'all' && stamp && d.syncAllAt === stamp) ||
                  (evt.request?.type === 'group' && evt.request.groupId && stamp && d.groups[evt.request.groupId] === stamp) ||
                  (evt.request?.type === 'post' && evt.request.postId && stamp && d.posts[evt.request.postId] === stamp);
                if (!alreadySent) {
                  setRequestTick((t) => t + 1);
                  if (evt.request) {
                    void pollRemoteQueue({ force: true, request: evt.request, requestedAt: stamp || undefined });
                  } else {
                    void pollRemoteQueue({ force: false });
                  }
                }
              } else {
                setRequestTick((t) => t + 1);
              }
            } catch {
              // ignore malformed event payload
            }
          }
        }
      } catch {
        // silent reconnect below
      } finally {
        if (!streamDisposed) {
          reconnectTimer = window.setTimeout(() => void connectStream(), 4000);
        }
      }
    };
    void connectStream();

    return () => {
      streamDisposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      streamAbort?.abort();
      remotePollTriggerRef.current = null;
      window.clearTimeout(initTimer);
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [
    enabled,
    canSyncConfig,
    bridge.connected,
    configuredWindowCount,
    sendBridgeCommand,
    persistDispatchedRemote,
    pushConfigToBridge,
    pingBridge,
  ]);

  const triggerRemoteQueuePoll = useCallback(
    (opts?: { force?: boolean; request?: SyncRequest; requestedAt?: string }) => {
      remotePollTriggerRef.current?.(opts);
    },
    []
  );

  const dismissNotice = useCallback(() => setActionNotice(null), []);

  const clearBridgeError = useCallback(() => {
    setActionNotice(null);
    setBridge((prev) => ({
      ...prev,
      lastError: null,
      lastManualCommentError: null,
    }));
    window.postMessage(
      { source: 'GPLUS_WEB_APP', type: 'CMD_CLEAR_ERROR' },
      window.location.origin
    );
  }, []);

  return {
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
    pingBridge,
    recheckConnection,
  };
}
