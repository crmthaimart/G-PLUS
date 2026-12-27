import type {
  ActiveSyncWindow,
  AlertChannelConfig,
  AlertLog,
  AuthState,
  AutoRepairRunResult,
  AutoRepairSettings,
  AutoRepairStatusResponse,
  DashboardMetrics,
  FbGroup,
  FbPost,
  FrequencyMinutes,
  GroupPrivacy,
  GroupStatus,
  GroupType,
  IngestionRun,
  InsightsResponse,
  KeywordCategory,
  KeywordRule,
  MonitorOverviewResponse,
  NewCommentItem,
  PatternsResponse,
  PipelineSettings,
  PostCommentsResponse,
  RolePermissionMap,
  SpikeAlertSettings,
  SpikeStatusResponse,
  SyncRangeFilter,
  SyncRequest,
  UserAccount,
  UserPersistenceDiagnostics,
  UserRole,
  WatchlistPostItem,
  WatchlistResponse,
} from './types';

const AUTH_TOKEN_STORAGE_KEY = 'gplus_auth_token';

function readStoredAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const ls = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (ls && ls.trim()) return ls.trim();
  } catch {
    // ignore restricted storage access in sandboxed frames
  }
  try {
    const ss = window.sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (ss && ss.trim()) return ss.trim();
  } catch {
    // ignore restricted storage access
  }
  return null;
}

function writeStoredAuthToken(token: string | null) {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore restricted storage access
  }
  try {
    if (token) {
      window.sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore restricted storage access
  }
}

let inMemoryToken: string | null = readStoredAuthToken();
type UnauthorizedHandler = (message: string) => void;
let onUnauthorizedHandler: UnauthorizedHandler | null = null;

export function setAuthToken(token: string | null) {
  const clean = token && token.trim() ? token.trim() : null;
  inMemoryToken = clean;
  writeStoredAuthToken(clean);
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setOnUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  onUnauthorizedHandler = handler;
}

