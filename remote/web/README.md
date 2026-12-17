# 手机网页

网页由[中转服务](../server/README.md)提供，默认入口为 `/tt/`。使用自己部署并信任的 HTTPS 地址。正常操作需完成手机登录，并让桌面端连接同一中转。不要公开配对码、登录信息或聊天截图。

## 查看演示

在测试站点打开 `/tt/index.html?demo=1` 使用模拟界面。追加 `&scene=workspace` 可查看示例工作区。演示内容仅用于检查布局与操作，实际消息、附件、权限和语音能力由连接双方协商。

## 修改与验收

在仓库根目录按 [README](../../README.md) 安装依赖和 Electron，使用独立临时目录运行离线检查。

```sh
node scripts/check-web-versions.cjs
scratch="$(mktemp -d)"
mkdir "$scratch/home"
HOME="$scratch/home" TMPDIR="$scratch" CD_DATA_DIR="$scratch/profile" \
  CD_HELPERS_FILE="$scratch/profile/helpers.json" node remote/web/check.cjs
```

更改网页脚本或样式后，请同时核对 `index.html` 查询版本与 `release-versions.json` 的 SHA-256。共享界面文案按[语言资源说明](../../src/renderer/i18n/README.md)同步。离线回归不能验证手机浏览器键盘、麦克风权限、后台推送或真实网络。
