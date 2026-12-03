import { listActivities, participateActivity, ActivityError, type ActivityView } from '../activities.js';
import { HeyboxClient, HeyboxRequestError } from '../client.js';
import { inspect, runDaily } from '../tasks.js';
import type { Config } from '../types.js';
import { beijingDate, beijingTime, PanelStore, toPublicAccount } from './store.js';
import type { PanelOverview, PublicPanelAccount } from './types.js';

export class PanelNotFoundError extends Error {}
export class PanelBusyError extends Error {}

export interface PanelServiceOptions {
  store: PanelStore;
  clientFactory?: (config: Config) => HeyboxClient;
  now?: () => number;
}

function isAuthFailure(error: unknown): boolean {
  if (error instanceof HeyboxRequestError && error.category === 'auth') return true;
  if (error instanceof ActivityError && error.code === 'activity_auth') return true;
  const message = error instanceof Error ? error.message : '';
  return /登录已过期|登录已失效|设备令牌无效|账号不匹配/.test(message);
}

export class PanelService {
  readonly store: PanelStore;
  private readonly clientFactory: (config: Config) => HeyboxClient;
  private readonly now: () => number;
  private readonly runningAccounts = new Set<string>();
  private schedulerTimer: ReturnType<typeof setInterval> | undefined;
  private schedulerBusy = false;

  constructor(options: PanelServiceOptions) {
    this.store = options.store;
    this.clientFactory = options.clientFactory || (config => new HeyboxClient(config));
    this.now = options.now || Date.now;
  }

  getOverview(): PanelOverview {
    const current = this.now();
    return {
      accounts: this.store.listAccounts(),
      settings: this.store.getSettings(),
      history: this.store.listHistory(),
      runningAccountIds: [...this.runningAccounts],
      beijingToday: beijingDate(current),
      beijingNow: beijingTime(current),
    };
  }

  private getRequiredAccount(id: string) {
    const account = this.store.getStoredAccount(id);
    if (!account) throw new PanelNotFoundError('未找到指定账号');
    return account;
  }

