import React, { useState } from 'react';
import { BookOpen, Check, Copy, Database, Layers, Server } from 'lucide-react';

const SQL_SCHEMA = `-- G-PLUS Relational Database Schema (PostgreSQL / SQLite Compatible)
CREATE TABLE users (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(180) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'viewer')),
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL,
  last_login_at TIMESTAMP
);

CREATE TABLE role_permissions (
  role VARCHAR(20) NOT NULL,
  menu_key VARCHAR(40) NOT NULL,
  permission_level VARCHAR(16) NOT NULL CHECK (permission_level IN ('edit', 'view', 'hidden')),
  PRIMARY KEY (role, menu_key)
);

CREATE TABLE fb_groups (
  id VARCHAR(36) PRIMARY KEY,
  group_id VARCHAR(120) UNIQUE NOT NULL,
  name VARCHAR(255) NOT NULL,
  url TEXT NOT NULL,
  group_type VARCHAR(24) NOT NULL CHECK (group_type IN ('company', 'competitor', 'community')),
  privacy VARCHAR(16) NOT NULL CHECK (privacy IN ('public', 'private')),
  status VARCHAR(16) NOT NULL CHECK (status IN ('active', 'inactive')),
  frequency_minutes INTEGER NOT NULL CHECK (frequency_minutes IN (15, 30, 60)),
  last_scraped_at TIMESTAMP,
  last_run_status VARCHAR(16) DEFAULT 'idle',
  last_error TEXT,
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE fb_posts (
  id VARCHAR(36) PRIMARY KEY,
  post_id VARCHAR(120) UNIQUE NOT NULL,
  group_id VARCHAR(120) NOT NULL REFERENCES fb_groups(group_id),
  group_name VARCHAR(255) NOT NULL,
  author_name VARCHAR(160) NOT NULL,
  author_url TEXT,
  post_content TEXT NOT NULL,
  media_urls_json TEXT NOT NULL DEFAULT '[]',
  sticker_urls_json TEXT NOT NULL DEFAULT '[]',
  sticker_labels_json TEXT NOT NULL DEFAULT '[]',
  post_url TEXT NOT NULL,
  posted_at TIMESTAMP NOT NULL,
  scraped_at TIMESTAMP NOT NULL,
  last_metric_sync_at TIMESTAMP NOT NULL,
  likes_count INTEGER NOT NULL DEFAULT 0,
  comments_count INTEGER NOT NULL DEFAULT 0,
  shares_count INTEGER NOT NULL DEFAULT 0,
  sentiment VARCHAR(16) CHECK (sentiment IN ('Positive', 'Neutral', 'Negative')),
  sentiment_confidence INTEGER,
  ai_summary TEXT,
  is_crisis BOOLEAN NOT NULL DEFAULT FALSE,
  alert_dispatched BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE post_comments (
  id VARCHAR(36) PRIMARY KEY,
  comment_id VARCHAR(160) NOT NULL,
  post_id VARCHAR(120) NOT NULL REFERENCES fb_posts(post_id) ON DELETE CASCADE,
  author_name VARCHAR(160) NOT NULL,
  author_url TEXT,
  content TEXT NOT NULL DEFAULT '',
  media_urls_json TEXT NOT NULL DEFAULT '[]',
  sticker_urls_json TEXT NOT NULL DEFAULT '[]',
  sticker_labels_json TEXT NOT NULL DEFAULT '[]',
  created_at VARCHAR(120),
  UNIQUE (post_id, comment_id)
);

CREATE TABLE keywords (
  id VARCHAR(36) PRIMARY KEY,
  keyword VARCHAR(120) NOT NULL,
  tag_label VARCHAR(120) NOT NULL,
  category VARCHAR(24) NOT NULL CHECK (category IN ('brand', 'product', 'complaint', 'crisis')),
  is_crisis BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE post_tags (
  post_id VARCHAR(120) NOT NULL REFERENCES fb_posts(post_id) ON DELETE CASCADE,
  keyword_id VARCHAR(36) NOT NULL REFERENCES keywords(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, keyword_id)
);

CREATE TABLE alert_channels (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  channel_type VARCHAR(24) NOT NULL CHECK (channel_type IN ('line_oa', 'line_notify', 'slack', 'lark', 'email_webhook')),
  webhook_url TEXT NOT NULL,
  auth_token_encrypted TEXT,
  target_id VARCHAR(180),
  trigger_on_negative BOOLEAN DEFAULT TRUE,
  trigger_on_crisis_keyword BOOLEAN DEFAULT TRUE,
  trigger_on_pipeline_failure BOOLEAN DEFAULT TRUE,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE alert_logs (
  id VARCHAR(36) PRIMARY KEY,
  channel_id VARCHAR(36) NOT NULL REFERENCES alert_channels(id),
  trigger_type VARCHAR(32) NOT NULL,
  group_name VARCHAR(255) NOT NULL,
  post_id VARCHAR(120),
  post_url TEXT,
  sentiment VARCHAR(16),
  summary TEXT NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 1,
  response_code INTEGER,
  error_message TEXT,
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE ingestion_runs (
  id VARCHAR(36) PRIMARY KEY,
  source VARCHAR(32) NOT NULL,
  group_id VARCHAR(120) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('success', 'failed')),
  posts_found INTEGER NOT NULL DEFAULT 0,
  posts_inserted INTEGER NOT NULL DEFAULT 0,
  posts_updated INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 1,
  error_message TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL
);`;

