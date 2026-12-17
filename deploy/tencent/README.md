# SE-NO! 上海站点

`www.nepqaq.asia` 的 HTTPS 入口由 nginx 提供。网页和音乐查询使用本机文件和服务。账号、云端歌曲和音频通过 HTTPS 转到 `jpop.nepqaq.asia`，仍依赖原 Worker、Dataverse 和 SharePoint。请保留该域名及原 Worker 的密钥和绑定。

## 服务器布局

- `/opt/se-no/current` 指向 `/opt/se-no/releases/` 下的当前发布目录。发布包包含 `public/`、`worker/src/`、`deploy/tencent/` 和许可文件。只将 `public/` 作为站点根目录。
- 在全新的发布目录上用服务器的 Node.js 24 执行 `node deploy/tencent/prepare.mjs /opt/se-no/releases/<版本>`，将备案链接写入上海站首页。
- `seno-music.service` 绑定回环地址的 18766 端口。原私有预览占用 18765，两个服务互不替换。
- `http.conf` 为证书验证保留路径，其他 HTTP 请求跳转到 HTTPS。`site.conf` 对应正式的 HTTPS 配置。
- 首次启用时，服务器上的 `seno-activate.timer` 调用 `activate.sh`。脚本依赖预先配置的 `seno-stage` 回环测试站和 `seno-tls-check` 拒绝握手站。权威 DNS 和本机解析一致后，使用 Certbot 验证域名并切换站点。正常续期由 `certbot.timer` 和 nginx 重载钩子处理。

## 更新和回滚

Git 推送不会自动替换上海服务器上的文件。后续发布前执行 `npm run build` 和 `npm test`，上传全新目录并运行上述准备脚本。保存当前符号链接目标，原子替换 `current` 后重启 `seno-music`。如果 nginx 配置有变化，先执行 `nginx -t`，通过后重载。验证首页备案链接、`/api/health`、`/api/search?q=Lemon` 和 `/api/cloud/status`。回滚时恢复原符号链接并重启音乐服务。

浏览器本地存储按域名隔离。切换前，请在原站同步或导出本地内容。进入新站后用原账号登录。