  private async withAccountLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    if (this.runningAccounts.has(id)) {
      throw new PanelBusyError('该账号正在执行任务，请稍候');
    }
    this.runningAccounts.add(id);
    try {
      return await fn();
    } finally {
      this.runningAccounts.delete(id);
    }
  }

  async inspectAccount(id: string): Promise<PublicPanelAccount> {
    return this.withAccountLock(id, async () => {
      const account = this.getRequiredAccount(id);
      const client = this.clientFactory(account.config);
      try {
        const result = await inspect(client, id, this.now);
        const current = this.now();
        this.store.updateAccountCheck(
          id,
          {
            at: new Date(current).toISOString(),
            date: beijingDate(current),
            signed: result.signed,
            tasks: result.tasks,
            exp: result.exp,
            ...(result.level !== undefined ? { level: result.level } : {}),
            ...(result.maxExp !== undefined ? { maxExp: result.maxExp } : {}),
            coin: result.coin,
            ...(result.battery !== undefined ? { battery: result.battery } : {}),
          },
          result.profile,
        );
        return toPublicAccount(this.getRequiredAccount(id));
      } catch (error) {
        if (isAuthFailure(error)) {
          this.store.markAuthExpired(id);
        }
        throw error;
      }
    });
  }

  async runAccount(id: string, trigger: 'manual' | 'schedule' = 'manual'): Promise<{
    account: PublicPanelAccount;
    ok: boolean;
    message: string;
  }> {
    return this.withAccountLock(id, async () => {
      const account = this.getRequiredAccount(id);
      const client = this.clientFactory(account.config);
      const nickname = account.config.profile?.nickname;
      try {
        const summary = await runDaily(client, id, { now: this.now, log: () => {} });
        const current = this.now();
        const at = new Date(current).toISOString();
        const date = beijingDate(current);
        const message = `今日任务已完成${summary.expDelta === undefined ? '' : `，经验 +${summary.expDelta}`}，H 币 +${summary.coinDelta}`;

        this.store.updateAccountCheck(
          id,
          {
            at,
            date,
            signed: true,
            tasks: summary.snapshot.tasks,
            exp: summary.snapshot.exp,
            ...(summary.snapshot.level !== undefined ? { level: summary.snapshot.level } : {}),
            ...(summary.snapshot.maxExp !== undefined ? { maxExp: summary.snapshot.maxExp } : {}),
            coin: summary.snapshot.coin,
            ...(summary.snapshot.battery !== undefined ? { battery: summary.snapshot.battery } : {}),
          },
          summary.snapshot.profile,
        );
        this.store.updateAccountRun(id, {
          at,
          date,
          ok: true,
          message,
          ...(summary.expDelta !== undefined ? { expDelta: summary.expDelta } : {}),
          coinDelta: summary.coinDelta,
          ...(summary.batteryDelta !== undefined ? { batteryDelta: summary.batteryDelta } : {}),
          execution: summary.execution,
        });
        this.store.appendHistory({
          at,
          date,
          trigger,
          accountId: id,
          ...(summary.snapshot.profile?.nickname || nickname
            ? { nickname: summary.snapshot.profile?.nickname || nickname }
            : {}),
          ok: true,
          message,
          ...(summary.expDelta !== undefined ? { expDelta: summary.expDelta } : {}),
          coinDelta: summary.coinDelta,
          ...(summary.batteryDelta !== undefined ? { batteryDelta: summary.batteryDelta } : {}),
          execution: summary.execution,
        });
        return { account: toPublicAccount(this.getRequiredAccount(id)), ok: true, message };
      } catch (error) {
        const current = this.now();
        const at = new Date(current).toISOString();
        const date = beijingDate(current);
        const authExpired = isAuthFailure(error);
        const message = error instanceof Error ? error.message : '执行失败';
        this.store.updateAccountRun(id, { at, date, ok: false, message }, authExpired);
        this.store.appendHistory({
          at,
          date,
          trigger,
          accountId: id,
          ...(nickname ? { nickname } : {}),
          ok: false,
          message,
        });
        return { account: toPublicAccount(this.getRequiredAccount(id)), ok: false, message };
      }
    });
  }

  async runAllEnabled(trigger: 'manual' | 'schedule' = 'manual'): Promise<Array<{ id: string; ok: boolean; message: string }>> {
    const ids = this.store.getEnabledAccountIds();
    const results: Array<{ id: string; ok: boolean; message: string }> = [];
    for (const id of ids) {
      if (this.runningAccounts.has(id)) {
        results.push({ id, ok: false, message: '正在执行中，已跳过' });
        continue;
      }
      try {
        const result = await this.runAccount(id, trigger);
        results.push({ id, ok: result.ok, message: result.message });
      } catch (error) {
        results.push({ id, ok: false, message: error instanceof Error ? error.message : '执行失败' });
      }
    }
    return results;
  }

  async listAccountActivities(id: string): Promise<ActivityView[]> {
    const account = this.getRequiredAccount(id);
    const client = this.clientFactory(account.config);
    try {
      return await listActivities(client, id);
    } catch (error) {
      if (isAuthFailure(error)) {
        this.store.markAuthExpired(id);
      }
      throw error;
    }
  }

  async participateAccountActivity(id: string, activityId: string, approvedFollowIds: string[]): Promise<ActivityView> {
    return this.withAccountLock(id, async () => {
      const account = this.getRequiredAccount(id);
      const client = this.clientFactory(account.config);
      try {
        return await participateActivity(client, id, activityId, approvedFollowIds, { now: this.now });
      } catch (error) {
        if (isAuthFailure(error)) {
          this.store.markAuthExpired(id);
        }
        throw error;
      }
    });
  }

  startScheduler(intervalMs = 30_000): void {
    if (this.schedulerTimer) return;
    this.schedulerTimer = setInterval(() => {
      void this.tickScheduler();
    }, intervalMs);
    this.schedulerTimer.unref();
  }

  stopScheduler(): void {
    if (!this.schedulerTimer) return;
    clearInterval(this.schedulerTimer);
    this.schedulerTimer = undefined;
  }

  async tickScheduler(): Promise<boolean> {
    if (this.schedulerBusy) return false;
    const settings = this.store.getSettings();
    if (!settings.scheduleEnabled) return false;
    const current = this.now();
    const today = beijingDate(current);
    const currentTime = beijingTime(current);
    if (settings.lastScheduledDate === today || currentTime < settings.scheduleTime) {
      return false;
    }
    this.schedulerBusy = true;
    try {
      this.store.markScheduledDate(today);
      await this.runAllEnabled('schedule');
      return true;
    } finally {
      this.schedulerBusy = false;
    }
  }
}
