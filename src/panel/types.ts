import type { AccountProfile, Config, TaskExecution } from '../types.js';

export type AccountStatus = 'active' | 'paused' | 'auth_expired';

export interface AccountCheckSnapshot {
  at: string;
  date: string;
  signed: boolean;
  tasks: Array<{ id: string; title?: string; state?: string }>;
  exp: number;
  level?: number;
  maxExp?: number;
  coin: number;
  battery?: number;
}

export interface AccountRunSummary {
  at: string;
  date: string;
  ok: boolean;
  message: string;
  expDelta?: number;
  coinDelta?: number;
  batteryDelta?: number;
  execution?: TaskExecution;
}

export interface StoredPanelAccount {
  id: string;
  config: Config;
  enabled: boolean;
  status: AccountStatus;
  addedAt: string;
  updatedAt: string;
  lastCheck?: AccountCheckSnapshot;
  lastRun?: AccountRunSummary;
}

export interface PublicPanelAccount {
  id: string;
  profile?: AccountProfile;
  enabled: boolean;
  status: AccountStatus;
  addedAt: string;
  updatedAt: string;
  lastCheck?: AccountCheckSnapshot;
  lastRun?: AccountRunSummary;
}

export interface PanelSettings {
  scheduleEnabled: boolean;
  scheduleTime: string;
  lastScheduledDate?: string;
}

export interface PanelHistoryEntry {
  id: string;
  at: string;
  date: string;
  trigger: 'manual' | 'schedule';
  accountId: string;
  nickname?: string;
  ok: boolean;
  message: string;
  expDelta?: number;
  coinDelta?: number;
  batteryDelta?: number;
  execution?: TaskExecution;
}

export interface PanelStateFile {
  settings: PanelSettings;
  history: PanelHistoryEntry[];
}

export interface PanelOverview {
  accounts: PublicPanelAccount[];
  settings: PanelSettings;
  history: PanelHistoryEntry[];
  runningAccountIds: string[];
  beijingToday: string;
  beijingNow: string;
}

export type LoginChallengeResponse =
  | { challengeId: string; status: 'sent'; expiresAt: number; retryAfter: number; message?: string }
  | { challengeId: string; status: 'captcha'; appId: string; expiresAt: number; message?: string }
  | { status: 'authenticated'; account: PublicPanelAccount };
