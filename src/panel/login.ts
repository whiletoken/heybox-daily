import { createHash, randomUUID } from 'node:crypto';
import { HeyboxApiError } from '../client.js';
import { normalizePhone, prepareLogin, sendLoginCode, verifyLoginCode, type LoginDependencies } from '../login.js';
import type { Config } from '../types.js';
import type { PanelStore } from './store.js';
import type { LoginChallengeResponse } from './types.js';

type ChallengePhase =
  | { status: 'sent' }
  | { status: 'captcha'; operation: 'send' | 'verify'; appId: string; code?: string };

interface PendingChallenge {
  config: Config;
  phone: string;
  expiresAt: number;
  attempts: number;
  captchaAttempts: number;
  usedTickets: Set<string>;
  phase: ChallengePhase;
  busy: boolean;
  timer: ReturnType<typeof setTimeout>;
}

export interface LoginChallengeOptions {
  store: PanelStore;
  prepare?: (deps?: LoginDependencies) => Promise<Config>;
  sendCode?: (config: Config, phone: string, deps?: LoginDependencies) => Promise<void>;
  verifyCode?: (config: Config, phone: string, code: string, deps?: LoginDependencies) => Promise<Config>;
  now?: () => number;
}

const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_ACTIVE_OPERATIONS = 4;
const MAX_PENDING_CHALLENGES = 50;

export class LoginChallengeManager {
  private readonly store: PanelStore;
  private readonly prepare: (deps?: LoginDependencies) => Promise<Config>;
  private readonly sendCode: (config: Config, phone: string, deps?: LoginDependencies) => Promise<void>;
  private readonly verifyCode: (config: Config, phone: string, code: string, deps?: LoginDependencies) => Promise<Config>;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingChallenge>();
  private active = 0;

  constructor(options: LoginChallengeOptions) {
    this.store = options.store;
    this.prepare = options.prepare || (deps => prepareLogin(deps));
    this.sendCode = options.sendCode || ((config, phone, deps) => sendLoginCode(config, phone, deps));
    this.verifyCode = options.verifyCode || ((config, phone, code, deps) => verifyLoginCode(config, phone, code, deps));
    this.now = options.now || Date.now;
  }

  private remove(id: string): void {
    const item = this.pending.get(id);
    if (item) clearTimeout(item.timer);
    this.pending.delete(id);
  }

  private cleanup(): void {
    const current = this.now();
    for (const [id, item] of this.pending) {
      if (item.expiresAt <= current) this.remove(id);
    }
  }

  private get(id: string): PendingChallenge {
    this.cleanup();
    const item = this.pending.get(id);
    if (!item) throw new Error('登录会话已失效或过期，请重新获取验证码');
    if (item.busy) throw new Error('验证正在处理中，请稍候');
    if (this.active >= MAX_ACTIVE_OPERATIONS) throw new Error('登录操作繁忙，请稍后再试');
    return item;
  }

  private toProgress(id: string, item: PendingChallenge, message?: string): LoginChallengeResponse {
    if (item.phase.status === 'captcha') {
      return {
        challengeId: id,
        status: 'captcha',
        appId: item.phase.appId,
        expiresAt: item.expiresAt,
        ...(message ? { message } : {}),
      };
    }
    return {
      challengeId: id,
      status: 'sent',
      expiresAt: item.expiresAt,
      retryAfter: 60,
      ...(message ? { message } : {}),
    };
  }

  async begin(phoneInput: string): Promise<LoginChallengeResponse> {
    this.cleanup();
    if (this.active >= MAX_ACTIVE_OPERATIONS || this.pending.size >= MAX_PENDING_CHALLENGES) {
      throw new Error('当前登录请求较多，请稍后再试');
    }
    const phone = normalizePhone(phoneInput);
    this.active++;
    try {
      const config = await this.prepare();
      let phase: ChallengePhase = { status: 'sent' };
      try {
        await this.sendCode(config, phone);
      } catch (error) {
        if (error instanceof HeyboxApiError && error.captchaRequired && error.captchaAppId) {
          phase = { status: 'captcha', operation: 'send', appId: error.captchaAppId };
        } else {
          throw error;
        }
      }
      const id = randomUUID();
      const expiresAt = this.now() + CHALLENGE_TTL_MS;
      const timer = setTimeout(() => this.remove(id), CHALLENGE_TTL_MS);
      timer.unref();
      const item: PendingChallenge = {
        config,
        phone,
        expiresAt,
        attempts: 0,
        captchaAttempts: 0,
        usedTickets: new Set(),
        phase,
        busy: false,
        timer,
      };
      this.pending.set(id, item);
      return this.toProgress(id, item);
    } finally {
      this.active--;
    }
  }

