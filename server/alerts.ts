import crypto from 'crypto';
import net from 'net';
import type { AlertChannelConfig, AlertLog, EngagementMetrics, PostComment, SentimentLabel } from '../src/types.js';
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
  authorName?: string | null;
  authorUrl?: string | null;
  postedAt?: string | null;
  postContent?: string | null;
  engagementMetrics?: EngagementMetrics | null;
  mediaUrls?: string[];
  stickerCount?: number;
  comments?: PostComment[];
}

function getTriggerLabel(triggerType: AlertLog['triggerType']): string {
  if (triggerType === 'pipeline_failure') return 'Pipeline Failure';
  if (triggerType === 'crisis_keyword') return 'Crisis Keyword';
  if (triggerType === 'negative_sentiment') return 'Negative Sentiment';
  return 'Test Alert';
}

function isSafeHttpUrl(raw?: string | null): boolean {
  if (!raw) return false;
  return /^https?:\/\//i.test(raw.trim());
}

function escMd(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatThaiTimestamp(iso?: string | null): string | null {
  if (!iso || !iso.trim()) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.trim();
  try {
    return new Intl.DateTimeFormat('th-TH', {
      timeZone: 'Asia/Bangkok',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return d.toISOString();
  }
}

function utf8ByteLength(str: string): number {
  return Buffer.byteLength(str, 'utf8');
}

function sliceByMeasure(
  text: string,
  maxSize: number,
  measure: (s: string) => number
): string[] {
  if (!text) return [''];
  if (measure(text) <= maxSize) return [text];

  const chunks: string[] = [];
  const points = Array.from(text);
  let current = '';
  let currentSize = 0;

  for (const ch of points) {
    const chSize = measure(ch);
    if (current && currentSize + chSize > maxSize) {
      chunks.push(current);
      current = ch;
      currentSize = chSize;
    } else {
      current += ch;
      currentSize += chSize;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function splitBlocksIntoChunks(
  blocks: string[],
  maxSize: number,
  separator = '\n',
  measure: (s: string) => number = (s) => s.length
): string[] {
  const sepSize = measure(separator);
  const safeMax = Math.max(100, maxSize);
  const chunks: string[] = [];
  let current = '';

  const pushPiece = (piece: string) => {
    if (!piece) return;
    if (!current) {
      if (measure(piece) <= safeMax) {
        current = piece;
      } else {
        const subLines = piece.split('\n');
        if (subLines.length > 1) {
          for (const sub of subLines) {
            pushPiece(sub);
          }
        } else {
          for (const hard of sliceByMeasure(piece, safeMax, measure)) {
            if (current) {
              chunks.push(current);
              current = '';
            }
            current = hard;
          }
        }
      }
      return;
    }

    const candidateSize = measure(current) + sepSize + measure(piece);
    if (candidateSize <= safeMax) {
      current += separator + piece;
    } else {
      chunks.push(current);
      current = '';
      pushPiece(piece);
    }
  };

  for (const block of blocks) {
    if (block) pushPiece(block);
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [''];
}

function splitTextWithPartHeaders(
  text: string,
  maxLen: number
): string[] {
  if (text.length <= maxLen) return [text];
  // Reserve room for "[ส่วน 99/99]\n" prefix
  const reserve = 24;
  const blocks = text.split('\n\n');
  const rawChunks = splitBlocksIntoChunks(blocks, Math.max(120, maxLen - reserve), '\n\n', (s) => s.length);
  if (rawChunks.length <= 1) return rawChunks;
  return rawChunks.map((chunk, i) => `[ส่วน ${i + 1}/${rawChunks.length}]\n${chunk}`);
}

function formatCommentPlainBlock(comment: PostComment, index: number): string {
  const author = (comment.authorName || 'ไม่ระบุชื่อ').trim();
  const timeStr = formatThaiTimestamp(comment.createdAt);
  const header = `${index}. ${author}${timeStr ? ` (${timeStr})` : ''}`;

  const bodyLines: string[] = [];
  const text = (comment.content || '').trim();
  if (text) {
    bodyLines.push(text);
  }

  const safeMedia = (comment.mediaUrls || []).filter(isSafeHttpUrl);
  const safeStickers = (comment.stickerUrls || []).filter(isSafeHttpUrl);
  const stickerLabels = (comment.stickerLabels || []).map((s) => s.trim()).filter(Boolean);
  const stickerCount = Math.max(safeStickers.length, stickerLabels.length);

  if (safeMedia.length > 0) {
    bodyLines.push(`[รูปภาพ ${safeMedia.length} รูป] ${safeMedia.join(' , ')}`);
  }
  if (stickerCount > 0) {
    const labelText = stickerLabels.length > 0 ? `: ${stickerLabels.join(', ')}` : '';
    const urlText = safeStickers.length > 0 ? ` ${safeStickers.join(' , ')}` : '';
    bodyLines.push(`[สติกเกอร์ ${stickerCount} รายการ${labelText}]${urlText}`);
  }
  if (bodyLines.length === 0) {
    bodyLines.push('(ไม่มีข้อความ)');
  }

  return `${header}\n${bodyLines.join('\n')}`;
}

function formatCommentLarkBlock(comment: PostComment, index: number): string {
  const author = escMd((comment.authorName || 'ไม่ระบุชื่อ').trim());
  const timeStr = formatThaiTimestamp(comment.createdAt);
  const header = `**${index}. ${author}**${timeStr ? ` · ${escMd(timeStr)}` : ''}`;

  const bodyLines: string[] = [];
  const text = (comment.content || '').trim();
  if (text) {
    bodyLines.push(escMd(text));
  }

  const safeMedia = (comment.mediaUrls || []).filter(isSafeHttpUrl);
  const safeStickers = (comment.stickerUrls || []).filter(isSafeHttpUrl);
  const stickerLabels = (comment.stickerLabels || []).map((s) => s.trim()).filter(Boolean);
  const stickerCount = Math.max(safeStickers.length, stickerLabels.length);

  if (safeMedia.length > 0) {
    const links = safeMedia.map((u, i) => `[รูป ${i + 1}](${u})`).join(' ');
    bodyLines.push(`[รูปภาพ ${safeMedia.length} รูป] ${links}`);
  }
  if (stickerCount > 0) {
    const labelText = stickerLabels.length > 0 ? `: ${escMd(stickerLabels.join(', '))}` : '';
    const links = safeStickers.map((u, i) => `[สติกเกอร์ ${i + 1}](${u})`).join(' ');
    bodyLines.push(`[สติกเกอร์ ${stickerCount} รายการ${labelText}]${links ? ` ${links}` : ''}`);
  }
  if (bodyLines.length === 0) {
    bodyLines.push('(ไม่มีข้อความ)');
  }

  return `${header}\n${bodyLines.join('\n')}`;
}

function isPostPayload(payload: AlertDispatchInput): boolean {
  return payload.triggerType !== 'pipeline_failure';
}

export function buildAlertFullText(payload: AlertDispatchInput): string {
  const triggerLabel = getTriggerLabel(payload.triggerType);
  const lines: string[] = [
    `[G-PLUS Alert: ${triggerLabel}]`,
    `กลุ่ม/เพจ: ${payload.groupName}`,
  ];

  if (isPostPayload(payload)) {
    if (payload.authorName && payload.authorName.trim()) {
      lines.push(`ผู้โพสต์: ${payload.authorName.trim()}`);
    }
    const postedStr = formatThaiTimestamp(payload.postedAt);
    if (postedStr) {
      lines.push(`เวลาโพสต์: ${postedStr}`);
    }
    if (payload.postId) {
      lines.push(`รหัสโพสต์: ${payload.postId}`);
    }
    if (payload.engagementMetrics) {
      const m = payload.engagementMetrics;
      const captured = Array.isArray(payload.comments) ? payload.comments.length : 0;
      lines.push(
        `สถิติโพสต์: ถูกใจ ${m.likes} · คอมเมนต์ ${captured}/${m.comments} · แชร์ ${m.shares}`
      );
    }
  }

  lines.push(`ระดับ Sentiment: ${payload.sentiment ?? 'N/A'}`);
  if (payload.matchedTags && payload.matchedTags.length > 0) {
    lines.push(`แท็ก: ${payload.matchedTags.join(', ')}`);
  }
  if (payload.summary && payload.summary.trim()) {
    lines.push(`สรุปเนื้อหา: ${payload.summary.trim()}`);
  }
  if (isSafeHttpUrl(payload.postUrl)) {
    lines.push(`ลิงก์ต้นทาง: ${payload.postUrl!.trim()}`);
  }

  const sections: string[] = [lines.join('\n')];

  if (isPostPayload(payload)) {
    const content = (payload.postContent || '').trim();
    const safeMedia = (payload.mediaUrls || []).filter(isSafeHttpUrl);
    const stickerCount = Math.max(0, Number(payload.stickerCount || 0));

    if (content) {
      sections.push(`--- เนื้อหาโพสต์ทั้งหมด ---\n${content}`);
    }

    if (safeMedia.length > 0 || stickerCount > 0) {
      const mediaLines: string[] = [
        `สื่อในโพสต์: ${safeMedia.length} รูป${stickerCount > 0 ? ` · ${stickerCount} สติกเกอร์` : ''}`,
      ];
      safeMedia.forEach((u, i) => mediaLines.push(`- รูป ${i + 1}: ${u}`));
      sections.push(mediaLines.join('\n'));
    }

    const comments = Array.isArray(payload.comments) ? payload.comments : [];
    const expectedTotal = payload.engagementMetrics?.comments;
    if (comments.length > 0) {
      const countNote =
        typeof expectedTotal === 'number' && expectedTotal > 0
          ? `${comments.length} รายการ (ต้นทาง ${expectedTotal} รายการ)`
          : `${comments.length} รายการ`;
      sections.push(`--- ความคิดเห็นทั้งหมด (${countNote}) ---`);
      comments.forEach((c, idx) => {
        sections.push(formatCommentPlainBlock(c, idx + 1));
      });
    } else if (typeof expectedTotal === 'number') {
      sections.push(
        expectedTotal > 0
          ? `--- ความคิดเห็นทั้งหมด (0/${expectedTotal} รายการ) ---\nยังไม่มีข้อความคอมเมนต์ที่ดึงได้ในระบบ`
          : '--- ความคิดเห็นทั้งหมด (0 รายการ) ---\nไม่มีความคิดเห็น'
      );
    }
  }

  return sections.join('\n\n');
}

function buildLarkSignature(signingSecret: string): { timestamp: string; sign: string } {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const stringToSign = `${timestamp}\n${signingSecret}`;
  const sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
  return { timestamp, sign };
}

export function buildLarkCardPayloads(
  payload: AlertDispatchInput,
  signingSecret = ''
): Array<Record<string, unknown>> {
  const triggerLabel = getTriggerLabel(payload.triggerType);
  const headerTemplate =
    payload.triggerType === 'crisis_keyword' || payload.triggerType === 'pipeline_failure'
      ? 'red'
      : payload.triggerType === 'negative_sentiment'
        ? 'orange'
        : 'blue';

  const metaLines: string[] = [`**กลุ่ม/เพจ:** ${escMd(payload.groupName)}`];
  if (isPostPayload(payload)) {
    if (payload.authorName && payload.authorName.trim()) {
      metaLines.push(`**ผู้โพสต์:** ${escMd(payload.authorName.trim())}`);
    }
    const postedStr = formatThaiTimestamp(payload.postedAt);
    if (postedStr) {
      metaLines.push(`**เวลาโพสต์:** ${escMd(postedStr)}`);
    }
    if (payload.postId) {
      metaLines.push(`**รหัสโพสต์:** ${escMd(payload.postId)}`);
    }
    if (payload.engagementMetrics) {
      const m = payload.engagementMetrics;
      const captured = Array.isArray(payload.comments) ? payload.comments.length : 0;
      metaLines.push(
        `**สถิติโพสต์:** ถูกใจ ${m.likes} · คอมเมนต์ ${captured}/${m.comments} · แชร์ ${m.shares}`
      );
    }
  }
  metaLines.push(`**ระดับ Sentiment:** ${escMd(payload.sentiment ?? 'N/A')}`);
  if (payload.matchedTags && payload.matchedTags.length > 0) {
    metaLines.push(`**แท็ก:** ${escMd(payload.matchedTags.join(', '))}`);
  }
  if (payload.summary && payload.summary.trim()) {
    metaLines.push(`**สรุปเนื้อหา:** ${escMd(payload.summary.trim())}`);
  }

  const blocks: string[] = [metaLines.join('\n')];

  if (isPostPayload(payload)) {
    const content = (payload.postContent || '').trim();
    const safeMedia = (payload.mediaUrls || []).filter(isSafeHttpUrl);
    const stickerCount = Math.max(0, Number(payload.stickerCount || 0));

    if (content) {
      blocks.push(`**เนื้อหาโพสต์ทั้งหมด**\n${escMd(content)}`);
    }

    if (safeMedia.length > 0 || stickerCount > 0) {
      const links = safeMedia.map((u, i) => `[รูป ${i + 1}](${u})`).join(' · ');
      const mediaLine = `**สื่อในโพสต์:** ${safeMedia.length} รูป${stickerCount > 0 ? ` · ${stickerCount} สติกเกอร์` : ''}${links ? `\n${links}` : ''}`;
      blocks.push(mediaLine);
    }

    const comments = Array.isArray(payload.comments) ? payload.comments : [];
    const expectedTotal = payload.engagementMetrics?.comments;
    if (comments.length > 0) {
      const countNote =
        typeof expectedTotal === 'number' && expectedTotal > 0
          ? `${comments.length} รายการ (ต้นทาง ${expectedTotal} รายการ)`
          : `${comments.length} รายการ`;
      blocks.push(`**ความคิดเห็นทั้งหมด (${countNote})**`);
      comments.forEach((c, idx) => {
        blocks.push(formatCommentLarkBlock(c, idx + 1));
      });
    } else if (typeof expectedTotal === 'number') {
      blocks.push(
        expectedTotal > 0
          ? `**ความคิดเห็นทั้งหมด (0/${expectedTotal} รายการ)**\nยังไม่มีข้อความคอมเมนต์ที่ดึงได้ในระบบ`
          : '**ความคิดเห็นทั้งหมด (0 รายการ)**\nไม่มีความคิดเห็น'
      );
    }
  }

  // Keep each card comfortably under Lark's ~30 KB webhook JSON limit (Thai text is 3 UTF-8 bytes/char).
  const MAX_MARKDOWN_BYTES = 12000;
  const continuationHeader = `**${escMd(payload.groupName)}**${payload.postId ? ` · รหัสโพสต์ ${escMd(payload.postId)}` : ''} *(ข้อความต่อ)*`;
  const nextBudget = MAX_MARKDOWN_BYTES - utf8ByteLength(continuationHeader) - 4;

  const chunks: string[] = [];
  const rawChunks = splitBlocksIntoChunks(blocks, Math.max(2000, nextBudget), '\n\n', utf8ByteLength);
  rawChunks.forEach((chunk, idx) => {
    if (idx === 0) {
      chunks.push(chunk);
    } else {
      chunks.push(`${continuationHeader}\n\n${chunk}`);
    }
  });

  const totalParts = chunks.length;
  const hasUrl = isSafeHttpUrl(payload.postUrl);

  return chunks.map((mdContent, idx) => {
    const elements: Array<Record<string, unknown>> = [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: mdContent,
        },
      },
    ];

    if (hasUrl) {
      elements.push({
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: 'ดูโพสต์ต้นทาง' },
            type: 'primary',
            url: payload.postUrl!.trim(),
          },
        ],
      });
    }

    const title =
      totalParts > 1
        ? `G-PLUS Alert: ${triggerLabel} (ส่วน ${idx + 1}/${totalParts})`
        : `G-PLUS Alert: ${triggerLabel}`;

    const cardPayload: Record<string, unknown> = {
      msg_type: 'interactive',
      card: {
        config: { wide_screen_mode: true },
        header: {
          title: { tag: 'plain_text', content: title },
          template: headerTemplate,
        },
        elements,
      },
    };

    if (signingSecret) {
      const { timestamp, sign } = buildLarkSignature(signingSecret);
      cardPayload.timestamp = timestamp;
      cardPayload.sign = sign;
    }

    return cardPayload;
  });
}

async function sendSingleRequestWithRetry(
  url: string,
  channelType: AlertChannelConfig['channelType'],
  buildRequest: () => { headers: Record<string, string>; body: string },
  maxRetries: number
): Promise<{ ok: boolean; status: number | null; attempts: number; error: string | null }> {
  let lastStatus: number | null = null;
  let lastError: string | null = null;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const { headers, body } = buildRequest();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      lastStatus = res.status;
      if (res.ok) {
        if (channelType === 'lark') {
          const rawText = await res.text().catch(() => '');
          if (rawText) {
            try {
              const json = JSON.parse(rawText) as {
                code?: number;
                msg?: string;
                StatusCode?: number;
                StatusMessage?: string;
              };
              const larkCode =
                typeof json.code === 'number'
                  ? json.code
                  : typeof json.StatusCode === 'number'
                    ? json.StatusCode
                    : 0;
              if (larkCode !== 0) {
                lastError = `Lark Error ${larkCode}: ${json.msg || json.StatusMessage || rawText.slice(0, 140)}`;
                if (attempt < maxRetries) {
                  await new Promise((r) => setTimeout(r, 350 * attempt));
                  continue;
                }
                return { ok: false, status: res.status, attempts: attempt, error: lastError };
              }
            } catch {
              // ignore non-JSON 2xx response
            }
          }
        }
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

async function sendToChannelWithRetry(
  channel: AlertChannelConfig,
  payload: AlertDispatchInput,
  maxRetries = 3
): Promise<{ ok: boolean; status: number | null; attempts: number; error: string | null }> {
  const fullText = buildAlertFullText(payload);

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

  const requestBuilders: Array<() => { headers: Record<string, string>; body: string }> = [];

  if (channel.channelType === 'line_oa') {
    if (!channel.authToken.trim() || !channel.targetId.trim()) {
      return {
        ok: false,
        status: null,
        attempts: 1,
        error: 'LINE OA ต้องระบุ Channel Access Token และ Target User/Group ID',
      };
    }
    const textChunks = splitTextWithPartHeaders(fullText, 4500);
    // LINE Messaging API allows at most 5 message objects per push request.
    for (let i = 0; i < textChunks.length; i += 5) {
      const batch = textChunks.slice(i, i + 5);
      requestBuilders.push(() => ({
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${channel.authToken.trim()}`,
        },
        body: JSON.stringify({
          to: channel.targetId.trim(),
          messages: batch.map((text) => ({ type: 'text', text })),
        }),
      }));
    }
  } else if (channel.channelType === 'slack') {
    const textChunks = splitTextWithPartHeaders(fullText, 3500);
    for (const chunk of textChunks) {
      requestBuilders.push(() => ({
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: chunk }),
      }));
    }
  } else if (channel.channelType === 'lark') {
    const signingSecret = channel.authToken.trim();
    const cards = buildLarkCardPayloads(payload, signingSecret);
    for (const card of cards) {
      requestBuilders.push(() => {
        const refreshed = signingSecret
          ? { ...card, ...buildLarkSignature(signingSecret) }
          : card;
        return {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(refreshed),
        };
      });
    }
  } else if (channel.channelType === 'line_notify') {
    if (channel.authToken.trim()) {
      const textChunks = splitTextWithPartHeaders(fullText, 900);
      for (const chunk of textChunks) {
        requestBuilders.push(() => ({
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Bearer ${channel.authToken.trim()}`,
          },
          body: new URLSearchParams({ message: `\n${chunk}` }).toString(),
        }));
      }
    } else {
      requestBuilders.push(() => ({
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: fullText, ...payload }),
      }));
    }
  } else {
    // email_webhook: send full untruncated text and full structured post + comments payload
    requestBuilders.push(() => ({
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject: `[G-PLUS] แจ้งเตือน ${payload.groupName} (${payload.sentiment ?? 'Alert'})`,
        targetEmail: channel.targetId.trim() || undefined,
        text: fullText,
        payload,
      }),
    }));
  }

  let totalAttempts = 0;
  let lastStatus: number | null = null;
  const totalParts = requestBuilders.length;

  for (let i = 0; i < totalParts; i++) {
    if (i > 0) {
      await new Promise((r) => setTimeout(r, 180));
    }
    const res = await sendSingleRequestWithRetry(
      validatedUrl.toString(),
      channel.channelType,
      requestBuilders[i],
      maxRetries
    );
    totalAttempts += res.attempts;
    lastStatus = res.status;
    if (!res.ok) {
      const partLabel = totalParts > 1 ? `ส่วนที่ ${i + 1}/${totalParts}: ` : '';
      return {
        ok: false,
        status: lastStatus,
        attempts: totalAttempts,
        error: `${partLabel}${res.error || 'ส่งไม่สำเร็จ'}`,
      };
    }
  }

  return { ok: true, status: lastStatus, attempts: totalAttempts || 1, error: null };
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
  const commentSuffix =
    isPostPayload(input) && Array.isArray(input.comments)
      ? ` (ส่งพร้อม ${input.comments.length} คอมเมนต์)`
      : '';
  const logSummary = input.summary.includes('ส่งพร้อม ') ? input.summary : `${input.summary}${commentSuffix}`;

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
      summary: logSummary,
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
