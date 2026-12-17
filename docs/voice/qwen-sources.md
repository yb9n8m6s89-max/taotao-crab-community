# 千问语音适配

[适配器](../../src/voice/providers/qwen.js)处理识别和合成。需要核实所选地域、服务地址、账号和模型的匹配关系。语音样本与克隆音色的使用须获得声音所有者授权。

[本地测试](../../tests/voice-qwen.test.cjs)使用模拟服务检查事件顺序和异常处理。测试不验证线上配额、价格或音质。

## 上游参考

- [WebSocket 协议总览](https://help.aliyun.com/zh/model-studio/realtime-websocket-overview)
- [实时识别指南](https://help.aliyun.com/zh/model-studio/real-time-speech-recognition-user-guide)
- [实时合成指南](https://help.aliyun.com/zh/model-studio/realtime-tts-user-guide)

使用前请向提供方核对当前版本、许可和服务条件。