  async verify(challengeId: string, codeInput: string): Promise<LoginChallengeResponse> {
    const item = this.get(challengeId);
    if (item.phase.status !== 'sent') throw new Error('请先完成人机验证');
    const code = codeInput.trim();
    if (!/^\d{4,8}$/.test(code)) throw new Error('验证码应为 4 至 8 位数字');

    item.busy = true;
    item.attempts++;
    this.active++;
    try {
      try {
        const authenticated = await this.verifyCode(item.config, item.phone, code);
        this.remove(challengeId);
        const account = this.store.upsertAccount(authenticated);
        return { status: 'authenticated', account };
      } catch (error) {
        if (error instanceof HeyboxApiError && error.captchaRequired && error.captchaAppId) {
          if (item.captchaAttempts >= 3) {
            this.remove(challengeId);
            throw new Error('人机验证次数已用完，请重新获取验证码');
          }
          item.phase = { status: 'captcha', operation: 'verify', appId: error.captchaAppId, code };
          return this.toProgress(challengeId, item);
        }
        if (item.attempts >= 3 || !(error instanceof HeyboxApiError && error.retryCode)) {
          this.remove(challengeId);
        }
        throw error;
      }
    } finally {
      item.busy = false;
      this.active--;
    }
  }

  async completeCaptcha(challengeId: string, ticket: string, randstr: string): Promise<LoginChallengeResponse> {
    const item = this.get(challengeId);
    if (item.phase.status !== 'captcha') throw new Error('当前无需人机验证，请直接输入验证码');
    if (!ticket || !randstr || ticket.length > 2048 || randstr.length > 256) {
      throw new Error('人机验证凭据无效，请重新验证');
    }
    const ticketHash = createHash('sha256').update(ticket).digest('hex');
    if (item.usedTickets.has(ticketHash)) {
      throw new Error('该人机验证凭据已使用，请重新验证');
    }

    const phase = item.phase;
    item.usedTickets.add(ticketHash);
    item.captchaAttempts++;
    item.busy = true;
    this.active++;
    try {
      const proof = { ticket, randstr };
      if (phase.operation === 'send') {
        try {
          await this.sendCode(item.config, item.phone, { captcha: proof });
          item.phase = { status: 'sent' };
          return this.toProgress(challengeId, item);
        } catch (error) {
          if (error instanceof HeyboxApiError && error.captchaRequired && error.captchaAppId) {
            if (item.captchaAttempts >= 3) {
              this.remove(challengeId);
              throw new Error('人机验证次数已用完，请重新获取验证码');
            }
            item.phase = { status: 'captcha', operation: 'send', appId: error.captchaAppId };
            return this.toProgress(challengeId, item);
          }
          this.remove(challengeId);
          throw error;
        }
      }

      try {
        const authenticated = await this.verifyCode(item.config, item.phone, phase.code!, { captcha: proof });
        this.remove(challengeId);
        const account = this.store.upsertAccount(authenticated);
        return { status: 'authenticated', account };
      } catch (error) {
        if (error instanceof HeyboxApiError && error.captchaRequired && error.captchaAppId) {
          if (item.captchaAttempts >= 3) {
            this.remove(challengeId);
            throw new Error('人机验证次数已用完，请重新获取验证码');
          }
          item.phase = { status: 'captcha', operation: 'verify', appId: error.captchaAppId, code: phase.code };
          return this.toProgress(challengeId, item);
        }
        if (
          item.captchaAttempts >= 3 ||
          item.attempts >= 3 ||
          item.expiresAt <= this.now() ||
          !(error instanceof HeyboxApiError && error.retryCode)
        ) {
          this.remove(challengeId);
          throw error;
        }
        item.phase = { status: 'sent' };
        const message = error instanceof Error ? error.message : '验证码未通过，请核对后重试';
        return this.toProgress(challengeId, item, message);
      }
    } finally {
      item.busy = false;
      this.active--;
    }
  }

  cancel(challengeId: string): void {
    this.remove(challengeId);
  }
}
