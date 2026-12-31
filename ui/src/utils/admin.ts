import type { QuotaWindow } from "./sse";

export interface AdminActivityDay {
  date: string;
  signups: number;
  active: number;
  ai: number;
  posts: number;
  visits?: number;
}

export interface AdminRetention {
  eligible: number;
  retained: number;
  rate: number | null;
}

export interface AdminDelta {
  current: number;
  previous: number;
  changePct: number | null;
}

export interface AdminCohort {
  weekStart: string;
  signups: number;
  week1: AdminRetention;
  week5: AdminRetention;
}

export interface AdminOverview {
  isAdmin: boolean;
  totalUsers: number;
  teamAccounts: number;
  signupsToday: number;
  signups7d: number;
  signups30d: number;
  activeToday: number;
  active7d: number;
  active30d: number;
  totalPosts: number;
  openReports: number;
  aiActionsMonth: number;
  retentionWeek1: AdminRetention;
  retentionWeek5: AdminRetention;
  activity: AdminActivityDay[];
  rangeDays: number;
  deltas: {
    signups: AdminDelta;
    active: AdminDelta;
  };
  planCounts: {
    free: number;
    pro: number;
    premium: number;
    unlimited: number;
  };
  mrr: number;
  funnel: {
    signedUp: number;
    profileComplete: number;
    firstWorkout: number;
    firstChat: number;
    retained7: number;
  };
  cohorts: AdminCohort[];
  aiByFeature: { feature: string; total: number; previous?: number; changePct?: number | null }[];
  visits: number;
  visitSignupPct: number | null;
  sources: {
    source: string;
    visits: number;
    signups: number;
    conversionPct: number | null;
  }[];
  retentionByPlan: Record<string, { week1: AdminRetention; week5: AdminRetention }>;
  retentionBySource: {
    source: string;
    total: number;
    week1: AdminRetention;
    week5: AdminRetention;
  }[];
  lifecycle: {
    newByTier: { pro: number; premium: number; unlimited: number };
    newPaidTotal: number;
    canceled: number;
    pastDueNow: number;
    activePaid: number;
  };
  churnPct: number | null;
  adoption: {
    passkeyUsers: number;
    passkeyPct: number | null;
    totpUsers: number;
    totpPct: number | null;
    totalReal: number;
  };
  platformLogins: { web: number; native: number; unknown: number };
  productActions: { dmSent: number; passkeyAdded: number; totpEnabled: number; comments: number };
  gateBlocks: { feature: string; count: number }[];
  topAiUsers: { name: string; email: string; used: number; plan: string }[];
  medianDaysToWorkout: number | null;
  medianDaysToChat: number | null;
  streakBuckets: { zero: number; oneToSix: number; sevenTo29: number; thirtyPlus: number };
  stickinessPct: number | null;
  commentsInRange: number;
  aiDenialsRange: number;
  estimatedAiCostMonth: number;
  costPerUserInr: number;
  budgetUsedPct: number;
  unitCostInr: number;
}

export interface AdminUserRow {
  id: string;
  sub: string;
  email: string;
  name: string;
  createdAt: string;
  accountKind: string;
  plan: string;
  postCount: number;
  lastActive: string | null;
  banned: boolean;
  blockedByMe: boolean;
}

export interface AdminUserDetail {
  user: {
    id: string;
    sub: string;
    email: string;
    name: string;
    createdAt: string;
    accountKind: string;
    banned: boolean;
    plan: string;
  };
  profile: {
    name?: string | null;
    age?: number | null;
    gender?: string | null;
    heightCm?: number | null;
    weightKg?: number | null;
    goal?: string | null;
    place?: string | null;
    experience?: string | null;
    diet?: string | null;
    daysPerWeek?: number | null;
    budgetPerDay?: number | null;
    healthConditions?: string[];
    avatarKey?: string | null;
    avatarUrl?: string | null;
    createdAt?: string | null;
  } | null;
  subscription: {
    tier: string;
    status: string;
    currentPeriodEnd: string;
    paymentMethod: string;
  } | null;
  quota: {
    used: number;
    limit: number;
    windows: QuotaWindow[];
  } | null;
  postCount: number;
  commentCount: number;
  workoutDays30: number;
  lastActive: string | null;
  recentPosts: {
    id: string;
    created_at: string;
    community_id: string | null;
    text: string;
  }[];
}

export interface AdminAuditRow {
  id: string;
  adminSub: string;
  action: string;
  target: string;
  details: Record<string, string | number | boolean>;
  createdAt: string;
}

export interface AdminBroadcast {
  id: string;
  text: string;
  active: boolean;
  createdAt: string;
  expiresAt: number;
}

export interface CleanupReport {
  dryRun: boolean;
  users: string[];
  communities: string[];
  posts: number;
}
