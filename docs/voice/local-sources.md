# 本机语音组件

桌面[本地识别](../../src/voice/whisper.js)需要匹配的引擎和模型。[打包脚本](../../scripts/pack-voice.js)检查可选组件。基础构建不附带 Whisper 模型。系统识别、第三方语音服务和本地引擎的数据路径不同，启用前请核对[权限说明](../../PRIVACY.md)。

分发额外组件前须单独核对引擎、模型、声音素材与运行库的授权和版本。

## 上游参考

- [whisper.cpp v1.9.5](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.5)
- [MIT 许可证](https://github.com/ggml-org/whisper.cpp/blob/v1.9.5/LICENSE)

使用前请向提供方核对当前版本、许可和服务条件。
