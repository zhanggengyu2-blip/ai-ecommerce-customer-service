import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function localApiTarget(value: string): URL | null {
  try {
    const url = new URL(value);
    return loopbackHosts.has(url.hostname) && ['http:', 'https:'].includes(url.protocol)
      && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Development server only: credentials stay on this machine, never in browser source. */
export function localSessionMiddleware(options: { target: string; accessFile: string }) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.url?.split('?')[0] !== '/api/auth/local-session') return next();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const fail = (status: number, message: string) => {
      res.statusCode = status;
      res.end(JSON.stringify({ detail: { code: 'LOCAL_ENTRY_UNAVAILABLE', message } }));
    };
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return fail(405, '请通过本地工作台进入');
    }
    const host = req.headers.host;
    const origin = req.headers.origin;
    const target = localApiTarget(options.target);
    try {
      const local = new URL('http://' + host);
      if (!host || !loopbackHosts.has(local.hostname) || !target
          || !loopbackAddresses.has(req.socket.remoteAddress || '')
          || req.headers['x-local-entry'] !== '1'
          || (origin && origin !== local.origin)
          || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin'
              && req.headers['sec-fetch-site'] !== 'none')) {
        return fail(403, '仅支持从本机工作台进入');
      }
    } catch {
      return fail(403, '仅支持从本机工作台进入');
    }
    let access: { staff_account?: unknown; staff_password?: unknown };
    try {
      access = JSON.parse(await readFile(options.accessFile, 'utf8'));
      if (typeof access.staff_account !== 'string' || typeof access.staff_password !== 'string') {
        throw new Error('Invalid local account');
      }
    } catch {
      return fail(503, '请先启动本地后端服务，再重新进入工作台');
    }
    try {
      const response = await fetch(new URL('/api/auth/login', target), {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: access.staff_account, password: access.staff_password }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return fail(503, '本地账号暂不可用，请检查后端服务后重试');
      const value = await response.json() as { access_token?: unknown };
      if (typeof value.access_token !== 'string' || !value.access_token) {
        return fail(502, '暂时无法进入工作台，请稍后重试');
      }
      // Return only the session; never forward the local password or other secrets.
      res.end(JSON.stringify({ access_token: value.access_token }));
    } catch {
      return fail(503, '后端服务尚未连接，请启动后端后重试');
    }
  };
}

export function localSessionPlugin(options: { target: string; accessFile: string }): Plugin {
  return {
    name: 'local-workspace-entry',
    apply: 'serve',
    configureServer(server) {
      const host = server.config.server.host;
      if (host && (typeof host !== 'string' || (!loopbackAddresses.has(host) && !loopbackHosts.has(host)))) return;
      server.middlewares.use(localSessionMiddleware(options));
    },
  };
}
