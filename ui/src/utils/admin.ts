export interface AdminActivityDay {
  date: string;
  signups: number;
  active: number;
}

export interface AdminRetention {
  eligible: number;
  retained: number;
  rate: number | null;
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
  aiActionsMonth: number;
  retentionWeek1: AdminRetention;
  retentionWeek5: AdminRetention;
  activity: AdminActivityDay[];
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
}

export interface CleanupReport {
  dryRun: boolean;
  users: string[];
  communities: string[];
  posts: number;
}
