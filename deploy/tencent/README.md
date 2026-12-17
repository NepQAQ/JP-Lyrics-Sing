# SE-NO! 上海站点

## 私有音频直连

上海 COS 提供已校验的音频下载。SQLite 保留原文件、账号、曲目和引用，负责同步及旧版兼容。上传沿用版本校验，通过后由独立任务异步复制。客户端传入 `delivery=direct` 时，只有当前账号可读取的音频才能获得有效期五分钟的签名。客户端不向 COS 发送应用令牌，下载失败或校验不符时使用原接口重试一次。请勿记录或分享完整的签名 URL。

1. 在上海准备专用私有桶，选择普通标准存储。为三个应用来源分别允许 HTTPS GET、HEAD、Range，暴露 Content-Length、Content-Range、ETag。用无控制台权限的独立身份，仅授予桶内 `audio-v1/*` 的 GetObject、PutObject 和 DeleteObject。在服务器上把包含 `bucket`（带 APPID）、`secretId`、`secretKey` 的 JSON 保存为 root 专用的 `/etc/se-no/cos.json`，权限 0600。
2. 在线备份数据库。安装本目录的 `seno-cos.service` 和 `seno-cos.timer`，重新加载 systemd 后先运行一次 service。任务创建两个索引表和一个失效触发器，按 SHA-256 去重，上传后回读验证。检查总数与就绪数一致、失败数为零。任务不能并发运行。
3. 将 `cos-direct.conf` 安装为 `/etc/systemd/system/seno-cloud.service.d/cos-direct.conf`，重新加载 systemd，重启 seno-cloud，确认状态接口返回 `audioDelivery=cos`。启用并启动 timer，每次完成后约 30 秒再处理新数据。最后一条引用被删除的副本有至少一天清理宽限期。仅清理此任务跟踪的对象。
4. 回滚直连时移出上述 drop-in，重新加载 systemd 并重启 seno-cloud。还原旧数据库或进行完整性复查时，先关闭直连、暂停 timer，等待正在运行的任务完成，用 service 相同的用户和凭据运行 `cos-sync.mjs --audit`。核对结果后再启用直连和 timer。

## 可选的个人音频匹配

