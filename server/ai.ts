import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import type { KeywordRule, PostComment, SentimentLabel } from '../src/types.js';

export interface KeywordMatchResult {
  matchedTags: string[];
  isCrisis: boolean;
}

export function matchKeywords(
  content: string,
  rules: KeywordRule[],
  comments: PostComment[] = []
): KeywordMatchResult {
  const commentText = comments
    .map((c) => `${c.content} ${(c.stickerLabels || []).join(' ')}`)
    .join('\n');
  const normalized = `${content}\n${commentText}`.toLowerCase();
  const tags = new Set<string>();
  let isCrisis = false;

  for (const rule of rules) {
    if (!rule.isActive) continue;
    const needle = rule.keyword.trim().toLowerCase();
    if (!needle) continue;
    if (normalized.includes(needle)) {
      tags.add(rule.tagLabel.trim() || rule.keyword.trim());
      if (rule.isCrisis || rule.category === 'crisis') {
        isCrisis = true;
      }
    }
  }

  return {
    matchedTags: Array.from(tags),
    isCrisis,
  };
}

export interface SentimentAnalysisResult {
  sentiment: SentimentLabel;
  confidence: number;
  summary: string;
}

export interface BatchSentimentInput {
  id: string;
  postContent: string;
  groupName: string;
  comments?: PostComment[];
}

export class GeminiQuotaError extends Error {
  public readonly retryAfterSeconds: number | null;
  public readonly isDailyLimit: boolean;

  constructor(message: string, retryAfterSeconds: number | null = null, isDailyLimit = false) {
    super(message);
    this.name = 'GeminiQuotaError';
    this.retryAfterSeconds = retryAfterSeconds;
    this.isDailyLimit = isDailyLimit;
  }
}

export class GeminiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiConfigError';
  }
}

const MODELS_PRIORITY: string[] = process.env.GEMINI_MODELS
  ? process.env.GEMINI_MODELS.split(',')
      .map((model) => model.trim())
      .filter(Boolean)
  : ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
const modelCooldownUntil = new Map<string, number>();

function getCooldownKey(apiKey: string, model: string): string {
  const keyHash = crypto.createHash('sha1').update(apiKey).digest('hex').slice(0, 8);
  return `${keyHash}:${model}`;
}

export function resolveGeminiApiKey(): string {
  const candidates = [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    process.env.API_KEY,
  ];
  for (const val of candidates) {
    const trimmed = (val || '').trim();
    if (trimmed && trimmed !== 'MY_GEMINI_API_KEY') {
      return trimmed;
    }
  }
  return '';
}

export function isGeminiConfigured(): boolean {
  return Boolean(resolveGeminiApiKey());
}

export function isGeminiCooldownActive(apiKeyInput?: string): { active: boolean; retryInText: string | null } {
  const apiKey = (apiKeyInput || resolveGeminiApiKey()).trim();
  if (!apiKey) return { active: false, retryInText: null };
  const now = Date.now();
  let minRemainingMs = Infinity;

  for (const model of MODELS_PRIORITY) {
    const until = modelCooldownUntil.get(getCooldownKey(apiKey, model)) || 0;
    if (until <= now) {
      return { active: false, retryInText: null };
    }
    minRemainingMs = Math.min(minRemainingMs, until - now);
  }

  const secs = Math.max(1, Math.ceil(minRemainingMs / 1000));
  return { active: true, retryInText: formatDurationThai(secs) };
}