async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const maxAttempts = method === 'GET' || method === 'HEAD' ? 3 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
      headers.set('Content-Type', 'application/json');
    }
    if (inMemoryToken) {
      headers.set('Authorization', `Bearer ${inMemoryToken}`);
    }

    const controller = new AbortController();
    const externalSignal = options.signal;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = window.setTimeout(() => controller.abort(), 30000);

    try {
      const res = await fetch(path, { ...options, headers, signal: controller.signal });
      const text = await res.text();
      let data: unknown = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        const looksLikeHtml = /^\s*</.test(text);
        data = {
          error: looksLikeHtml
            ? `เซิร์ฟเวอร์ตอบกลับผิดปกติ (HTTP ${res.status})`
            : text || `Invalid server response (HTTP ${res.status})`,
        };
      }

      if (!res.ok) {
        const errMsg =
          typeof data === 'object' && data !== null && 'error' in data
            ? String((data as { error: string }).error)
            : `HTTP ${res.status}`;
        const isTransientStatus = res.status >= 500 || res.status === 429;
        if (attempt < maxAttempts && isTransientStatus && !externalSignal?.aborted) {
          await new Promise((r) => window.setTimeout(r, 750 * attempt));
          continue;
        }
        const isAuthRoute =
          path.startsWith('/api/auth/login') ||
          path.startsWith('/api/auth/setup') ||
          path.startsWith('/api/auth/status');
        if (res.status === 401 && !isAuthRoute && inMemoryToken) {
          setAuthToken(null);
          onUnauthorizedHandler?.(errMsg);
        }
        throw new Error(errMsg);
      }
      return data as T;
    } catch (err) {
      const isAbortErr =
        err instanceof DOMException
          ? err.name === 'AbortError'
          : err instanceof Error && err.name === 'AbortError';
      const isNetworkOrTimeout = isAbortErr || err instanceof TypeError;
      if (attempt < maxAttempts && isNetworkOrTimeout && !externalSignal?.aborted) {
        await new Promise((r) => window.setTimeout(r, 750 * attempt));
        continue;
      }
      if (isAbortErr && !externalSignal?.aborted) {
        throw new Error('การเชื่อมต่อระบบหลังบ้านใช้เวลานานเกินกำหนด (Timeout)');
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  throw new Error('ไม่สามารถเชื่อมต่อระบบหลังบ้านได้');
}

export function fetchAuthStatus(): Promise<AuthState> {
  return apiRequest<AuthState>('/api/auth/status');
}

export async function setupAdminAccount(payload: {
  name: string;
  email: string;
  password: string;
}): Promise<{ token: string; user: UserAccount; permissions: RolePermissionMap }> {
  const res = await apiRequest<{ token: string; user: UserAccount; permissions: RolePermissionMap }>(
    '/api/auth/setup',
    { method: 'POST', body: JSON.stringify(payload) }
  );
  setAuthToken(res.token);
  return res;
}

export async function loginAccount(payload: {
  email: string;
  password: string;
}): Promise<{ token: string; user: UserAccount; permissions: RolePermissionMap }> {
  const res = await apiRequest<{ token: string; user: UserAccount; permissions: RolePermissionMap }>(
    '/api/auth/login',
    { method: 'POST', body: JSON.stringify(payload) }
  );
  setAuthToken(res.token);
  return res;
}

export interface DashboardResponse {
  posts: FbPost[];
  totalPosts?: number;
  page?: number;
  pageSize?: number;
  metrics: DashboardMetrics;
  groupOptions: Array<{ groupId: string; name: string; type: GroupType }>;
  tagOptions: string[];
}

export function fetchDashboard(params: {
  search?: string;
  groupId?: string;
  groupType?: string;
  sentiment?: string;
  tag?: string;
  range?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
  lite?: boolean;
  signal?: AbortSignal;
}): Promise<DashboardResponse> {
  const qs = new URLSearchParams();
  if (params.search) qs.set('search', params.search);
  if (params.groupId) qs.set('groupId', params.groupId);
  if (params.groupType) qs.set('groupType', params.groupType);
  if (params.sentiment) qs.set('sentiment', params.sentiment);
  if (params.tag) qs.set('tag', params.tag);
  if (params.range) qs.set('range', params.range);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (typeof params.page === 'number' && params.page >= 1) qs.set('page', String(params.page));
  if (typeof params.pageSize === 'number' && params.pageSize >= 1) {
    qs.set('pageSize', String(params.pageSize));
  }
  if (params.lite) qs.set('lite', '1');
  const query = qs.toString();
  return apiRequest<DashboardResponse>(`/api/dashboard${query ? `?${query}` : ''}`, {
    signal: params.signal,
  });
}

export interface NewCommentsResponse {
  items: NewCommentItem[];
  page?: number;
  pageSize?: number;
  counts: {
    totalMatched: number;
    totalComments: number;
    todayCount: number;
    last24hCount: number;
    crisisCount: number;
  };
  groupOptions: Array<{ groupId: string; name: string; type: GroupType }>;
}

export function fetchNewCommentsCount(): Promise<{
  totalComments: number;
  todayCount: number;
  last24hCount: number;
  crisisCount: number;
}> {
  return apiRequest<{
    totalComments: number;
    todayCount: number;
    last24hCount: number;
    crisisCount: number;
  }>('/api/comments/new/count');
}

export function fetchNewComments(params: {
  range?: 'today' | '24h' | '7d' | '15d' | 'all';
  groupId?: string;
  search?: string;
  crisisOnly?: boolean;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}): Promise<NewCommentsResponse> {
  const qs = new URLSearchParams();
  if (params.range) qs.set('range', params.range);
  if (params.groupId) qs.set('groupId', params.groupId);
  if (params.search) qs.set('search', params.search);
  if (params.crisisOnly) qs.set('crisisOnly', 'true');
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (typeof params.page === 'number' && params.page >= 1) qs.set('page', String(params.page));
  if (typeof params.pageSize === 'number' && params.pageSize >= 1) {
    qs.set('pageSize', String(params.pageSize));
  }
  const query = qs.toString();
  return apiRequest<NewCommentsResponse>(`/api/comments/new${query ? `?${query}` : ''}`, {
    signal: params.signal,
  });
}

export function analyzePost(id: string): Promise<{ post: FbPost }> {
  return apiRequest<{ post: FbPost }>(`/api/posts/${encodeURIComponent(id)}/analyze`, { method: 'POST' });
}

export function analyzePendingPosts(): Promise<{ analyzed: number; failed: number; message?: string }> {
  return apiRequest<{ analyzed: number; failed: number; message?: string }>('/api/posts/analyze-pending', {
    method: 'POST',
  });
}

export function updatePostMetrics(
  id: string,
  metrics: { likes: number; comments: number; shares: number }
): Promise<{ post: FbPost }> {
  return apiRequest<{ post: FbPost }>(`/api/posts/${encodeURIComponent(id)}/metrics`, {
    method: 'PATCH',
    body: JSON.stringify(metrics),
  });
}

export function deletePost(id: string): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>(`/api/posts/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function fetchGroups(): Promise<{ groups: FbGroup[] }> {
  return apiRequest<{ groups: FbGroup[] }>('/api/groups');
}

export function createGroup(payload: {
  urlOrId: string;
  name: string;
  sourceKind?: 'group' | 'page';
  type: GroupType;
  privacy: GroupPrivacy;
  status: GroupStatus;
  frequencyMinutes: FrequencyMinutes;
}): Promise<{ group: FbGroup }> {
  return apiRequest<{ group: FbGroup }>('/api/groups', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateGroup(
  id: string,
  payload: Partial<{
    urlOrId: string;
    name: string;
    sourceKind: 'group' | 'page';
    type: GroupType;
    privacy: GroupPrivacy;
    status: GroupStatus;
    frequencyMinutes: FrequencyMinutes;
  }>
): Promise<{ group: FbGroup }> {
  return apiRequest<{ group: FbGroup }>(`/api/groups/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteGroup(id: string): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>(`/api/groups/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function triggerGroupSync(
  id: string,
  filter?: SyncRangeFilter
): Promise<{
  group: FbGroup;
  queued?: boolean;
  requestedAt?: string;
  syncWindow?: ActiveSyncWindow;
  scraperWindowCount?: number;
  requiresApproval?: boolean;
  autoApproved?: boolean;
  request?: SyncRequest;
}> {
  return apiRequest(
    `/api/groups/${encodeURIComponent(id)}/trigger`,
    {
      method: 'POST',
      body: JSON.stringify(filter || {}),
    }
  );
}

export function triggerAllGroupsSync(
  filter?: SyncRangeFilter
): Promise<{
  queuedCount: number;
  requestedAt: string;
  syncWindow?: ActiveSyncWindow;
  scraperWindowCount?: number;
  requiresApproval?: boolean;
  autoApproved?: boolean;
  request?: SyncRequest;
}> {
  return apiRequest(
    '/api/groups/trigger-all',
    {
      method: 'POST',
      body: JSON.stringify(filter || {}),
    }
  );
}

export function fetchKeywords(): Promise<{ keywords: KeywordRule[] }> {
  return apiRequest<{ keywords: KeywordRule[] }>('/api/keywords');
}

export function createKeyword(payload: {
  keyword: string;
  tagLabel: string;
  category: KeywordCategory;
  isCrisis: boolean;
  isActive: boolean;
}): Promise<{ keyword: KeywordRule }> {
  return apiRequest<{ keyword: KeywordRule }>('/api/keywords', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateKeyword(
  id: string,
  payload: Partial<{
    keyword: string;
    tagLabel: string;
    category: KeywordCategory;
    isCrisis: boolean;
    isActive: boolean;
  }>
): Promise<{ keyword: KeywordRule }> {
  return apiRequest<{ keyword: KeywordRule }>(`/api/keywords/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteKeyword(id: string): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>(`/api/keywords/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export interface AlertChannelView extends AlertChannelConfig {
  hasToken?: boolean;
}

export function fetchAlerts(): Promise<{ channels: AlertChannelView[]; logs: AlertLog[] }> {
  return apiRequest<{ channels: AlertChannelView[]; logs: AlertLog[] }>('/api/alerts');
}

export function createAlertChannel(payload: {
  name: string;
  channelType: AlertChannelConfig['channelType'];
  webhookUrl: string;
  authToken: string;
  targetId: string;
  triggerOnNegative: boolean;
  triggerOnCrisisKeyword: boolean;
  triggerOnPipelineFailure: boolean;
  isActive: boolean;
}): Promise<{ channel: AlertChannelView }> {
  return apiRequest<{ channel: AlertChannelView }>('/api/alerts/channels', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateAlertChannel(
  id: string,
  payload: Partial<{
    name: string;
    webhookUrl: string;
    authToken: string;
    targetId: string;
    triggerOnNegative: boolean;
    triggerOnCrisisKeyword: boolean;
    triggerOnPipelineFailure: boolean;
    isActive: boolean;
  }>
): Promise<{ channel: AlertChannelView }> {
  return apiRequest<{ channel: AlertChannelView }>(`/api/alerts/channels/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteAlertChannel(id: string): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>(`/api/alerts/channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function testAlertChannel(id: string): Promise<{ log: AlertLog | null }> {
  return apiRequest<{ log: AlertLog | null }>(`/api/alerts/channels/${encodeURIComponent(id)}/test`, { method: 'POST' });
}

export interface ExtensionFileItem {
  filename: string;
  language: string;
  description: string;
  content: string;
}

export interface ExtensionStatusResponse {
  expectedVersion: string;
  minCompatibleVersion: string;
  serverOrigin: string;
  tokenFingerprint: string;
  tokenTail: string;
  scraperWindowCount?: number;
  latestRunAt: string | null;
  latestRunStatus: 'success' | 'failed' | null;
  latestRunError: string | null;
  syncAllRequestedAt?: string | null;
  activeSyncWindow?: ActiveSyncWindow | null;
  watchlistForceRequestedAt?: string | null;
  autoApproveSyncRequests?: boolean;
  pendingRequestCount?: number;
  pendingGroupSyncs?: Array<{
    id: string;
    groupId: string;
    name: string;
    requestedAt: string;
  }>;
  pendingPostSyncs?: Array<{
    postId: string;
    groupName: string;
    requestedAt: string;
  }>;
}

export function fetchExtensionStatus(): Promise<ExtensionStatusResponse> {
  const origin = encodeURIComponent(window.location.origin);
  return apiRequest<ExtensionStatusResponse>(`/api/extension/status?origin=${origin}`);
}

export interface ExtensionConfigResponse {
  serverOrigin: string;
  settings: PipelineSettings;
  runs: IngestionRun[];
  files: ExtensionFileItem[];
}

export function fetchExtensionConfig(options?: {
  metaOnly?: boolean;
  includeFiles?: boolean;
}): Promise<ExtensionConfigResponse> {
  const qs = new URLSearchParams();
  qs.set('origin', window.location.origin);
  if (options?.metaOnly) qs.set('metaOnly', '1');
  else if (options?.includeFiles === false) qs.set('includeFiles', '0');
  return apiRequest<ExtensionConfigResponse>(`/api/extension/config?${qs.toString()}`);
}

export function updateExtensionSettings(payload: Partial<PipelineSettings>): Promise<{ settings: PipelineSettings }> {
  return apiRequest<{ settings: PipelineSettings }>('/api/extension/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function rotateExtensionToken(): Promise<{ extensionToken: string }> {
  return apiRequest<{ extensionToken: string }>('/api/extension/rotate-token', { method: 'POST' });
}

export async function downloadExtensionZip(): Promise<void> {
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const origin = encodeURIComponent(window.location.origin);
  const res = await fetch(`/api/extension/download?origin=${origin}`, { headers });
  if (!res.ok) {
    if (res.status === 401 && inMemoryToken) {
      inMemoryToken = null;
      onUnauthorizedHandler?.('กรุณาเข้าสู่ระบบก่อนใช้งาน (Unauthorized)');
    }
    let errMsg = 'ไม่สามารถดาวน์โหลดไฟล์ Chrome Extension ได้';
    try {
      const body = await res.json();
      if (body && typeof body.error === 'string' && body.error.trim()) {
        errMsg = body.error.trim();
      }
    } catch {
      // keep default message
    }
    throw new Error(errMsg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'g-plus-chrome-extension.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function testIngestPipeline(payload: {
  groupId: string;
  groupName?: string;
  authorName: string;
  postContent: string;
  postUrl?: string;
  likes?: number;
  comments?: number;
  shares?: number;
}): Promise<{ inserted: number; updated: number; posts: FbPost[] }> {
  return apiRequest<{ inserted: number; updated: number; posts: FbPost[] }>(
    '/api/extension/test-ingest',
    { method: 'POST', body: JSON.stringify(payload) }
  );
}

export function fetchUsersAndPermissions(): Promise<{
  users: UserAccount[];
  rolePermissions: Record<UserRole, RolePermissionMap>;
  persistence?: UserPersistenceDiagnostics;
}> {
  return apiRequest<{
    users: UserAccount[];
    rolePermissions: Record<UserRole, RolePermissionMap>;
    persistence?: UserPersistenceDiagnostics;
  }>('/api/users');
}

export function exportUsersSeed(): Promise<{
  usersSeed: string;
  userCount: number;
  persistence: UserPersistenceDiagnostics;
}> {
  return apiRequest<{
    usersSeed: string;
    userCount: number;
    persistence: UserPersistenceDiagnostics;
  }>('/api/users/seed-export', { method: 'POST' });
}

export function exportUsersBackup(): Promise<{
  version: number;
  exportedAt: string;
  users: unknown[];
  rolePermissions: Record<UserRole, RolePermissionMap>;
}> {
  return apiRequest<{
    version: number;
    exportedAt: string;
    users: unknown[];
    rolePermissions: Record<UserRole, RolePermissionMap>;
  }>('/api/users/backup-export');
}

export function importUsersBackup(payload: {
  usersSeed?: string;
  backup?: unknown;
}): Promise<{
  importedCount: number;
  updatedCount: number;
  users: UserAccount[];
  rolePermissions: Record<UserRole, RolePermissionMap>;
  persistence: UserPersistenceDiagnostics;
}> {
  return apiRequest<{
    importedCount: number;
    updatedCount: number;
    users: UserAccount[];
    rolePermissions: Record<UserRole, RolePermissionMap>;
    persistence: UserPersistenceDiagnostics;
  }>('/api/users/backup-import', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createUserAccount(payload: {
  name: string;
  email: string;
  password: string;
  role: UserRole;
}): Promise<{ user: UserAccount }> {
  return apiRequest<{ user: UserAccount }>('/api/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateUserAccount(
  id: string,
  payload: Partial<{ name: string; role: UserRole; isActive: boolean; password: string }>
): Promise<{ user: UserAccount }> {
  return apiRequest<{ user: UserAccount }>(`/api/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function deleteUserAccount(id: string): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function saveRolePermissions(
  rolePermissions: Record<UserRole, RolePermissionMap>
): Promise<{ rolePermissions: Record<UserRole, RolePermissionMap> }> {
  return apiRequest<{ rolePermissions: Record<UserRole, RolePermissionMap> }>('/api/permissions', {
    method: 'PUT',
    body: JSON.stringify({ rolePermissions }),
  });
}

export function fetchWatchlistCount(): Promise<{ activeCount: number }> {
  return apiRequest<{ activeCount: number }>('/api/watchlist/count');
}

export function fetchWatchlist(search?: string, signal?: AbortSignal): Promise<WatchlistResponse> {
  const qs = search && search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
  return apiRequest<WatchlistResponse>(`/api/watchlist${qs}`, { signal });
}

export function updatePostWatchlist(
  postIdOrDbId: string,
  payload: {
    isWatchlisted?: boolean;
    watchIntervalMinutes?: number;
    watchNote?: string | null;
  }
): Promise<{ item: WatchlistPostItem }> {
  return apiRequest<{ item: WatchlistPostItem }>(`/api/posts/${encodeURIComponent(postIdOrDbId)}/watchlist`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function fetchPostComments(
  postIdOrDbId: string,
  signal?: AbortSignal
): Promise<PostCommentsResponse> {
  return apiRequest<PostCommentsResponse>(
    `/api/posts/${encodeURIComponent(postIdOrDbId)}/comments`,
    { signal }
  );
}

export function forceWatchlistCheck(postId?: string): Promise<{
  queuedCount: number;
  scraperWindowCount: number;
  targetPostId?: string;
  requestedAt?: string;
  requiresApproval?: boolean;
  autoApproved?: boolean;
  request?: SyncRequest;
}> {
  return apiRequest('/api/watchlist/force-check', {
    method: 'POST',
    body: JSON.stringify(postId ? { postId } : {}),
  });
}

export function triggerSinglePostSync(postIdOrDbId: string): Promise<{
  ok: boolean;
  id: string;
  postId: string;
  groupName: string;
  postUrl: string;
  requestedAt?: string;
  scraperWindowCount: number;
  requiresApproval?: boolean;
  autoApproved?: boolean;
  request?: SyncRequest;
}> {
  return apiRequest(`/api/posts/${encodeURIComponent(postIdOrDbId)}/sync`, {
    method: 'POST',
  });
}

export interface SyncRequestsResponse {
  requests: SyncRequest[];
  pendingCount: number;
  autoApproveEnabled: boolean;
  canApprove: boolean;
}

export function fetchSyncRequests(): Promise<SyncRequestsResponse> {
  return apiRequest<SyncRequestsResponse>('/api/sync-requests');
}

export function fetchSyncRequestsCount(): Promise<{
  pendingCount: number;
  approvedCount: number;
  autoApproveEnabled: boolean;
}> {
  return apiRequest('/api/sync-requests/count');
}

export function updateSyncRequestSettings(autoApproveEnabled: boolean): Promise<{
  ok: boolean;
  autoApproveEnabled: boolean;
  autoApprovedPendingCount: number;
  approvedRequests?: SyncRequest[];
  requestedAt?: string;
}> {
  return apiRequest('/api/sync-requests/settings', {
    method: 'PATCH',
    body: JSON.stringify({ autoApproveEnabled }),
  });
}

export function approveSyncRequest(id: string): Promise<{
  ok: boolean;
  request: SyncRequest;
  queuedCount: number;
  requestedAt?: string;
}> {
  return apiRequest(`/api/sync-requests/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
  });
}

export function dispatchSyncRequest(id: string): Promise<{
  ok: boolean;
  request: SyncRequest;
  queuedCount: number;
  requestedAt?: string;
}> {
  return apiRequest(`/api/sync-requests/${encodeURIComponent(id)}/dispatch`, {
    method: 'POST',
  });
}

export function approveAllSyncRequests(): Promise<{
  ok: boolean;
  approvedCount: number;
  approvedRequests?: SyncRequest[];
  requestedAt?: string;
}> {
  return apiRequest('/api/sync-requests/approve-all', {
    method: 'POST',
  });
}

export function rejectSyncRequest(id: string, reason?: string): Promise<{
  ok: boolean;
  request: SyncRequest;
}> {
  return apiRequest(`/api/sync-requests/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reason: reason || '' }),
  });
}

export function markSyncRequestsDispatched(payload: {
  requestId?: string;
  type?: 'all' | 'group' | 'watchlist' | 'post';
  groupId?: string;
  postId?: string;
}): Promise<{ ok: boolean; updatedCount: number; dispatchedAt: string }> {
  return apiRequest('/api/sync-requests/mark-dispatched', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function completeSyncRequestRound(payload: {
  kind: 'feed' | 'manual_post';
  summary?: string;
  error?: string;
  lastSyncAt?: string;
}): Promise<{ ok: boolean; closedCount: number; completedAt: string }> {
  return apiRequest('/api/sync-requests/complete-round', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteSyncRequest(id: string): Promise<{ ok: boolean; deletedId?: string }> {
  const encoded = encodeURIComponent(id);
  try {
    return await apiRequest<{ ok: boolean; deletedId?: string }>(`/api/sync-requests/${encoded}`, {
      method: 'DELETE',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/405|501|Method Not Allowed|Failed to fetch/i.test(msg)) {
      return apiRequest<{ ok: boolean; deletedId?: string }>(`/api/sync-requests/${encoded}/delete`, {
        method: 'POST',
      });
    }
    throw err;
  }
}

export function clearSyncRequests(scope: 'finished' | 'all' = 'finished'): Promise<{ ok: boolean; deletedCount: number }> {
  return apiRequest('/api/sync-requests/clear', {
    method: 'POST',
    body: JSON.stringify({ scope }),
  });
}

export function fetchInsights(params: {
  range?: string;
  groupType?: string;
  signal?: AbortSignal;
}): Promise<InsightsResponse> {
  const qs = new URLSearchParams();
  if (params.range) qs.set('range', params.range);
  if (params.groupType && params.groupType !== 'all') qs.set('groupType', params.groupType);
  const query = qs.toString();
  return apiRequest<InsightsResponse>(`/api/insights${query ? `?${query}` : ''}`, {
    signal: params.signal,
  });
}

export function fetchInsightsPatterns(params: {
  range?: string;
  groupType?: string;
  minRepeats?: number;
  signal?: AbortSignal;
}): Promise<PatternsResponse> {
  const qs = new URLSearchParams();
  if (params.range) qs.set('range', params.range);
  if (params.groupType && params.groupType !== 'all') qs.set('groupType', params.groupType);
  if (typeof params.minRepeats === 'number') qs.set('minRepeats', String(params.minRepeats));
  const query = qs.toString();
  return apiRequest<PatternsResponse>(`/api/insights/patterns${query ? `?${query}` : ''}`, {
    signal: params.signal,
  });
}

export function fetchSpikeStatus(signal?: AbortSignal): Promise<SpikeStatusResponse> {
  return apiRequest<SpikeStatusResponse>('/api/alerts/spike-status', { signal });
}

export function updateSpikeSettings(
  payload: Partial<SpikeAlertSettings>
): Promise<{ ok: boolean; settings: SpikeAlertSettings; status: SpikeStatusResponse }> {
  return apiRequest('/api/alerts/spike-settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function runSpikeCheck(force = false): Promise<{
  ok: boolean;
  dispatchedCount: number;
  skippedReason: string | null;
  status: SpikeStatusResponse;
}> {
  return apiRequest('/api/alerts/spike-check', {
    method: 'POST',
    body: JSON.stringify({ force }),
  });
}

export function fetchMonitorOverview(params: {
  range?: string;
  groupType?: string;
  windowHours?: number;
  signal?: AbortSignal;
}): Promise<MonitorOverviewResponse> {
  const qs = new URLSearchParams();
  if (params.range) qs.set('range', params.range);
  if (params.groupType && params.groupType !== 'all') qs.set('groupType', params.groupType);
  if (typeof params.windowHours === 'number') qs.set('windowHours', String(params.windowHours));
  const query = qs.toString();
  return apiRequest<MonitorOverviewResponse>(`/api/monitor/overview${query ? `?${query}` : ''}`, {
    signal: params.signal,
  });
}

export function fetchAutoRepairStatus(params?: {
  groupType?: string;
  signal?: AbortSignal;
}): Promise<AutoRepairStatusResponse> {
  const qs = new URLSearchParams();
  if (params?.groupType && params.groupType !== 'all') qs.set('groupType', params.groupType);
  const query = qs.toString();
  return apiRequest<AutoRepairStatusResponse>(`/api/monitor/auto-repair${query ? `?${query}` : ''}`, {
    signal: params?.signal,
  });
}

export function updateAutoRepairSettings(
  settings: Partial<AutoRepairSettings>
): Promise<AutoRepairStatusResponse> {
  return apiRequest<AutoRepairStatusResponse>('/api/monitor/auto-repair', {
    method: 'PUT',
    body: JSON.stringify(settings),
  });
}

export function runAutoRepairNow(params?: {
  force?: boolean;
  groupType?: string;
}): Promise<AutoRepairRunResult> {
  return apiRequest<AutoRepairRunResult>('/api/monitor/auto-repair/run', {
    method: 'POST',
    body: JSON.stringify({
      force: Boolean(params?.force),
      groupType: params?.groupType || 'all',
    }),
  });
}
