# 数据与权限 · Privacy and permissions

| 场景 | 数据可能到达哪里 | 使用建议 |
| --- | --- | --- |
| 桌面与工作区 | 社区版默认目录 `~/Library/Application Support/TaotaoCrab-Community/` 内可能含设置、密钥、日志、会话、缓存与备份。所选项目在原文件夹中 | 不要公开整个目录。单独的数据目录不能隔离系统账号或阻止外部工具访问其他文件 |
| CLI、模型和群聊 | 提示、历史、附件、工具结果与任务上下文可能发送给多个参与者及其服务商。CLI 可读取自己的账号与历史 | 发言前核对成员。每个服务的授权、保留政策与费用可能不同 |
| 扩展、命令与自动化 | 进程可读写文件，调用网络或其他应用。安装模板可能改变 CLI 配置 | 先在临时项目试用，复核写入、权限、模型切换与外发请求 |
| 麦克风和语音 | 由系统、本机组件或在线服务处理。在线识别可能发送录音，在线合成可能发送文字 | 仅在需要时授权。处理他人声音前先取得许可 |
| 手机和中转 | 中转可处理消息、附件和配对信息。浏览器可保留 Cookie 与偏好。推送可涉及外部推送服务 | 仅使用受信任的中转与设备，保护传输和日志。勿假定消息对中转端不可见 |

退出会话后，按需要分别清理应用设置、CLI 数据、浏览器站点数据及中转记录。删除本机文件无法清除服务商的副本。请先备份仍需要的工作内容。

The community profile can contain sensitive settings, credentials and history. External CLIs can share account data and run with local user permissions. Conversation context, files and speech data may reach selected providers and group members. A relay can process content. Use trusted services and review permissions before enabling optional features. Manage local, relay and provider retention separately.