export function DocsView() {
  const [tab, setTab] = useState<'er' | 'sql' | 'deploy' | 'manual' | 'budget'>('er');
  const [copied, setCopied] = useState(false);

  const copySql = async () => {
    try {
      await navigator.clipboard.writeText(SQL_SCHEMA);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore blocked clipboard in restricted browser frames
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
        {[
          { id: 'er', label: 'ER Diagram', icon: Layers },
          { id: 'sql', label: 'Database Schema (SQL)', icon: Database },
          { id: 'deploy', label: 'Deployment Guide', icon: Server },
          { id: 'manual', label: 'คู่มือผู้ดูแลระบบ', icon: BookOpen },
          { id: 'budget', label: 'แผนงานและงบประมาณ', icon: BookOpen },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id as typeof tab)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === item.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {tab === 'er' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Entity-Relationship Diagram (G-PLUS Architecture)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              แสดงความสัมพันธ์ระหว่างกลุ่มเป้าหมาย โพสต์ที่ดึงจาก Chrome Extension คำสำคัญ การแจ้งเตือน และระบบสิทธิ์ RBAC
            </p>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg bg-slate-50 p-4">
            <svg viewBox="0 0 980 470" className="w-full min-w-[820px] h-auto font-sans">
              <defs>
                <marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M0,0 L8,4 L0,8 Z" fill="#64748b" />
                </marker>
              </defs>

              {/* Connecting Lines */}
              <path d="M240 95 L320 95" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#arrow)" />
              <path d="M560 95 L660 95" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#arrow)" />
              <path d="M130 165 L130 245" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#arrow)" />
              <path d="M440 240 L440 285" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#arrow)" />
              <path d="M560 340 L660 340" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#arrow)" />
              <path d="M240 340 L320 340" stroke="#64748b" strokeWidth="1.5" markerEnd="url(#arrow)" />

              {/* fb_groups */}
              <g transform="translate(20, 30)">
                <rect width="220" height="135" rx="8" fill="#ffffff" stroke="#cbd5e1" />
                <rect width="220" height="28" rx="8" fill="#0f172a" />
                <text x="12" y="19" fill="#ffffff" fontSize="12" fontWeight="600">fb_groups</text>
                <text x="12" y="48" fill="#0f172a" fontSize="11" fontFamily="monospace">PK id, UK group_id</text>
                <text x="12" y="66" fill="#475569" fontSize="11">name, url, group_type</text>
                <text x="12" y="84" fill="#475569" fontSize="11">privacy (public/private)</text>
                <text x="12" y="102" fill="#475569" fontSize="11">status, frequency_minutes</text>
                <text x="12" y="120" fill="#475569" fontSize="11">last_scraped_at, last_error</text>
              </g>

              {/* fb_posts */}
              <g transform="translate(320, 20)">
                <rect width="240" height="225" rx="8" fill="#ffffff" stroke="#cbd5e1" />
                <rect width="240" height="28" rx="8" fill="#1d4ed8" />
                <text x="12" y="19" fill="#ffffff" fontSize="12" fontWeight="600">fb_posts</text>
                <text x="12" y="48" fill="#0f172a" fontSize="11" fontFamily="monospace">PK id, UK post_id</text>
                <text x="12" y="66" fill="#0f172a" fontSize="11" fontFamily="monospace">FK group_id</text>
                <text x="12" y="84" fill="#475569" fontSize="11">author_name, author_url</text>
                <text x="12" y="102" fill="#475569" fontSize="11">post_content, media_urls, sticker_urls</text>
                <text x="12" y="120" fill="#475569" fontSize="11">post_url, posted_at</text>
                <text x="12" y="138" fill="#475569" fontSize="11">likes, comments, shares</text>
                <text x="12" y="156" fill="#475569" fontSize="11">last_metric_sync_at (24h)</text>
                <text x="12" y="174" fill="#475569" fontSize="11">sentiment, confidence</text>
                <text x="12" y="192" fill="#475569" fontSize="11">ai_summary, is_crisis</text>
                <text x="12" y="210" fill="#1d4ed8" fontSize="11">1:N -&gt; post_comments (media/stickers)</text>
              </g>

              {/* keywords & post_tags */}
              <g transform="translate(660, 30)">
                <rect width="290" height="150" rx="8" fill="#ffffff" stroke="#cbd5e1" />
                <rect width="290" height="28" rx="8" fill="#0f172a" />
                <text x="12" y="19" fill="#ffffff" fontSize="12" fontWeight="600">keywords &amp; post_tags</text>
                <text x="12" y="48" fill="#0f172a" fontSize="11" fontFamily="monospace">PK id, keyword, tag_label</text>
                <text x="12" y="66" fill="#475569" fontSize="11">category (brand/product/crisis)</text>
                <text x="12" y="84" fill="#475569" fontSize="11">is_crisis, is_active</text>
                <line x1="12" y1="98" x2="278" y2="98" stroke="#e2e8f0" />
                <text x="12" y="116" fill="#0f172a" fontSize="11" fontFamily="monospace">post_tags (FK post_id, keyword_id)</text>
                <text x="12" y="134" fill="#475569" fontSize="11">Many-to-Many Auto-Tagging</text>
              </g>

              {/* ingestion_runs */}
              <g transform="translate(20, 245)">
                <rect width="220" height="145" rx="8" fill="#ffffff" stroke="#cbd5e1" />
                <rect width="220" height="28" rx="8" fill="#334155" />
                <text x="12" y="19" fill="#ffffff" fontSize="12" fontWeight="600">ingestion_runs</text>
                <text x="12" y="48" fill="#0f172a" fontSize="11" fontFamily="monospace">PK id, FK group_id</text>
                <text x="12" y="66" fill="#475569" fontSize="11">source (chrome_extension)</text>
                <text x="12" y="84" fill="#475569" fontSize="11">status (success / failed)</text>
                <text x="12" y="102" fill="#475569" fontSize="11">posts_inserted, posts_updated</text>
                <text x="12" y="120" fill="#475569" fontSize="11">attempts (retry), error_message</text>
              </g>

              {/* alert_channels & logs */}
              <g transform="translate(320, 285)">
                <rect width="240" height="150" rx="8" fill="#ffffff" stroke="#cbd5e1" />
                <rect width="240" height="28" rx="8" fill="#b91c1c" />
                <text x="12" y="19" fill="#ffffff" fontSize="12" fontWeight="600">alert_channels &amp; alert_logs</text>
                <text x="12" y="48" fill="#0f172a" fontSize="11" fontFamily="monospace">PK id, channel_type</text>
                <text x="12" y="66" fill="#475569" fontSize="11">line_oa / line_notify / slack / lark / email</text>
                <text x="12" y="84" fill="#475569" fontSize="11">trigger_negative, trigger_crisis</text>
                <text x="12" y="102" fill="#475569" fontSize="11">trigger_pipeline_failure</text>
                <text x="12" y="120" fill="#475569" fontSize="11">log: status, attempts, post_url</text>
              </g>

              {/* users & role_permissions */}
              <g transform="translate(660, 265)">
                <rect width="290" height="170" rx="8" fill="#ffffff" stroke="#cbd5e1" />
                <rect width="290" height="28" rx="8" fill="#0f172a" />
                <text x="12" y="19" fill="#ffffff" fontSize="12" fontWeight="600">users &amp; role_permissions</text>
                <text x="12" y="48" fill="#0f172a" fontSize="11" fontFamily="monospace">PK id, email, password_hash</text>
                <text x="12" y="66" fill="#475569" fontSize="11">role (admin / viewer), is_active</text>
                <line x1="12" y1="82" x2="278" y2="82" stroke="#e2e8f0" />
                <text x="12" y="102" fill="#0f172a" fontSize="11" fontFamily="monospace">role_permissions (role, menu_key)</text>
                <text x="12" y="122" fill="#475569" fontSize="11">permission_level: edit | view | hidden</text>
                <text x="12" y="142" fill="#475569" fontSize="11">Enforced in UI &amp; Express API</text>
              </g>
            </svg>
          </div>
        </div>
      )}

      {tab === 'sql' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              SQL Database Schema (PostgreSQL / SQLite DDL)
            </h2>
            <button
              onClick={copySql}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'คัดลอกแล้ว' : 'คัดลอก SQL'}</span>
            </button>
          </div>
          <pre className="p-5 text-xs font-mono bg-slate-950 text-slate-100 overflow-x-auto leading-relaxed max-h-[540px]">
            <code>{SQL_SCHEMA}</code>
          </pre>
        </div>
      )}

      {tab === 'deploy' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5 text-sm text-slate-700 leading-relaxed">
          <h2 className="text-base font-bold text-slate-900">คู่มือการติดตั้งและ Deploy ระบบ G-PLUS</h2>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">1. โครงสร้างระบบ (Full-Stack Architecture)</h3>
            <ul className="list-disc pl-5 space-y-1 text-xs">
              <li>Frontend: React 19 + TypeScript + Tailwind CSS v4 + SheetJS (Export Excel/CSV)</li>
              <li>Backend &amp; Pipeline: Node.js + Express + Gemini AI SDK (@google/genai) + Atomic Persistent Store</li>
              <li>Data Collector: Chrome Extension Manifest V3 (ทำงานฟรีในเบราว์เซอร์ รองรับทั้งกลุ่มปิดและกลุ่มสาธารณะ)</li>
            </ul>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">2. การตั้งค่า Environment Variables</h3>
            <pre className="p-3 bg-slate-950 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto">
{`GEMINI_API_KEY="your-gemini-api-key"
APP_URL="https://your-gplus-domain.com"
GPLUS_ADMIN_PASSCODE="optional-initial-passcode"
GPLUS_SESSION_SECRET="random-64-char-hex-secret"`}
            </pre>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">3. คำสั่ง Build และรัน Production</h3>
            <pre className="p-3 bg-slate-950 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto">
{`npm install
npm run build
NODE_ENV=production npm start`}
            </pre>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">4. การติดตั้ง Chrome Extension (สำหรับทีมงาน)</h3>
            <ol className="list-decimal pl-5 space-y-1 text-xs">
              <li>เปิดเมนู Chrome Extension &amp; Pipeline แล้วกดปุ่ม &quot;ดาวน์โหลด Chrome Extension (.zip)&quot;</li>
              <li>แตกไฟล์ ZIP ลงในเครื่องที่เปิดบัญชี Facebook (แนะนำให้ใช้บัญชีบอทแยกจากบัญชี Admin หลัก)</li>
              <li>เปิด Chrome แล้วไปที่ <span className="font-mono">chrome://extensions</span> จากนั้นเปิด Developer mode</li>
              <li>กด Load unpacked แล้วเลือกโฟลเดอร์ที่แตกไฟล์ไว้ Extension จะตั้งค่า Server URL และ Token ให้อัตโนมัติ</li>
            </ol>
          </div>
        </div>
      )}

      {tab === 'manual' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5 text-sm text-slate-700 leading-relaxed">
          <h2 className="text-base font-bold text-slate-900">คู่มือการใช้งานสำหรับผู้ดูแลระบบ (Admin User Manual)</h2>

          <div className="space-y-2 text-xs">
            <h3 className="text-sm font-semibold text-slate-900">1. การเพิ่มและจัดการกลุ่ม Facebook</h3>
            <p>
              ไปที่เมนู <strong>จัดการกลุ่มเป้าหมาย</strong> สามารถวาง URL ของกลุ่ม Facebook หรือ Group ID ได้ทันที
              เลือกว่าเป็น <em>กลุ่มของบริษัท / กลุ่มคู่แข่ง / กลุ่มชุมชนทั่วไป</em> และระบุว่าเป็นกลุ่มสาธารณะหรือกลุ่มปิด
              รวมถึงเลือกความถี่การดึงข้อมูล (15 / 30 / 60 นาที) และเปิด-ปิดสถานะ Active/Inactive ได้ตลอดเวลา
            </p>
          </div>

          <div className="space-y-2 text-xs">
            <h3 className="text-sm font-semibold text-slate-900">2. การตั้งค่าคำสำคัญ (Keywords) และ AI Sentiment</h3>
            <p>
              เมื่อ Chrome Extension ส่งโพสต์เข้ามา ระบบจะตรวจสอบคำสำคัญจากเมนู <strong>คำสำคัญและกฎ AI</strong> เพื่อติดป้ายกำกับ (Tag) อัตโนมัติ
              และส่งเนื้อหาให้ Gemini AI ประเมินความรู้สึก (Positive / Neutral / Negative) พร้อมสรุปข้อความภาษาไทย
            </p>
          </div>

          <div className="space-y-2 text-xs">
            <h3 className="text-sm font-semibold text-slate-900">3. การแจ้งเตือน Real-time Alert และ Retry</h3>
            <p>
              ไปที่เมนู <strong>ระบบแจ้งเตือน</strong> เพื่อผูก LINE OA, LINE Notify, Slack หรือ Email Webhook
              ระบบจะส่งแจ้งเตือนทันทีเมื่อพบโพสต์เชิงลบ คีย์เวิร์ดวิกฤต หรือเมื่อการดึงข้อมูลล้มเหลวครบตามจำนวน Retry ที่ตั้งไว้
            </p>
          </div>

          <div className="space-y-2 text-xs">
            <h3 className="text-sm font-semibold text-slate-900">4. การควบคุมสิทธิ์ผู้ใช้และซ่อนเมนู (RBAC)</h3>
            <p>
              ในเมนู <strong>ผู้ใช้งานและสิทธิ์ (RBAC)</strong> Admin สามารถกำหนดสิทธิ์ของระดับ Viewer และ Admin แยกทีละเมนูได้ว่า
              จะให้ <em>แก้ไขได้ (Edit)</em>, <em>ดูได้อย่างเดียว (View Only)</em> หรือ <em>ปิดเมนูไม่ให้เห็น (Hidden)</em>
            </p>
          </div>
        </div>
      )}

      {tab === 'budget' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">
              ประเมินระยะเวลาและโครงสร้างการส่งมอบโครงการ (Project Timeline &amp; Effort)
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 font-medium text-slate-600">
                  <th className="py-3 px-4">ระยะงาน (Phase)</th>
                  <th className="py-3 px-4">ขอบเขตงานหลัก</th>
                  <th className="py-3 px-4">ทีมขนาดเล็ก (1-2 คน)</th>
                  <th className="py-3 px-4">ทีมมาตรฐาน (3-4 คน)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                <tr>
                  <td className="py-3 px-4 font-semibold text-slate-900">Phase 1: Core &amp; DB</td>
                  <td className="py-3 px-4 text-slate-700">ออกแบบ Schema, Auth, RBAC และ API จัดการกลุ่ม</td>
                  <td className="py-3 px-4 font-mono tabular-nums">1 สัปดาห์</td>
                  <td className="py-3 px-4 font-mono tabular-nums">3-4 วัน</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-slate-900">Phase 2: Chrome Extension</td>
                  <td className="py-3 px-4 text-slate-700">Manifest V3 Scraper (Public/Private), Scheduler, 24h Sync &amp; Retry</td>
                  <td className="py-3 px-4 font-mono tabular-nums">1.5 สัปดาห์</td>
                  <td className="py-3 px-4 font-mono tabular-nums">1 สัปดาห์</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-slate-900">Phase 3: AI &amp; Alerts</td>
                  <td className="py-3 px-4 text-slate-700">Gemini Sentiment API, Keyword Tagging, LINE/Slack/Email Alerts</td>
                  <td className="py-3 px-4 font-mono tabular-nums">1 สัปดาห์</td>
                  <td className="py-3 px-4 font-mono tabular-nums">4 วัน</td>
                </tr>
                <tr>
                  <td className="py-3 px-4 font-semibold text-slate-900">Phase 4: Dashboard &amp; QA</td>
                  <td className="py-3 px-4 text-slate-700">Dashboard Filter, Excel/CSV Export, เอกสาร และทดสอบระบบ</td>
                  <td className="py-3 px-4 font-mono tabular-nums">1 สัปดาห์</td>
                  <td className="py-3 px-4 font-mono tabular-nums">4 วัน</td>
                </tr>
                <tr className="bg-slate-50 font-semibold">
                  <td className="py-3 px-4 text-slate-900">รวมระยะเวลาทั้งหมด</td>
                  <td className="py-3 px-4 text-slate-700">ต้นทุน Scraping รายเดือน: 0 บาท (ใช้ Chrome Extension ฟรี)</td>
                  <td className="py-3 px-4 font-mono tabular-nums text-blue-700">4.5 สัปดาห์</td>
                  <td className="py-3 px-4 font-mono tabular-nums text-blue-700">2.5 สัปดาห์</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
