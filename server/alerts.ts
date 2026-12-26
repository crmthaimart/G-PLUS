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
  groupId?: string | null;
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
  if (triggerType === 'spike_alert') return 'Spike Alert';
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

const POST_PREVIEW_MAX_CHARS = 360;
const COMMENT_PREVIEW_MAX_CHARS = 140;
const MAX_ALERT_COMMENTS = 3;

function truncateText(raw: string, maxChars: number): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  const points = Array.from(normalized);
  if (points.length <= maxChars) return normalized;
  return `${points.slice(0, maxChars).join('').trimEnd()}…`;
}

function summarizeMedia(mediaCount: number, stickerCount: number): string | null {
  const parts: string[] = [];
  if (mediaCount > 0) parts.push(`${mediaCount} รูป`);
  if (stickerCount > 0) parts.push(`${stickerCount} สติกเกอร์`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatCommentPreviewText(comment: PostComment): string {
  const text = truncateText(comment.content || '', COMMENT_PREVIEW_MAX_CHARS);
  const mediaCount = (comment.mediaUrls || []).filter(isSafeHttpUrl).length;
  const stickerCount = Math.max(
    (comment.stickerUrls || []).filter(isSafeHttpUrl).length,
    (comment.stickerLabels || []).map((s) => s.trim()).filter(Boolean).length
  );
  const mediaSummary = summarizeMedia(mediaCount, stickerCount);
  if (text && mediaSummary) return `${text} [${mediaSummary}]`;
  if (text) return text;
  if (mediaSummary) return `[${mediaSummary}]`;
  return '(ไม่มีข้อความ)';
}

function formatCommentPlainBlock(comment: PostComment, index: number): string {
  const author = (comment.authorName || 'ไม่ระบุชื่อ').trim();
  const timeStr = formatThaiTimestamp(comment.createdAt);
  const preview = formatCommentPreviewText(comment);
  return `${index}. ${author}${timeStr ? ` (${timeStr})` : ''}: ${preview}`;
}

function formatCommentLarkBlock(comment: PostComment, index: number): string {
  const author = escMd((comment.authorName || 'ไม่ระบุชื่อ').trim());
  const timeStr = formatThaiTimestamp(comment.createdAt);
  const preview = escMd(formatCommentPreviewText(comment));
  return `${index}. **${author}**${timeStr ? ` · ${escMd(timeStr)}` : ''}\n${preview}`;
}

function isPostPayload(payload: AlertDispatchInput): boolean {
  return payload.triggerType !== 'pipeline_failure';
}

function getSafePostMediaUrls(payload: AlertDispatchInput, limit = 4): string[] {
  return Array.from(new Set((payload.mediaUrls || []).map((u) => u.trim()).filter(isSafeHttpUrl))).slice(0, limit);
}

function formatPostMediaSummaryPlain(payload: AlertDispatchInput): string | null {
  const safeMedia = getSafePostMediaUrls(payload, 30);
  const stickerCount = Math.max(0, Number(payload.stickerCount || 0));
  const summary = summarizeMedia(safeMedia.length, stickerCount);
  if (!summary) return null;
  const lines = [`(แนบ ${summary})`];
  safeMedia.slice(0, 4).forEach((u, i) => lines.push(`- รูป ${i + 1}: ${u}`));
  if (safeMedia.length > 4) {
    lines.push(`- และอีก ${safeMedia.length - 4} รูป (ดูเพิ่มที่โพสต์ต้นทาง)`);
  }
  return lines.join('\n');
}

function formatPostMediaSummaryLark(payload: AlertDispatchInput, skipLinks = false): string | null {
  const safeMedia = getSafePostMediaUrls(payload, 30);
  const stickerCount = Math.max(0, Number(payload.stickerCount || 0));
  const summary = summarizeMedia(safeMedia.length, stickerCount);
  if (!summary) return null;
  if (skipLinks || safeMedia.length === 0) {
    return `*(แนบ ${escMd(summary)})*`;
  }
  const links = safeMedia
    .slice(0, 4)
    .map((u, i) => `[รูป ${i + 1}](${u})`)
    .join(' · ');
  const more = safeMedia.length > 4 ? ` · +${safeMedia.length - 4} รูป` : '';
  return `*(แนบ ${escMd(summary)})*\n${links}${more}`;
}

function getTriggerEmoji(triggerType: AlertLog['triggerType']): string {
  if (triggerType === 'crisis_keyword') return '🚨';
  if (triggerType === 'pipeline_failure') return '⚠️';
  if (triggerType === 'negative_sentiment') return '🔔';
  return '✨';
}

function getTriggerTitleTh(triggerType: AlertLog['triggerType']): string {
  if (triggerType === 'crisis_keyword') return 'วิกฤต / คีย์เวิร์ดสำคัญ';
  if (triggerType === 'pipeline_failure') return 'ระบบดึงข้อมูลล้มเหลว';
  if (triggerType === 'negative_sentiment') return 'พบโพสต์เชิงลบ';
  return 'ทดสอบระบบแจ้งเตือน';
}

function getLarkHeaderTemplate(triggerType: AlertLog['triggerType']): string {
  if (triggerType === 'crisis_keyword') return 'red';
  if (triggerType === 'pipeline_failure') return 'carmine';
  if (triggerType === 'negative_sentiment') return 'orange';
  return 'turquoise';
}

function getSlackAccentColor(triggerType: AlertLog['triggerType']): string {
  if (triggerType === 'crisis_keyword') return '#dc2626';
  if (triggerType === 'pipeline_failure') return '#be123c';
  if (triggerType === 'negative_sentiment') return '#ea580c';
  return '#0284c7';
}

function getLarkSentimentTag(sentiment: SentimentLabel | null): string {
  if (sentiment === 'Negative') return `<text_tag color='red'>เชิงลบ (Negative)</text_tag>`;
  if (sentiment === 'Positive') return `<text_tag color='green'>เชิงบวก (Positive)</text_tag>`;
  if (sentiment === 'Neutral') return `<text_tag color='wathet'>เป็นกลาง (Neutral)</text_tag>`;
  return `<text_tag color='neutral'>ไม่ระบุ</text_tag>`;
}

export function buildAlertFullText(payload: AlertDispatchInput): string {
  const emoji = getTriggerEmoji(payload.triggerType);
  const triggerLabel = getTriggerLabel(payload.triggerType);
  const lines: string[] = [
    `${emoji} [G-PLUS Alert: ${triggerLabel}]`,
    `📌 กลุ่ม/เพจ: ${payload.groupName}`,
  ];

  if (isPostPayload(payload)) {
    const authorPart = payload.authorName && payload.authorName.trim() ? payload.authorName.trim() : null;
    const postedStr = formatThaiTimestamp(payload.postedAt);
    if (authorPart || postedStr) {
      lines.push(
        `👤 ${[authorPart, postedStr].filter(Boolean).join(' · ')}`
      );
    }
    if (payload.engagementMetrics) {
      const m = payload.engagementMetrics;
      const captured = Array.isArray(payload.comments) ? payload.comments.length : 0;
      const commentStat = captured > 0 ? `${m.comments} (ดึงได้ ${captured})` : `${m.comments}`;
      lines.push(`👍 ${m.likes} · 💬 ${commentStat} · 🔁 ${m.shares}`);
    }
  }

  const tagPart =
    payload.matchedTags && payload.matchedTags.length > 0
      ? ` · 🏷️ ${payload.matchedTags.join(', ')}`
      : '';
  lines.push(`🎯 Sentiment: ${payload.sentiment ?? 'N/A'}${tagPart}`);

  if (payload.summary && payload.summary.trim()) {
    lines.push(`💡 สรุป: ${payload.summary.trim()}`);
  }

  const sections: string[] = [lines.join('\n')];

  if (isPostPayload(payload)) {
    const preview = truncateText(payload.postContent || '', POST_PREVIEW_MAX_CHARS);
    const mediaText = formatPostMediaSummaryPlain(payload);
    if (preview || mediaText) {
      const postLines: string[] = ['📝 เนื้อหาโพสต์:'];
      if (preview) postLines.push(preview);
      if (mediaText) postLines.push(`🖼️ ${mediaText}`);
      sections.push(postLines.join('\n'));
    }

    const comments = Array.isArray(payload.comments) ? payload.comments : [];
    if (comments.length > 0) {
      const shown = comments.slice(0, MAX_ALERT_COMMENTS);
      const remaining = comments.length - shown.length;
      const expectedTotal = payload.engagementMetrics?.comments ?? comments.length;
      const moreCount = Math.max(remaining, expectedTotal - shown.length);
      const commentLines = [
        `💬 คอมเมนต์ล่าสุด (${shown.length} รายการ):`,
        ...shown.map((c, idx) => formatCommentPlainBlock(c, idx + 1)),
      ];
      if (moreCount > 0) {
        commentLines.push(`…และอีก ${moreCount} คอมเมนต์ (กดดูในระบบหรือโพสต์ต้นทาง)`);
      }
      sections.push(commentLines.join('\n'));
    }
  }

  if (isSafeHttpUrl(payload.postUrl)) {
    sections.push(`🔗 ดูโพสต์ต้นทาง: ${payload.postUrl!.trim()}`);
  }

  return sections.join('\n\n');
}

function buildLarkSignature(signingSecret: string): { timestamp: string; sign: string } {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const stringToSign = `${timestamp}\n${signingSecret}`;
  const sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64');
  return { timestamp, sign };
}

function getLarkApiOrigin(webhookUrl: string): string {
  try {
    const host = new URL(webhookUrl).hostname.toLowerCase();
    if (host.includes('feishu.cn')) return 'https://open.feishu.cn';
  } catch {
    // fallback to global Lark Open API origin
  }
  return 'https://open.larksuite.com';
}

const larkTokenCache = new Map<string, { token: string; expiresAt: number }>();

async function fetchLarkTenantAccessToken(
  origin: string,
  appId: string,
  appSecret: string
): Promise<string | null> {
  const cacheKey = `${origin}:${appId}`;
  const cached = larkTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${origin}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      code?: number;
      tenant_access_token?: string;
      expire?: number;
    };
    if (data.code === 0 && data.tenant_access_token) {
      const ttlMs = Math.max(60, (data.expire || 7200) - 120) * 1000;
      larkTokenCache.set(cacheKey, {
        token: data.tenant_access_token,
        expiresAt: Date.now() + ttlMs,
      });
      return data.tenant_access_token;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchImageBytesSafely(rawUrl: string): Promise<{ buffer: Buffer; contentType: string } | null> {
  const MAX_BYTES = 10 * 1024 * 1024;
  let currentUrl = rawUrl;

  for (let hop = 0; hop < 3; hop++) {
    let parsed: URL;
    try {
      parsed = validateExternalWebhookUrl(currentUrl);
    } catch {
      return null;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; G-PLUS-AlertBot/1.0)',
          Accept: 'image/*,*/*;q=0.8',
        },
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return null;
        currentUrl = new URL(location, parsed).toString();
        continue;
      }

      if (!res.ok) return null;
      const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/')) return null;

      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > MAX_BYTES) return null;

      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_BYTES) return null;
      return { buffer: Buffer.from(arrayBuf), contentType };
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
  return null;
}

