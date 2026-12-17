# 可选唤醒组件

[唤醒控制器](../../src/voice/wake-controller.js)协调采集和会话交接。[打包逻辑](../../scripts/pack-wake.js)处理可选运行库与清单。默认构建未提供完整唤醒运行库。

启用麦克风前请核对系统权限。关键词检测与后续聊天识别属于不同步骤，选择在线识别可能将音频交给外部服务。手动验收时检查关闭、休眠、唤醒误触及权限撤销。

## 上游参考

- [Node安装](https://k2-fsa.github.io/sherpa/onnx/javascript-api/install.html)
- [关键词API](https://k2-fsa.github.io/sherpa/onnx/javascript-api/examples/keyword_spotter.html)
- [官方模型说明](https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html)

使用前请向提供方核对当前版本、许可和服务条件。
