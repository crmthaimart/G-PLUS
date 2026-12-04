import * as XLSX from 'xlsx';
import type { FbPost } from '../types';

function mapPostRows(posts: FbPost[]) {
  return posts.map((p) => {
    const comments = p.comments || [];
    const commentSummary = comments
      .map((c) => {
        const mediaNote = c.mediaUrls.length > 0 ? ` [รูป ${c.mediaUrls.length}]` : '';
        const stickerNote =
          c.stickerUrls.length > 0
            ? ` [สติกเกอร์${c.stickerLabels && c.stickerLabels.length > 0 ? `: ${c.stickerLabels.join(', ')}` : ` ${c.stickerUrls.length}`}]`
            : '';
        return `${c.authorName}: ${c.content || ''}${mediaNote}${stickerNote}`.trim();
      })
      .join(' | ');

    return {
      'Post ID': p.postId,
      'ชื่อกลุ่ม/เพจ': p.groupName,
      'รหัสกลุ่ม/เพจ': p.groupId,
      'ประเภท':
        p.groupType === 'company' ? 'กลุ่ม/เพจของบริษัท' : p.groupType === 'competitor' ? 'กลุ่มคู่แข่ง' : 'กลุ่มชุมชนทั่วไป',
      'ผู้โพสต์ (Author)': p.authorName,
      'ลิงก์ผู้โพสต์': p.authorUrl,
      'เนื้อหาโพสต์': p.postContent,
      'จำนวนรูป/สื่อในโพสต์': p.mediaUrls.length,
      'จำนวนสติกเกอร์ในโพสต์': (p.stickerUrls || []).length,
      'คอมเมนต์ที่ดึงได้': comments.length,
      'รายละเอียดคอมเมนต์และสติกเกอร์': commentSummary,
      'สรุปโดย AI': p.aiSummary || '',
      'Sentiment': p.sentiment || 'Pending',
      'ความมั่นใจ (%)': p.sentimentConfidence ?? '',
      'Crisis Flag': p.isCrisis ? 'YES' : 'NO',
      'แท็กที่ตรวจพบ (Tags)': p.matchedTags.join(', '),
      'ถูกใจ (Likes)': p.engagementMetrics.likes,
      'ความคิดเห็น (Comments)': p.engagementMetrics.comments,
      'แชร์ (Shares)': p.engagementMetrics.shares,
      'วันเวลาที่โพสต์': new Date(p.postedAt).toLocaleString('th-TH'),
      'อัปเดตล่าสุด': new Date(p.lastMetricSyncAt).toLocaleString('th-TH'),
      'ลิงก์โพสต์ต้นทาง': p.postUrl,
    };
  });
}

export function exportPostsToExcel(posts: FbPost[]) {
  const rows = mapPostRows(posts);
  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'G-PLUS Posts');
  const dateTag = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(workbook, `g-plus-posts-${dateTag}.xlsx`);
}

export function exportPostsToCsv(posts: FbPost[]) {
  const rows = mapPostRows(posts);
  if (rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const escapeCell = (val: unknown) => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => headers.map((h) => escapeCell((r as Record<string, unknown>)[h])).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `g-plus-posts-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
