import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type ExtensionStatusResponse,
  fetchExtensionConfig,
  fetchExtensionStatus,
  forceWatchlistCheck,
  triggerAllGroupsSync,
  triggerGroupSync,
  triggerSinglePostSync,
  updateExtensionSettings,
} from '../api';
import type { ActiveSyncWindow, SyncRangeFilter } from '../types';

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

  const prevSyncStateRef = useRef<'idle' | 'running'>('idle');
  const prevManualCommentAtRef = useRef<string | null>(null);
  const manualCommentRefInitialized = useRef(false);
  const pendingAckResolvers = useRef(
    new Map<string, (ack: { ok: boolean; error: string | null }) => void>()
  );
  const lastConfigSyncAtRef = useRef(0);
  const lastBridgeReplyAtRef = useRef(0);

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
          if (lastErr) {
            setActionNotice({ type: 'error', message: `ซิงก์ไม่สำเร็จ: ${lastErr}` });
          } else if (summary) {
            const isIncompleteDiag =
              summary.includes('ตัวกรองยังเป็น') ||
              summary.includes('พบปุ่มขยาย') ||
              summary.includes('พบในหน้าโพสต์') ||
              summary.includes('แสดงในหน้าโพสต์จริงเพียง');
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
    const expectedVersion = serverStatus?.expectedVersion || '2.2.20';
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
      if (serverRes.queuedCount === 0) {
        setActionNotice({
          type: 'warning',
          message: filter?.groupId
            ? 'ไม่พบกลุ่ม/เพจที่กรองหรือกลุ่มถูกปิดใช้งานอยู่'
            : 'ไม่มีกลุ่มหรือเพจที่เปิดสถานะ Active อยู่ในระบบ',
        });
        return;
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
        const ver = serverStatus?.expectedVersion || '2.2.20';
        setActionNotice({
          type: wasConnectedRecently ? 'warning' : 'info',
          message: wasConnectedRecently
            ? `ส่งคำขอดึงข้อมูล${rangeLabel} ${serverRes.queuedCount} รายการเข้าคิวแล้ว แต่การเชื่อมต่อ Extension บนหน้านี้ถูกตัดหลัง Reload — กรุณารีเฟรชหน้าเว็บ (F5) หรือรอระบบเครื่อง Admin ดึงอัตโนมัติภายใน ~1 นาที`
            : `ส่งคำขอดึงข้อมูล${rangeLabel} (${serverRes.queuedCount} เป้าหมาย) ไปยังคิวเครื่อง Admin แล้ว — Chrome Extension บนเครื่อง Admin จะรับคำขอและเริ่มดึงข้อมูลอัตโนมัติภายใน ~1 นาที (หากเครื่องนี้เป็นเครื่อง Admin กรุณา Reload Extension v${ver} แล้วรีเฟรชหน้าเว็บ F5)`,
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
  }, [sendBridgeCommand, pushConfigToBridge, configuredWindowCount, serverStatus?.expectedVersion]);

  const triggerSingleGroupSync = useCallback(
    async (dbId: string, fbGroupId: string, groupName: string, filter?: SyncRangeFilter) => {
      setTriggering(true);
      setActionNotice(null);
      try {
        await pushConfigToBridge(true);
        const serverRes = await triggerGroupSync(dbId, filter);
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
          const ver = serverStatus?.expectedVersion || '2.2.20';
          setActionNotice({
            type: 'info',
            message: `ส่งคำขอดึงข้อมูล "${groupName}"${rangeLabel} ไปยังคิวเครื่อง Admin แล้ว — Chrome Extension บนเครื่อง Admin จะรับคำขอและดึงข้อมูลให้อัตโนมัติภายใน ~1 นาที (หากเครื่องนี้เป็นเครื่อง Admin กรุณา Reload Extension v${ver})`,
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
    [sendBridgeCommand, pushConfigToBridge, configuredWindowCount, serverStatus?.expectedVersion]
  );

  const triggerWatchlistSync = useCallback(
    async (postId?: string, label?: string) => {
      setTriggering(true);
      setActionNotice(null);
      try {
        await pushConfigToBridge(true);
        const serverRes = await forceWatchlistCheck(postId);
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
          const ver = serverStatus?.expectedVersion || '2.2.20';
          setActionNotice({
            type: 'info',
            message: `ส่งคำขออัปเดต ${targetText} ไปยังคิวเครื่อง Admin แล้ว — Chrome Extension บนเครื่อง Admin จะรับคำขอและดึงข้อมูลให้อัตโนมัติภายใน ~1 นาที (หากเครื่องนี้เป็นเครื่อง Admin กรุณา Reload Extension v${ver} และรีเฟรชหน้าเว็บ)`,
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
    [sendBridgeCommand, pushConfigToBridge, configuredWindowCount, serverStatus?.expectedVersion]
  );

  const triggerPostSync = useCallback(
    async (postIdOrDbId: string, label?: string) => {
      setTriggering(true);
      setActionNotice(null);
      try {
        await pushConfigToBridge(true);
        const serverRes = await triggerSinglePostSync(postIdOrDbId);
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
          const ver = serverStatus?.expectedVersion || '2.2.20';
          setActionNotice({
            type: 'info',
            message: `ส่งคำขอดึงคอมเมนต์โพสต์ ${targetText} ไปยังคิวเครื่อง Admin แล้ว — Chrome Extension บนเครื่อง Admin จะรับคำขอและดึงคอมเมนต์ให้อัตโนมัติภายใน ~1 นาที (หากเครื่องนี้เป็นเครื่อง Admin กรุณา Reload Extension v${ver} และรีเฟรชหน้าเว็บ F5)`,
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
    [sendBridgeCommand, pushConfigToBridge, serverStatus?.expectedVersion]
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
