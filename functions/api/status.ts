/**
 * Cloudflare Pages Function —— 充电桩空闲状态 API
 *
 * 路由：functions/api/status.ts  →  /api/status
 *
 * 逻辑：
 *   1. 读模块级缓存（TTL 60 秒），命中直接返回
 *   2. 否则并发抓取 7 个桩的 refreshPortStatus（7 路并发，约 1.1 秒）
 *   3. 解析端口状态 → 归一为 free / busy / unavailable
 *   4. 写回缓存并返回
 *
 * 登录态从环境变量 WASHPAYER_TOKEN 读取
 * （Pages → Settings → Environment variables，类型选 Secret）。
 */

const BASE = 'https://www.washpayer.com';

// 站名完全沿用页面写法
const PILES: Array<[string, string]> = [
  ['G383693', '东南校区工训楼-左'],
  ['G6107746', '东南校区工训楼-中'],
  ['G6107747', '东南校区工训楼-右'],
  ['G6291260', '南食堂南侧-左'],
  ['G601485', '南食堂南侧-右'],
  ['G443463', '生态楼-左'],
  ['G443452', '生态楼-右'],
];

const STATUS_MAP: Record<string, string> = {
  idle: '空闲',
  busy: '繁忙',
  finished: '完成',
  connected: '已插枪',
  wait_disconnect: '待拔枪',
  working: '充电中',
  forbidden: '已禁用',
  fault: '故障',
  ban: '禁用',
  estop: '急停状态',
  ready: '就绪',
  bcu: '电池可用',
  '0': '空闲',
  '1': '繁忙',
  '2': '故障',
  '3': '禁用',
  '5': '已插枪',
};

const FREE_STATES = new Set(['idle', '0']);
const BUSY_STATES = new Set([
  'busy', 'working', 'connected', 'wait_disconnect', 'finished', '1', '5',
]);
const UNAVAILABLE_STATES = new Set([
  'fault', 'forbidden', 'ban', 'estop', '2', '3',
]);

const TTL = 60; // 秒

interface Cache {
  at: number;
  data: unknown | null;
}

const CACHE: Cache = { at: 0, data: null };

function classify(status: unknown): string {
  if (status === null || status === undefined) return 'unknown';
  const key = String(status).trim();
  if (FREE_STATES.has(key)) return 'free';
  if (BUSY_STATES.has(key)) return 'busy';
  if (UNAVAILABLE_STATES.has(key)) return 'unavailable';
  return 'unknown';
}

function statusText(status: unknown): string {
  if (status === null || status === undefined) return '未知';
  const key = String(status).trim();
  return STATUS_MAP[key] ?? key;
}

interface PileResult {
  logicalCode: string;
  name: string;
  ok: boolean;
  free: number;
  busy: number;
  unavailable: number;
  unknown: number;
  total: number;
  ports: Array<{
    chargeIndex: string;
    portName: string;
    rawStatus: unknown;
    statusText: string;
    group: string;
  }>;
  error: string | null;
}

async function fetchPile(
  logical: string,
  name: string,
  token: string,
): Promise<PileResult> {
  const out: PileResult = {
    logicalCode: logical,
    name,
    ok: false,
    free: 0,
    busy: 0,
    unavailable: 0,
    unknown: 0,
    total: 0,
    ports: [],
    error: null,
  };

  const url = `${BASE}/user/device/refreshPortStatus?logicalCode=${encodeURIComponent(logical)}`;

  let body: any;
  try {
    const res = await fetch(url, {
      headers: {
        platform: 'h5',
        'jwt-token': token,
        'jwt-auth-domain': 'MyUser',
        Cookie: `MyUser_session_id=${token}`,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
          '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Referer: `${BASE}/user/index.html`,
        Accept: 'application/json, text/plain, */*',
      },
    });
    body = await res.json();
    if (res.status === 401) {
      out.error = '登录态已失效，请在 PC 微信重新授权抓取 token';
      return out;
    }
  } catch (e) {
    out.error = `${(e as Error)?.name ?? 'Error'}`;
    return out;
  }

  if (!body || body.result !== 1) {
    out.error = body?.description ?? `result=${body?.result}`;
    return out;
  }

  const payload = body.payload ?? {};
  const devType = payload.devType ?? {};
  const chargeIndex = devType.chargeIndex ?? {};

  const entries: Array<[string, any]> = Array.isArray(chargeIndex)
    ? chargeIndex.map((v: any, i: number) => [String(i), v])
    : Object.entries(chargeIndex);

  for (const [idx, raw] of entries) {
    const info = raw && typeof raw === 'object' ? raw : { status: raw };
    const status = info.status;
    out.ports.push({
      chargeIndex: String(idx),
      portName: info.portName ?? String(idx),
      rawStatus: status,
      statusText: statusText(status),
      group: classify(status),
    });
  }

  out.ports.sort(
    (a, b) =>
      a.chargeIndex.length - b.chargeIndex.length ||
      a.chargeIndex.localeCompare(b.chargeIndex),
  );

  out.total = out.ports.length;
  out.free = out.ports.filter((p) => p.group === 'free').length;
  out.busy = out.ports.filter((p) => p.group === 'busy').length;
  out.unavailable = out.ports.filter((p) => p.group === 'unavailable').length;
  out.unknown = out.ports.filter((p) => p.group === 'unknown').length;
  out.ok = true;
  return out;
}

function emptyPiles(error: string): PileResult[] {
  return PILES.map(([c, n]) => ({
    logicalCode: c,
    name: n,
    ok: false,
    free: 0,
    busy: 0,
    unavailable: 0,
    unknown: 0,
    total: 0,
    ports: [],
    error,
  }));
}

async function buildPayload(token: string) {
  // 7 路并发抓取，约 1.1 秒完成
  const results = await Promise.all(
    PILES.map(([logical, name]) => fetchPile(logical, name, token)),
  );

  const failed = results.filter((r) => !r.ok).length;
  return {
    updatedAt: new Date().toISOString(),
    error: failed > 0 ? `${failed} 个桩取数失败` : null,
    piles: results,
  };
}

export async function onRequest(context: any): Promise<Response> {
  const env = context?.env ?? {};
  const token = (env.WASHPAYER_TOKEN ?? '').trim();

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    });

  if (!token) {
    return json({
      updatedAt: new Date().toISOString(),
      error: '未配置环境变量 WASHPAYER_TOKEN',
      piles: emptyPiles('未配置 token'),
    });
  }

  const now = Date.now();
  if (CACHE.data !== null && now - CACHE.at < TTL * 1000) {
    return json(CACHE.data);
  }

  let data;
  try {
    data = await buildPayload(token);
  } catch (e) {
    return json({
      updatedAt: new Date().toISOString(),
      error: `抓取异常: ${(e as Error)?.message ?? e}`,
      piles: emptyPiles('抓取异常'),
    });
  }

  CACHE.data = data;
  CACHE.at = Date.now();
  return json(data);
}
