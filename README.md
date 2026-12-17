<p align="center"><img src="docs/screenshots/logo.png" width="100" alt="桃桃的小螃蟹"></p>

# 桃桃的小螃蟹 · Taotao Crab

[English](README_EN.md) · [隐私与权限](PRIVACY.md) · [参与贡献](CONTRIBUTING.md) · [版本记录](CHANGELOG.md)

在 Mac 上把同一个问题交给几位助手，先看已经完成的回复，再让主持人汇总。社区版基于 Electron，处于 Beta 阶段。你可以先用模拟群聊体验整个过程，无需提供模型密钥。

## 一场 200 元的周末换书会

给四位助手发同一条消息，让他们分头考虑策划、预算、场地和主持。右侧会显示各自进度，先完成的建议可以先看。实际并行数取决于任务依赖、账号限制和可用执行槽位。写入同一工作区的任务可能需要排队。

<p align="center"><img src="docs/screenshots/group-demo.gif" width="330" alt="四位模拟助手分别回复，主持人最后汇总换书会方案"></p>

[查看完整工作台](docs/screenshots/parallel.png) · [查看汇总结果](docs/screenshots/complete.png)

这些画面来自桌面界面测试，使用本地脚本提供固定回复，播放节奏经过调整。实际回答质量、响应时间和费用由所选服务决定。

## 从源码体验

建议使用 Apple Silicon Mac、Node.js 24 或 26、npm 和 Xcode 命令行工具。在可信的源码目录运行以下命令。首次安装依赖和 Electron 运行时需要联网。

```sh
npm ci --ignore-scripts
npm --prefix remote/server ci --omit=dev --ignore-scripts
npm run demo
```

演示使用临时工作区，结束后清理模拟会话，截图保存在 `dist/demo/`。如需使用自己的工作区，运行 `npm start`。先选一个不含私人资料的文件夹，在协作中心配置自己有权使用的助手。打开「AI 群聊」，新建群组，选择成员和主持人，先试一次只读讨论。

| 用途 | 前提与边界 |
| --- | --- |
| 桌面对话和群聊 | 根据助手安装对应 CLI 或配置服务商。各成员可能分别计费 |
| 文件与任务 | 以运行工具的本机权限为限。执行前核对文件范围和命令 |
| [专家与技能](docs/专家和技能库.md) | 可选提示模板。安装前检查目标配置目录 |
| [MCP 工具](docs/国产模型MCP清单.md) | 可选外部服务或本地进程。按需启用 |
| 语音 | 可选麦克风、系统能力或在线服务。基础构建未附带额外模型和唤醒运行库 |
| [手机网页](remote/web/README.md) | 远程使用需自行配置[中转服务](remote/server/README.md)和 HTTPS |

## 检查与构建

```sh
npm test
npm run test:sandbox
npm run dist
node scripts/check-community.cjs --bundle
(cd dist && shasum -a 256 -c SHA256SUMS.txt)
```

`npm test` 运行文案、资源、动作入口、选定的核心回归和本机中转测试。桌面沙箱与打包需要 Mac 图形会话和本机编译工具。`dist/` 中的镜像仅供本地验收，使用临时签名，未经过 Apple 公证。不要关闭系统保护来运行来源不明的软件。

## 数据流

```text
桌面界面 → Electron 主进程 → 群聊调度 → CLI 或模型服务
                         → 本机工作区与授权工具
手机网页 ↔ 可选的自托管中转 ↔ 桌面主进程
```

社区版默认数据目录为 `~/Library/Application Support/TaotaoCrab-Community/`。外部 CLI 可能共用当前系统用户的配置。涉及敏感项目时请先阅读[隐私说明](PRIVACY.md)。遇到问题请参考[常见问题](FAQ.md)和[安全反馈](SECURITY.md)。

## 许可与标识

项目代码采用 [AGPL-3.0-only](LICENSE)。第三方依赖及署名见 [NOTICE](NOTICE)。本项目独立开发，文中的产品名用于说明接口兼容性。请勿暗示第三方背书，修改版请清楚标明来源和改动。
