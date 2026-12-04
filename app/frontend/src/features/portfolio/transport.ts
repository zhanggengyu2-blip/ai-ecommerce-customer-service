import { ApiError } from '../live/api.ts';
import { adminRequest, createAdminState } from './admin.ts';
import { createServiceState, seedServiceTraces, serviceRequest } from './service.ts';

const STORAGE_KEY = 'zack-service-portfolio:v1';
const VISITOR_PREFIX = 'portfolio-visitor:';
const ACTOR_KEY = 'portfolio-active-employee';

export interface PortfolioState {
  version: 1;
  admin: ReturnType<typeof createAdminState>;
  service: ReturnType<typeof createServiceState>;
}

export interface PortfolioRequest {
  path: string;
  method: string;
  params: URLSearchParams;
  body: unknown;
  token: string | null;
  db: PortfolioState;
}

export function portfolioError(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message);
}

function createState(): PortfolioState {
  const db: PortfolioState = { version: 1, admin: createAdminState(), service: createServiceState() };
  seedServiceTraces(db);
  return db;
}

function storageOperation<T>(operation: () => T): T {
  try {
    return operation();
  } catch {
    return portfolioError(507, 'LOCAL_STORAGE_UNAVAILABLE', '无法保存浏览器数据，请确认此网站可使用本地存储并留有可用空间。');
  }
}

function loadState(): PortfolioState {
  const value = storageOperation(() => localStorage.getItem(STORAGE_KEY));
  if (value === null) {
    const db = createState();
    saveState(db);
    return db;
  }

  let db: PortfolioState;
  try {
    db = JSON.parse(value) as PortfolioState;
    if (db?.version !== 1 || !db.admin || !db.service) throw new Error();
  } catch {
    return portfolioError(409, 'LOCAL_DATA_INVALID', '浏览器里的工作台数据无法读取，请在体验说明中恢复初始数据。');
  }
  return db;
}

function saveState(db: PortfolioState) {
  const data = { ...db, admin: { ...db.admin, actor_id: 1 } };
  storageOperation(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(data)));
}

let queue: Promise<unknown> = Promise.resolve();
async function serial<T>(operation: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return await navigator.locks.request(STORAGE_KEY, operation);
  }
  const next = queue.then(operation, operation);
  queue = next.catch(() => undefined);
  return next;
}

export function resetPortfolioData(): Promise<void> {
  return serial(async () => {
    saveState(createState());
    storageOperation(() => {
      const keys = Object.keys(localStorage).filter(key => key.startsWith(VISITOR_PREFIX));
      keys.forEach(key => localStorage.removeItem(key));
      sessionStorage.removeItem(ACTOR_KEY);
    });
  });
}

export function portfolioRequest<T>(url: string, body: unknown, method: string, token: string | null): Promise<T> {
  return serial(async () => {
    const { pathname: path, searchParams: params } = new URL(url, 'https://portfolio.local');
    const db = loadState();
    const actor = Number(storageOperation(() => sessionStorage.getItem(ACTOR_KEY)));
    if (db.admin.staff.some(person => person.id === actor && person.active)) db.admin.actor_id = actor;
    const ctx: PortfolioRequest = { path, params, body, method: method.toUpperCase(), token, db };
    let result = token ? undefined : await adminRequest(ctx);
    if (result === undefined) result = await serviceRequest(ctx);
    if (result === undefined) return portfolioError(404, 'LOCAL_ACTION_NOT_FOUND', '工作台未找到此操作。');
    if (ctx.method === 'PUT' && path === '/api/portfolio/actor') {
      storageOperation(() => sessionStorage.setItem(ACTOR_KEY, String(db.admin.actor_id)));
    } else if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
      saveState(db);
    }
    return result as T;
  });
}
