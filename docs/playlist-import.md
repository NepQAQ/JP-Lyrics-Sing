# 网易云歌单导入 —— 改动说明

> 本次改动把「歌单」能力加入日语跟唱项目：可以在左侧选中歌单、按歌单顺序看曲目，
> 并一键把整份公开歌单的歌词批量导入曲库。完整技术细节与部署步骤见本文。
>
> 实现方式是**复用本项目已有的网易云代理新建一套歌单能力**，不是搬运 KTake 的代码：
> KTake 的「全网搜歌」实际由内嵌的本地 Go 网页提供，依赖桌面进程与音频下载，
> 与纯静态站点 + Cloudflare Worker 的架构不兼容。

---

## 一、本次改动文件清单

### 新增

| 文件 | 作用 |
|------|------|
| `public/js/playlist-core.js` | 歌单纯数据层：链接解析、详情转文档、元数据补齐、导入计划、多端合并、体积保护。无 DOM / 无网络依赖，可独立单测 |
| `public/js/playlists.js` | 左侧歌单条、导入对话框、管理面板、批量全量导入队列、云同步挂起接线 |
| `public/css/playlists.css` | 歌单 chip、进度条、结果卡片、管理行样式，全部沿用 `app.css` 的 `:root` token |
| `docs/playlist-import.md` | 本文件：改动说明、接口契约、数据模型、验证结果、部署步骤 |
| `tests/playlist-worker.test.mjs` | Worker 端点 10 项：响应裁剪、v6→v3 回退、全量 ID、分批补齐顺序、错误码 |
| `tests/playlist-core.test.mjs` | 纯数据层 16 项：解析、保序、去重 / 续跑、墓碑合并、体积降级 |
| `tests/playlist-integration.test.mjs` | 接线 10 项：`mergeConfig` 分支、歌词 payload 契约、批量导入无交互副作用、DOM / 入口接线 |

### 修改

| 文件 | 改动 |
|------|------|
| `worker/src/index.js` | 新增 3 个端点与处理函数；新增 `neteaseHeaders()` / `compactTrack()` / `compactPlaylist()` / `httpsUrl()`；根路由 `/api` 列出新端点 |
| `public/js/api.js` | `DEFAULT_SETTINGS` 加 `playlists` / `activePlaylistId`；`api.online` 加 `playlistSearch` / `playlist` / `playlistTracks` / `neteaseSongPayload` |
| `public/js/cloud.js` | `mergeConfig()` 增加 `playlists` 按 id 合并分支、跳过 `activePlaylistId`；新增 `beginBulkImport()` / `endBulkImport()` 挂起自动推送 |
| `public/js/library.js` | 歌单视图：支持拖拽及上下按钮排序、读音和添加顺序、添加与移除歌曲；未导入占位可单首补导 |
| `public/js/search.js` | `loadNetease()` 改为调用 `api.online.neteaseSongPayload()`，歌词映射不再有两套实现 |
| `public/js/main.js` | 引入并调用 `initPlaylists()`；`runCommand` 增加 `playlist` 分支 |
| `public/index.html` | 引入 `playlists.css`；新增 `#playlist-bar`、`#playlist-progress`、`#dlg-playlist`；侧栏底加「导入 / 管理歌单」按钮 |
| `README.md` | 功能表、第三方服务、项目结构、部署、已知限制补充歌单说明 |

**未改动**：`entry.js`（`/api/*` 已全量转发）、`wrangler.jsonc`（`ALLOWED_ORIGINS` 已含所需来源）、
Dataverse 表结构（歌单定义存在 `configJson` 里）、IndexedDB schema（歌曲仍走 `api.importSong()`）。

---

## 二、功能与使用

1. 点击左侧「▤ 导入 / 管理歌单」或歌单条末尾的「＋ 歌单」。
2. 「粘贴链接」页填入网易云歌单分享链接 / 带 `id=` 的地址 / 纯数字 ID；或「搜索歌单」页按关键词查找。
3. 也可在「管理 / 批量导入」新建并重命名歌单。曲库歌曲旁的「＋」可同时加入多个歌单；歌单中尚未导入的网易云曲目也可加入其他歌单，仍可在目标歌单导入。
4. 左侧选中歌单后，可切换手动、日语读音或添加顺序。手动模式下拖动手柄或用上下按钮调整顺序；筛选时先清空筛选才能调整。读音由本机日语词典估计，未知词按原文排序，专有名词读法可能不准确。
5. 歌单中可移除单首或一键清除重复，只影响当前歌单，不删除曲库歌曲、音频或歌词；去重按本地歌曲 ID 或网易云歌曲 ID 匹配，不按同名误删。
6. 点进度条上的「开始导入」或在「管理 / 批量导入」页点「开始导入」，逐首拉取歌词写入曲库。
   可暂停 / 停止；进度与每首状态持久化，刷新后从「续跑未导入」继续。
