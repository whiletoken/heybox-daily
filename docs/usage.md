# 使用说明

## 首次准备

服务器只需安装 Docker 和 Docker Compose。APP 签名使用纯 TypeScript，在本地计算，无需 Java、Android 原生库或 APK。登录在服务器上完成，不需要 Android 手机、ADB 或手动复制 Cookie。

```bash
mkdir -p private state
chmod 700 private
docker compose build heybox login
docker compose run --rm login
```

也可以使用仓库自带的打包启动脚本（会自动创建 `private`/`state`、构建镜像并在未登录时引导登录）：

```bash
chmod +x scripts/docker.sh
./scripts/docker.sh          # 构建镜像；未登录时先登录，再运行今日任务
./scripts/docker.sh check    # 查看今日任务进度（可加 --no-build 跳过构建）
./scripts/docker.sh login    # 重新短信登录
./scripts/docker.sh panel    # 启动自部署 Web 面板（默认 http://localhost:8790）
```

### 自部署 Web 面板

如果希望通过网页管理多账号、完成人机验证登录、查看与参与抽奖活动或开启内置每日定时执行，可以启动 `panel` 服务：

```bash
./scripts/docker.sh panel        # 构建并后台启动（可用 PANEL_PORT=8080 ./scripts/docker.sh panel 指定端口）
./scripts/docker.sh panel logs   # 查看面板日志
./scripts/docker.sh panel down   # 停止并移除面板容器（保留 private/ 与 state/ 数据）
```

面板默认监听 `0.0.0.0:8790` 且**不设登录密码**，仅供本机或受信任的局域网内直接访问，请勿在未配置反向代理鉴权的情况下直接暴露到公网。启动后会自动兼容读取已有的 `private/config.json`，并将多账号配置和定时状态分别保存在 `private/panel-accounts.json` 与 `state/panel-state.json`。

按提示输入手机号和验证码，国内手机号默认使用 `+86`，其他号码需包含国家或地区区号。程序通过 Node.js 和 jsdom 执行官方 SDK，每次新登录生成一次浏览器指纹并获取设备令牌，短信登录后读取任务接口核验账号，成功后生成 `private/config.json`。后续任务沿用已保存的设备和令牌，不重新生成指纹；无需安装浏览器。

验证码输错后可以在同一会话内重输，最多提交三次，直接回车可取消。程序不会自动重发短信。登录失败时原配置会保留；验证码过期、发送频率限制等情况会直接停止。

登录后的目录为：

```text
private/
└── config.json
```

运行镜像不包含 Android 资源。仓库中的 `third-party/heybox-assets` 和 Java 辅助程序仅保留作协议研究与对照参考；现有 `private/config.json` 继续兼容，升级不需要重新登录。

检查和运行：

```bash
docker compose run --rm heybox check
docker compose run --rm heybox run
```

登录过期时重新运行 `docker compose run --rm login`。不要把网页账号 Cookie 当成 APP 登录态；本项目通过 APP 短信登录接口获取原生凭据。

<details>
<summary>已有 Android 登录态的导入方式</summary>

旧导入脚本继续可用：在连接了 Android 手机的电脑上安装 Python 3 和 `adb`，手机先登录小黑盒并允许 USB 调试，再运行 `python3 scripts/import-android.py`。连接多台设备时加 `--serial 设备序列号`，生成的 `private/config.json` 可复制到服务器使用。手动配置格式见 [config.example.json](../config.example.json)。

</details>

<details>
<summary>维护签名版本与原生参考资源</summary>

内置资源与 Android **1.3.398 / build 1142 / shader 14** 配套。`app-metadata.apk` 只保留 APK 的 `AndroidManifest.xml` 和公开签名证书 `META-INF/MAXJIA.RSA`；另外包含两份原生库和公共 shader。文件的 SHA-256 记录在同目录的 `manifest.json`。

维护者可用 Python 3 重新提取已有的配套资源：

```bash
python3 scripts/prepare-assets.py --apk /path/to/base.apk --shader /path/to/shader-code.bin --output private/assets
```

shader 来自官方 `/account/getui/fix` 接口返回的 `code` 字段，经 Base64 解码得到；无需账号登录。脚本校验库和 shader 的哈希，只输出所需的元数据与签名文件。这些资源不会被当前运行程序读取，`HEYBOX_ASSETS` 不再参与签名。更新版本时需重新恢复算法、核对原生测试向量，并验证真实登录和签到；不能只修改版本号或替换资源文件。

</details>

## 定时运行与更新

用 `crontab -e` 添加一行，路径换成你的实际目录。下面按**服务器本地时间**每天 09:15 执行，容器内的当天判断使用北京时间。

```cron
15 9 * * * cd /opt/heybox-daily && /usr/bin/docker compose run --rm -T heybox run >> state/cron.log 2>&1
```

添加前先 `mkdir -p state`，并用 `command -v docker` 确认 Docker 路径。容器用文件锁避免重复运行。查看最近的执行记录：

```bash
tail -n 50 state/cron.log
```

更新代码后重新构建即可：

```bash
git pull --ff-only
docker compose build heybox login
docker compose run --rm heybox check
```

## 兼容性

- Linux ARM64：已在 VPS 上实测短信登录、签到和三项分享，奖励正常到账。
- Linux AMD64：已通过 CI 构建和离线签名检查，尚未做真实账号验证。

## 开发

业务代码使用 TypeScript 和 Node.js 24，通过 pnpm 管理依赖、编译和测试。APP 和 Web 签名均由 TypeScript 计算，登录使用 jsdom 和 fingerprint-generator。首次使用时安装项目固定的 pnpm 版本：

```bash
npm install --global pnpm@12.15.0
```

在仓库目录执行：

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm test
pnpm check
```

`pnpm build` 将业务代码和类型声明生成到 `dist/`。`pnpm typecheck` 先构建业务代码，再检查测试的类型；`pnpm test` 完成这两步后，用 Node.js 24 运行 `test/*.test.ts`。测试仍调用编译后的业务代码。

Docker 镜像在构建时完成编译，服务器不需要额外安装 pnpm、Java 或浏览器。直接在本机调试登录时，安装项目依赖后使用 `node dist/cli.js login`。

设备令牌 SDK 从官方地址下载，执行前校验已验证版本的 SHA-256。若提示组件已更新，需由维护者重新核验官网 SDK 并更新程序；已有登录配置和日常任务不受影响。随机指纹不保证减少人机验证或上游限流。

CI 使用固定版本的 24 组原生测试向量验证 TypeScript 签名，并在禁用网络、未挂载账号配置的容器中确认签名不依赖 Java 或 Android 资源。

项目代码采用 MIT License。第三方资源、依赖与协议参考见 [NOTICE.md](../NOTICE.md)。

## 网站多账号

同一浏览器最多登录 5 个账号，在顶部账号菜单添加或切换。切换不会暂停任务；退出登录会暂停当前账号的自动任务并保留记录，其他账号不受影响。重新登录成功后会开启任务并补跑当天未完成项。删除托管数据只删除当前账号的数据及所有网站会话。

全站页脚显示已接入的账号数量，按未删除的盒友 ID 去重，包含暂停和登录态失效的账号，最多延迟 5 分钟更新。
