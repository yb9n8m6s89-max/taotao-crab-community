# CLI 更新维护说明

桌面社区版、外部 CLI 与中转服务分别管理版本。更新前确认工具的安装来源、实际执行路径和管理方式。由系统包管理器或外部启动器管理的安装，应先核对其维护说明。

- [发布信息解析](../../src/claude-release.js)和[更新流程](../../src/claude-updates.js)负责外部 CLI 相关处理。
- [兼容性检查](../../src/claude-contract.js)与[主进程回归](../../tests/claude-updates-main.test.cjs)用于核对接口约定。
- `npm run test:sandbox` 用于本地回归。测试成功无法证明某个线上版本或账号可用。

不要把本机可执行文件、下载缓存、会话数据和签名材料放进仓库。遇到校验失败应停止安装并核对来源。
