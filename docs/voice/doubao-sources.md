# 豆包语音适配

[适配器](../../src/voice/providers/doubao.js)分别处理语音识别和合成。核对项目、鉴权方式及资源授权，不能将识别凭据的字段直接照搬到合成请求。

[本地测试](../../tests/voice-doubao.test.cjs)使用模拟连接，检查音频帧、取消、背压、异常响应和错误脱敏。

## 上游参考

- [新版控制台说明](https://docs.volcengine.com/docs/DoubaoVoice/console-guidance?lang=zh)
- [API Key 使用](https://docs.volcengine.com/docs/DoubaoVoice/api-key-usage?lang=zh)
- [当前 ASR](https://docs.volcengine.com/docs/DoubaoVoice/bidirectional-streaming-automatic-speech-recognition-websocket?lang=zh)

使用前请向提供方核对当前版本、许可和服务条件。
