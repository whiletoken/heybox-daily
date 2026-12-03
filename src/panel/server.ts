import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LoginChallengeManager } from './login.js';
import { PanelBusyError, PanelNotFoundError, type PanelService } from './service.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function resolvePublicDir(): string {
  const localDist = fileURLToPath(new URL('./public', import.meta.url));
  if (existsSync(path.join(localDist, 'index.html'))) return localDist;
  return fileURLToPath(new URL('../../src/panel/public', import.meta.url));
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request: IncomingMessage, maxBytes = 16_384): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (Buffer.byteLength(raw) > maxBytes) {
      throw new HttpError(413, '请求内容过大');
    }
  }
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new HttpError(400, '请求体不是有效的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, '请求参数格式无效');
  }
  return parsed as Record<string, unknown>;
}

function serveStatic(response: ServerResponse, publicDir: string, pathname: string): boolean {
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = path.resolve(publicDir, relativePath);
  const rootPrefix = publicDir.endsWith(path.sep) ? publicDir : `${publicDir}${path.sep}`;
  if (resolved !== publicDir && !resolved.startsWith(rootPrefix)) {
    return false;
  }
  if (!existsSync(resolved)) return false;
  const ext = path.extname(resolved);
  const contentType = MIME_TYPES[ext];
  if (!contentType) return false;
  response.writeHead(200, {
    'content-type': contentType,
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    'x-content-type-options': 'nosniff',
  });
  response.end(readFileSync(resolved));
  return true;
}

export interface PanelServerDependencies {
  service: PanelService;
  login: LoginChallengeManager;
  publicDir?: string;
}

export function createPanelServer({ service, login, publicDir = resolvePublicDir() }: PanelServerDependencies) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = request.method || 'GET';

    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        response.writeHead(405).end();
        return;
      }
      if (serveStatic(response, publicDir, pathname)) return;
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not Found');
      return;
    }

    try {
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(response, 200, { ok: true, timestamp: new Date().toISOString() });
        return;
      }

      if (method === 'GET' && pathname === '/api/overview') {
        sendJson(response, 200, service.getOverview());
        return;
      }

      if (method === 'POST' && pathname === '/api/accounts/run-all') {
        const results = await service.runAllEnabled('manual');
        sendJson(response, 200, { results, overview: service.getOverview() });
        return;
      }

      const accountMatch = /^\/api\/accounts\/(\d{1,20})(?:\/(check|run|activities))?$/.exec(pathname);
      if (accountMatch) {
        const accountId = accountMatch[1];
        const sub = accountMatch[2];
        if (!sub && method === 'PATCH') {
          const body = await readJsonBody(request);
          if (typeof body.enabled !== 'boolean') {
            throw new HttpError(400, 'enabled 参数必须为布尔值');
          }
          if (!service.store.getStoredAccount(accountId)) {
            throw new PanelNotFoundError('未找到指定账号');
          }
          const account = service.store.setAccountEnabled(accountId, body.enabled);
          sendJson(response, 200, { account });
          return;
        }
        if (!sub && method === 'DELETE') {
          const removed = service.store.deleteAccount(accountId);
          if (!removed) throw new PanelNotFoundError('未找到指定账号');
          sendJson(response, 200, { ok: true });
          return;
        }
        if (sub === 'check' && method === 'POST') {
          const account = await service.inspectAccount(accountId);
          sendJson(response, 200, { account });
          return;
        }
        if (sub === 'run' && method === 'POST') {
          const result = await service.runAccount(accountId, 'manual');
          sendJson(response, 200, result);
          return;
        }
        if (sub === 'activities' && method === 'GET') {
          const activities = await service.listAccountActivities(accountId);
          sendJson(response, 200, { activities });
          return;
        }
      }

      const joinMatch = /^\/api\/accounts\/(\d{1,20})\/activities\/(\d{1,20})\/join$/.exec(pathname);
      if (joinMatch && method === 'POST') {
        const [, accountId, activityId] = joinMatch;
        const body = await readJsonBody(request);
        const approvedFollowIds = Array.isArray(body.approvedFollowIds)
          ? body.approvedFollowIds.filter((item): item is string => typeof item === 'string' && /^\d{1,20}$/.test(item))
          : [];
        const activity = await service.participateAccountActivity(accountId, activityId, approvedFollowIds);
        sendJson(response, 200, { activity });
        return;
      }

      if (method === 'POST' && pathname === '/api/login/begin') {
        const body = await readJsonBody(request);
        if (typeof body.phone !== 'string' || !body.phone.trim()) {
          throw new HttpError(400, '请输入手机号');
        }
        sendJson(response, 200, await login.begin(body.phone));
        return;
      }

      if (method === 'POST' && pathname === '/api/login/verify') {
        const body = await readJsonBody(request);
        if (typeof body.challengeId !== 'string' || typeof body.code !== 'string') {
          throw new HttpError(400, '缺少登录会话或验证码');
        }
        sendJson(response, 200, await login.verify(body.challengeId, body.code));
        return;
      }

      if (method === 'POST' && pathname === '/api/login/captcha') {
        const body = await readJsonBody(request);
        if (
          typeof body.challengeId !== 'string' ||
          typeof body.ticket !== 'string' ||
          typeof body.randstr !== 'string'
        ) {
          throw new HttpError(400, '缺少人机验证凭据');
        }
        sendJson(response, 200, await login.completeCaptcha(body.challengeId, body.ticket, body.randstr));
        return;
      }

      if (method === 'POST' && pathname === '/api/login/cancel') {
        const body = await readJsonBody(request);
        if (typeof body.challengeId === 'string') {
          login.cancel(body.challengeId);
        }
        sendJson(response, 200, { ok: true });
        return;
      }

      if (method === 'PATCH' && pathname === '/api/settings') {
        const body = await readJsonBody(request);
        const patch: { scheduleEnabled?: boolean; scheduleTime?: string } = {};
        if (body.scheduleEnabled !== undefined) {
          if (typeof body.scheduleEnabled !== 'boolean') {
            throw new HttpError(400, 'scheduleEnabled 必须为布尔值');
          }
          patch.scheduleEnabled = body.scheduleEnabled;
        }
        if (body.scheduleTime !== undefined) {
          if (typeof body.scheduleTime !== 'string') {
            throw new HttpError(400, 'scheduleTime 必须为 HH:MM 字符串');
          }
          patch.scheduleTime = body.scheduleTime;
        }
        const settings = service.store.updateSettings(patch);
        sendJson(response, 200, { settings });
        return;
      }

      sendJson(response, 404, { error: '接口不存在' });
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      if (error instanceof PanelNotFoundError) {
        sendJson(response, 404, { error: error.message });
        return;
      }
      if (error instanceof PanelBusyError) {
        sendJson(response, 409, { error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : '操作失败';
      sendJson(response, 400, { error: message });
    }
  });

  server.requestTimeout = 300_000;
  server.headersTimeout = 15_000;
  return server;
}
