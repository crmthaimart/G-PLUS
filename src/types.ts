export type GroupType = 'company' | 'competitor' | 'community';
export type SourceKind = 'group' | 'page';
export type GroupPrivacy = 'public' | 'private';
export type GroupStatus = 'active' | 'inactive';
export type FrequencyMinutes = 15 | 30 | 60;

export type SentimentLabel = 'Positive' | 'Neutral' | 'Negative';
export type SentimentAnalysisState = 'analyzed' | 'pending' | 'error';

export type UserRole = 'admin' | 'viewer';
export type MenuKey =
  | 'dashboard'
  | 'new_comments'
  | 'watchlist'
  | 'sync_requests'
  | 'trends'
  | 'insights'
  | 'monitor'
  | 'groups'
  | 'keywords'
  | 'alerts'
  | 'extension'
  | 'docs'
  | 'users';

export type PermissionLevel = 'edit' | 'view' | 'hidden';
export type RolePermissionMap = Record<MenuKey, PermissionLevel>;

export interface UserAccount {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface FbGroup {
  id: string;
  groupId: string;
  name: string;
  url: string;
  sourceKind?: SourceKind;
  type: GroupType;
  privacy: GroupPrivacy;
  status: GroupStatus;
  frequencyMinutes: FrequencyMinutes;
  lastScrapedAt: string | null;
  forceSyncRequestedAt?: string | null;
  lastRunStatus: 'success' | 'failed' | 'idle';
  lastError: string | null;
  createdAt: string;
}

export interface EngagementMetrics {
  likes: number;
  comments: number;
  shares: number;
}

export interface PostComment {
  commentId: string;
  authorName: string;
  authorUrl: string;
  content: string;
  mediaUrls: string[];
  stickerUrls: string[];
  stickerLabels?: string[];
  createdAt: string;
  hasParsedTimestamp?: boolean;
  timestampPrecision?: number;
  firstSeenAt?: string;
}

export interface NewCommentItem {
  postId: string;
  fbPostId: string;
  groupId: string;
  groupName: string;
  groupType: GroupType;
  postAuthorName: string;
  postContent: string;
  postUrl: string;
  postedAt: string;
  postSentiment: SentimentLabel | null;
  postIsCrisis: boolean;
  postMatchedTags: string[];
  comment: PostComment;
}

export interface FbPost {
  id: string;
  postId: string;
  groupId: string;
  groupName: string;
  groupType: GroupType;
  authorName: string;
  authorUrl: string;
  postContent: string;
  mediaUrls: string[];
  stickerUrls?: string[];
  stickerLabels?: string[];
  comments?: PostComment[];
  postUrl: string;
  postedAt: string;
  timestampPrecision?: number;
  deepSyncedVersion?: string | null;
  deepSyncedCommentCount?: number | null;
  hasUnexpandedComments?: boolean;
  commentCompleteness?: 'complete' | 'incomplete' | 'unverified';
  manualSyncRequestedAt?: string | null;
  scrapedAt: string;
  lastMetricSyncAt: string;
  engagementMetrics: EngagementMetrics;
  matchedTags: string[];
  isCrisis: boolean;
  sentiment: SentimentLabel | null;
  sentimentConfidence: number | null;
  sentimentState: SentimentAnalysisState;
  sentimentError: string | null;
  aiSummary: string | null;
  alertDispatched: boolean;
  isWatchlisted?: boolean;
  watchIntervalMinutes?: number;
  watchNote?: string | null;
  watchStartedAt?: string | null;
  watchLastCheckedAt?: string | null;
  watchResolvedAt?: string | null;
  watchBaselineEngagement?: {
    likes: number;
    comments: number;
    shares: number;
    capturedAt: string;
  } | null;
  watchHistory?: WatchlistSnapshotPoint[];
}

export interface WatchlistSnapshotPoint {
  recordedAt: string;
  likes: number;
  comments: number;
  shares: number;
  capturedComments: number;
}

export interface WatchlistPostItem {
  id: string;
  postId: string;
  groupId: string;
  groupName: string;
  groupType: GroupType;
  authorName: string;
  authorUrl: string;
  postContent: string;
  postUrl: string;
  postedAt: string;
  mediaCount: number;
  capturedComments: number;
  engagementMetrics: EngagementMetrics;
  sentiment: SentimentLabel | null;
  isCrisis: boolean;
  matchedTags: string[];
  aiSummary: string | null;
  isWatchlisted: boolean;
  watchIntervalMinutes: number;
  watchNote: string | null;
  watchStartedAt: string | null;
  watchLastCheckedAt: string | null;
  watchResolvedAt: string | null;
  deltaLikes: number;
  deltaComments: number;
  deltaShares: number;
  trendingScore: number;
  dueNow: boolean;
  nextCheckAt: string | null;
  watchHistory: WatchlistSnapshotPoint[];
  comments?: PostComment[];
  latestComment?: {
    authorName: string;
    content: string;
    createdAt: string;
    mediaCount: number;
    stickerCount: number;
  } | null;
}

export interface PostCommentsResponse {
  id: string;
  postId: string;
  expectedComments: number;
  capturedComments: number;
  comments: PostComment[];
}

export interface WatchlistResponse {
  watchlisted: WatchlistPostItem[];
  trending: WatchlistPostItem[];
  summary: {
    activeWatchCount: number;
    dueNowCount: number;
    totalNewCommentsSincePin: number;
    crisisWatchCount: number;
  };
}

export type KeywordCategory = 'brand' | 'product' | 'complaint' | 'crisis';

export interface KeywordRule {
  id: string;
  keyword: string;
  tagLabel: string;
  category: KeywordCategory;
  isCrisis: boolean;
  isActive: boolean;
  createdAt: string;
}

export type AlertChannelType = 'line_oa' | 'line_notify' | 'slack' | 'lark' | 'email_webhook';

export interface AlertChannelConfig {
  id: string;
  name: string;
  channelType: AlertChannelType;
  webhookUrl: string;
  authToken: string;
  targetId: string;
  triggerOnNegative: boolean;
  triggerOnCrisisKeyword: boolean;
  triggerOnPipelineFailure: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface AlertLog {
  id: string;
  channelId: string;
  channelName: string;
  channelType: AlertChannelType;
  triggerType: 'negative_sentiment' | 'crisis_keyword' | 'pipeline_failure' | 'spike_alert' | 'manual_test';
  groupName: string;
  postId: string | null;
  postUrl: string | null;
  sentiment: SentimentLabel | null;
  summary: string;
  status: 'sent' | 'failed';
  attempts: number;
  responseCode: number | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface IngestionRun {
  id: string;
  source: 'chrome_extension' | 'manual_trigger' | 'pipeline_test';
  groupId: string;
  groupName: string;
  status: 'success' | 'failed';
  postsFound: number;
  postsInserted: number;
  postsUpdated: number;
  attempts: number;
  errorMessage: string | null;
  durationMs: number;
  postsExpectedDom?: number | null;
  uncapturedDomCards?: number | null;
  incompleteCommentsCount?: number | null;
  deepSyncVerifiedCount?: number | null;
  completenessNote?: string | null;
  createdAt: string;
}

export interface SyncRangeFilter {
  range?: string;
  fromDate?: string;
  toDate?: string;
  groupId?: string;
}

export interface ActiveSyncWindow {
  range: string;
  fromDate: string;
  toDate: string;
  groupId: string;
  cutoffMs: number;
  untilMs: number;
  days: number;
  label: string;
  requestedAt: string;
}

export interface PipelineSettings {
  globalFrequencyMinutes: FrequencyMinutes;
  engagementUpdateWindowHours: number;
  maxRetries: number;
  historyDays?: number;
  scraperWindowCount?: number;
  extensionToken: string;
  syncAllRequestedAt?: string | null;
  watchlistForceRequestedAt?: string | null;
  activeSyncWindow?: ActiveSyncWindow | null;
  autoApproveSyncRequests?: boolean;
  spikeAlertSettings?: SpikeAlertSettings;
  spikeCooldowns?: Record<string, string>;
  autoRepairSettings?: AutoRepairSettings;
  autoRepairCooldowns?: Record<string, string>;
}

export interface AutoRepairSettings {
  enabled: boolean;
  intervalMinutes: number;
  cooldownMinutes: number;
  repairFailed: boolean;
  repairStale: boolean;
  repairIncompleteGroups: boolean;
  repairIncompleteComments: boolean;
  maxGroupsPerCycle: number;
  maxPostsPerCycle: number;
  lastRunAt: string | null;
  lastRunSummary: string | null;
  lastQueuedGroupsCount: number;
  lastQueuedPostsCount: number;
  lastTriggeredAiCount: number;
}

export interface AutoRepairQueuedGroup {
  dbId: string;
  groupId: string;
  name: string;
  reason: 'failed' | 'stale' | 'incomplete';
}

export interface AutoRepairQueuedPost {
  id: string;
  postId: string;
  groupId: string;
  groupName: string;
  missingComments: number;
}

export interface AutoRepairStatusResponse {
  settings: AutoRepairSettings;
  readyGroupsCount: number;
  readyPostsCount: number;
  pendingAiCount: number;
  alreadyQueuedGroupsCount: number;
  alreadyQueuedPostsCount: number;
}

export interface AutoRepairRunResult {
  ok: boolean;
  queuedGroups: AutoRepairQueuedGroup[];
  queuedPosts: AutoRepairQueuedPost[];
  triggeredAiCount: number;
  skippedCooldownGroups: number;
  skippedCooldownPosts: number;
  alreadyQueuedGroups: number;
  alreadyQueuedPosts: number;
  summary: string;
  status: AutoRepairStatusResponse;
}

export type SyncRequestType = 'all' | 'group' | 'watchlist' | 'post';
export type SyncRequestStatus = 'pending' | 'approved' | 'rejected' | 'completed' | 'failed';

export interface SyncRequest {
  id: string;
  type: SyncRequestType;
  status: SyncRequestStatus;
  targetLabel: string;
  groupId?: string | null;
  groupDbId?: string | null;
  postId?: string | null;
  postDbId?: string | null;
  syncWindow?: ActiveSyncWindow | null;
  requestedById: string;
  requestedByName: string;
  requestedByEmail: string;
  requestedByRole: UserRole;
  requestedAt: string;
  autoApproved?: boolean;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  dispatchedAt?: string | null;
  rejectReason?: string | null;
  completedAt?: string | null;
  note?: string | null;
}

export type StorageDriverType = 'postgres' | 'upstash_kv' | 'sqlite';

export interface UserPersistenceDiagnostics {
  storageDriver?: StorageDriverType;
  isServerless?: boolean;
  remoteDbConfigured?: boolean;
  serverlessNoRemoteDb?: boolean;
  storageMode: 'remote_postgres' | 'remote_kv' | 'custom_path' | 'local_sqlite' | 'ephemeral_tmp';
  envAdminConfigured: boolean;
  envAdminEmail: string | null;
  envUsersSeedConfigured: boolean;
  seedUserCount: number;
  totalUserCount: number;
  outOfSyncUsers: boolean;
  envExtensionTokenConfigured: boolean;
  envSessionSecretConfigured: boolean;
}

export interface AuthState {
  needsSetup: boolean;
  envPasscodeConfigured: boolean;
  authenticated: boolean;
  user: UserAccount | null;
  permissions: RolePermissionMap | null;
  storageDriver?: StorageDriverType;
  remoteDbConfigured?: boolean;
  serverlessNoRemoteDb?: boolean;
}

export interface DashboardMetrics {
  totalPosts: number;
  positiveCount: number;
  neutralCount: number;
  negativeCount: number;
  unanalyzedCount: number;
  crisisCount: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  activeGroupsCount: number;
  topGroups: Array<{
    groupId: string;
    groupName: string;
    groupType: GroupType;
    postCount: number;
    negativeCount: number;
    engagementTotal: number;
  }>;
  topTags: Array<{
    tag: string;
    count: number;
  }>;
}

export interface SegmentInsight {
  type: GroupType;
  label: string;
  groupCount: number;
  postCount: number;
  sharePercent: number;
  positiveCount: number;
  neutralCount: number;
  negativeCount: number;
  pendingCount: number;
  crisisCount: number;
  netSentiment: number;
  negativeRate: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  totalEngagement: number;
  avgEngagement: number;
}

export interface WeeklySegmentPoint {
  weekKey: string;
  label: string;
  companyCount: number;
  competitorCount: number;
  communityCount: number;
  totalCount: number;
  positiveCount: number;
  neutralCount: number;
  negativeCount: number;
  negativeRate: number;
}

export interface TopicSamplePost {
  id: string;
  postId: string;
  groupName: string;
  groupType: GroupType;
  authorName: string;
  postedAt: string;
  snippet: string;
  sentiment: SentimentLabel | null;
  isCrisis: boolean;
  engagementTotal: number;
  postUrl: string;
  sourceKind: 'post' | 'comment';
}

export interface TopicInsight {
  id: string;
  label: string;
  description: string;
  totalMentions: number;
  positiveCount: number;
  neutralCount: number;
  negativeCount: number;
  pendingCount: number;
  crisisCount: number;
  praiseRate: number;
  complaintRate: number;
  netSentiment: number;
  companyMentions: number;
  competitorMentions: number;
  communityMentions: number;
  praiseSamples: TopicSamplePost[];
  complaintSamples: TopicSamplePost[];
  otherSamples: TopicSamplePost[];
}

export interface GroupInsightRow {
  groupId: string;
  groupName: string;
  groupType: GroupType;
  postCount: number;
  positiveCount: number;
  neutralCount: number;
  negativeCount: number;
  pendingCount: number;
  crisisCount: number;
  negativeRate: number;
  netSentiment: number;
  totalEngagement: number;
  avgEngagement: number;
}

export interface TagInsightRow {
  tag: string;
  category: string;
  count: number;
  positiveCount: number;
  neutralCount: number;
  negativeCount: number;
  crisisCount: number;
}

export interface InsightsResponse {
  range: string;
  groupType: GroupType | 'all';
  totalPosts: number;
  totalAllSegmentsPosts: number;
  totalAnalyzed: number;
  totalEngagement: number;
  totalCrisis: number;
  generatedAt: string;
  segments: SegmentInsight[];
  weeklyTrend: WeeklySegmentPoint[];
  topics: TopicInsight[];
  groups: GroupInsightRow[];
  topTags: TagInsightRow[];
  topComplaintTopic: { id: string; label: string; count: number; rate: number } | null;
  topPraiseTopic: { id: string; label: string; count: number; rate: number } | null;
}

export interface RepeatAuthorItem {
  authorKey: string;
  authorName: string;
  authorUrl: string;
  totalPosts: number;
  complaintCount: number;
  crisisCount: number;
  groupCount: number;
  groups: Array<{
    groupId: string;
    groupName: string;
    groupType: GroupType;
    count: number;
  }>;
  topTopics: Array<{ label: string; count: number }>;
  classification: 'single_group_repeat' | 'cross_group_repeat';
  firstSeenAt: string;
  lastSeenAt: string;
  samples: TopicSamplePost[];
}

export interface RecurringIssueItem {
  id: string;
  label: string;
  kind: 'topic' | 'tag';
  complaintCount: number;
  crisisCount: number;
  distinctAuthors: number;
  repeatAuthorsCount: number;
  groupCount: number;
  topAuthorSharePercent: number;
  companyCount: number;
  competitorCount: number;
  communityCount: number;
  classification: 'systemic' | 'individual' | 'mixed';
  samples: TopicSamplePost[];
}

export interface PatternsResponse {
  range: string;
  groupType: GroupType | 'all';
  generatedAt: string;
  summary: {
    totalComplaintPosts: number;
    repeatAuthorCount: number;
    crossGroupRepeatAuthorCount: number;
    systemicIssueCount: number;
    individualIssueCount: number;
  };
  repeatAuthors: RepeatAuthorItem[];
  recurringIssues: RecurringIssueItem[];
}

export interface SpikeAlertSettings {
  enabled: boolean;
  multiplier: number;
  minPosts: number;
  cooldownHours: number;
}

export interface SpikeMetricSnapshot {
  current24h: number;
  baselineTotal: number;
  baselineAvgPerDay: number;
  ratio: number;
  isSpiking: boolean;
  thresholdCount: number;
}

export interface SpikeEvent {
  key: string;
  scope: 'overall_negative' | 'overall_crisis' | 'group' | 'topic';
  title: string;
  summary: string;
  current24h: number;
  baselineAvgPerDay: number;
  ratio: number;
  severity: 'high' | 'critical';
  groupName?: string;
  topicLabel?: string;
  samplePostUrl?: string | null;
  samplePostsCount: number;
}

export interface SpikeStatusResponse {
  settings: SpikeAlertSettings;
  checkedAt: string;
  baselineDays: number;
  hasActiveSpike: boolean;
  negative: SpikeMetricSnapshot;
  crisis: SpikeMetricSnapshot;
  events: SpikeEvent[];
}

export type GroupHealthStatus = 'healthy' | 'incomplete' | 'stale' | 'failed' | 'inactive';

export interface GroupCoverageRow {
  dbId: string;
  groupId: string;
  name: string;
  url: string;
  type: GroupType;
  status: GroupStatus;
  sourceKind: SourceKind;
  frequencyMinutes: FrequencyMinutes;
  healthStatus: GroupHealthStatus;
  lastScrapedAt: string | null;
  minutesSinceLastScrape: number | null;
  staleThresholdMinutes: number;
  latestPostAt: string | null;
  lastRunStatus: 'success' | 'failed' | 'idle';
  lastError: string | null;
  lastPostsExpectedDom: number | null;
  lastUncapturedDomCards: number;
  lastCompletenessNote: string | null;
  postsCount14d: number;
  postsCount24h: number;
  negativeCount24h: number;
  crisisCount24h: number;
  incompleteCommentsCount: number;
  unverifiedCommentsCount: number;
  pendingAiCount: number;
  issues: string[];
}

export interface HeatmapCell {
  dayIndex: number;
  dayLabel: string;
  hour: number;
  totalCount: number;
  negativeCount: number;
  crisisCount: number;
  positiveCount: number;
}

export interface FastRisingPostItem {
  id: string;
  postId: string;
  groupId: string;
  groupName: string;
  groupType: GroupType;
  authorName: string;
  postedAt: string;
  postUrl: string;
  snippet: string;
  sentiment: SentimentLabel | null;
  isCrisis: boolean;
  matchedTags: string[];
  likes: number;
  comments: number;
  shares: number;
  capturedComments: number;
  engagementTotal: number;
  ageMinutes: number;
  velocityPerHour: number;
  recentDelta: number | null;
  isEarlyWindow: boolean;
  heatLevel: 'critical' | 'hot' | 'rising' | 'watch';
  commentCompleteness: 'complete' | 'incomplete' | 'unverified';
}

export interface MonitorOverviewResponse {
  range: string;
  groupType: GroupType | 'all';
  windowHours: number;
  generatedAt: string;
  coverageSummary: {
    totalGroups: number;
    activeGroups: number;
    healthyCount: number;
    failedCount: number;
    staleCount: number;
    incompleteCount: number;
    attentionCount: number;
    totalIncompleteComments: number;
    totalPendingAi: number;
  };
  coverageRows: GroupCoverageRow[];
  heatmap: {
    totalPosts: number;
    negativePosts: number;
    maxTotal: number;
    maxNegative: number;
    peakAll: { dayIndex: number; dayLabel: string; hour: number; count: number } | null;
    peakNegative: { dayIndex: number; dayLabel: string; hour: number; count: number } | null;
    cells: HeatmapCell[];
    hourlyTotals: Array<{ hour: number; totalCount: number; negativeCount: number }>;
    dailyTotals: Array<{ dayIndex: number; dayLabel: string; totalCount: number; negativeCount: number }>;
  };
  fastRisingSummary: {
    totalTracked: number;
    criticalCount: number;
    hotCount: number;
    earlyWindowCount: number;
  };
  fastRising: FastRisingPostItem[];
}
