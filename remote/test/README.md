# 中转测试

先在仓库根目录按 [README](../../README.md) 安装依赖。运行 `npm test` 会创建临时主目录，设置 `TMPDIR` 与 `CD_TEST_TMP`，执行 `*.test.cjs` 和 `e2e.js`，由测试夹具在本机创建模拟手机和电脑连接。

若只调试中转，使用干净的终端环境并在项目根目录运行以下命令。为方便排错，这组手动命令保留临时目录，请勿共享其内容。

```sh
scratch="$(mktemp -d)"
mkdir "$scratch/home"
HOME="$scratch/home" TMPDIR="$scratch" CD_TEST_TMP="$scratch" \
  node --test --test-concurrency=2 remote/test/*.test.cjs remote/test/e2e.js
```

覆盖登录与会话失效、来源校验、消息路由、文件传输、语音和群聊等路径。测试中的口令、Cookie 和推送目标属于模拟数据。部署环境的证书、实际移动网络和系统通知需要单独验收。
