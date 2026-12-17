# 贡献指南 · Contributing

1. 从当前源码新建独立分支，按 [README](README.md) 安装依赖。在临时工作区使用合成资料，保留用户自己的配置。
2. 每个改动说明要解决的问题、影响范围和复现步骤。修复缺陷时补充回归测试。变更翻译时同步[语言资源](src/renderer/i18n/README.md)。
3. 运行 `npm test`。桌面变动还应在 Mac 上运行 `npm run test:sandbox`。涉及群聊时检查 `npm run demo`，说明哪些外部服务未测试。
4. 提交前运行 `git diff --cached --check`，人工复核图片、日志和第三方许可。不要提交安装包、账号、真实会话、服务器配置或签名材料。

仅提交你有权贡献的内容，保留上游版权与许可说明。项目使用 [AGPL-3.0-only](LICENSE)。涉及漏洞请先看 [SECURITY.md](SECURITY.md)。

Keep changes focused. Include regression tests and describe what was actually tested. Submit only work you have the right to contribute, preserve notices and keep private data and build artifacts out of Git.

## 变更图标和演示截图

请使用模拟数据重新截图。逐张确认画面未出现旧标识、个人路径、账号或凭据，说明新素材来源及可分发依据。复核后用 `shasum -a 256 文件名` 更新 `scripts/community-artwork.json` 中对应的条目，再运行 `node scripts/check-community.cjs`。文件校验只记录内容是否改变，无法判断使用权。
