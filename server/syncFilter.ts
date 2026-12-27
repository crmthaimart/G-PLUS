export interface SyncFilterInput {
  range?: string;
  fromDate?: string;
  toDate?: string;
  groupId?: string;
  historyDays?: number;
}

export interface ResolvedSyncWindow {
  range: string;
  fromDate: string;
  toDate: string;
  groupId: string;
  cutoffMs: number;
  untilMs: number;
  days: number;
  label: string;
  requestedAt: string;
}

const BANGKOK_DAY_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' });
const YYYY_MM_DD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseBangkokDateStartMs(dateStr: string): number {
  const clean = String(dateStr || '').trim();
  if (!YYYY_MM_DD_RE.test(clean)) return 0;
  const ms = Date.parse(`${clean}T00:00:00+07:00`);
  return Number.isNaN(ms) ? 0 : ms;
}

export function parseBangkokDateEndMs(dateStr: string): number {
  const clean = String(dateStr || '').trim();
  if (!YYYY_MM_DD_RE.test(clean)) return 0;
  const ms = Date.parse(`${clean}T23:59:59.999+07:00`);
  return Number.isNaN(ms) ? 0 : ms;
}

export function resolveSyncWindow(
  input: SyncFilterInput | undefined,
  defaultHistoryDays = 7,
  nowMs = Date.now()
): ResolvedSyncWindow {
  const rawRange = String(input?.range || '').trim();
  const fromDate = YYYY_MM_DD_RE.test(String(input?.fromDate || '').trim())
    ? String(input?.fromDate).trim()
    : '';
  const toDate = YYYY_MM_DD_RE.test(String(input?.toDate || '').trim())
    ? String(input?.toDate).trim()
    : '';
  const groupId = String(input?.groupId || '').trim();
  const maxRetentionMs = 7 * 86400 * 1000;
  const minAllowedCutoffMs = Math.max(0, nowMs - maxRetentionMs);
  const fallbackDays = Math.max(1, Math.min(7, Math.round(Number(input?.historyDays ?? defaultHistoryDays) || 7)));
  const requestedAt = new Date(nowMs).toISOString();

  if (fromDate || toDate) {
    let cutoffMs = fromDate ? parseBangkokDateStartMs(fromDate) : 0;
    const untilMs = toDate ? parseBangkokDateEndMs(toDate) : 0;
    if (!cutoffMs && untilMs > 0) {
      cutoffMs = Math.max(0, untilMs - fallbackDays * 86400 * 1000);
    }
    cutoffMs = Math.max(cutoffMs, minAllowedCutoffMs);
    const days = Math.min(
      7,
      Math.max(1, Math.ceil((Math.max(nowMs, untilMs || nowMs) - cutoffMs) / 86400000))
    );
    const label =
      fromDate && toDate
        ? `ช่วง ${fromDate} ถึง ${toDate}`
        : fromDate
          ? `ตั้งแต่ ${fromDate} ถึงปัจจุบัน`
          : `ย้อนหลังถึง ${toDate}`;

    return {
      range: 'custom',
      fromDate,
      toDate,
      groupId,
      cutoffMs,
      untilMs,
      days,
      label,
      requestedAt,
    };
  }

  switch (rawRange) {
    case 'today': {
      const todayKey = BANGKOK_DAY_FMT.format(new Date(nowMs));
      const cutoffMs = parseBangkokDateStartMs(todayKey) || nowMs - 86400 * 1000;
      return {
        range: 'today',
        fromDate: todayKey,
        toDate: todayKey,
        groupId,
        cutoffMs,
        untilMs: 0,
        days: 1,
        label: 'เฉพาะวันนี้',
        requestedAt,
      };
    }
    case '24h':
      return {
        range: '24h',
        fromDate: '',
        toDate: '',
        groupId,
        cutoffMs: nowMs - 24 * 3600 * 1000,
        untilMs: 0,
        days: 1,
        label: '24 ชั่วโมงล่าสุด',
        requestedAt,
      };
    case '7d':
      return {
        range: '7d',
        fromDate: '',
        toDate: '',
        groupId,
        cutoffMs: nowMs - 7 * 86400 * 1000,
        untilMs: 0,
        days: 7,
        label: '7 วันล่าสุด',
        requestedAt,
      };
    case '15d':
    case '30d':
    case 'all':
    default: {
      return {
        range: `${fallbackDays}d`,
        fromDate: '',
        toDate: '',
        groupId,
        cutoffMs: nowMs - fallbackDays * 86400 * 1000,
        untilMs: 0,
        days: fallbackDays,
        label: `ย้อนหลัง ${fallbackDays} วัน (สูงสุด 7 วัน)`,
        requestedAt,
      };
    }
  }
}
