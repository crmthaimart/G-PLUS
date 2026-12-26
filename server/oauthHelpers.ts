import crypto from 'node:crypto';
import type { RolePermissionMap, UserAccount } from '../src/types.js';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const HANDOFF_TTL_MS = 5 * 60 * 1000; // 5 minutes (single-use handoff after popup closes)
const MAX_HANDOFFS = 2000;

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

export interface OAuthHandoffEntry {
  token: string;
  user: UserAccount;
  permissions: RolePermissionMap;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __gplusOAuthPendingStates?: Map<string, PendingStateEntry>;
  __gplusOAuthHandoffs?: Map<string, OAuthHandoffEntry>;
};

const pendingStates = (globalStore.__gplusOAuthPendingStates ??= new Map());
const oauthHandoffs = (globalStore.__gplusOAuthHandoffs ??= new Map());

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const HANDOFF_COOKIE_NAME = 'oauth_session';

export function getAppUrl(): string {
  const raw = (process.env['APP_URL'] || 'http://localhost:3000').trim();
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    return originHeader === getExpectedOrigin();
  } catch {
    return false;
  }
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return false;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  return (
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export function saveOAuthHandoff(
  payload: Omit<OAuthHandoffEntry, 'expiresAt'>
): string {
  const now = Date.now();
  for (const [key, entry] of oauthHandoffs.entries()) {
    if (entry.expiresAt <= now) oauthHandoffs.delete(key);
  }
  while (oauthHandoffs.size >= MAX_HANDOFFS) {
    const oldestKey = oauthHandoffs.keys().next().value;
    if (!oldestKey) break;
    oauthHandoffs.delete(oldestKey);
  }
  const handoffId = crypto.randomBytes(32).toString('hex');
  oauthHandoffs.set(handoffId, {
    ...payload,
    expiresAt: now + HANDOFF_TTL_MS,
  });
  return handoffId;
}

export function consumeOAuthHandoff(
  handoffId: string | undefined
): Omit<OAuthHandoffEntry, 'expiresAt'> | null {
  if (!handoffId) return null;
  const entry = oauthHandoffs.get(handoffId);
  if (!entry) return null;
  oauthHandoffs.delete(handoffId); // Single-use
  if (entry.expiresAt <= Date.now()) return null;
  return {
    token: entry.token,
    user: entry.user,
    permissions: entry.permissions,
  };
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'การเข้าสู่ระบบด้วย Lark ไม่สำเร็จ' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'เข้าสู่ระบบด้วย Lark สำเร็จ กำลังปิดหน้าต่าง...'
    : 'การเข้าสู่ระบบด้วย Lark ไม่สำเร็จ สามารถปิดหน้าต่างนี้แล้วลองใหม่อีกครั้ง';

  return `<!doctype html>
<html lang="th">
  <head><meta charset="utf-8" /><title>Lark OAuth Callback</title></head>
  <body style="font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; color: #334155; background: #f8fafc;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
