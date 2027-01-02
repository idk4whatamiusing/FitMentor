import { createContext, type Dispatch, type SetStateAction } from "react";
import type {
  AdminAuditRow,
  AdminBroadcast,
  AdminOverview,
  AdminUserRow,
  CleanupReport,
} from "@/utils/admin";

/** Payload shared from the admin layout to its pages (see routes/admin.tsx). */
export interface AdminDataValue {
  overview: AdminOverview;
  loading: boolean;
  rangeDays: number;
  setRangeDays: Dispatch<SetStateAction<number>>;
  lastUpdated: string;
  refreshAll: () => Promise<void>;
  users: AdminUserRow[];
  usersTotal: number;
  usersLoading: boolean;
  searchInput: string;
  setSearchInput: Dispatch<SetStateAction<string>>;
  appliedQuery: string;
  setAppliedQuery: Dispatch<SetStateAction<string>>;
  sort: string;
  setSort: Dispatch<SetStateAction<string>>;
  planFilter: string;
  setPlanFilter: Dispatch<SetStateAction<string>>;
  kindFilter: string;
  setKindFilter: Dispatch<SetStateAction<string>>;
  offset: number;
  setOffset: Dispatch<SetStateAction<number>>;
  loadUsers: (
    q: string,
    nextOffset: number,
    nextSort: string,
    nextPlan: string,
    nextKind: string,
  ) => Promise<void>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  toggleBanRow: (user: AdminUserRow) => Promise<void>;
  togglePersonalBlock: (user: AdminUserRow) => Promise<void>;
  broadcasts: AdminBroadcast[];
  broadcastText: string;
  setBroadcastText: Dispatch<SetStateAction<string>>;
  broadcastHours: number;
  setBroadcastHours: Dispatch<SetStateAction<number>>;
  broadcastBusy: boolean;
  sendBroadcast: () => Promise<void>;
  cancelBroadcast: (id: string) => Promise<void>;
  auditRows: AdminAuditRow[];
  cleanupReport: CleanupReport | null;
  confirmText: string;
  setConfirmText: Dispatch<SetStateAction<string>>;
  cleanupBusy: boolean;
  previewCleanup: () => Promise<void>;
  executeCleanup: () => Promise<void>;
  chartMax: number;
  PAGE_SIZE: number;
}

/** Shared admin layout → page data (overview payload + handlers). */
export const AdminDataContext = createContext<AdminDataValue>(null as unknown as AdminDataValue);
