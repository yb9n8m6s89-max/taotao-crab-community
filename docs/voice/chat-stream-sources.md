# 聊天流式输出

[聊天客户端](../../src/helpers/chat-client.js)处理服务商返回的数据。开发时要区分增量、完成、错误和主动取消。检查跨分块字符、空内容、断线和重复事件，避免把未完成输出当作完整回复。

请使用合成响应验证解析逻辑。录制真实数据前先排除认证信息、对话正文和附件。

## 上游参考

- [OpenAI Chat Completions 流式字段](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events)
- [OpenAI Chat Completions 请求](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)
- [Anthropic 流式 Messages](https://platform.claude.com/docs/en/build-with-claude/streaming)

使用前请向提供方核对当前版本、许可和服务条件。
