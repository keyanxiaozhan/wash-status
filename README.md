# 充电桩空闲状态数据源

本仓库是**数据生产端**：GitHub Actions 定时抓取联横充电桩的空闲端口状态，写回 `status.json`。

前端页面托管在上码（upma），通过 CDN 读取本仓库的 `status.json`。

## 数据流

```
GitHub Actions（每 10 分钟）
    │  调 washpayer.com 接口（token 来自 Secret）
    ▼
status.json（仅空闲数，无任何凭证）
    │  commit 回仓库
    ▼
上码托管的 index.html
    │  fetch CDN 上的 status.json
    ▼
用户在微信里点开 → 看到全部桩的空闲插座
```

## 页面读取的地址

```js
const DATA_SOURCES = [
  'https://raw.githubusercontent.com/keyanxiaozhan/wash-status/main/status.json',  // 主
  'https://cdn.jsdelivr.net/gh/keyanxiaozhan/wash-status@main/status.json',         // 备
];
```

两个地址都带 `Access-Control-Allow-Origin: *`，跨域可直接读。

## 文件说明

| 文件 | 作用 | 是否公开 |
|---|---|---|
| `status.json` | 数据源，只有空闲数 | ✅ 公开 |
| `update_status.py` | 抓取脚本，生成 status.json | ✅ 公开 |
| `server.py` | 抓取逻辑（被上面 import） | ✅ 公开 |
| `.github/workflows/update-status.yml` | 定时任务 | ✅ 公开 |
| `WASHPAYER_TOKEN`（GitHub Secret） | 登录态，30 天有效 | ❌ 加密存储 |

`update_status.py` 内置 `sanitize()` 安全网：写盘前强制剥离任何含 token/cookie/openid/手机号等特征的字段；写盘后再自查一次，发现 token 残留会直接删除文件并报错退出。

## 维护

**token 过期（约 30 天）**：

1. Actions 页面会变红，`status.json` 停留在最后成功的快照
2. 本地重跑 `python run.py` 重新抓取（抓取工具不在本仓库，在你的工作目录）
3. 更新 GitHub Secret：`WASHPAYER_TOKEN`

**调整刷新频率**：改 `.github/workflows/update-status.yml` 里的 `cron`。

## 本地运行

```bash
export WASHPAYER_TOKEN=<你的 JWT>
python update_status.py       # 生成 status.json
python server.py --port 8800  # 本地起服务（页面 + API 同源）
```
