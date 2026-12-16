# JP Lyrics Sing · 外语跟唱

[新版功能地图、运行方式与验收清单](docs/重构与验收.md) · [插画与生成记录](docs/art.md)

本版使用 [DawnUI 微交互](THIRD-PARTY-NOTICES.md#dawnui)，该部分单独采用 [PolyForm Noncommercial 1.0.0](public/lib/dawnui/LICENSE.md)，商用需获得作者许可。

运行 `npm start` 后访问 [本机预览](http://127.0.0.1:8765)。网页运行不依赖 npm 安装。新访客可试听六首原创练习曲，旧库保持原有歌曲和偏好。点击顶部主题可切换到「暮色海岸」。

一个纯前端的日语歌曲跟唱练习与学习工具：曲库管理、歌词编辑、逐字 KTV 高亮、假名 / 罗马音注音、单句循环练习、编辑历史撤销，全部在浏览器本地完成，无需后端服务器。

> **沿革**　旧版界面和功能移植自 [WaterEmissary/jp-lyrics-studio](https://github.com/WaterEmissary/jp-lyrics-studio)——由本项目（JP Lyrics Sing）衍生重构的姊妹项目，两作者已沟通并达成一致。衍生版原为 Python FastAPI + SQLite 后端；本版重新设计了网页与折叠屏交互，保留原有的本地存储和可选云服务。

## 主要功能

| 类别 | 功能 |
|------|------|
| 曲库 | 左侧曲库列表（筛选 / 徽章：有音频、同步/估算时间轴、手动修改行数）；歌曲信息编辑；更换/删除音频；删除歌曲 |
| 本地导入 | 一次选择 / 拖入多个文件，按扩展名 → MIME → 文件头 / 文本内容自动识别「歌曲」与「歌词」（识别错可手动改）；多首歌一起导入时按文件名自动配对；NCM 在浏览器 Web Worker 中还原并读取歌名/歌手；歌名优先级：NCM 元数据 > LRC `[ti]/[ar]` > 文件名 `歌手 - 歌名`；无歌词时导入后自动打开联网搜索 |
| 联网歌词 | 网易云（经自建 Worker 代理，含翻译 / 逐字 yrc）、LRCLIB（同步 / 纯文本）、曲库内搜索；结果可「新建到曲库」或「绑定到当前歌曲（保留已上传音频）」；同来源同 ID 去重 |
| 歌单 | 支持自建歌单、多歌单收藏、歌单内去重和网易云公开歌单导入。「管理歌单」可按名称、创建时间、最近更新或曲目数排列歌单。曲库和每个歌单分别记住歌曲排序，支持手动、添加时间、歌名、日语读音、歌手、专辑和时长。网易云歌单可批量导入歌词并续跑，进度随云同步，不下载音频。详见 [`docs/playlist-import.md`](docs/playlist-import.md) |
| 自动补充 | 逐字时间轴（网易云 YRC、AMLL、日语 PetitLyrics），也可直接导入 YRC 或增强 LRC；Marumaru 注音（演唱读法）+ 中文；MyMemory 机器翻译补全中文；AI 校对读音 / 罗马音（可选，自配 AI 接口） |
| 播放 | 本地音频 / 计时器（配合外部播放器）两种音源；全局倍速 0.5–1.5×（变速保持音高，可关）；歌词偏移 ±0.1s 微调与一键「对齐」（A）；单句播放 / 单句循环（起止按逐字时间或音拍估算，不会切进下一句）；上/下一句；逐字 KTV 进度（无逐字数据时按音拍加权）；跟唱模式自动居中 |
| 打轴 | 纯文本歌词边听边按 `T` 给每句打时间，完成后时间轴变为「同步」 |
| 分词显示 | kuromoji 分词后按「文节」组合成单词（`風に`、`触った`、`中で`）；单词样式：边框 / 交替底色 / 下划线 / 无，可「仅长句启用」；布局：分行（原文 / 罗马音 / 中文）或逐词对照（每个词竖排：注音-汉字-罗马音）；悬停原文词 ↔ 罗马音词互相高亮 |
| 英语模式 | 设置栏顶部「语言」切换日语 / 英语（默认日语，记忆选择）；英语歌曲自动隐藏假名 / 罗马音，改显 IPA 音标行（内置 CMUdict 发音词典，仅英语模式懒加载）；歌词标记支持划掉（词内静音字母斜杠）、连音（词间红色 ⌒）、备注（下方红色小字）；朗读改用英语语音；中文翻译走 en→zh |
| 韩语模式 | 「语言」可选韩语（한국어）；谚文按韩国语罗马字表记法（Revised Romanization）纯算法转写为罗马字行（含音节间连音 / 鼻音化等标准字母变化，无需词典）；标记复用英语机制（连音 / 备注 / 高亮 / 边框 / 停顿，按词独立存储 koMarks）；朗读改用韩语语音；中文翻译走 ko→zh |
| 编辑 | 编辑模式（E）：点选单词，再按「多选」点结束词或用 Shift 多选 → 合并 / 拆分 / 5 色高亮 / 边框 / 连读 / 停顿 / 备注 / 声调；行编辑器（双击行或 ✎）：原文、时间、字间切分、逐词假名（平/片假名）、逐词罗马音、整行罗马音覆盖、中文；全文编辑（LRC）；编辑可同步到本曲相同歌词（副歌） |
| 持久化 | 所有修改保存在浏览器本地（IndexedDB）；修改历史可逐条撤销（同一次操作同步的多行作为一组撤销；全文编辑前自动快照）；我的词典：自定义词与读音，自动分词时整体识别，对所有歌曲生效 |
| 单词本 | 从歌词自动统计生词（词频、读音、罗马音、出处歌词、中文）；逐词注音（整词逐字都有假名读音，假名本身也标注）；释义可手写 / 机翻 / AI 补全；收藏、自建多词库、错题本筛选、导出 CSV |
| 练习 | 卡片式出题（来源=单词本），**按出现频率加权抽题**：正面日语汉字 + 假名注音，背面显示读音、释义、出处歌词，点歌词直接播放原句；AI 分析讲解（词性 / 含义 / 例句 / 区别 / 记忆提示）；空格翻面、←/→ 上下一题、朗读 |
| 其它 | 导出 TXT（原文/分词/假名/罗马音/中文任意组合）与 LRC；主题下拉选择（暮色海岸/浅色/深色/跟随系统 + 薄荷绿/暖沙/樱花粉/天蓝/薰衣草）；播放条可收起；字号缩放；移动端适配；快捷键 |

快捷键：`空格` 播放/暂停 · `←/→` 上/下一句 · `[ / ]` 降速/升速 · `R` 单句循环 · `A` 对齐（在某句刚开始唱时按）· `E` 编辑模式 · `T` 打点（打轴中）· `Esc` 取消选中 · 行编辑器 `Ctrl+Enter` 保存。

手机竖屏播放栏默认收起辅助控制，点击右侧的调节按钮展开；播放按钮两侧可前后微调 0.1 秒，右侧麦克风按钮打开 KTV 音频识别。键盘左右方向键仍用于切换上一句 / 下一句。

**AI 从图片导入英语标记**：打开歌曲并切换到英语模式，在「更多 → AI 从图片导入英语标记」上传 PNG/JPEG/WebP（最长图自动分段）。默认带入 AI 校对的接口、模型和密钥，相同接口共用密钥；不同接口的密钥单独存储，修改接口地址时会清空已填密钥。请确认所选模型支持图片输入、JSON 输出与浏览器跨域（AI 校对的默认文本模型不一定支持图片）。图片会发送到所选服务，可能产生费用。识别后仅完整匹配歌词的划线字母及相邻词连音会逐项列出，重复歌词需逐行确认；应用时保留原有标记，已变更的行跳过，并可在修改历史撤销。长图分段可能遗漏跨段内容，请核对结果，必要时裁剪后重试。API Key 默认保存在本次浏览器会话，可选择保存在本机，不参与云同步或导出。

Marumaru 注音支持按词及其上下文匹配分行或文字略有差异的歌词；上下文相同但读音冲突的词不自动覆盖。不同分行的中文翻译不会自动套用，以免错位。手动编辑过的分词和读音不会被覆盖。

网易云歌词优先显示该来源提供的整行罗马音，缺失时自动生成；手动读音或标记优先保留。逐词对照布局有来源罗马音时改为整行显示，避免混入自动读音。导入时会移除紧贴汉字后的纯假名括号注记，保留其他括号内容；旧歌打开时可选择清理未手动编辑或标记的行，并可在修改历史中撤销。由于括号注记与实际演唱内容有时难以区分，请核对歌词。

**KTV 音频识别对齐（试验功能）**：打开带同步时间轴且本机有参考音频的歌曲，暂停网站音频，在「更多 → KTV 音频识别对齐」授权麦克风并开始识别。浏览器采集约 8 秒的声音，与参考音频的声学指纹在本机匹配，成功后切换到 1 倍速计时模式（不播放参考音频）；不会上传录音。需 HTTPS 或 localhost、麦克风及 Web Audio / Worker 支持，参考音频最长 15 分钟。不同版本、变调、人声或噪声可能匹配失败；重复片段可能无法确定位置，暂停或跳转后需要重新识别。同步精度取决于录音、设备延迟与音频版本，可用播放条手动微调。本功能不修改歌曲时间轴或云端数据。

**AI 校对读音 / 罗马音**（「更多」菜单，思路参考 [meilawiet/Japanese-song-learning-website](https://github.com/meilawiet/Japanese-song-learning-website)）：把本曲未手动编辑行的分词、读音、罗马音发送给你自己配置的 OpenAI 兼容接口（默认 DeepSeek `https://api.deepseek.com` / `deepseek-chat`，也可用本机 `http://localhost` 服务），AI 只返回可能读错的词。建议会被严格校验（必须指向真实的词、读音为假名且覆盖整个词面、罗马音与读音一致），逐条勾选确认后才写入，相同歌词的行一起修改，并可在「修改历史」撤销。浏览器直连该接口，API Key 只保存在本机浏览器（默认会话级，可勾选「记住」），不经过 Worker、不参与云同步或导出；调用费用由你的 AI 账户承担。

**单词本**（顶栏「单词本」）：打开歌曲后自动统计本曲生词，每个词条记录出现次数、读音（平/片假名）、罗马音、出处歌词与中文。列表按出现频率排序，可切换范围「当前歌曲 / 全部歌曲 / 收藏」，可收藏、写备注、导出 CSV。整词逐字注音：汉字取对应读音，连假名本身也带读音标注（纯假名词同样显示），整行读音对齐、不留空洞。释义三档来源共用同一存储：手写（标「手动」，AI 永不覆盖）、机器翻译（MyMemory，标「机翻」）、AI 补全（标「AI」，`meaningSource='ai'`，与云端同步兼容）。

**AI 补全 / 校准释义**（单词本工具栏）：处理当前筛选范围中释义为空和机翻的词条，最多 3 个并发、可随时「停止」；结果写入前校验非空、长度上限、剔除报错文本，手写及已有 AI 释义不会被覆盖。单条词条及练习卡片也有 AI 释义 / 校准按钮；可复用已保存的 AI 分析，否则会调用 AI 并消耗 Token。沿用 AI 校对的接口地址 / 模型 / Key，Key 只存本机浏览器；未配置时会引导打开「AI 校对设置」。

**练习**（顶栏「练习」）：点击时自动收起播放条，仍可手动展开。从单词本随机出题，**按出现频率加权**——权重取 `min(√词频, 6)`，抽到一次后本次权重乘以 0.35，于是高频词出现更多但不会垄断，低频词也有机会，整轮抽完后重新洗牌。卡片正面为日语汉字 + 假名注音（读音跟随设置里的平/片假名），点卡片翻到背面：假名读音、罗马音、释义与来源标签、出处歌曲与歌词、朗读按钮；点击出处歌词在练习页直接播放对应原曲片段（需本机音频，估算时间轴可能不准确），播放结束自动停止，换题或离开练习会停止片段。再点「AI 分析」让 AI 讲解词性、含义细分、例句、近义区别与记忆提示（结果本地持久化并随设置云同步，重复打开优先读取缓存）。空格 / 回车翻面，←/→ 上下一题；手机竖屏（390×844）无横向溢出。

练习卡片会随浏览器可见区域、折叠屏开合和播放器收放调整尺寸。翻面、切题时卡片大小保持稳定。长释义、歌词和 AI 讲解在卡片内上下滚动，底部操作按钮留在屏幕内。

在卡片任一面左滑到下一题、右滑回上一题，切题后回到正面。按钮、键盘 ←/→ 和触摸滑动共用切题动画，快速连按不跳题。重抽或切换词库会取消未完成的动画。关闭「界面动效」或开启系统的减弱动态效果后，切题与播放器收放都会即时完成。

卡片外观与翻面参考 [日语词典 df82432](https://github.com/NepQAQ/-csv-/tree/df82432)：正反面独立圆角、柔和阴影、0.6 秒立体翻转，正面居中大字与角落朗读按钮，背面居中突出释义和读音；仍保留桌面自适应与完整歌词、AI 内容，不套用参考项目的窄卡片尺寸。离开后再回到「练习」，相同歌曲与词表未变化时会保留原卡片、正反面、上一题记录及本轮剩余次数，并刷新释义等数据；主动「重抽」、切换练习范围/当前歌曲（本歌范围）或词表变化时重新开始。此进度在当前页面内保留，不跨页面刷新。

**错题本与自建词库**（操作参考 [NepQAQ/-csv-](https://github.com/NepQAQ/-csv-) 的刷词模式）：练习中点击「记不住」或按 `M` 将当前词加入错题本并累计次数；在题目范围选择「错题本」专项复习，点击「已掌握」移出。单词本点击「新建词库」创建分类，点击词条文字或 ☆ / ★ 打开收藏归属选择，可将一个词加入多个词库；练习卡片下也有同一入口。保存后在单词本和练习的范围下拉中选择相应词库。取消收藏及全部词库勾选可移出收藏，已有收藏仍保留在默认收藏范围。收藏、词库、错题记录与释义一起本地保存，登录同一账号且开启云同步时随设置同步到其它设备；词库按 ID 合并，词条笔记按最后更新时间合并。已保存的收藏/词库/错题词条不因源歌曲删除而丢失，但删除歌曲后不再显示其歌词出处。

**学过的词与移除单词**：首次展示的练习卡片，以及在单词本中成功完成朗读的词，会自动加入系统词库「学过的词」，只记录一次，不需要手动收藏。卡片下点击「移出单词本」并确认后，该词在所有歌曲的单词本、收藏、词库与练习中隐藏，重新分析歌词不会让它回来；不修改歌词本身。在单词本范围选择「已移除的词（恢复）」可恢复，原释义、词库归属和 AI 缓存不会删除。这些状态也随账号云同步，移除/恢复使用独立更新时间，避免另一设备的自动学习记录将单词复活。

**AI 分析缓存与 Token**：简短的 AI 释义和完整分析均存入 `vocabNotes`，完整分析按词面、假名读音及缓存版本复用；平/片假名视为相同读音。刷新页面、切换歌曲或同步到另一设备后无需重复生成；同时触发同一个词的分析只发送一次请求。可用的分析含义会补入空白释义或校准机翻，不覆盖手写或已有 AI 释义。分析中的例句和解释沿用首次生成的上下文；需要替换时，点击「重新分析（消耗 Token）」并确认，读音或缓存版本变化也会重新生成。保存失败会明确提示，同一页面重试优先重写已生成结果，不再次调用模型。Key 不会进入缓存或上传。现阶段复用现有 Dataverse 用户设置行，无需新建表；该行的 JSON 字段上限为 1,048,576 个字符，缓存量很大时适合另建按用户隔离、以词面/读音/版本为键的缓存表，而不是在浏览器直连 Dataverse。旧版仅存内存、已刷新丢失的完整分析无法追溯恢复。

## 架构说明

本项目为**零构建纯前端**（原生 ES Modules，浏览器运行无需额外安装依赖），可直接静态托管：

```
浏览器（全部逻辑）
├── public/js/*.js        按功能拆分的 ES Modules（曲库 / 播放 / 编辑 / 搜索 / 导出 / 单词本 / 练习…）
├── public/js/api.js      业务接口、LRC 解析、词条与编辑历史
├── public/js/storage.js  IndexedDB 事务
├── public/js/providers.js 在线源请求
├── public/ncm-worker.js  NCM 本机还原（Web Worker）
├── public/lib/           kuromoji.js、kuroshiro、aes-js（NCM）
└── public/dict/          kuromoji IPADIC 词典（长缓存）

Cloudflare Worker（可选，同仓库 worker/，部署在
https://jp-lyrics-proxy.nepqaq.workers.dev）
└── /api/search、/api/lyric          网易云歌词（yrc 逐字 / tlyric 翻译 / yromalrc 罗马音）
    /api/marumaru/search、/api/marumaru/lyric   Marumaru 注音歌词页代理
```

与衍生版 jp-lyrics-studio（Python FastAPI + SQLite）的差异：

- **持久化**：衍生版存服务端 SQLite；本版改为纯客户端——设置存 `localStorage`，歌曲 / 歌词行 / 编辑历史 / 快照 / 我的词典 / 音频（Blob）全部存浏览器 `IndexedDB`。数据模型（Song / Line / Word）与衍生版一致。
- **音频**：衍生版由服务器 FileResponse（HTTP Range）提供；本版音频以 Blob 存 IndexedDB，播放时生成 object URL，进度拖动由浏览器本地解码支持，不上传任何文件。
- **在线歌词源**：衍生版经 Python 服务端转发；本版改为浏览器直连（LRCLIB / AMLL / PetitLyrics / MyMemory / TTS 均允许 CORS）+ 自建 Cloudflare Worker 代理（网易云 / Marumaru 无 CORS 头，必须经代理）。
- **LRC 解析 / 生成**：衍生版在服务端 lrc.py；本版在客户端 api.js 内实现（含双语行合并、纯文本合成时间轴）。

## 第三方服务一览

本应用为纯前端项目，所有功能通过浏览器直接调用以下第三方服务实现，无需后端服务器。

### CDN 资源

| 服务 | 用途 | 是否必须 |
|------|------|----------|
| [Google Fonts](https://fonts.googleapis.com/) | 加载 Inter、Noto Sans JP/SC、Zen Maru Gothic 字体 | 否（缺失时回退系统字体） |
| [unpkg CDN](https://unpkg.com/) | 加载 kuromoji、kuroshiro、kuroshiro-analyzer-kuromoji 库 | 是（假名/罗马音生成依赖） |

### 歌词与时间轴

| 服务 | 端点 | 用途 | CORS | 是否必须 |
|------|------|------|------|----------|
| [LRCLIB](https://lrclib.net/) | `GET https://lrclib.net/api/search` | 歌词搜索，返回多个候选结果（含行级时间轴、纯文本歌词、元数据） | 允许 | 是（主搜索入口） |
| 网易云歌词代理（自建 Worker） | `GET {PROXY}/api/search`、`GET {PROXY}/api/lyric` | 网易云歌词：`yrc` 逐字时间轴、`tlyric` 人工中文翻译、`yromalrc` 罗马音 | 由 Worker 提供 | 否（不可用时自动回退 LRCLIB） |
| 网易云歌单代理（自建 Worker） | `GET {PROXY}/api/playlist/search`、`GET {PROXY}/api/playlist`、`GET {PROXY}/api/playlist/tracks` | 公开歌单搜索、歌单详情（全量曲目 ID + 前 1000 首元数据）、分批补齐剩余曲目元数据 | 由 Worker 提供 | 否（仅歌单功能需要） |
| [AMLL TTML DB](https://github.com/amll-dev/amll-ttml-db) | `GET https://raw.githubusercontent.com/amll-dev/amll-ttml-db/refs/heads/main/ncm-lyrics/{id}.yrc` | 按网易云歌曲 ID 获取逐词时间，歌词匹配在本地完成 | 允许 (`*`) | 否 |
| [PetitLyrics](https://petitlyrics.com/) | `POST https://p0.petitlyrics.com/api/GetPetitLyricsData.php` | 获取 Type 3 逐字时间轴（每个字都有 starttime/endtime），用于 KTV 式渐变高亮 | 允许 (`*`) | 否（无数据时回退线性估算） |
| [marumaru-x.com](https://www.marumaru-x.com/) | `GET {PROXY}/api/marumaru/search/<关键词>`、`GET {PROXY}/api/marumaru/lyric?url=...` | 搜索带 ruby 注音的日文歌词页，获取注音、罗马音和中文翻译（Worker 代理解析） | 由 Worker 提供 | 否（补充来源，国内直连） |

### 翻译

| 服务 | 端点 | 用途 | 是否必须 |
|------|------|------|----------|
| [MyMemory](https://mymemory.translated.net/) | `GET https://api.mymemory.translated.net/get` | 日语歌词自动翻译为中文 | 否（仅在开启「自动翻译」时调用） |

### AI 校对 / AI 释义（可选）

| 服务 | 端点 | 用途 | 是否必须 |
|------|------|------|----------|
| 用户自配 OpenAI 兼容接口（默认 [DeepSeek](https://api-docs.deepseek.com/)） | `POST {接口地址}/chat/completions` | AI 校对读音 / 罗马音、AI 补全释义、AI 分析单词卡片，需服务允许浏览器跨域 | 否（仅在手动点「开始校对」/「AI 补全释义」/「AI 分析」时调用） |

### 语音合成 (TTS)

| 服务 | 端点 | 用途 | 调用优先级 |
|------|------|------|------------|
| [百度翻译 TTS](https://fanyi.baidu.com/) | `GET https://fanyi.baidu.com/gettts?lan=jp` | 日语朗读 | 1（中国区优先） |
| [有道词典 TTS](https://dict.youdao.com/) | `GET https://dict.youdao.com/dictvoice?le=jap` | 日语朗读 | 2（中国区兜底） |
| [VOICEVOX (tts.quest)](https://tts.quest/) | `GET https://api.tts.quest/v3/voicevox/synthesis` | 多声线日语朗读（青山龍星、玄野武宏、春日部つむぎ等） | 3（指定声线时使用） |
| [Google Translate TTS](https://translate.google.com/) | `GET https://translate.google.com/translate_tts?tl=ja` | 日语朗读 | 4（海外兜底） |
| 浏览器 Web Speech API | 内置 `speechSynthesis` | 系统日语语音朗读 | 5（最终兜底，需系统安装 ja-JP 语音） |

## 网易云歌词源（自建 Cloudflare Worker）

网易云的歌词接口不带 CORS 头，浏览器无法直接读取，因此本项目附带一个可选的轻量代理 `worker/`，部署在 Cloudflare Workers 上。部署一次后，访客无需任何配置。

搜索时会同时请求「网易云歌词」与「LRCLIB」两个来源，先到先显示；网易云不可用时自动回退到 LRCLIB，不影响原有功能。

网易云来源相对 LRCLIB 的优势：

- `yrc` 逐字时间轴（不是每首歌都有，没有时尝试 AMLL，日语另查 PetitLyrics）；
- `tlyric` / `ytlrc` 人工中文翻译，与歌词行同源，天然对齐；
- `yromalrc` / `romalrc` 罗马音，优先使用当前绑定的网易云版本；旧歌打开时会重新尝试补取，手动修改的读音和标记不受影响。

前端默认指向已部署的代理地址，可用以下方式覆盖或关闭：

```js
// 浏览器控制台执行，改为本地调试用的 Worker
localStorage.setItem('jplrc-proxy-base', 'http://127.0.0.1:8787');

// 临时关闭网易云来源，只走 LRCLIB
localStorage.setItem('jplrc-proxy-off', '1');

// 恢复默认
localStorage.removeItem('jplrc-proxy-base');
localStorage.removeItem('jplrc-proxy-off');
```

自行部署 Worker：

```bash
cd worker
npm install
npx wrangler login
npx wrangler deploy
```

部署后把 `wrangler.jsonc` 里的 `ALLOWED_ORIGINS` 改成你自己的站点域名（已默认允许 localhost 任意端口）。

### 网易云歌单（公开歌单）

同一个 Worker 额外提供 3 个歌单端点。左侧「▤ 导入 / 管理歌单」可粘贴歌单分享链接 / 纯数字 ID，
或按关键词搜索公开歌单；也可在「管理 / 批量导入」新建歌单，从曲库歌曲旁的「＋」添加到一个或多个歌单。选中歌单后可选择手动、日语读音或添加顺序；手动模式可拖动或用上下按钮调序。读音由本机词典估计，专有名词可能不准确；未识别部分按原文排序。歌单内去重仅按歌曲身份匹配，不删除曲库歌曲。已导入的直接打开、
未导入的点击可单首补导，也可「开始导入」批量拉取整份歌单的歌词。

- 只支持**公开歌单**，无需任何网易云登录凭据；只导元数据与歌词，**不下载音频**。
- 歌单详情最多返回 1000 首元数据，其余靠全量 `trackIds` 分批补齐，因此千首歌单也能完整导入。
- 批量导入单并发限速、失败退避重试、进度可暂停 / 续跑；歌单定义与导入进度随设置云同步。
- 接口契约、数据模型、验证结果与部署步骤见 [`docs/playlist-import.md`](docs/playlist-import.md)。

> 新增端点在 Worker 里，**改完后必须重新 `npx wrangler deploy`**；`entry.js` 与 `ALLOWED_ORIGINS` 无需改动。

## 云同步（可选）

Worker 可扩展为云同步后端：用户在前端注册**自建账号**（用户名 + 密码，无需任何微软账号），把设置、我的词典、歌词与上传的音频同步到云端。架构与数据流：

```
浏览器（本地优先，IndexedDB 仍是工作副本）
        │  自建账号 JWT（Bearer）
        ▼
Cloudflare Worker（唯一后端入口）
├── /api/auth/*、/api/cloud/*   账号 / 配置 / 词典 / 歌词
│     └─ 服务主体（client credentials）→ Dataverse Web API
└── /api/cloud/audio            音频二进制
      └─ 服务主体 → Microsoft Graph → SharePoint 文档库（Sites.Selected）
```

特性：

- **本地优先**：未登录时与纯本地版本完全一致；登录后拉取合并（逐曲按 `updated_at` last-write-wins），保存时写本地并防抖约 3 秒推云端；编辑历史 / 撤销永远纯本地。
- **音频**：上传一次、下载后缓存进 IndexedDB；未配置 SharePoint 时音频仅本地，其余照常同步（UI 明示）。
- **重复歌曲云端副本复用**：上传音频前按「歌名 + 歌手」查重，命中其他用户已上传的云端副本时提示直接复用（拒绝则照常自己上传）；决策按歌曲 + 文件指纹记忆，删除时按引用计数保留仍被引用的云端文件。
- **零构建不变**：前端仍是原生 ES Modules，无构建步骤。
- **优雅降级**：云端未配置时前端不显示任何云同步 UI，游客模式零影响。

自建部署需要配置 Entra 应用注册、Dataverse 应用用户与安全角色、SharePoint 站点授权（Sites.Selected）及 Worker secrets，完整步骤见 **[docs/cloud-setup.md](docs/cloud-setup.md)**；配套管理脚本在 `scripts/`（建表、SharePoint 授权、重置密码）。

## 快速开始

推荐用本地静态服务器打开，避免浏览器在 `file://` 下拦截词典或接口请求。

```powershell
python -m http.server -d public 8000
```

然后访问 `http://localhost:8000`。也可以使用 Node 静态服务：`npx serve public`。

## 数据存储说明

默认所有数据保存在**当前浏览器**中（不经过任何服务器）：

- `localStorage`：界面设置（主题、字号、显示开关、倍速、音色等）。
- `IndexedDB`（库名 `jp-lyrics-studio`）：歌曲与歌词行、编辑历史与快照、我的词典、音频文件（Blob）。

因此：换浏览器 / 换设备 / 清除站点数据后曲库会清空；重要歌曲请用「导出 LRC」备份。音频以 Blob 形式存储，播放时生成 object URL，支持进度拖动，但大音频文件会占用浏览器存储配额（通常数百 MB 起，各浏览器不同）。

开启**云同步**（见上文「云同步」一节）后：设置、词典、歌词与音频会同步到云端（Dataverse + SharePoint，经自建 Worker），本地 IndexedDB 仍是工作副本，编辑历史与撤销保持纯本地。

## 本地 NCM 文件

在导入时选择 `.ncm` 文件，网页通过本地 Web Worker 还原原始音频并读取歌名 / 歌手元数据，全程在本机完成，不上传文件。原始 MP3 会直接作为 MP3 播放；其他格式保持原样，不进行有损转码，也不保证所有浏览器均支持。

NCM 算法参考 [ncmdump-js](https://github.com/ant-cave/ncmdump-js/tree/aa127b694a8cf151d2cc03bf89a439f4c6298dc1)，AES 实现使用 [aes-js 3.1.2](https://github.com/ricmoo/aes-js/tree/v3.1.2)，均为 MIT 许可，完整版权和许可文本见 `public/lib/NCM-LICENSES.txt`。

## 技术说明

| 功能 | 实现 |
|------|------|
| 页面结构 | 原生 HTML / CSS / JavaScript（ES Modules，零构建） |
| 数据层 | `public/js/api.js` 与 `storage.js` 管理 IndexedDB（歌曲/行/历史/快照/词典/音频）+ localStorage（设置） |
| 分词与注音 | kuroshiro + kuromoji，词典文件放在 `public/dict/`，所需脚本随站点分发 |
| 罗马音 | kuroshiro Hepburn 转写，失败时使用内置 kana fallback |
| 歌词搜索 | LRCLIB API（浏览器直连）+ 网易云（Worker 代理） |
| 逐字时间轴 | 网易云 YRC（Worker 代理）、AMLL、日语 PetitLyrics（Type 3） |
| KTV 渐变高亮 | CSS `background-clip: text` + `linear-gradient` + `requestAnimationFrame` |
| 歌词注音补充 | marumaru-x.com 歌词页，经自建 Worker 代理抓取解析（国内直连） |
| 中文翻译 | MyMemory 免费翻译 API（浏览器直连） |
| 单词本与练习 | `vocab-core.js` 统计词频与出处，`vocab.js` 渲染词表，`quiz-core.js` 频率加权抽题，`practice.js` 卡片交互，`line-jump.js` 歌词定位 |
| 练习朗读 | 百度/有道优先，VOICEVOX / tts.quest 多声线兜底，最后回退 Web Speech ja-JP |
| 音频播放 | 原生 `<audio>`（IndexedDB Blob → object URL）、手动计时器 |
| LRC 导入/导出 | 客户端解析 / 生成（含双语行合并、纯文本合成时间轴） |

## 项目结构

```text
.
├── public/               # 静态前端（零构建，可直接托管）
│   ├── index.html        # 单页：顶栏、曲库侧栏、歌词区、单词本 / 练习区、播放条、所有 <dialog>
│   ├── css/              # app.css、studio.css、learning.css、transport.css、card-swipe.css、
│   │                     #   playlists.css（歌单条 / 导入对话框 / 进度条）
│   ├── js/               # ES Modules（main / workspace / preferences / api / storage / providers /
│   │                     #   state / library / song / player /
│   │                     #   render / editor / search / timing / analyzer / kana /
│   │                     #   vocab-core + vocab（单词本）/ quiz-core + practice（卡片练习）/
│   │                     #   line-jump / ai-client（AI 传输）/ ai（AI 校对界面）/
│   │                     #   ai-review（AI 校对校验）/ ai-word-core（AI 释义与讲解）/
│   │                     #   playlist-core（歌单纯数据层）/ playlists（歌单 UI 与批量导入）/
│   │                     #   export / tts / util 等）
│   ├── art/              # 主题、图标与封面
│   ├── music/            # 新访客用的短曲，歌词见 js/studies.js
│   ├── ncm-worker.js     # NCM 还原 + 元数据解密（Web Worker）
│   ├── lib/              # kuromoji.js、kuroshiro、aes-js、NCM-LICENSES.txt
│   └── dict/             # kuromoji IPADIC 词典（长缓存）
├── worker/               # Cloudflare Worker 代理（网易云 / Marumaru）+ 云同步后端
│   └── src/              #   index.js（代理路由，含歌单端点）、cloud.js（云同步路由）、auth.js（JWT/PBKDF2）、
│                         #   dataverse.js、graph.js、http.js
├── scripts/              # 云同步管理脚本（建表 / SharePoint 授权 / 重置密码）
├── docs/                 # cloud-setup.md（云同步部署）、playlist-import.md（歌单改动说明）
├── tests/                # node --test 离线回归（380 项：ncm-worker、云同步、歌单等）
├── entry.js              # Worker 入口（wrangler 引用）
└── wrangler.jsonc        # Worker 部署配置（静态资产指向 public/）
```

## 部署

前端是纯静态项目，可部署到 GitHub Pages、Vercel、Netlify、Cloudflare Pages 等平台（输出目录 `public/`，构建命令留空）。Worker 部署见上文「网易云歌词源」一节；**歌单功能依赖新增的 3 个 Worker 端点，升级后需重新部署 Worker**。

## 已知限制

- 未开启云同步时，所有数据仅存当前浏览器，清除站点数据或换设备后曲库清空；重要歌曲请导出 LRC 备份（开启云同步后可跨设备恢复，见「云同步」一节）。
- 首次生成假名需要加载 kuromoji 词典，可能需要等待几秒。
- 直接双击打开 `index.html` 时，部分浏览器可能拦截本地词典请求；建议使用本地服务器。
- 开启「自动获取逐字时间轴」后，打开已按行同步、逐字覆盖不足 70% 的歌曲会尝试补齐缺失行。未命中时，七天后再次打开可重试。手动点击「获取逐字时间轴」可立即重查，已手动打轴或清除的歌曲不会自动补充。
- 有精确逐字时间的歌词按原时间高亮。缺少逐字时间或只有分段时间的行默认整行亮起。勾选时间轴右侧的「逐词估算」可按读音或字符推算这些行的高亮进度，长音和停顿可能有偏差。此选项会随设置保存，不影响单句循环的句尾设置。
- 免费翻译和 TTS 接口可能受网络、跨域、频率限制影响；应用会按中国区接口、VOICEVOX、浏览器日语语音顺序兜底。
- Marumaru 代理依赖 marumaru-x.com 的页面结构，站点改版时需要更新解析逻辑。
- 自动注音和罗马音无法保证所有专有名词、歌词特殊读法都完全准确，可用「我的词典」与行编辑器修正。
- 英语音标取自 CMUdict 的孤立词读音，不自动处理连读 / 弱读（如 to→/tə/），可用「备注」手动标注；未收录词回退为原词。
- 韩语罗马字为基础表记法转写（含标准字母变化），演唱中的实际音变 / 口语缩约细节可用「备注」手动标注。
- Web Speech 回退朗读依赖系统/浏览器是否安装 Japanese / ja-JP 语音。
- 歌单只支持网易云**公开歌单**；「我喜欢的音乐」等私密歌单需要登录凭据，本项目不收集。歌单详情一次最多返回 1000 首元数据，其余按全量 ID 分批补齐；单歌单上限 3000 首、所有歌单累计 5000 首。
- 歌单只导入元数据与歌词，不含音频；千首歌单批量导入约需 10–20 分钟，期间网易云可能触发风控导致部分曲目失败，可用「重试失败项」续跑。

## 致谢与许可

- **界面与功能**：整体移植自 [WaterEmissary/jp-lyrics-studio](https://github.com/WaterEmissary/jp-lyrics-studio)（基于本项目重构的衍生版，作者间已沟通授权）。衍生项目本身无 LICENSE 文件，移植时保留其功能与界面设计并在此注明来源。
- **分词**：[kuromoji.js](https://github.com/takuyaa/kuromoji.js)（Apache-2.0，含 IPADIC 词典）。
- **注音 / 罗马音**：[kuroshiro](https://github.com/hexenq/kuroshiro) 及 kuroshiro-analyzer-kuromoji（MIT）。
- **英语音标**：[CMUdict](https://github.com/cmusphinx/cmudict)（CMU 发音词典，公有领域 / public domain），经 `scripts/build-cmudict.mjs` 压缩为 `public/dict/cmudict.gz`，ARPAbet→IPA 转换见 `public/js/ipa.js`。
- **韩语罗马字**：按韩国国立国语院「国语罗马字表记法」（Revised Romanization of Korean）规则实现，纯算法无词典资产，见 `public/js/korean.js`。
- **NCM 还原**：算法参考 [ncmdump-js](https://github.com/ant-cave/ncmdump-js)，AES 实现使用 [aes-js 3.1.2](https://github.com/ricmoo/aes-js/tree/v3.1.2)，均为 MIT；完整版权和许可文本见 `public/lib/NCM-LICENSES.txt`。
- **界面动效**：卡片 3D 翻面、提示条、按钮按下反馈、角标脉冲、分段控件指示块借鉴自
  [Animation Handbook](https://github.com/matinmonshizadeh/animation-handbook)（MIT，Copyright (c) 2026 Matin Monshizadeh），
  仅借鉴思路与 CSS 手法并重写适配本项目；完整许可原文与逐条对应关系见 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)。
- **歌词 / 翻译 / TTS 服务**：LRCLIB、AMLL、PetitLyrics、marumaru-x.com、MyMemory、百度 / 有道 / VOICEVOX / Google TTS，见上文「第三方服务一览」。

## Marumaru 搜索离线索引

上游 marumaru-x.com 的站内搜索已改为 Google CSE，抓取接口不再返回结果。前端改为使用
`public/data/marumaru-index.json`（16225 首全量目录）做本地模糊匹配，worker 抓取路径保留为兜底。

索引需要定期重建（上游目录会更新）：

```bash
node scripts/build-marumaru-index.mjs
```

支持 `--pages=N`（只抓前 N 页）、`--out=path`、`--concurrency=N` 参数。也可以运行 `npm run index:marumaru`。
