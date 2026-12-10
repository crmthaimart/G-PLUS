export interface ParsedMediaDisplay {
  cleanUrl: string;
  isJunk: boolean;
  isSprite: boolean;
  cols: number;
  rows: number;
  wClass: string;
  hClass: string;
}

const SPRITE_W_CLASSES: Record<number, string> = {
  1: 'w-full',
  2: 'w-[200%]',
  3: 'w-[300%]',
  4: 'w-[400%]',
  5: 'w-[500%]',
  6: 'w-[600%]',
  7: 'w-[700%]',
  8: 'w-[800%]',
  9: 'w-[900%]',
  10: 'w-[1000%]',
  11: 'w-[1100%]',
  12: 'w-[1200%]',
};

const SPRITE_H_CLASSES: Record<number, string> = {
  1: 'h-full',
  2: 'h-[200%]',
  3: 'h-[300%]',
  4: 'h-[400%]',
  5: 'h-[500%]',
  6: 'h-[600%]',
  7: 'h-[700%]',
  8: 'h-[800%]',
  9: 'h-[900%]',
  10: 'h-[1000%]',
  11: 'h-[1100%]',
  12: 'h-[1200%]',
};

export function isJunkMediaUrl(rawUrl: string): boolean {
  const clean = String(rawUrl || '').split('#')[0].trim().toLowerCase();
  if (!clean || (!clean.startsWith('http://') && !clean.startsWith('https://'))) return true;
  if (clean.includes('/rsrc.php/')) return true;
  if (clean.includes('emoji.php') || clean.includes('/images/emoji')) return true;
  if (clean.includes('/reaction/') || clean.includes('/reactions/')) return true;
  if (!clean.includes('/t39.1997-6/') && !clean.includes('/stickers/')) {
    if (
      /(?:^|[/_?&])(?:p|s)(?:16|20|24|28|32|36|40|48|50|56|60)x(?:16|20|24|28|32|36|40|48|50|56|60)(?:[/_&.?]|$)/i.test(
        clean
      )
    ) {
      return true;
    }
    if (/\/c\d+\.\d+\.(?:24|28|32|36|40|48|50|56|60)\.\d+\//i.test(clean)) {
      return true;
    }
  }
  return false;
}

export function filterDisplayMediaUrls(urls: string[] | undefined): string[] {
  if (!Array.isArray(urls)) return [];
  return urls.filter((u) => typeof u === 'string' && !isJunkMediaUrl(u));
}

export function parseMediaDisplayUrl(rawUrl: string): ParsedMediaDisplay {
  const raw = String(rawUrl || '').trim();
  const hashIdx = raw.indexOf('#gplus_frame=');
  const cleanUrl = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const isJunk = isJunkMediaUrl(cleanUrl);
  let cols = 1;
  let rows = 1;
  if (hashIdx >= 0) {
    const frag = raw.slice(hashIdx + '#gplus_frame='.length);
    const m = frag.match(/^(\d{1,2})x(\d{1,2})/);
    if (m) {
      cols = Math.max(1, Math.min(12, parseInt(m[1], 10) || 1));
      rows = Math.max(1, Math.min(12, parseInt(m[2], 10) || 1));
    }
  }
  const isSprite = cols >= 2 || rows >= 2;
  return {
    cleanUrl,
    isJunk,
    isSprite,
    cols,
    rows,
    wClass: SPRITE_W_CLASSES[cols] || 'w-full',
    hClass: SPRITE_H_CLASSES[rows] || 'h-full',
  };
}
