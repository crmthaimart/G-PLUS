import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  AlertChannelConfig,
  AlertLog,
  FbGroup,
  FbPost,
  IngestionRun,
  KeywordRule,
  PipelineSettings,
  RolePermissionMap,
  UserAccount,
  UserRole,
} from '../src/types.ts';

export interface StoredUser extends UserAccount {
  passwordHash: string;
}

export interface GPlusDatabase {
  users: StoredUser[];
  rolePermissions: Record<UserRole, RolePermissionMap>;
  groups: FbGroup[];
  posts: FbPost[];
  keywords: KeywordRule[];
  alertChannels: AlertChannelConfig[];
  alertLogs: AlertLog[];
  ingestionRuns: IngestionRun[];
  settings: PipelineSettings;
}

const SEED_DATA_DIR = path.resolve(process.cwd(), 'data');
const SEED_DB_FILE = path.join(SEED_DATA_DIR, 'gplus-db.json');
const TMP_DATA_DIR = path.join('/tmp', 'gplus-data');
const TMP_DB_FILE = path.join(TMP_DATA_DIR, 'gplus-db.json');

const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME
);

let activeDataDir = IS_SERVERLESS ? TMP_DATA_DIR : SEED_DATA_DIR;
let activeDbFile = IS_SERVERLESS ? TMP_DB_FILE : SEED_DB_FILE;

export const DEFAULT_ROLE_PERMISSIONS: Record<UserRole, RolePermissionMap> = {
  admin: {
    dashboard: 'edit',
    groups: 'edit',
    keywords: 'edit',
    alerts: 'edit',
    extension: 'edit',
    docs: 'edit',
    users: 'edit',
  },
  viewer: {
    dashboard: 'view',
    groups: 'view',
    keywords: 'view',
    alerts: 'view',
    extension: 'hidden',
    docs: 'view',
    users: 'hidden',
  },
};