function formatDurationThai(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds} วินาที`;
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) {
    return mins > 0 ? `${hours} ชม. ${mins} นาที` : `${hours} ชม.`;
  }
  return `${mins} นาที`;
}

function parseRetryDelaySeconds(rawMessage: string): number | null {
  const secMatch = rawMessage.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (secMatch) {
    return Math.max(1, Math.ceil(Number(secMatch[1])));
  }
  const hmsMatch = rawMessage.match(/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)?s/i);
  if (hmsMatch) {
    const h = Number(hmsMatch[1] || 0);
    const m = Number(hmsMatch[2] || 0);
    const s = Math.ceil(Number(hmsMatch[3] || 0));
    const total = h * 3600 + m * 60 + s;
    if (total > 0) return total;
  }
  return null;
}

function extractGeminiErrorDetails(err: unknown): {
  statusCode: number | null;
  isQuota: boolean;
  isDailyLimit: boolean;
  retryAfterSeconds: number | null;
  readableMessage: string;
} {
  const raw = err instanceof Error ? err.message : String(err || 'Gemini API error');
  const lower = raw.toLowerCase();
  const isQuota =
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('rate limit');
  const isDailyLimit =
    lower.includes('perday') ||
    lower.includes('per day') ||
    lower.includes('requestsperday') ||
    lower.includes('free_tier_requests');
  const retryAfterSeconds = parseRetryDelaySeconds(raw);

  let statusCode: number | null = null;
  const codeMatch = raw.match(/"code"\s*:\s*(\d{3})/);
  if (codeMatch) {
    statusCode = Number(codeMatch[1]);
  } else if (isQuota) {
    statusCode = 429;
  }

  if (isQuota) {
    const waitText = retryAfterSeconds ? ` (ลองใหม่ได้ในอีกประมาณ ${formatDurationThai(retryAfterSeconds)})` : '';
    const readableMessage = isDailyLimit
      ? `โควตา Gemini API (Free Tier) ครบจำกัดรายวันแล้ว${waitText} — กรุณาอัปเกรดหรือเลือก API Key แบบชำระเงินใน Settings > Secrets เพื่อเพิ่มโควตา`
      : `ส่งคำขอถึง Gemini API ถี่เกินกำหนดชั่วคราว${waitText} — ระบบจะลองใหม่อัตโนมัติเมื่อครบเวลา`;
    return { statusCode: 429, isQuota: true, isDailyLimit, retryAfterSeconds, readableMessage };
  }

  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return {
      statusCode: 403,
      isQuota: false,
      isDailyLimit: false,
      retryAfterSeconds: null,
      readableMessage: 'GEMINI_API_KEY ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน — กรุณาตรวจสอบคีย์ใน Settings > Secrets',
    };
  }

  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string; code?: number } };
    if (parsed?.error?.message) {
      return {
        statusCode: parsed.error.code ?? statusCode,
        isQuota: false,
        isDailyLimit: false,
        retryAfterSeconds: null,
        readableMessage: parsed.error.message.split('\n')[0].slice(0, 260),
      };
    }
  } catch {
    // Non-JSON error message
  }

  return {
    statusCode,
    isQuota: false,
    isDailyLimit: false,
    retryAfterSeconds: null,
    readableMessage: raw.slice(0, 260),
  };
}

function buildCommentNote(comments: PostComment[] = []): string {
  if (comments.length === 0) return '';
  return (
    ` | คอมเมนต์ (${comments.length}): ` +
    comments
      .slice(0, 6)
      .map((c) => {
        const stk =
          c.stickerLabels && c.stickerLabels.length > 0
            ? `[สติกเกอร์:${c.stickerLabels.join(',')}]`
            : c.stickerUrls.length > 0
              ? '[สติกเกอร์]'
              : '';
        const img = c.mediaUrls.length > 0 ? `[รูป:${c.mediaUrls.length}]` : '';
        return `${c.authorName}:${(c.content || '').slice(0, 120)}${img}${stk}`;
      })
      .join(' / ')
  ).slice(0, 500);
}

function createAiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateBatchWithModel(
  ai: GoogleGenAI,
  model: string,
  items: BatchSentimentInput[]
): Promise<Map<string, SentimentAnalysisResult>> {
  const serializedItems = items
    .map((item, idx) => {
      const commentNote = buildCommentNote(item.comments || []);
      return `[${idx + 1}] id="${item.id}" | กลุ่ม="${item.groupName}"\nเนื้อหา: ${item.postContent.slice(0, 900)}${commentNote}`;
    })
    .join('\n\n---\n\n');

  const prompt = `วิเคราะห์ความรู้สึก (Sentiment) และสรุปใจความสำคัญของโพสต์และคอมเมนต์จาก Facebook ต่อไปนี้ทั้งหมด ${items.length} รายการ โดยคืนค่า JSON Array ให้ครบทุก id ตามที่ระบุ

เกณฑ์การประเมิน:
- Positive: ชื่นชม พอใจ แนะนำ รีวิวเชิงบวก ขอบคุณ
- Neutral: สอบถามข้อมูล เปรียบเทียบ ประกาศทั่วไป หรือความเห็นกลางๆ
- Negative: ร้องเรียน ไม่พอใจ สินค้าชำรุด ส่งช้า เตือนภัย หรือวิจารณ์เชิงลบ (พิจารณารวมถึงเสียงสะท้อนในคอมเมนต์)