async function uploadLarkImages(
  webhookUrl: string,
  imageUrls: string[]
): Promise<string[]> {
  const appId = (process.env.LARK_APP_ID || '').trim();
  const appSecret = (process.env.LARK_APP_SECRET || '').trim();
  if (!appId || !appSecret || imageUrls.length === 0) return [];

  const origin = getLarkApiOrigin(webhookUrl);
  const token = await fetchLarkTenantAccessToken(origin, appId, appSecret);
  if (!token) return [];

  const uploadedKeys: string[] = [];
  for (const imgUrl of imageUrls.slice(0, 4)) {
    const img = await fetchImageBytesSafely(imgUrl);
    if (!img) continue;

    const ext =
      img.contentType === 'image/png'
        ? 'png'
        : img.contentType === 'image/webp'
          ? 'webp'
          : img.contentType === 'image/gif'
            ? 'gif'
            : 'jpg';

    const form = new FormData();
    form.append('image_type', 'message');
    form.append('image', new Blob([new Uint8Array(img.buffer)], { type: img.contentType }), `post-media.${ext}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`${origin}/open-apis/im/v1/images`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { code?: number; data?: { image_key?: string } };
      if (data.code === 0 && data.data?.image_key) {
        uploadedKeys.push(data.data.image_key);
      }
    } catch {
      // skip failed image and keep alert delivery moving
    } finally {
      clearTimeout(timeout);
    }
  }
  return uploadedKeys;
}

export function buildLarkCardPayloads(
  payload: AlertDispatchInput,
  signingSecret = '',
  imageKeys: string[] = []
): Array<Record<string, unknown>> {
  const emoji = getTriggerEmoji(payload.triggerType);
  const triggerTitleTh = getTriggerTitleTh(payload.triggerType);
  const headerTemplate = getLarkHeaderTemplate(payload.triggerType);
  const isUrgent = payload.triggerType === 'crisis_keyword' || payload.triggerType === 'pipeline_failure';

  const elements: Array<Record<string, unknown>> = [];

  if (isPostPayload(payload)) {
    // 2-column visual summary grid for quick scanning
    const fields: Array<Record<string, unknown>> = [];

    if (payload.authorName && payload.authorName.trim()) {
      fields.push({
        is_short: true,
        text: {
          tag: 'lark_md',
          content: `<font color='grey'>👤 ผู้โพสต์</font>\n**${escMd(payload.authorName.trim())}**`,
        },
      });
    }

    const postedStr = formatThaiTimestamp(payload.postedAt);
    if (postedStr) {
      fields.push({
        is_short: true,
        text: {
          tag: 'lark_md',
          content: `<font color='grey'>🕒 เวลาโพสต์</font>\n**${escMd(postedStr)}**`,
        },
      });
    }

    if (payload.engagementMetrics) {
      const m = payload.engagementMetrics;
      const captured = Array.isArray(payload.comments) ? payload.comments.length : 0;
      const commentStat = captured > 0 ? `${m.comments} (ดึงได้ ${captured})` : `${m.comments}`;
      fields.push({
        is_short: true,
        text: {
          tag: 'lark_md',
          content: `<font color='grey'>📊 สถิติโพสต์</font>\n👍 **${m.likes}**  ·  💬 **${commentStat}**  ·  🔁 **${m.shares}**`,
        },
      });
    }

    fields.push({
      is_short: true,
      text: {
        tag: 'lark_md',
        content: `<font color='grey'>🎯 ระดับ Sentiment</font>\n${getLarkSentimentTag(payload.sentiment)}`,
      },
    });

    if (fields.length > 0) {
      elements.push({ tag: 'div', fields });
    }

    if (payload.matchedTags && payload.matchedTags.length > 0) {
      const tagColor = payload.triggerType === 'crisis_keyword' ? 'red' : 'indigo';
      const tagPills = payload.matchedTags
        .map((t) => `<text_tag color='${tagColor}'>${escMd(t)}</text_tag>`)
        .join(' ');
      elements.push({
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `<font color='grey'>🏷️ แท็กที่ตรวจพบ</font>  ${tagPills}`,
        },
      });
    }

    if (payload.summary && payload.summary.trim()) {
      const summaryAccent = isUrgent ? 'red' : payload.triggerType === 'negative_sentiment' ? 'orange' : 'blue';
      elements.push({ tag: 'hr' });
      elements.push({
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `<font color='${summaryAccent}'>**💡 สรุปประเด็นสำคัญ**</font>\n${escMd(payload.summary.trim())}`,
        },
      });
    }

    const preview = truncateText(payload.postContent || '', POST_PREVIEW_MAX_CHARS);
    const postMediaCount = getSafePostMediaUrls(payload, 4).length;
    const mediaLine = formatPostMediaSummaryLark(
      payload,
      postMediaCount > 0 && imageKeys.length >= postMediaCount
    );
    if (preview || mediaLine) {
      elements.push({ tag: 'hr' });
      const lines = [`<font color='blue'>**📝 เนื้อหาโพสต์**</font>`];
      if (preview) lines.push(escMd(preview));
      if (mediaLine) lines.push(`🖼️ ${mediaLine}`);
      elements.push({
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: lines.join('\n'),
        },
      });
    }

    if (imageKeys.length > 0) {
      imageKeys.forEach((imgKey, i) => {
        elements.push({
          tag: 'img',
          img_key: imgKey,
          alt: { tag: 'plain_text', content: `รูปภาพในโพสต์ ${i + 1}` },
          mode: 'fit_horizontal',
        });
      });
    }

    const comments = Array.isArray(payload.comments) ? payload.comments : [];
    if (comments.length > 0) {
      const shown = comments.slice(0, MAX_ALERT_COMMENTS);
      const remaining = comments.length - shown.length;
      const expectedTotal = payload.engagementMetrics?.comments ?? comments.length;
      const moreCount = Math.max(remaining, expectedTotal - shown.length);
      const commentLines = [
        `<font color='purple'>**💬 คอมเมนต์ล่าสุด (${shown.length} รายการ)**</font>`,
        ...shown.map((c, idx) => {
          const author = escMd((c.authorName || 'ไม่ระบุชื่อ').trim());
          const timeStr = formatThaiTimestamp(c.createdAt);
          const commentPreview = escMd(formatCommentPreviewText(c));
          return `**${idx + 1}. ${author}**${timeStr ? ` <font color='grey'>· ${escMd(timeStr)}</font>` : ''}\n${commentPreview}`;
        }),
      ];
      if (moreCount > 0) {
        commentLines.push(`<font color='grey'>*…และอีก ${moreCount} คอมเมนต์ (กดดูเพิ่มเติมที่โพสต์ต้นทาง)*</font>`);
      }
      elements.push({ tag: 'hr' });
      elements.push({
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: commentLines.join('\n\n'),
        },
      });
    }
  } else {
    // Pipeline failure: clean, crisp error card
    elements.push({
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: `<font color='grey'>📌 กลุ่ม/เพจ</font>\n**${escMd(payload.groupName)}**\n\n<font color='red'>**รายละเอียดข้อผิดพลาด**</font>\n${escMd(payload.summary.trim())}`,
      },
    });
  }

  if (isSafeHttpUrl(payload.postUrl)) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '🔗 เปิดดูโพสต์ต้นทาง' },
          type: isUrgent ? 'danger' : 'primary',
          url: payload.postUrl!.trim(),
        },
      ],
    });
  }

  const footerBits = ['G-PLUS Monitoring'];
  if (payload.postId && isPostPayload(payload)) {
    footerBits.push(`ID: ${payload.postId}`);
  }
  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: footerBits.join('  ·  '),
      },
    ],
  });

  const subtitleText = truncateText(payload.groupName, 80);
  const cardPayload: Record<string, unknown> = {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        title: {
          tag: 'plain_text',
          content: `${emoji} G-PLUS · ${triggerTitleTh}`,
        },
        ...(isPostPayload(payload) && subtitleText
          ? { subtitle: { tag: 'plain_text', content: subtitleText } }
          : {}),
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

  return [cardPayload];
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
      const isAbort = err instanceof Error && err.name === 'AbortError';
      lastError = err instanceof Error ? err.message : 'Network error';
      // On request timeout after POST dispatch, the provider (e.g. Lark) may already have delivered the message; do not retry blindly.
      if (isAbort && channelType === 'lark') {
        return { ok: false, status: lastStatus, attempts: attempt, error: `Timeout: ${lastError}` };
      }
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

  const postImages = isPostPayload(payload) ? getSafePostMediaUrls(payload, 4) : [];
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
    const messages: Array<Record<string, unknown>> = [
      ...textChunks.map((text) => ({ type: 'text', text })),
      ...postImages.map((imgUrl) => ({
        type: 'image',
        originalContentUrl: imgUrl,
        previewImageUrl: imgUrl,
      })),
    ];
    // LINE Messaging API allows at most 5 message objects per push request.
    for (let i = 0; i < messages.length; i += 5) {
      const batch = messages.slice(i, i + 5);
      requestBuilders.push(() => ({
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${channel.authToken.trim()}`,
        },
        body: JSON.stringify({
          to: channel.targetId.trim(),
          messages: batch,
        }),
      }));
    }
  } else if (channel.channelType === 'slack') {
    const accentColor = getSlackAccentColor(payload.triggerType);
    const textChunks = splitTextWithPartHeaders(fullText, 3000);
    textChunks.forEach((chunk, idx) => {
      const blocks: Array<Record<string, unknown>> = [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: chunk },
        },
      ];
      if (idx === 0 && postImages.length > 0) {
        postImages.forEach((imgUrl, i) => {
          blocks.push({
            type: 'image',
            image_url: imgUrl,
            alt_text: `รูปภาพในโพสต์ ${i + 1}`,
          });
        });
      }
      requestBuilders.push(() => ({
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: chunk,
          attachments: [{ color: accentColor, blocks }],
        }),
      }));
    });
  } else if (channel.channelType === 'lark') {
    const signingSecret = channel.authToken.trim();
    const imageKeys = await uploadLarkImages(validatedUrl.toString(), postImages);
    const cards = buildLarkCardPayloads(payload, signingSecret, imageKeys);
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

const inFlightPostAlertKeys = new Set<string>();
const MAX_SENT_ALERT_KEYS = 10000;

function extractCanonicalPostIdFromUrl(rawUrl: string | null | undefined): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let decoded = rawUrl.trim();
  try {
    if (decoded.includes('%2F') || decoded.includes('%3D') || decoded.includes('%26')) {
      decoded = decodeURIComponent(decoded);
    }
  } catch {
    // keep raw
  }
  const patterns = [
    /\/groups\/[^/]+\/(?:posts|permalink)\/([^/?&#]+)/i,
    /[?&]multi_permalinks=([^&#]+)/i,
    /\/(?:posts|videos|reel)\/([^/?&#]+)/i,
    /\/share\/(?:p|r|v)\/([^/?&#]+)/i,
    /\/(?:commerce\/listing|marketplace\/item)\/([^/?&#]+)/i,
    /[?&](?:story_fbid|v|fbid)=([^&#]+)/i,
    /[?&]set=(?:pcb|gm|a)\.([^&#]+)/i,
  ];
  for (const re of patterns) {
    const m = decoded.match(re);
    if (m && m[1]) {
      const id = m[1].trim().toLowerCase();
      if (/^(?:\d{6,}|pfbid[a-z0-9]+)$/i.test(id)) return id;
    }
  }
  return '';
}

function normalizeAlertPostUrl(rawUrl: string | null | undefined): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase().replace(/^(?:www|m|mbasic|web|mobile)\./, '');
    if (host.endsWith('facebook.com')) {
      const keepParams = new URLSearchParams();
      for (const k of ['story_fbid', 'fbid', 'multi_permalinks', 'v', 'set']) {
        const v = u.searchParams.get(k);
        if (v) keepParams.set(k, v);
      }
      const qs = keepParams.toString();
      return `https://${host}${u.pathname.replace(/\/+$/, '')}${qs ? `?${qs}` : ''}`.toLowerCase();
    }
    return u.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
  }
}

function normalizeContentFingerprint(
  postContent: string | null | undefined,
  groupKey: string | null | undefined
): string {
  const clean = String(postContent || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!clean || clean.length < 16 || clean === '(โพสต์รูปภาพ/สื่อ)') return '';
  const head = clean.slice(0, 140);
  const g = String(groupKey || '').trim().toLowerCase();
  const hash = crypto.createHash('sha256').update(`${g}|${head}`).digest('hex').slice(0, 20);
  return `txt:${hash}`;
}

export interface PostAlertMeta {
  postContent?: string | null;
  groupId?: string | null;
  groupName?: string | null;
}

function hasRealFacebookPostId(
  postId: string | null | undefined,
  postUrl: string | null | undefined
): boolean {
  const pid = String(postId || '').trim();
  if (pid && !pid.startsWith('fb_') && !pid.startsWith('test-') && /^(?:\d{6,}|pfbid[a-z0-9]+)$/i.test(pid)) {
    return true;
  }
  return Boolean(extractCanonicalPostIdFromUrl(postUrl));
}

function getStrictIdentityTokens(
  postId: string | null | undefined,
  postUrl: string | null | undefined
): string[] {
  const tokens = new Set<string>();
  const pid = String(postId || '').trim().toLowerCase();
  if (pid && !pid.startsWith('test-')) {
    tokens.add(`id:${pid}`);
    if (!pid.startsWith('fb_') && /^(?:\d{6,}|pfbid[a-z0-9]+)$/i.test(pid)) {
      tokens.add(`fbid:${pid}`);
    }
  }
  const urlFbid = extractCanonicalPostIdFromUrl(postUrl);
  if (urlFbid) {
    tokens.add(`fbid:${urlFbid}`);
  }
  const normUrl = normalizeAlertPostUrl(postUrl);
  // Only dedup by URL when it identifies a specific post, not a bare group/page root
  if (
    normUrl &&
    /(?:\/posts\/|\/permalink\/|permalink\.php|story\.php|story_fbid=|multi_permalinks=|\/photo|fbid=|\/videos\/|\/reel\/|\/watch\/|\/share\/(?:p|r|v)\/|\/commerce\/listing\/|\/marketplace\/item\/|set=(?:pcb|gm|a)\.)/i.test(
      normUrl
    )
  ) {
    tokens.add(`url:${normUrl}`);
  }
  return Array.from(tokens);
}

function getUnidentifiedFingerprintToken(meta?: PostAlertMeta): string {
  const fp = normalizeContentFingerprint(meta?.postContent, meta?.groupId || meta?.groupName);
  return fp ? `txt_unid:${fp.slice(4)}` : '';
}

export function getPostAlertDedupTokens(
  postId: string | null | undefined,
  postUrl: string | null | undefined,
  meta?: PostAlertMeta
): string[] {
  const tokens = new Set<string>(getStrictIdentityTokens(postId, postUrl));
  // Only attach a content fingerprint key when the post lacks a real Facebook post ID,
  // so two distinct real posts sharing the same template/promo text NEVER collide.
  if (!hasRealFacebookPostId(postId, postUrl)) {
    const unidFp = getUnidentifiedFingerprintToken(meta);
    if (unidFp) tokens.add(unidFp);
  }
  return Array.from(tokens);
}

export function isPostAlertInFlight(
  postId: string | null | undefined,
  postUrl: string | null | undefined,
  meta?: PostAlertMeta
): boolean {
  const tokens = getStrictIdentityTokens(postId, postUrl);
  const unidFp = getUnidentifiedFingerprintToken(meta);
  if (unidFp) tokens.push(unidFp);
  return tokens.some((t) => inFlightPostAlertKeys.has(t));
}

function recordSentPostAlertKeys(db: ReturnType<typeof loadDb>, tokens: string[]): void {
  if (tokens.length === 0) return;
  const existing = Array.isArray(db.sentAlertKeys) ? db.sentAlertKeys : [];
  const merged = new Set<string>([...tokens, ...existing]);
  db.sentAlertKeys = Array.from(merged).slice(0, MAX_SENT_ALERT_KEYS);

  const tokenSet = new Set(tokens);
  for (const p of db.posts) {
    if (p.alertDispatched) continue;
    const strictTokens = getStrictIdentityTokens(p.postId, p.postUrl);
    const unidFp = getUnidentifiedFingerprintToken({
      postContent: p.postContent,
      groupId: p.groupId,
      groupName: p.groupName,
    });
    if (strictTokens.some((t) => tokenSet.has(t)) || (unidFp && tokenSet.has(unidFp))) {
      p.alertDispatched = true;
    }
  }
}

export function hasSentPostAlert(
  db: ReturnType<typeof loadDb>,
  postId: string | null | undefined,
  postUrl: string | null | undefined,
  channelId?: string,
  meta?: PostAlertMeta
): boolean {
  const strictTokens = new Set(getStrictIdentityTokens(postId, postUrl));
  const unidFp = getUnidentifiedFingerprintToken(meta);
  if (strictTokens.size === 0 && !unidFp) return false;

  // 1. Check permanent post-level sent ledger (survives alertLogs rotation and pipeline failures)
  //    Only trusts real confirmed sends / ambiguous Lark timeouts — NEVER unverified post.alertDispatched flags.
  if (!channelId && Array.isArray(db.sentAlertKeys) && db.sentAlertKeys.length > 0) {
    for (const key of db.sentAlertKeys) {
      if (strictTokens.has(key)) return true;
      if (unidFp && key === unidFp) return true;
    }
  }

  // 2. Check alertLogs (per-channel or global) for confirmed 'sent' records
  return db.alertLogs.some((log) => {
    if (log.status !== 'sent') return false;
    if (log.triggerType === 'manual_test' || log.triggerType === 'pipeline_failure') return false;
    if (channelId && log.channelId !== channelId) return false;
    const logStrictTokens = getStrictIdentityTokens(log.postId, log.postUrl);
    return logStrictTokens.some((t) => strictTokens.has(t));
  });
}

const BANGKOK_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function isPostFromTodayInBangkok(
  postedAt: string | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!postedAt || typeof postedAt !== 'string') return false;
  const parsedMs = Date.parse(postedAt);
  if (!Number.isFinite(parsedMs)) return false;
  return BANGKOK_DATE_FMT.format(new Date(parsedMs)) === BANGKOK_DATE_FMT.format(new Date(nowMs));
}

export async function dispatchAlerts(
  input: AlertDispatchInput,
  specificChannelId?: string
): Promise<AlertLog[]> {
  // Only send real post alerts for posts dated today (Asia/Bangkok); never back-alert older posts.
  if (
    (input.triggerType === 'negative_sentiment' || input.triggerType === 'crisis_keyword') &&
    !isPostFromTodayInBangkok(input.postedAt)
  ) {
    return [];
  }

  const db = loadDb();
  const candidates = db.alertChannels.filter((ch) => {
    if (specificChannelId) return ch.id === specificChannelId;
    if (!ch.isActive) return false;
    if (input.triggerType === 'negative_sentiment') return ch.triggerOnNegative;
    if (input.triggerType === 'crisis_keyword') return ch.triggerOnCrisisKeyword;
    if (input.triggerType === 'pipeline_failure') return ch.triggerOnPipelineFailure;
    if (input.triggerType === 'spike_alert') return ch.triggerOnNegative || ch.triggerOnCrisisKeyword;
    return true;
  });

  if (candidates.length === 0) return [];

  const isDedupablePostAlert =
    input.triggerType !== 'manual_test' &&
    input.triggerType !== 'pipeline_failure' &&
    input.triggerType !== 'spike_alert' &&
    !specificChannelId;
  const dedupMeta: PostAlertMeta = {
    postContent: input.postContent,
    groupId: input.groupId,
    groupName: input.groupName,
  };
  const dedupTokens = isDedupablePostAlert
    ? getPostAlertDedupTokens(input.postId, input.postUrl, dedupMeta)
    : [];
  const lockTokens = isDedupablePostAlert
    ? Array.from(
        new Set([
          ...dedupTokens,
          ...(!hasRealFacebookPostId(input.postId, input.postUrl) && getUnidentifiedFingerprintToken(dedupMeta)
            ? [getUnidentifiedFingerprintToken(dedupMeta)]
            : []),
        ])
      )
    : [];

  // Strict 1-post = 1-alert guard synchronously BEFORE first await (prevents concurrent & repeat sends)
  if (isDedupablePostAlert && lockTokens.length > 0) {
    if (lockTokens.some((t) => inFlightPostAlertKeys.has(t))) {
      return [];
    }
    if (hasSentPostAlert(db, input.postId, input.postUrl, undefined, dedupMeta)) {
      return [];
    }
    for (const t of lockTokens) inFlightPostAlertKeys.add(t);
  }

  const createdLogs: AlertLog[] = [];
  const statsSuffix =
    isPostPayload(input) && input.engagementMetrics
      ? ` (ถูกใจ ${input.engagementMetrics.likes} · คอมเมนต์ ${input.engagementMetrics.comments} · แชร์ ${input.engagementMetrics.shares})`
      : '';
  const logSummary = input.summary.includes('ถูกใจ ') ? input.summary : `${input.summary}${statsSuffix}`;

  try {
    let anySentOrAmbiguous = false;
    for (const channel of candidates) {
      if (
        isDedupablePostAlert &&
        hasSentPostAlert(loadDb(), input.postId, input.postUrl, channel.id, dedupMeta)
      ) {
        anySentOrAmbiguous = true;
        continue;
      }

      const result = await sendToChannelWithRetry(channel, input, loadDb().settings.maxRetries || 3);
      const isAmbiguousLarkTimeout =
        !result.ok &&
        channel.channelType === 'lark' &&
        typeof result.error === 'string' &&
        result.error.startsWith('Timeout:');
      if (result.ok || isAmbiguousLarkTimeout) {
        anySentOrAmbiguous = true;
      }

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
      const latestDb = loadDb();
      latestDb.alertLogs.unshift(log);
      if (latestDb.alertLogs.length > 500) {
        latestDb.alertLogs = latestDb.alertLogs.slice(0, 500);
      }
      if (isDedupablePostAlert && (result.ok || isAmbiguousLarkTimeout)) {
        recordSentPostAlertKeys(latestDb, dedupTokens);
      }
      saveDb(latestDb);
      createdLogs.push(log);
    }

    if (isDedupablePostAlert && anySentOrAmbiguous) {
      const finalDb = loadDb();
      recordSentPostAlertKeys(finalDb, dedupTokens);
      saveDb(finalDb);
    }
  } finally {
    if (isDedupablePostAlert) {
      for (const t of lockTokens) inFlightPostAlertKeys.delete(t);
    }
  }

  return createdLogs;
}
