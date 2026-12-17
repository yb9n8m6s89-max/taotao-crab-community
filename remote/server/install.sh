#!/usr/bin/env bash
# ============================================================
# 桃桃的螃蟹 · 中转服务安装脚本（Ubuntu 22.04）
#
# 在 remote/server/ 目录里以 root 运行：sudo bash install.sh
#
# 做的事：
#   1. 创建专用系统用户 taotao
#   2. 部署文件到 /opt/taotao-crab（server/ data/ web/）
#   3. npm install --omit=dev（唯一依赖 ws）
#   4. 安装 systemd 服务并 enable --now
#
# 不做的事：不改 nginx（由人工审核 nginx-tt.conf 后手动修改）。
# 可以重复运行（幂等），不会覆盖 data/ 里的数据。
# ============================================================
set -euo pipefail

if [[ ${EUID} -ne 0 ]]; then
  echo '错误：请用 root 运行（sudo bash install.sh）' >&2
  exit 1
fi

SRC_DIR=$(cd "$(dirname "$0")" && pwd)
APP_DIR=/opt/taotao-crab
NODE_BIN=/usr/local/bin/node

[[ -f "$SRC_DIR/server.js" && -f "$SRC_DIR/package.json" ]] || {
  echo "错误：请在 remote/server 目录里运行本脚本（当前：$SRC_DIR）" >&2
  exit 1
}
for f in server.js push.js monitor.js atomic-file.js package.json package-lock.json taotao-crab.service; do
  [[ -f "$SRC_DIR/$f" ]] || { echo "错误：缺少安装文件 $f" >&2; exit 1; }
done
[[ -f "$SRC_DIR/../web/transport.js" ]] || {
  echo '错误：缺少必需模块 ../web/transport.js，请同时提供完整的 remote/web 目录。' >&2
  exit 1
}
[[ -x "$NODE_BIN" ]] || { echo "错误：未找到 $NODE_BIN，请先安装 Node.js（>= 18）" >&2; exit 1; }
command -v systemctl >/dev/null 2>&1 || { echo '错误：本脚本需要 systemd' >&2; exit 1; }

NPM_BIN="$(dirname "$NODE_BIN")/npm"
[[ -x "$NPM_BIN" ]] || NPM_BIN=npm

echo '==> 1/5 创建专用系统用户 taotao'
if id taotao &>/dev/null; then
  echo '    用户已存在，跳过'
else
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin taotao
fi

echo '==> 2/5 创建目录 /opt/taotao-crab'
install -d -m 750 -o taotao -g taotao "$APP_DIR"
install -d -m 750 -o taotao -g taotao "$APP_DIR/server"
install -d -m 700 -o taotao -g taotao "$APP_DIR/data"   # 已有数据不会被覆盖
install -d -m 750 -o taotao -g taotao "$APP_DIR/web"

echo '==> 3/5 复制文件'
install -m 644 "$SRC_DIR/server.js" "$SRC_DIR/push.js" "$SRC_DIR/monitor.js" "$SRC_DIR/atomic-file.js" "$SRC_DIR/package.json" "$SRC_DIR/package-lock.json" "$APP_DIR/server/"
# README 和 nginx 片段一并放过去，服务器上随手能查
for f in README.md nginx-tt.conf; do
  [[ -f "$SRC_DIR/$f" ]] && install -m 644 "$SRC_DIR/$f" "$APP_DIR/server/"
done
if [[ -d "$SRC_DIR/../web" ]]; then
  cp -a "$SRC_DIR/../web/." "$APP_DIR/web/"
  chown -R taotao:taotao "$APP_DIR/web"
else
  echo '    （未找到 ../web 手机网页目录，之后可手动复制到 /opt/taotao-crab/web）'
fi

echo '==> 4/5 安装依赖（只有 ws）'
cd "$APP_DIR/server"
"$NPM_BIN" install --omit=dev --no-fund --no-audit
chown -R taotao:taotao "$APP_DIR/server"

echo '==> 5/5 安装并启动 systemd 服务'
install -m 644 "$SRC_DIR/taotao-crab.service" /etc/systemd/system/taotao-crab.service
systemctl daemon-reload
systemctl enable --now taotao-crab

echo
echo '安装完成！服务已在 127.0.0.1:18766 监听（journalctl -u taotao-crab -f 看日志）。'
echo '接下来：'
echo "  1) 设置网页登录密码（必做，否则手机无法登录）："
echo "     sudo -u taotao env TT_DATA_DIR=$APP_DIR/data $NODE_BIN $APP_DIR/server/server.js set-password --stdin"
echo "  2) 查看电脑端「桃桃的螃蟹」要填的 token："
echo "     sudo -u taotao env TT_DATA_DIR=$APP_DIR/data $NODE_BIN $APP_DIR/server/server.js show-agent-token"
echo '  3) 按 /opt/taotao-crab/server/nginx-tt.conf 的说明人工修改 nginx 并 reload（本脚本不动 nginx）'
echo '  4) 手机打开 https://你的域名/tt/'