7. 「管理」页可重试失败项、重新读取歌单（保留手动顺序、已移除曲目和自加歌曲，追加上游新歌）、移除歌单（已导入的歌曲不会被删除）。导入运行期间先停止导入再编辑歌单。

只保存曲目**元数据和歌词**，不下载音频。已存在的 `source:'netease' + sourceId` 歌曲会被复用，
保留你之前的修改（`api.importSong()` 原有幂等语义）。

---

## 三、Worker 接口契约

| 端点 | 上游 | 缓存 | 说明 |
|------|------|------|------|
| `GET /api/playlist/search?q=日语&limit=10` | `/api/search/get?s=..&type=1000` | 10 分钟 / `no-store` | 也支持 `/api/playlist/search/<关键词>`；命中缓存时用 `sameQuery` 校验防串结果 |
| `GET /api/playlist?id=2137987910` | `/api/v6/playlist/detail`（优先）→ `/api/playlist/detail`（回退） | 10 分钟 | 返回全量 `trackIds` + 前 1000 首元数据 |
| `GET /api/playlist/tracks?ids=713131,620282` | `POST /api/v3/song/detail` | 10 分钟 | 单批最多 100 个 id；按请求顺序重排，用于补齐第 1001 首之后 |

响应形状（已裁剪，真实 1212 首歌单约 **120 KB**，上游原始响应约 2.8 MB）：

```json
{
  "source": "netease", "id": "2137987910", "name": "评论过万日语歌合集",
  "cover": "https://p1.music.126.net/...", "creator": "寂静和光",
  "trackCount": 1212, "trackIds": ["26830207", "..."],
  "tracks": [{ "id": "26830207", "title": "僕が死のうと思ったのは",
               "artist": "中島美嘉", "album": "...", "duration": 382866 }],
  "missingIds": ["713131", "..."], "truncated": true, "via": "v6"
}
```

- `duration` 单位为**毫秒**，与现有 `/api/search` 保持一致；写入曲库时由 `neteaseSongPayload()` 转为秒。
- 封面统一升级为 `https://`，避免 HTTPS 页面上的混合内容拦截。
- 错误码：`400 MISSING_QUERY` / `INVALID_ID` / `MISSING_IDS`、`404 PLAYLIST_NOT_FOUND`、
  `502 UPSTREAM_BAD_STATUS` / `UPSTREAM_PLAYLIST_FAILED`。空结果不进缓存。
- 只取公开歌单。接口面向所有访客，不使用网易云账户 Cookie，避免私人歌单内容泄露。

---

## 四、数据模型与云同步

歌单定义存在 `configJson.playlists`（随设置云同步，**不改 Dataverse 表结构**）：

```js
playlists: [{
  id, source, name, cover, creator, trackCount, createdAt, updatedAt, deleted, slim?,
  sortMode, tracksEditedAt, removedTrackIds,
  tracks: [{ id, index, addedOrder, title, artist, album, duration,
             localId, status: 'pending|imported|failed|no-lyric', retries, error }],
  import: { state: 'idle|running|paused|done', startedAt, finishedAt }
}]
activePlaylistId: ''   // 设备专属，mergeConfig 跳过，不跨设备同步
```

- `mergeConfig()` 原先对未知键是「远端整份覆盖」，会让多端互相冲掉歌单与导入进度。
  现改为 `mergePlaylists()`：按歌单 id 做 LWW，删除**墓碑优先且保留**（否则另一设备会把已删歌单推回来），
  导入进度按曲目 id 合并并保留 `localId` / 已导入状态；曲目顺序与成员采用最近一次编辑版本，避免旧设备复活已移除的曲目。同一歌单离线并发编辑时以较新的曲目编辑为准，应先同步再在另一设备编辑。
- `activePlaylistId` 与 `cloudSync` 一样不参与合并，各设备各选各的。
- 体积保护：歌单数据序列化超过约 900 KB 时，按「最旧优先」把歌单降级为只存
  `id / index / localId / status / addedOrder`（`slim`），网易云曲目会重新拉元数据，自建歌曲保留标题等元数据；所有歌单累计曲目上限 5000 首。
  其他设置也占用云端 `configJson` 容量，因此此处理不能保证整份配置不超限。