รายการโพสต์:
${serializedItems}`;

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      systemInstruction:
        'คุณคือผู้เชี่ยวชาญวิเคราะห์ Social Listening ภาษาไทย ตอบเป็น JSON Array ตาม schema เท่านั้น ให้ครบทุก id ที่ส่งมา และสรุปใจความภาษาไทย (รวมประเด็นคอมเมนต์หากมี) ไม่เกิน 160 ตัวอักษรต่อรายการ',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: {
              type: Type.STRING,
              description: 'Exact id of the post from the input',
            },
            sentiment: {
              type: Type.STRING,
              description: 'One of Positive, Neutral, Negative',
            },
            confidence: {
              type: Type.INTEGER,
              description: 'Confidence score from 0 to 100',
            },
            summary: {
              type: Type.STRING,
              description: 'Concise Thai summary of the post and comments within 160 characters',
            },
          },
          required: ['id', 'sentiment', 'confidence', 'summary'],
        },
      },
    },
  });

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('Gemini API returned an empty response');
  }

  const cleanedJson = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const parsed = JSON.parse(cleanedJson) as Array<{
    id?: string;
    sentiment?: string;
    confidence?: number;
    summary?: string;
  }>;

  if (!Array.isArray(parsed)) {
    throw new Error('Gemini API returned invalid batch JSON structure');
  }

  const resultMap = new Map<string, SentimentAnalysisResult>();
  const inputMap = new Map(items.map((it) => [it.id, it]));

  for (const row of parsed) {
    const rowId = String(row.id || '').trim();
    const matchedInput = inputMap.get(rowId);
    if (!matchedInput) continue;

    const validSentiment: SentimentLabel =
      row.sentiment === 'Positive' || row.sentiment === 'Negative' || row.sentiment === 'Neutral'
        ? row.sentiment
        : 'Neutral';

    const confidence = Math.max(0, Math.min(100, Math.round(Number(row.confidence ?? 85))));
    const summary = String(row.summary || matchedInput.postContent.slice(0, 120)).trim();

    resultMap.set(rowId, {
      sentiment: validSentiment,
      confidence,
      summary,
    });
  }

  return resultMap;
}

export async function analyzePostsBatchWithGemini(
  items: BatchSentimentInput[],
  options?: { bypassCooldown?: boolean }
): Promise<Map<string, SentimentAnalysisResult>> {
  if (items.length === 0) return new Map();

  const apiKey = resolveGeminiApiKey();
  if (!apiKey) {
    throw new GeminiConfigError(
      'ยังไม่ได้ตั้งค่า GEMINI_API_KEY ใน Settings > Secrets (หรือ Environment Variables ของเซิร์ฟเวอร์)'
    );
  }

  const ai = createAiClient(apiKey);
  const now = Date.now();
  let lastQuotaError: GeminiQuotaError | null = null;
  let lastError: Error | null = null;

  for (const model of MODELS_PRIORITY) {
    const cooldownKey = getCooldownKey(apiKey, model);
    const cooldownEnd = modelCooldownUntil.get(cooldownKey) || 0;
    if (!options?.bypassCooldown && cooldownEnd > now) {
      const remainingSec = Math.max(1, Math.ceil((cooldownEnd - now) / 1000));
      lastQuotaError = new GeminiQuotaError(
        `โควตา ${model} เต็มชั่วคราว (รอรีเซ็ตอีก ${formatDurationThai(remainingSec)}) — หรือเลือก API Key แบบชำระเงินใน Settings > Secrets`,
        remainingSec,
        true
      );
      continue;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await generateBatchWithModel(ai, model, items.slice(0, 15));
        modelCooldownUntil.delete(cooldownKey);
        return res;
      } catch (err) {
        const info = extractGeminiErrorDetails(err);
        if (info.isQuota) {
          // Short RPM rate-limit (<10s) gets one exponential backoff retry; daily quota switches model immediately
          const retrySecs = info.retryAfterSeconds;
          if (!info.isDailyLimit && retrySecs !== null && retrySecs <= 10 && attempt === 0) {
            await new Promise((r) => setTimeout(r, (retrySecs + 1) * 1000));
            continue;
          }
          const cooldownSec = info.retryAfterSeconds
            ? Math.min(info.retryAfterSeconds, 60 * 60)
            : info.isDailyLimit
              ? 30 * 60
              : 60;
          modelCooldownUntil.set(cooldownKey, Date.now() + cooldownSec * 1000);
          lastQuotaError = new GeminiQuotaError(
            info.readableMessage,
            info.retryAfterSeconds,
            info.isDailyLimit
          );
          break; // try next model in priority list
        }

        // Transient 5xx or network retry
        if (attempt === 0 && (info.statusCode === null || info.statusCode >= 500)) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        lastError =
          info.statusCode === 403 || info.statusCode === 400
            ? new GeminiConfigError(info.readableMessage)
            : new Error(info.readableMessage);
        break;
      }
    }
  }

  if (lastQuotaError) throw lastQuotaError;
  throw lastError || new Error('ไม่สามารถเชื่อมต่อ Gemini API ได้');
}

export async function analyzePostSentimentWithGemini(
  postContent: string,
  groupName: string,
  comments: PostComment[] = []
): Promise<SentimentAnalysisResult> {
  const tempId = 'single-post';
  const map = await analyzePostsBatchWithGemini(
    [{ id: tempId, postContent, groupName, comments }],
    { bypassCooldown: true }
  );
  const res = map.get(tempId);
  if (!res) {
    throw new Error('Gemini API ไม่ได้ส่งผลลัพธ์กลับมาสำหรับโพสต์นี้');
  }
  return res;
}
