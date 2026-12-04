import { useCallback, useEffect, useRef, useState } from 'react';
import { triggerAllGroupsSync, triggerGroupSync } from '../api';

export interface ExtensionBridgeStatus {
  connected: boolean;
  version: string | null;
  syncState: 'idle' | 'running';
  syncProgress: string;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
  lastError: string | null;
  autoEnabled: boolean;
  frequencyMinutes: number;
}

const INITIAL_BRIDGE: ExtensionBridgeStatus = {
  connected: false,
  version: null,
  syncState: 'idle',
  syncProgress: '',
  lastSyncAt: null,
  lastSyncSummary: null,
  lastError: null,
  autoEnabled: true,
  frequencyMinutes: 15,
};

export function useExtensionSync() {
  const [bridge, setBridge] = useState<ExtensionBridgeStatus>(INITIAL_BRIDGE);
  const [triggering, setTriggering] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    type: 'info' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [syncCompletedTick, setSyncCompletedTick] = useState(0);

  const prevSyncStateRef = useRef<'idle' | 'running'>('idle');
  const pendingAckResolvers = useRef(
    new Map<string, (ack: { ok: boolean; error: string | null }) => void>()
  );

  const pingBridge = useCallback(() => {
    window.postMessage(
      { source: 'GPLUS_WEB_APP', type: 'PING_EXTENSION' },
      window.location.origin
    );
  }, []);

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

      if (data.type === 'BRIDGE_STATE' && data.payload) {
        const nextState: 'idle' | 'running' =
          data.payload.syncState === 'running' ? 'running' : 'idle';
        if (prevSyncStateRef.current === 'running' && nextState === 'idle') {
          setSyncCompletedTick((t) => t + 1);
        }
        prevSyncStateRef.current = nextState;

        setBridge((prev) => ({
          ...prev,
          ...data.payload,
          connected: true,
          syncState: nextState,
        }));
      }

      if (data.type === 'CMD_ACK' && data.requestId) {
        const resolver = pendingAckResolvers.current.get(data.requestId);
        if (resolver) {
          pendingAckResolvers.current.delete(data.requestId);
          resolver({ ok: Boolean(data.ok), error: data.error || null });
        }
      }
    };

    window.addEventListener('message', onMessage);
    pingBridge();
    const timer = window.setInterval(pingBridge, 8000);

    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
    };
  }, [pingBridge]);

  const sendBridgeCommand = useCallback(
    (payload: { type: 'CMD_SYNC_ALL' } | { type: 'CMD_SYNC_GROUP'; groupId: string }) => {
      return new Promise<{ delivered: boolean; ok: boolean; error: string | null }>((resolve) => {
        const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const timeout = window.setTimeout(() => {
          pendingAckResolvers.current.delete(requestId);
          resolve({ delivered: false, ok: false, error: null });
        }, 700);

        pendingAckResolvers.current.set(requestId, (ack) => {
          window.clearTimeout(timeout);
          resolve({ delivered: true, ok: ack.ok, error: ack.error });
        });

        window.postMessage(
          {
            source: 'GPLUS_WEB_APP',
            ...payload,
            requestId,
          },
          window.location.origin
        );
      });
    },
    []
  );

  const triggerAllSync = useCallback(async () => {
    setTriggering(true);
    setActionNotice(null);
    try {
      const serverRes = await triggerAllGroupsSync();
      if (serverRes.queuedCount === 0) {
        setActionNotice({
          type: 'warning',
          message: 'ไม่มีกลุ่มหรือเพจที่เปิดสถานะ Active อยู่ในระบบ',
        });
        return;
      }

      const cmdRes = await sendBridgeCommand({ type: 'CMD_SYNC_ALL' });
      if (cmdRes.delivered && cmdRes.ok) {
        setActionNotice({
          type: 'info',
          message: `สั่ง Chrome Extension ดึงข้อมูลทุกกลุ่ม/เพจที่เปิดใช้งาน (${serverRes.queuedCount} รายการ) แล้ว กำลังทำงานในเบื้องหลัง...`,
        });
      } else if (cmdRes.delivered && !cmdRes.ok) {
        setActionNotice({
          type: 'error',
          message: `ไม่สามารถสั่ง Chrome Extension ได้: ${cmdRes.error || 'กรุณา Reload Extension'}`,
        });
      } else {
        setActionNotice({
          type: 'warning',
          message: `ส่งคิวดึงข้อมูล ${serverRes.queuedCount} รายการไว้แล้ว แต่ยังไม่พบ Extension Bridge บนหน้าเว็บนี้ — กรุณาดาวน์โหลด Chrome Extension v1.3.5 แล้วกด Reload ใน chrome://extensions เพื่อสั่งงานจากหน้าเว็บได้ทันที`,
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
  }, [sendBridgeCommand]);

  const triggerSingleGroupSync = useCallback(
    async (dbId: string, fbGroupId: string, groupName: string) => {
      setTriggering(true);
      setActionNotice(null);
      try {
        await triggerGroupSync(dbId);
        const cmdRes = await sendBridgeCommand({
          type: 'CMD_SYNC_GROUP',
          groupId: fbGroupId,
        });
        if (cmdRes.delivered && cmdRes.ok) {
          setActionNotice({
            type: 'info',
            message: `สั่ง Chrome Extension ดึงข้อมูล "${groupName}" ทันทีแล้ว...`,
          });
        } else {
          setActionNotice({
            type: 'warning',
            message: `ส่งคิวดึงข้อมูล "${groupName}" ไว้แล้ว (หากต้องการสั่งงานทันที กรุณาดาวน์โหลด Extension v1.3.5 แล้ว Reload ใน chrome://extensions)`,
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
    [sendBridgeCommand]
  );

  const dismissNotice = useCallback(() => setActionNotice(null), []);

  return {
    bridge,
    triggering,
    actionNotice,
    syncCompletedTick,
    triggerAllSync,
    triggerSingleGroupSync,
    dismissNotice,
    pingBridge,
  };
}