- 导入期间 `cloud.beginBulkImport()` 挂起 3 秒防抖推送，只把 `local:dirty` 累积进队列，
  结束后 `endBulkImport()` 一次性 `flushPushes()`，避免上千次 `PUT /api/cloud/user-data`。

---

## 五、批量导入引擎

- 单并发、每首间隔 600 ms；网络 / 限流错误按 1s → 2s → 4s 退避最多重试 3 次；
  「没有歌词」是确定性结果，直接标 `no-lyric` 不重试。
- **只走数据层**：`api.online.neteaseSongPayload()` → `api.importSong()`。
  绝不调用 `openSong()` / `autoEnrich()` / `confirm()`，因此千首导入不会弹窗、不会切歌、
  不会额外触发 Marumaru 注音 / 逐字时间轴 / 翻译请求（这些在用户真正打开某首时由现有 `openSong` 自动补）。
- 歌词映射（时间轴、中文、逐字 `wordTiming`、`yromalrc` 罗马音、制作信息过滤）由
  `api.js` 的 `neteaseSongPayload()` 统一提供，搜索弹窗与批量导入共用同一份实现。
- 进度每 1.2 秒节流持久化，列表每 8 首刷新一次，避免千次 DOM 重建。

**配额估算**：1212 首 ≈ 1 次歌单详情 + 3 批 `song/detail` + 1212 次 `/api/lyric` +
1212 次云同步歌曲 PUT ≈ 2400+ 请求，预计 10–20 分钟。Worker 免费版 10 万/天足够，
但网易云侧连续千次请求可能触发风控，默认限速已保守设置，界面提供暂停 / 停止 / 续跑。

---

## 六、验证结果

| 项目 | 结果 |
|------|------|
| 当前测试套件（`tests/*.test.mjs`） | **379 / 379 通过** |
| 全部改动文件 `node --check` | 通过 |
| 真实网易云上游 + Worker 全链路 | 搜索 200 / 539 个歌单；详情 200、`via:v6`、1212 个 `trackIds`、1000 首元数据、212 个待补齐、响应 120332 字节；`tracks` 端点补齐 5 首成功 |
| 无头浏览器页面加载 | 歌单条 2 个 chip、对话框 3 页签、CSS 加载、无 JS 错误；注入歌单后列表 2 项、顺序 / 状态 / 计数正确，`PASS` |
| 无头浏览器端到端导入（模拟代理） | 链接导入 → 批量导入 → 1 首写入曲库、1 首标「无歌词」、进度 100%、切回曲库显示 1 首，`PASS` |

---

## 七、部署

歌单端点在 Worker 里，**必须重新部署才能使用**：

仓库根目录的 `wrangler.jsonc` 定义主站；生产环境部署命令为
`npx wrangler deploy -e production`（也可通过已连接的 Cloudflare Git 自动构建部署）。
该命令同时部署 `public/` 静态文件与 `entry.js` 引用的 Worker 代码。
`worker/wrangler.jsonc` 则定义独立的 `jp-lyrics-proxy`：仅在需要更新
GitHub Pages / localhost 使用的后备代理时，从 `worker/` 执行 `npx wrangler deploy`。
这两个命令部署的是不同 Worker，不应混用；保留已有生产环境 secrets 和路由。

- 生产站点由 Worker 同源托管静态资源，`proxyBase()` 返回同源，只需部署主 Worker。
- 只有 GitHub Pages / localhost 回落才走 `jp-lyrics-proxy`，需要**两个 Worker 环境都部署**。
- `entry.js` 已把 `/api/*` 全量转发，`ALLOWED_ORIGINS` 已含所需来源，两者都不用改。
- 前端是零构建静态文件，直接把 `public/` 推到静态托管即可。

---

## 八、已知边界

- **只支持公开歌单**。不支持使用网易云 Cookie 读取「我喜欢的音乐」或私密歌单。
- 歌单详情一次最多给 1000 首元数据，超出部分靠 `trackIds` + `/api/playlist/tracks` 分批补齐；
  单个歌单最多保留 3000 个 id，所有歌单累计 5000 首上限。
- 只导元数据与歌词，**不下载音频**；导入后歌曲没有本地音频，需自行上传或用外部播放器。
- 歌单导入不会获取音频；已有音频的云同步仍遵循原有 SharePoint 同步设置。
- 网易云歌单接口不像搜索有多套策略回退，上游改版或风控时会出现读取失败，界面会明确提示。
- 本目录是源码快照（未初始化 git 仓库），需要把上述文件复制到你自己的仓库后提交推送。
