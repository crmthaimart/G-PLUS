import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type { MenuKey, PermissionLevel, RolePermissionMap, UserAccount, UserRole } from '../src/types.js';
import { getOrCreateSessionSecret, loadDb, saveDb, type StoredUser } from './db.js';

function getSessionSecret(): string {
  return process.env.GPLUS_SESSION_SECRET?.trim() || getOrCreateSessionSecret();
}

export function getEnvAdminPasscode(): string {
  return process.env.GPLUS_ADMIN_PASSCODE?.trim() || '';
}

export function getEnvAdminEmail(): string {
  const email = process.env.GPLUS_ADMIN_EMAIL?.trim().toLowerCase() || '';
  return email.includes('@') ? email : '';
}

export function getEnvAdminName(): string {
  return process.env.GPLUS_ADMIN_NAME?.trim() || 'System Admin';
}

export function verifySecretMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

interface TokenPayload {
  userId: string;
  role: UserRole;
  exp: number;
}

export function signSessionToken(userId: string, role: UserRole): string {
  const payload: TokenPayload = {
    userId,
    role,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!payload.userId || !payload.role || Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function sanitizeUser(user: StoredUser): UserAccount {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}

export function hasAnyAdminAccount(): boolean {
  const db = loadDb();
  return db.users.some((u) => u.role === 'admin' && u.isActive);
}

export function isSetupNeeded(): boolean {
  return !getEnvAdminPasscode() && !hasAnyAdminAccount();
}

export interface AuthenticatedRequest extends Request {
  authUser?: UserAccount;
  authPermissions?: RolePermissionMap;
}

export function resolveRequestUser(req: Request): { user: UserAccount; permissions: RolePermissionMap } | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifySessionToken(token);
  if (!payload) return null;

  const db = loadDb();
  if (payload.userId === 'env-admin' && getEnvAdminPasscode()) {
    const envEmail = getEnvAdminEmail() || 'admin@gplus.local';
    const matchedAdmin = db.users.find(
      (u) => u.email.toLowerCase() === envEmail && u.role === 'admin' && u.isActive
    );
    if (matchedAdmin) {
      return { user: sanitizeUser(matchedAdmin), permissions: db.rolePermissions.admin };
    }
    const envAdmin: UserAccount = {
      id: 'env-admin',
      name: getEnvAdminName(),
      email: envEmail,
      role: 'admin',
      isActive: true,
      createdAt: new Date(0).toISOString(),
      lastLoginAt: new Date().toISOString(),
    };
    return { user: envAdmin, permissions: db.rolePermissions.admin };
  }

  const found = db.users.find((u) => u.id === payload.userId && u.isActive);
  if (!found) return null;
  return {
    user: sanitizeUser(found),
    permissions: db.rolePermissions[found.role],
  };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const resolved = resolveRequestUser(req);
  if (!resolved) {
    res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน (Unauthorized)' });
    return;
  }
  req.authUser = resolved.user;
  req.authPermissions = resolved.permissions;
  next();
}

export function requirePermission(menu: MenuKey, required: Exclude<PermissionLevel, 'hidden'>) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const resolved = resolveRequestUser(req);
    if (!resolved) {
      res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน (Unauthorized)' });
      return;
    }
    req.authUser = resolved.user;
    req.authPermissions = resolved.permissions;

    const currentLevel = resolved.permissions[menu] ?? 'hidden';
    if (currentLevel === 'hidden') {
      res.status(403).json({ error: `สิทธิ์ของคุณถูกปิดการเข้าถึงเมนู ${menu}` });
      return;
    }
    if (required === 'edit' && currentLevel !== 'edit') {
      res.status(403).json({ error: 'สิทธิ์ของคุณเป็นแบบดูได้อย่างเดียว (Read-only)' });
      return;
    }
    next();
  };
}

export function requireAnyEdit(menus: MenuKey[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const resolved = resolveRequestUser(req);
    if (!resolved) {
      res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน (Unauthorized)' });
      return;
    }
    req.authUser = resolved.user;
    req.authPermissions = resolved.permissions;

    const hasEdit = menus.some((m) => resolved.permissions[m] === 'edit');
    if (!hasEdit) {
      res.status(403).json({ error: 'สิทธิ์ของคุณเป็นแบบดูได้อย่างเดียว (Read-only)' });
      return;
    }
    next();
  };
}

export function requireAnyView(menus: MenuKey[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const resolved = resolveRequestUser(req);
    if (!resolved) {
      res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน (Unauthorized)' });
      return;
    }
    req.authUser = resolved.user;
    req.authPermissions = resolved.permissions;

    const hasView = menus.some((m) => {
      const level = resolved.permissions[m] ?? 'hidden';
      return level === 'view' || level === 'edit';
    });
    if (!hasView) {
      res.status(403).json({ error: 'บัญชีของคุณไม่มีสิทธิ์เข้าถึงคำสั่งนี้' });
      return;
    }
    next();
  };
}

export function requireExtensionToken(req: Request, res: Response, next: NextFunction) {
  const provided = String(req.headers['x-extension-token'] || '').trim();
  const db = loadDb();
  const expected = db.settings.extensionToken;
  if (!provided || !expected) {
    res.status(401).json({ error: 'Missing X-Extension-Token header' });
    return;
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({ error: 'Invalid Extension Token' });
    return;
  }
  next();
}

export function ensureSeededEnvAdminRecord(email?: string) {
  const db = loadDb();
  if (db.users.length === 0) {
    saveDb(db);
  }
  void email;
}