function createInitialDatabase(): GPlusDatabase {
  const createdAt = new Date().toISOString();

  const initialGroups: FbGroup[] = [
    {
      id: 'grp-772038022637456',
      groupId: '772038022637456',
      name: 'เสียงจากผู้ค้าไทยมาร์ท',
      url: 'https://www.facebook.com/groups/772038022637456',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1414474346845849',
      groupId: '1414474346845849',
      name: 'thaimart.com',
      url: 'https://www.facebook.com/groups/1414474346845849',
      sourceKind: 'group',
      type: 'company',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-931119389669982',
      groupId: '931119389669982',
      name: 'ผู้เสียหายจากแพลตฟอร์ม',
      url: 'https://www.facebook.com/groups/931119389669982',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-sellerthailand',
      groupId: 'sellerthailand',
      name: 'Shopee & Lazada & TikTok Sellers Thailand กลุ่มแลกเปลี่ยนความรู้',
      url: 'https://www.facebook.com/groups/sellerthailand',
      sourceKind: 'group',
      type: 'competitor',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1381882353815658',
      groupId: '1381882353815658',
      name: 'แพลตฟอร์มไทย ShopChill / Amaze / Thaimart / NexGen / Pantip / JY Mall',
      url: 'https://www.facebook.com/groups/1381882353815658',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1597189721822089',
      groupId: '1597189721822089',
      name: 'Thaimart ไทยมาร์ท แชร์ประสบการณ์ แลกเปลี่ยนความรู้ทั่วไป',
      url: 'https://www.facebook.com/groups/1597189721822089/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-thaimart-th',
      groupId: 'thaimart.th',
      name: 'Thaimart',
      url: 'https://www.facebook.com/groups/thaimart.th',
      sourceKind: 'group',
      type: 'company',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-2464050114104287',
      groupId: '2464050114104287',
      name: 'ขายของ Thaimart community Thailand แลกเปลี่ยนความรู้',
      url: 'https://www.facebook.com/groups/2464050114104287',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-thaimartsellertalk',
      groupId: 'thaimartsellertalk',
      name: 'Thaimart-Seller พูดคุย',
      url: 'https://www.facebook.com/groups/thaimartsellertalk/?sorting_setting=CHRONOLOGICAL',
      sourceKind: 'group',
      type: 'company',
      privacy: 'private',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1581494433545183',
      groupId: '1581494433545183',
      name: 'Thaimart รวมร้านค้า และมารีวิวกัน',
      url: 'https://www.facebook.com/groups/1581494433545183/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-990398100718887',
      groupId: '990398100718887',
      name: 'พ่อค้าแม่ค้า Thaimart.com ปรึกษาหารือ แนะนำ',
      url: 'https://www.facebook.com/groups/990398100718887/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-4529199307358028',
      groupId: '4529199307358028',
      name: 'Thaimart ซื้อ-ขาย-เเลกเปลี่ยนความรู้-Marketplace ไทยมาร์ท',
      url: 'https://www.facebook.com/groups/4529199307358028/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-2517033428739052',
      groupId: '2517033428739052',
      name: 'Thaimart แลกเปลี่ยนความรู้',
      url: 'https://www.facebook.com/groups/2517033428739052/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1005356492065240',
      groupId: '1005356492065240',
      name: 'Thaimart รวมพลังพ่อค้าแม่ค้า เติบโตไปด้วยกันกับThaimart',
      url: 'https://www.facebook.com/groups/1005356492065240/',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1556778589796251',
      groupId: '1556778589796251',
      name: 'ไทยมาร์ท-ฝากร้านคนไทยด้วยกัน',
      url: 'https://www.facebook.com/groups/1556778589796251',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-1136374959088577',
      groupId: '1136374959088577',
      name: 'ครีเอเตอร์ Thaimart Affiliate รวมพลังแชร์สินค้า',
      url: 'https://www.facebook.com/groups/1136374959088577',
      sourceKind: 'group',
      type: 'company',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 30,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-2517172171977640',
      groupId: '2517172171977640',
      name: 'Shopee Affiliate Thailand (Official)',
      url: 'https://www.facebook.com/groups/2517172171977640',
      sourceKind: 'group',
      type: 'competitor',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 60,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'grp-903337637114940',
      groupId: '903337637114940',
      name: 'ร้านของชำ ร้านโชห่วย ร้านสะดวกซื้อ ปลีก และ ส่งทั่วไทย',
      url: 'https://www.facebook.com/groups/903337637114940',
      sourceKind: 'group',
      type: 'community',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 60,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
    {
      id: 'page-61576477196674',
      groupId: '61576477196674',
      name: 'เพจพี่นอท',
      url: 'https://www.facebook.com/profile.php?id=61576477196674',
      sourceKind: 'page',
      type: 'company',
      privacy: 'public',
      status: 'active',
      frequencyMinutes: 15,
      lastScrapedAt: null,
      lastRunStatus: 'idle',
      lastError: null,
      createdAt,
    },
  ];

  const initialKeywords: KeywordRule[] = [
    {
      id: 'kw-thaimart',
      keyword: 'Thaimart',
      tagLabel: 'แบรนด์ Thaimart',
      category: 'brand',
      isCrisis: false,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-thaimart-th',
      keyword: 'ไทยมาร์ท',
      tagLabel: 'แบรนด์ไทยมาร์ท',
      category: 'brand',
      isCrisis: false,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-not',
      keyword: 'พี่นอท',
      tagLabel: 'ผู้บริหาร / พี่นอท',
      category: 'brand',
      isCrisis: false,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-affiliate',
      keyword: 'Affiliate',
      tagLabel: 'Thaimart Affiliate',
      category: 'product',
      isCrisis: false,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-victim',
      keyword: 'ผู้เสียหาย',
      tagLabel: 'ประเด็นร้องเรียน / ผู้เสียหาย',
      category: 'crisis',
      isCrisis: true,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-scam',
      keyword: 'โกง',
      tagLabel: 'ความเสี่ยงภาพลักษณ์',
      category: 'crisis',
      isCrisis: true,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-delay',
      keyword: 'ส่งช้า',
      tagLabel: 'ร้องเรียนการจัดส่ง',
      category: 'complaint',
      isCrisis: true,
      isActive: true,
      createdAt,
    },
    {
      id: 'kw-withdraw',
      keyword: 'ถอนเงิน',
      tagLabel: 'ระบบการเงิน / ถอนเงิน',
      category: 'complaint',
      isCrisis: true,
      isActive: true,
      createdAt,
    },
  ];

  return {
    users: [],
    rolePermissions: structuredClone(DEFAULT_ROLE_PERMISSIONS),
    groups: initialGroups,
    posts: [],
    keywords: initialKeywords,
    alertChannels: [],
    alertLogs: [],
    ingestionRuns: [],
    settings: {
      globalFrequencyMinutes: 15,
      engagementUpdateWindowHours: 24,
      maxRetries: 3,
      historyDays: 15,
      extensionToken: crypto.randomBytes(24).toString('hex'),
    },
  };
}

let cachedDb: GPlusDatabase | null = null;

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function hydrateParsedDb(parsed: Partial<GPlusDatabase>): GPlusDatabase {
  const initial = createInitialDatabase();
  return {
    ...initial,
    ...parsed,
    rolePermissions: {
      admin: {
        ...DEFAULT_ROLE_PERMISSIONS.admin,
        ...(parsed.rolePermissions?.admin ?? {}),
        users: 'edit',
      },
      viewer: {
        ...DEFAULT_ROLE_PERMISSIONS.viewer,
        ...(parsed.rolePermissions?.viewer ?? {}),
      },
    },
    settings: {
      ...initial.settings,
      ...(parsed.settings ?? {}),
    },
  };
}

export function loadDb(): GPlusDatabase {
  if (cachedDb) {
    return cachedDb;
  }

  if (fs.existsSync(activeDbFile)) {
    try {
      const raw = fs.readFileSync(activeDbFile, 'utf8');
      cachedDb = hydrateParsedDb(JSON.parse(raw) as Partial<GPlusDatabase>);
      return cachedDb;
    } catch {
      // Fallback if file corrupted
    }
  }

  if (activeDbFile !== SEED_DB_FILE && fs.existsSync(SEED_DB_FILE)) {
    try {
      const raw = fs.readFileSync(SEED_DB_FILE, 'utf8');
      cachedDb = hydrateParsedDb(JSON.parse(raw) as Partial<GPlusDatabase>);
      saveDb(cachedDb);
      return cachedDb;
    } catch {
      // Fallback to fresh initial DB
    }
  }

  cachedDb = createInitialDatabase();
  saveDb(cachedDb);
  return cachedDb;
}

function writeDbTo(dir: string, filePath: string, db: GPlusDatabase): void {
  ensureDir(dir);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function saveDb(db: GPlusDatabase): void {
  cachedDb = db;
  try {
    writeDbTo(activeDataDir, activeDbFile, db);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (
      activeDataDir !== TMP_DATA_DIR &&
      (code === 'EROFS' || code === 'EACCES' || code === 'EPERM')
    ) {
      activeDataDir = TMP_DATA_DIR;
      activeDbFile = TMP_DB_FILE;
      writeDbTo(activeDataDir, activeDbFile, db);
      return;
    }
    throw err;
  }
}
