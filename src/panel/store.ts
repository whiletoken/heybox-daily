import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { saveConfig, validateConfig } from '../config.js';
import { accountProfile } from '../profile.js';
import type { Config } from '../types.js';
import type {
  AccountCheckSnapshot,
  AccountRunSummary,
  AccountStatus,
  PanelHistoryEntry,
  PanelSettings,
  PanelStateFile,
  PublicPanelAccount,
  StoredPanelAccount,
} from './types.js';

const MAX_HISTORY_ENTRIES = 200;
const DEFAULT_SETTINGS: PanelSettings = {
  scheduleEnabled: false,
  scheduleTime: '09:15',
};

export function beijingDate(now = Date.now()): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

export function beijingTime(now = Date.now()): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(11, 16);
}

export function beijingDateTime(now = Date.now()): string {
  const iso = new Date(now + 8 * 3600_000).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

export function isValidScheduleTime(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function writeJsonAtomic(file: string, data: unknown, mode: number, dirMode: number): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: dirMode });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode, flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function readJsonSafe(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

export function toPublicAccount(account: StoredPanelAccount): PublicPanelAccount {
  const profile = accountProfile(account.config.profile);
  return {
    id: account.id,
    ...(profile ? { profile } : {}),
    enabled: account.enabled,
    status: account.status,
    addedAt: account.addedAt,
    updatedAt: account.updatedAt,
    ...(account.lastCheck ? { lastCheck: account.lastCheck } : {}),
    ...(account.lastRun ? { lastRun: account.lastRun } : {}),
  };
}

export interface PanelStoreOptions {
  privateDir?: string;
  stateDir?: string;
  now?: () => number;
}

export class PanelStore {
  readonly accountsFile: string;
  readonly legacyConfigFile: string;
  readonly stateFile: string;
  private readonly now: () => number;
  private accounts: StoredPanelAccount[] = [];
  private state: PanelStateFile = { settings: { ...DEFAULT_SETTINGS }, history: [] };

  constructor(options: PanelStoreOptions = {}) {
    const privateDir = path.resolve(options.privateDir || process.env.HEYBOX_PRIVATE_DIR || 'private');
    const stateDir = path.resolve(options.stateDir || process.env.HEYBOX_STATE_DIR || 'state');
    this.accountsFile = path.join(privateDir, 'panel-accounts.json');
    this.legacyConfigFile = path.resolve(process.env.HEYBOX_CONFIG || path.join(privateDir, 'config.json'));
    this.stateFile = path.join(stateDir, 'panel-state.json');
    this.now = options.now || Date.now;
    this.load();
  }

  private load(): void {
    const rawAccounts = readJsonSafe(this.accountsFile);
    const loaded: StoredPanelAccount[] = [];
    if (Array.isArray(rawAccounts)) {
      for (const entry of rawAccounts) {
        if (!entry || typeof entry !== 'object') continue;
        const record = entry as Record<string, unknown>;
        try {
          const config = validateConfig(record.config);
          const id = config.session.heybox_id;
          if (loaded.some(item => item.id === id)) continue;
          const enabled = typeof record.enabled === 'boolean' ? record.enabled : true;
          const status: AccountStatus =
            record.status === 'paused' || record.status === 'auth_expired'
              ? record.status
              : enabled
                ? 'active'
                : 'paused';
          const nowIso = new Date(this.now()).toISOString();
          loaded.push({
            id,
            config,
            enabled,
            status,
            addedAt: typeof record.addedAt === 'string' ? record.addedAt : nowIso,
            updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : nowIso,
            ...(record.lastCheck && typeof record.lastCheck === 'object'
              ? { lastCheck: record.lastCheck as AccountCheckSnapshot }
              : {}),
            ...(record.lastRun && typeof record.lastRun === 'object'
              ? { lastRun: record.lastRun as AccountRunSummary }
              : {}),
          });
        } catch {
          /* Ignore corrupted account entry so remaining accounts still load. */
        }
      }
    }
    this.accounts = loaded;
    this.importLegacyConfigIfMissing();

    const rawState = readJsonSafe(this.stateFile);
    if (rawState && typeof rawState === 'object') {
      const record = rawState as Record<string, unknown>;
      const rawSettings = record.settings as Record<string, unknown> | undefined;
      const scheduleTime =
        typeof rawSettings?.scheduleTime === 'string' && isValidScheduleTime(rawSettings.scheduleTime)
          ? rawSettings.scheduleTime
          : DEFAULT_SETTINGS.scheduleTime;
      const scheduleEnabled =
        typeof rawSettings?.scheduleEnabled === 'boolean'
          ? rawSettings.scheduleEnabled
          : DEFAULT_SETTINGS.scheduleEnabled;
      const lastScheduledDate =
        typeof rawSettings?.lastScheduledDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawSettings.lastScheduledDate)
          ? rawSettings.lastScheduledDate
          : undefined;
      const history = Array.isArray(record.history)
        ? (record.history.filter(item => item && typeof item === 'object').slice(0, MAX_HISTORY_ENTRIES) as PanelHistoryEntry[])
        : [];
      this.state = {
        settings: {
          scheduleEnabled,
          scheduleTime,
          ...(lastScheduledDate ? { lastScheduledDate } : {}),
        },
        history,
      };
    }
  }

  private importLegacyConfigIfMissing(): void {
    const raw = readJsonSafe(this.legacyConfigFile);
    if (!raw) return;
    try {
      const config = validateConfig(raw);
      const id = config.session.heybox_id;
      if (this.accounts.some(item => item.id === id)) return;
      const nowIso = new Date(this.now()).toISOString();
      this.accounts.push({
        id,
        config,
        enabled: true,
        status: 'active',
        addedAt: nowIso,
        updatedAt: nowIso,
      });
      this.saveAccounts();
    } catch {
      /* Ignore unreadable or invalid legacy config file. */
    }
  }

  private saveAccounts(): void {
    writeJsonAtomic(this.accountsFile, this.accounts, 0o600, 0o700);
  }

  private saveState(): void {
    writeJsonAtomic(this.stateFile, this.state, 0o644, 0o755);
  }

  private syncLegacyConfig(config: Config): void {
    const existing = readJsonSafe(this.legacyConfigFile);
    if (!existing) {
      saveConfig(config, this.legacyConfigFile);
      return;
    }
    try {
      const parsed = validateConfig(existing);
      if (parsed.session.heybox_id === config.session.heybox_id) {
        saveConfig(config, this.legacyConfigFile);
      }
    } catch {
      /* Preserve unparseable user-managed legacy config. */
    }
  }

  listAccounts(): PublicPanelAccount[] {
    this.importLegacyConfigIfMissing();
    return this.accounts.map(toPublicAccount);
  }

  getStoredAccount(id: string): StoredPanelAccount | undefined {
    this.importLegacyConfigIfMissing();
    const account = this.accounts.find(item => item.id === id);
    return account ? structuredClone(account) : undefined;
  }

  getEnabledAccountIds(): string[] {
    this.importLegacyConfigIfMissing();
    return this.accounts.filter(item => item.enabled && item.status !== 'auth_expired').map(item => item.id);
  }

  upsertAccount(input: Config): PublicPanelAccount {
    const config = validateConfig(input);
    const id = config.session.heybox_id;
    const nowIso = new Date(this.now()).toISOString();
    const existing = this.accounts.find(item => item.id === id);
    if (existing) {
      existing.config = {
        ...config,
        ...(config.profile || existing.config.profile ? { profile: config.profile || existing.config.profile } : {}),
      };
      existing.enabled = true;
      existing.status = 'active';
      existing.updatedAt = nowIso;
      this.saveAccounts();
      this.syncLegacyConfig(existing.config);
      return toPublicAccount(existing);
    }
    const created: StoredPanelAccount = {
      id,
      config,
      enabled: true,
      status: 'active',
      addedAt: nowIso,
      updatedAt: nowIso,
    };
    this.accounts.push(created);
    this.saveAccounts();
    this.syncLegacyConfig(created.config);
    return toPublicAccount(created);
  }

  setAccountEnabled(id: string, enabled: boolean): PublicPanelAccount {
    const account = this.accounts.find(item => item.id === id);
    if (!account) throw new Error('未找到指定账号');
    account.enabled = enabled;
    if (account.status !== 'auth_expired') {
      account.status = enabled ? 'active' : 'paused';
    }
    account.updatedAt = new Date(this.now()).toISOString();
    this.saveAccounts();
    return toPublicAccount(account);
  }

  updateAccountCheck(id: string, check: AccountCheckSnapshot, profile?: Config['profile']): void {
    const account = this.accounts.find(item => item.id === id);
    if (!account) return;
    account.lastCheck = check;
    if (profile) account.config.profile = profile;
    account.status = account.enabled ? 'active' : 'paused';
    account.updatedAt = new Date(this.now()).toISOString();
    this.saveAccounts();
  }

  updateAccountRun(id: string, run: AccountRunSummary, authExpired = false): void {
    const account = this.accounts.find(item => item.id === id);
    if (!account) return;
    account.lastRun = run;
    if (authExpired) {
      account.status = 'auth_expired';
    } else if (account.status === 'auth_expired' || run.ok) {
      account.status = account.enabled ? 'active' : 'paused';
    }
    account.updatedAt = new Date(this.now()).toISOString();
    this.saveAccounts();
  }

  markAuthExpired(id: string): void {
    const account = this.accounts.find(item => item.id === id);
    if (!account) return;
    account.status = 'auth_expired';
    account.updatedAt = new Date(this.now()).toISOString();
    this.saveAccounts();
  }

  deleteAccount(id: string): boolean {
    const index = this.accounts.findIndex(item => item.id === id);
    if (index === -1) return false;
    this.accounts.splice(index, 1);
    this.saveAccounts();
    const raw = readJsonSafe(this.legacyConfigFile);
    if (raw) {
      try {
        const parsed = validateConfig(raw);
        if (parsed.session.heybox_id === id) {
          rmSync(this.legacyConfigFile, { force: true });
        }
      } catch {
        /* Leave unrecognized legacy config untouched. */
      }
    }
    return true;
  }

  getSettings(): PanelSettings {
    return { ...this.state.settings };
  }

  updateSettings(patch: Partial<Pick<PanelSettings, 'scheduleEnabled' | 'scheduleTime'>>): PanelSettings {
    if (patch.scheduleTime !== undefined) {
      if (!isValidScheduleTime(patch.scheduleTime)) {
        throw new Error('定时时间格式应为 HH:MM（例如 09:15）');
      }
      this.state.settings.scheduleTime = patch.scheduleTime;
    }
    if (patch.scheduleEnabled !== undefined) {
      this.state.settings.scheduleEnabled = patch.scheduleEnabled;
    }
    this.saveState();
    return this.getSettings();
  }

  markScheduledDate(date: string): void {
    this.state.settings.lastScheduledDate = date;
    this.saveState();
  }

  listHistory(): PanelHistoryEntry[] {
    return structuredClone(this.state.history);
  }

  appendHistory(entry: Omit<PanelHistoryEntry, 'id'>): PanelHistoryEntry {
    const item: PanelHistoryEntry = { id: randomUUID(), ...entry };
    this.state.history.unshift(item);
    if (this.state.history.length > MAX_HISTORY_ENTRIES) {
      this.state.history.length = MAX_HISTORY_ENTRIES;
    }
    this.saveState();
    return item;
  }
}
