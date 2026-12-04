import crypto from 'crypto';
import net from 'net';
import type { AlertChannelConfig, AlertLog, SentimentLabel } from '../src/types.js';
import { loadDb, saveDb } from './db.js';

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  }

  if (net.isIPv6(lower)) {
    if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
  }

  return false;
}

export function validateExternalWebhookUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook URL ต้องใช้โปรโตคอล HTTPS เท่านั้น');
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('ไม่อนุญาตให้ส่ง Webhook ไปยัง Localhost หรือ IP ภายในเครือข่าย');
  }
  return parsed;
}

export interface AlertDispatchInput {
  triggerType: AlertLog['triggerType'];
  groupName: string;
  postId: string | null;
  postUrl: string | null;
  sentiment: SentimentLabel | null;
  summary: string;
  matchedTags?: string[];
}

async function sendToChannelWithRetry(
  channel: AlertChannelConfig,
  payload: AlertDispatchInput,
  maxRetries = 3
): Promise<{ ok: boolean; status: number | null; attempts: number; error: string | null }> {
  const formattedText = [
    `[G-PLUS Alert: ${payload.triggerType === 'pipeline_failure' ? 'Pipeline Failure' : payload.triggerType === 'crisis_keyword' ? 'Crisis Keyword' : payload.triggerType === 'negative_sentiment' ? 'Negative Sentiment' : 'Test Alert'}]`,
    `กลุ่ม: ${payload.groupName}`,
    `ระดับ Sentiment: ${payload.sentiment ?? 'N/A'}`,
    payload.matchedTags && payload.matchedTags.length > 0 ? `แท็ก: ${payload.matchedTags.join(', ')}` : null,
    `สรุปเนื้อหา: ${payload.summary}`,
    payload.postUrl ? `ลิงก์ต้นทาง: ${payload.postUrl}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  let targetUrl = channel.webhookUrl.trim();
  if (channel.channelType === 'line_oa' && !targetUrl) {
    targetUrl = 'https://api.line.me/v2/bot/message/push';
  }

  let validatedUrl: URL;
  try {
    validatedUrl = validateExternalWebhookUrl(targetUrl);
  } catch (err) {
    return {
      ok: false,
      status: null,
      attempts: 1,
      error: err instanceof Error ? err.message : 'Invalid Webhook URL',
    };
  }

  let lastStatus: number | null = null;
  let lastError: string | null = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      let headers: Record<string, string> = { 'Content-Type': 'application/json' };
      let body: string;

      if (channel.channelType === 'line_oa') {
        if (!channel.authToken.trim() || !channel.targetId.trim()) {
          return {
            ok: false,
            status: null,
            attempts: attempt,
            error: 'LINE OA ต้องระบุ Channel Access Token และ Target User/Group ID',
          };
        }
        headers = {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${channel.authToken.trim()}`,
        };
        body = JSON.stringify({
          to: channel.targetId.trim(),
          messages: [{ type: 'text', text: formattedText }],
        });
      } else if (channel.channelType === 'slack') {
        body = JSON.stringify({
          text: formattedText,
        });
      } else if (channel.channelType === 'line_notify') {
        if (channel.authToken.trim()) {
          headers = {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Bearer ${channel.authToken.trim()}`,
          };
          body = new URLSearchParams({ message: `\n${formattedText}` }).toString();
        } else {
          body = JSON.stringify({ message: formattedText, ...payload });
        }
      } else {
        // email_webhook
        body = JSON.stringify({
          subject: `[G-PLUS] แจ้งเตือน ${payload.groupName} (${payload.sentiment ?? 'Alert'})`,
          targetEmail: channel.targetId.trim() || undefined,
          text: formattedText,
          payload,
        });
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(validatedUrl.toString(), {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      lastStatus = res.status;
      if (res.ok) {
        return { ok: true, status: res.status, attempts: attempt, error: null };
      }
      const errBody = await res.text().catch(() => '');
      lastError = `HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 140)}` : ''}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Network error';
    }

    if (attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, 350 * attempt));
    }
  }

  return { ok: false, status: lastStatus, attempts: maxRetries, error: lastError };
}

export async function dispatchAlerts(
  input: AlertDispatchInput,
  specificChannelId?: string
): Promise<AlertLog[]> {
  const db = loadDb();
  const candidates = db.alertChannels.filter((ch) => {
    if (specificChannelId) return ch.id === specificChannelId;
    if (!ch.isActive) return false;
    if (input.triggerType === 'negative_sentiment') return ch.triggerOnNegative;
    if (input.triggerType === 'crisis_keyword') return ch.triggerOnCrisisKeyword;
    if (input.triggerType === 'pipeline_failure') return ch.triggerOnPipelineFailure;
    return true;
  });

  const createdLogs: AlertLog[] = [];

  for (const channel of candidates) {
    const result = await sendToChannelWithRetry(channel, input, db.settings.maxRetries || 3);
    const log: AlertLog = {
      id: `alt-${crypto.randomBytes(6).toString('hex')}`,
      channelId: channel.id,
      channelName: channel.name,
      channelType: channel.channelType,
      triggerType: input.triggerType,
      groupName: input.groupName,
      postId: input.postId,
      postUrl: input.postUrl,
      sentiment: input.sentiment,
      summary: input.summary,
      status: result.ok ? 'sent' : 'failed',
      attempts: result.attempts,
      responseCode: result.status,
      errorMessage: result.error,
      createdAt: new Date().toISOString(),
    };
    db.alertLogs.unshift(log);
    createdLogs.push(log);
  }

  if (db.alertLogs.length > 300) {
    db.alertLogs = db.alertLogs.slice(0, 300);
  }
  saveDb(db);
  return createdLogs;
}
