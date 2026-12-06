import type { FbPost, PostComment } from '../types.js';

export function parseNumericFbId(rawId: string | undefined | null): bigint | null {
  if (!rawId || typeof rawId !== 'string') return null;
  const clean = rawId.replace(/^r_/, '').trim();
  if (!/^\d{6,25}$/.test(clean)) return null;
  try {
    return BigInt(clean);
  } catch {
    return null;
  }
}

export function compareNumericFbIdsDesc(idA: string | undefined | null, idB: string | undefined | null): number {
  const a = parseNumericFbId(idA);
  const b = parseNumericFbId(idB);
  if (a !== null && b !== null && a !== b) {
    return b > a ? 1 : -1;
  }
  return 0;
}

export function compareCommentsTimelineDesc(a: PostComment, b: PostComment): number {
  const ta = Date.parse(a.createdAt || a.firstSeenAt || '') || 0;
  const tb = Date.parse(b.createdAt || b.firstSeenAt || '') || 0;
  const aPrec = Number(a.timestampPrecision) || (a.hasParsedTimestamp ? 2 : 0);
  const bPrec = Number(b.timestampPrecision) || (b.hasParsedTimestamp ? 2 : 0);
  if (aPrec <= 1 && bPrec <= 1 && Math.abs(tb - ta) <= 120000) {
    const idCmp = compareNumericFbIdsDesc(a.commentId, b.commentId);
    if (idCmp !== 0) return idCmp;
  }
  if (tb !== ta) return tb - ta;
  const idCmp = compareNumericFbIdsDesc(a.commentId, b.commentId);
  if (idCmp !== 0) return idCmp;
  const sa = Date.parse(a.firstSeenAt || a.createdAt || '') || 0;
  const sb = Date.parse(b.firstSeenAt || b.createdAt || '') || 0;
  return sb - sa;
}

export function comparePostsTimelineDesc(a: FbPost, b: FbPost): number {
  const ta = Date.parse(a.postedAt) || 0;
  const tb = Date.parse(b.postedAt) || 0;
  const aPrec = Number(a.timestampPrecision) || 2;
  const bPrec = Number(b.timestampPrecision) || 2;
  if (aPrec <= 1 && bPrec <= 1 && Math.abs(tb - ta) <= 120000) {
    const idCmp = compareNumericFbIdsDesc(a.postId, b.postId);
    if (idCmp !== 0) return idCmp;
  }
  if (tb !== ta) return tb - ta;
  const idCmp = compareNumericFbIdsDesc(a.postId, b.postId);
  if (idCmp !== 0) return idCmp;
  return (Date.parse(b.scrapedAt) || 0) - (Date.parse(a.scrapedAt) || 0);
}

export function isPlaceholderAuthorName(name: string | undefined | null): boolean {
  if (!name || typeof name !== 'string') return true;
  const t = name.trim();
  if (!t) return true;
  return (
    t === 'สมาชิกกลุ่ม/เพจ Facebook' ||
    t === 'ผู้แสดงความคิดเห็น' ||
    /ตัวบ่งชี้สถานะออนไลน์|กำลังใช้งาน|Active status|ติดตามกลับ|Follow back/i.test(t)
  );
}

export function stripFacebookBadgeNoise(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const badgeGroup =
    '(?:ตัวบ่งชี้สถานะออนไลน์กำลังใช้งาน|ตัวบ่งชี้สถานะออนไลน์|กำลังใช้งาน|Active status indicator|Active status|ติดตามกลับ|ติดตามแล้ว|กำลังติดตาม|Follow back|Following|ผู้มีส่วนร่วมดาวเด่น|ผู้มีส่วนร่วมยอดนิยม|ผู้มีส่วนร่วมหน้าใหม่|แฟนตัวยง|ผู้เขียน|ผู้ดูแลกลุ่ม|ผู้ดูแล|ผู้คุมกฎ|Top contributor|Rising contributor|New contributor|Top fan|Author|Admin|Moderator)';
  const leadRe = new RegExp(`^(?:${badgeGroup}\\s*[·•]?\\s*)+`, 'i');
  const trailRe = new RegExp(`(?:\\s*[·•]?\\s*${badgeGroup})+$`, 'i');
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(leadRe, '')
    .replace(trailRe, '')
    .trim();
}