仅用于有权下载的私人非商业练习。服务端独立安装 [Musicdl 2.14.2](https://pypi.org/project/musicdl/2.14.2/)，适用 [PolyForm Noncommercial](https://github.com/CharlesPikachu/musicdl/blob/master/LICENSE)。它不包含在网页或 APK 内。各录音另受原站许可限制。添加其他音源前需审核该站的下载许可和域名。

使用 Python 3.12 在 `/opt/se-no/musicdl-2.14.2` 创建虚拟环境，安装 `musicdl==2.14.2` 并执行 `python -m pip check`。安装同目录的 `seno-musicdl.service` 和新版 `seno-cloud.service`。在仅 root 可读的 `/etc/se-no/musicdl.env` 中设置 `SENO_MUSICDL_IDS`，值是逗号分隔的现有用户 ID，不是用户名。文件缺失或为空时默认关闭。重载 systemd 后启动前者、重启后者。仅本机 18768 端口运行下载服务，禁止通过 nginx 直接公开。停用时清空名单并重启账号服务，再停用下载服务。

联网搜歌时勾选导入后匹配，或从歌曲信息打开匹配面板。查询关键词会发送到网易云、ccMixter 和 Free Music Archive。只接受平台下载接口或有开放许可的文件，试听地址不会替代下载。搜索结果按账号绑定，十分钟失效。下载上限 50 MiB。后端用独立临时目录处理文件，设备按账号存至单独的 IndexedDB。清除该站点或应用数据会清除本机副本。普通上传仍参与同步，匹配副本不进入共享查重、导出和云库。

运行 `node scripts/check-musicdl.mjs` 验证本机缓存、播放与账号隔离。可通过 `CHROME_BIN` 指定浏览器。测试使用本地样例，不访问线上账号。

`www.nepqaq.asia` 使用仅 DNS 的 A 记录直连上海 nginx。静态网页、音乐查询、登录和同步服务在服务器本机运行。SQLite 保存账号、设置、单词本、歌曲、批注和音频。音乐搜索仍需访问网易云等外部内容源。原 Worker 和微软库与上海站独立，迁移后两边的写入不会自动合并。

## 服务器布局

- `/opt/se-no/current` 指向 `/opt/se-no/releases/` 下的当前发布目录。发布包包含 `public/`、`worker/src/`、`deploy/tencent/` 和许可文件。只将 `public/` 作为站点根目录。
- 在全新的发布目录上用服务器的 Node.js 24 执行 `node deploy/tencent/prepare.mjs /opt/se-no/releases/<版本>`，将备案链接写入上海站首页。
- `seno-music.service` 绑定回环地址的 18766 端口。原私有预览占用 18765，两个服务互不替换。
- `seno-cloud.service` 使用 `seno` 系统用户，绑定回环地址的 18767 端口。仅允许回环网络。数据库为 `/var/lib/se-no/library.db`，目录权限 0700。用 systemd LoadCredential 读取 `/etc/se-no/jwt`（root 0600，首次用 openssl rand -hex 48 生成，升级时沿用）。运行时无需微软凭据。
- `http.conf` 为证书验证保留路径，其他 HTTP 请求跳转到 HTTPS。`site.conf` 对应正式的 HTTPS 配置。
- 首次启用时，服务器上的 `seno-activate.timer` 通过 `seno-activate.service` 调用 `activate.sh`。脚本依赖预先配置的 `seno-stage` 回环测试站和 `seno-tls-check` 拒绝握手站。两台 .asia 上级服务器返回相同委派，且各权威 DNS 解析均正确后，使用 Certbot 验证域名并切换站点。正常续期由 `certbot.timer` 和 nginx 重载钩子处理。

## DNSPod 切换

当前上海站使用一张涵盖三个主机名的证书。首次签发使用 DNS 验证，证书目录为 `/etc/se-no/acme/live/seno-shanghai/`。nginx 使用 `sites-enabled/seno-shanghai`。更新该站时执行以下命令生成配置，保持单独的 HTTP 站点和证书验证路径。此部署停用首次引导的 `seno-activate.timer`。

```sh
sed -e 's|/etc/letsencrypt/live/www.nepqaq.asia/|/etc/se-no/acme/live/seno-shanghai/|g' \
    -e 's/server_name www.nepqaq.asia;/server_name www.nepqaq.asia jpop.nepqaq.asia dev.jpop.nepqaq.asia;/' \
    deploy/tencent/site.conf | sudo tee /etc/nginx/sites-available/seno-shanghai >/dev/null
sudo nginx -t && sudo systemctl reload nginx
```

`seno-renew.timer` 每日检查这张证书，接近到期时通过 HTTP 验证尝试续期，不在服务器保存腾讯云 API 密钥。必须确保公网 80 端口的 `/.well-known/acme-challenge/` 可访问。备案拦截会阻止 HTTP 验证。解除后，使用 `sudo certbot renew --dry-run --config-dir /etc/se-no/acme --work-dir /var/lib/se-no-acme --logs-dir /var/log/se-no-acme --cert-name seno-shanghai --webroot -w /var/www/seno-acme --preferred-challenges http` 复测。如果 HTTP 验证仍不可用，到期前使用 DNS 验证续期，更新后检查 nginx 配置并重载。

### 首次使用分域名证书的备选流程

先核对原服务商的记录，在 DNSPod 预置 `www`、`jpop` 和 `dev.jpop` 三个主机名的 A 记录，指向上海主机。核对其他业务的解析记录和 DNSSEC，再修改域名注册商的权威服务器。不要复制原代理的出口 IP。激活程序根据当前 NS 查询各权威服务器，要求对应域名只有指定的 IPv4 地址并且没有 AAAA 记录。先启用 www，再为另外两个入口分别申请证书。三个入口共用上海数据库，保留浏览器各自的本地存储。老版 Android 在 dev.jpop 请求的 dataverse 和 sharepoint 字段仅用于功能检测，实际存储以 storage 为准。

## 一次性导入

1. 确认旧站和旧客户端已同步，停止在旧站写入。仅在迁移期间配置 root 专用的 `/etc/se-no/config.json`（生产环境的 Dataverse 标识与地址、SharePoint 站点和文档库 ID）和 `/etc/se-no/dataverse`（临时应用密钥）。禁止把备份和密钥放入仓库或网页目录。
2. 在发布目录执行 `sudo python3 deploy/tencent/export.py /var/backups/se-no/import-01`。只读导出三个数据表及 Songs 下所有文件，核对长度与 QuickXorHash。重跑需用新的目录名，已校验的文件可复用。核对 missing 为零。
3. 用服务器 Node.js 24 执行 `sudo /opt/jp-lyrics/runtime/bin/node deploy/tencent/store.mjs /var/backups/se-no/import-01/snapshot.json /var/backups/se-no/import-01/library.db`。目标必须不存在。导入后检查条数、外键、完整性及音频 SHA-256 回读校验。失败时保留原库，检查失败原因，再导入新的暂存文件。
4. 首次上线时把已验证的数据库安装到尚无数据库的状态目录，属主 seno，权限 0600。启动登录和音乐服务，验证后启用 nginx 配置。移除迁移专用密钥，保留旧站凭据。不要在运行中的 SQLite 数据库上覆盖文件。

## 更新和回滚

Git 推送不会自动替换上海服务器上的文件。发布前执行 `npm run build` 和 `npm test`，上传全新目录并运行上述准备脚本。保存当前符号链接目标，原子替换 `current` 后重启 `seno-music` 和 `seno-cloud`。如果 nginx 配置有变化，先执行 `nginx -t`，通过后重载。验证首页备案链接、`/api/health`、`/api/search?q=Lemon` 和 `/api/cloud/status`（storage 为 sqlite）。代码回滚时恢复兼容当前数据库的发布目录和配置，再重启服务。

`seno-backup.timer` 每天 04:10 用 SQLite 在线备份接口生成本机备份，校验后在 `/var/backups/se-no/daily` 保留最近七个备份日。该目录与站点共用一块磁盘。恢复前停掉云同步服务，保存当前库及其 WAL 和 SHM 文件，再将校验过的备份放入空的状态目录并恢复属主和权限。

浏览器本地存储按域名隔离。切换前，请在原站同步或导出本地内容。进入新站后用原账号登录。
