# 充电桩空闲状态 — Cloudflare Pages

**无需 ICP 备案**，GitHub 仓库连上去即自动部署。

## 架构

```
用户微信里点开 https://<项目名>.pages.dev
        │
        ▼
   Cloudflare Pages 静态托管
   index.html  →  fetch('/api/status')
        │  同源，无跨域
        ▼
   Pages Function（functions/api/status.ts）
        │
        ├─ 缓存命中（60 秒 TTL）→ 直接返回，1ms
        └─ 缓存过期 → 并发抓 7 个桩（约 1.8 秒）→ 写回缓存
        │
        ▼
   washpayer.com 接口
        │
        ▼
   token 从环境变量 WASHPAYER_TOKEN 读（Secret 类型）
```

## 需要哪些文件

仓库根目录放这 4 个就够（**仓库已经配好**）：

```
wash-status/
├── index.html                    静态页面
├── functions/
│   └── api/
│       └── status.ts             → 路由 /api/status
├── wrangler.toml                 项目配置
└── README.md
```

**不需要 build**（纯静态 + Functions），所以：

- Framework preset：**None**
- Build command：**留空**
- Build output directory：`/`

## 部署步骤

### 1. Cloudflare 账号

登录 [dash.cloudflare.com](https://dash.cloudflare.com) → Workers & Pages → Create → **Pages** → Connect to Git

授权 GitHub → 选仓库 **`keyanxiaozhan/wash-status`**

### 2. 构建设置

| 项 | 值 |
|---|---|
| Framework preset | None |
| Build command | 留空 |
| Build output directory | `/` |

点 **Save and Deploy**。

### 3. 配置环境变量（关键）

项目 → **Settings** → **Environment variables and secrets** → Add

- Variable name：`WASHPAYER_TOKEN`
- Value：粘贴你的 JWT
- Type：**Secret**

> Secret 类型在界面上只显示 `***`，不会出现在构建日志或仓库里。

配置后需要 **重新部署**一次（Settings → 找到 Production deployment → Retry）。

也可以用 CLI：

```bash
npx wrangler pages secret put WASHPAYER_TOKEN --project-name wash-status
```

### 4. 验证

```bash
curl https://<项目名>.pages.dev/api/status
```

返回 `{"updatedAt":..., "error":null, "piles":[...]}` 就通了。

页面打开应该能看到 7 个桩的空闲数和「状态更新于 ...」。

## 数据源优先级

前端 `index.html` 按顺序尝试，任意一个成功即停止：

1. `/api/status` ← Cloudflare Pages Function（同源）
2. `status.json` ← 若与页面一起上传
3. GitHub raw / jsDelivr ← 兜底（国内 raw 超时、jsDelivr 缓存 12h，仅作应急）

## 关键设计

### 并发抓取

7 个桩**并发**请求（`Promise.all`），实测 **1.8 秒**完成全部 7 个。
串行需要 7~10 秒。

### 60 秒缓存

模块级变量，TTL 60 秒：

- 同一 isolate 复用时命中缓存，响应 **1ms**
- 防止频繁刷新打爆上游
- 页面每 30 秒轮询，实际最多滞后 90 秒

### token 安全

- 只在 Cloudflare 的 **Secret 环境变量**
- 代码里只有 `env.WASHPAYER_TOKEN`
- 响应体只有端口状态，**不含任何凭证**

## 已验证

- ✅ 冷调用 1.8 秒，7/7 桩成功
- ✅ 热调用 1 毫秒（缓存命中）
- ✅ 无 token 时优雅降级，不崩
- ✅ 端口状态解析与 free/busy/unavailable 分类通过单元测试
- ✅ `index.html` 三数据源自动降级，浏览器实测渲染正确

## 注意

**国内访问速度**：Cloudflare 免费版**没有中国大陆节点**，也没有 ICP 备案，所以：
- 首次加载约 150~300ms，偶尔会抖
- 页面本身很小（几 KB），影响有限
- 但如果追求「秒开」，还是 EdgeOne mainland + 备案域名更快

**函数免费额度**：Cloudflare Pages Functions 免费额度是每天 100,000 次请求，足够用。

**换 token**：token 30 天过期。过期后重新跑 `run.py` 抓新的，
到 Pages → Settings → Environment variables 更新 `WASHPAYER_TOKEN` → 重新部署。

## 备选：不用 Pages，直接用 Workers

如果以后想要更强的定时能力（Cloudflare Workers 支持 Cron Triggers，每分钟可跑），
可以改成 Worker + KV：

- Worker 定时抓取写入 KV
- Pages 只读 KV

但对当前需求（用户访问时按需抓 + 60 秒缓存）来说，Pages Functions 已经够用。
