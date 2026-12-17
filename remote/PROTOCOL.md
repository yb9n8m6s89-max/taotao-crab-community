# 小螃蟹远程控制 · 通信协议

手机浏览器 ⇄ 服务器中转服务（relay） ⇄ 电脑上的「桃桃的螃蟹」。
桌面主动连接中转，手机通过受信任的 HTTPS 来源访问网页，例如 `https://relay.example.org/tt/`。下文记录消息约定与可选扩展。客户端应先协商能力，不能仅凭版本号假定某项功能可用。

## 目录

```
remote/
  PROTOCOL.md      本文件
  server/          中转服务（Node，部署到服务器 /opt/taotao-crab）
  web/             手机网页（由 server 以静态文件提供，路径前缀 /tt/）
  test/            自动化测试（模拟电脑端 + 模拟手机端）
```

## 部署约定

默认服务地址为 `127.0.0.1:18766`。对外部署时请配置 HTTPS、浏览器来源限制和 WebSocket 升级，保留 `/tt/` 路径。服务用户和部署路径见[中转配置](server/README.md)。压测数字用于描述设计或夹具的目标，不能作为实际容量承诺。

## HTTP 接口（relay）

| 方法 路径 | 说明 |
| - | - |
| `GET /tt/` 以及 `/tt/*` 静态文件 | 手机网页（`web/` 目录）。未登录也能拿到页面，由页面自己显示登录框 |
| `POST /tt/api/login` `{password}` | 校验密码；成功返回 `{ok:true}` 并设置 Cookie `tt_session`（HttpOnly，SameSite=Lax，Path=/tt/，有效 30 天；始终加 Secure）。失败 `401 {ok:false,error}`。同一 IP 每分钟最多 5 次，超过返回 429 |
| `POST /tt/api/change-password` `{oldPassword,newPassword}` | 要求已登录并校验来源，成功后原会话失效 |
| `POST /tt/api/logout` | 注销当前会话 |
| `GET /tt/api/me` | 已登录 `{ok:true}`，否则 401 |
| `GET /tt/healthz` | `{ok:true, version, agentOnline:bool, phones:n}` |

- 网页登录密码以 scrypt 加盐摘要保存在 config.json。桌面配对令牌另有可读文件，需保护整个数据目录。
- 会话 token 为 32 字节随机数，服务端保存其 SHA-256，持久化到 `data/sessions.json`（重启不掉登录）。
- 最多保留 200 条登录会话；新增超过上限时淘汰创建时间最早的一条，并立即关闭它的手机连接。旧版超量文件载入时只使用最新 200 条，下一次成功登录时写回上限内的数据。
- 浏览器对 login、logout、push 路由的 POST/PUT/PATCH/DELETE 请求使用与手机 WebSocket 相同的 `TT_ALLOWED_ORIGINS`。Origin 存在时必须精确匹配；没有 Origin 但 `Sec-Fetch-Site` 表明跨站/同站其他来源时拒绝。没有这两个浏览器头的命令行客户端保持兼容，仍必须通过原有认证；无状态 GET 公钥不受此限制。巡检 `/api/alert` 保持独立 Bearer 认证。
- 命令行：`node server.js set-password --stdin`（同时让所有手机会话失效）、`node server.js show-agent-token`、`node server.js rotate-agent-token`。首次启动自动生成 agentToken。

## WebSocket

- 手机：`/tt/ws/phone`，必须带有效 `tt_session` Cookie，否则 401 拒绝升级。
- 电脑：`/tt/ws/agent`，必须带请求头 `Authorization: Bearer <agentToken>`（时间安全比较）。同一时间只有一个电脑端；新的连上后关闭旧的。
- 双方每 25 秒 ping；60 秒无响应断开。旧协议单条消息上限 20MiB；协商后的 v2 文本与二进制另有更小的上限，见 D14。
- 控制消息是 JSON 文本，字段 `t` 表示类型。双方协商 v2 后上传块使用 TTB1 二进制帧（每块正文最多512KiB）；旧版电脑继续使用原JSON/base64协议。

### relay 自己发给手机的

- `{t:'agent', online:true|false, name?}`：电脑端上线/下线（手机连上时立即发一次）。
- relay 缓存电脑端最近一条 `state`，手机连上时（电脑在线的话）立即补发。

### 转发规则

- 手机 → 电脑：relay 给每条消息加上 `from:<phoneId>` 后原样转给电脑；电脑不在线时回给该手机 `{t:'error', error:'电脑不在线'}`。
- 电脑 → 手机：有 `to:<phoneId>` 的只发给那台手机，否则广播给所有手机。

### 电脑 → 手机

#### 第三方服务商额度（2026-10-27）

`state.convs[].modelRef` 保留实际选择的 `ext:<providerId>/<modelId>` 引用；`model` 仍可为厂商回传的实际模型名称。运行中的任务以主进程确认的 modelRef 为准，切换下一轮模型不会改变正在运行的任务身份。

`state.providerQuotas` 是以 providerId 为键的小型内存快照。仅主进程查询并构造：

```js
{providerId, providerName, region:'cn'|'intl'|'global', title,
 kind:'window'|'balance'|'unsupported',
 windows:[{label,usedPct,resetsAt}], // resetsAt：Unix 秒；接口未给出为 null，不推算
 balance:{amount,currency,label?}|null, balances?:[{amount,currency,label?}],
 consoleUrl, updatedAt, error, notice?} // updatedAt：Unix 毫秒；currency 未声明时为 null
```

不同币种分别显示，不相加；错误不替换成零余额。手机按当前会话的 modelRef 选择额度；新对话或缺少厂商引用的旧历史回退到 options.current.model，不从厂商回传的模型别名猜账号。第三方模型时隐藏 Claude 额度，切回 Claude 恢复。缓存最多 60 秒，切换立即请求对应服务商。手机主动查询：`{t:'quota',reqId,providerId}`；电脑只接受已配置且启用的服务商，返回 `{t:'quota',to,reqId,providerId,quota}`。手机核对 reqId 和 providerId 后更新，迟到回复不能覆盖其他服务商。

API Key、额度专用 Key、AccessKey ID/Secret、请求头、完整上游响应与错误正文均不得出现在此字段或回执。电脑会重建额度字段，不直接转发界面提供的任意对象。relay 只在现有内存 state 中转发，不新增落盘数据、内容缓存、历史或队列；进程重启后丢弃，电脑离线时不补发。

```js
{t:'hello', name:'桃桃的螃蟹', version:'1.1.0', userName:'桃桃'}
{t:'state',
  workspace:'/path/to/workspace',
  active:'<convKey>',            // 电脑当前正在看的对话
  convs:[{ key, sessionId, title, cwd, running, model, phase, phaseLogo, startedAt, outTokens, cost, perms:[requestId...] }],  // perms：还在等用户确认的权限请求（「完全放行」模式下会自动允许，不会出现在这里）
  sessions:[{ id, title, cwd, mtime, pinned }],   // 最近的历史对话（侧边栏列表）
  usage:{ five_hour:{pct, resetsAt}, seven_day:{pct, resetsAt} },
  // convs[].composer 包含 current 和 efforts，手机按选中的 key 显示。options.current 仅表示电脑前台对话。
  options:{ models:[{id, name, desc, group}], efforts:[{id, name, desc}], perms:[{id, name, desc, icon}],
            current:{ model, effort, permissionMode }, defaults:{ current, efforts } },
  // @ 菜单里的扩展 / 助手 / 技能 / 子代理（文件另外用 files 查询）。手机只需把 '@'+token+' ' 插进文字，电脑发送时自动识别
  mentions:[{ token, cat:'扩展'|'助手'|'技能'|'子代理', desc, icon }] }
// commands:[{name, desc}]：Claude CLI 的 / 命令（如 compact、review），手机发送 '/'+name 文本即可执行
// convs[] 里还有 context / contextWindow（上下文已用 tokens / 上限，0 表示未知）
{t:'event', convKey, msg}         // Claude CLI 的原始 stream-json 消息，原样转发（见下）
{t:'user', convKey, text, uuid}   // 某个对话里用户发出的消息（电脑上打的或手机发的都会有）
{t:'history', to, reqId, convKey, sessionId, events:[...]}   // 回应 open
{t:'ack', to, reqId, ok, error?, convKey?}                    // 回应 send / interrupt / permission / new / setopt
{t:'upload_ack', to, reqId, id, seq, ok, error?, received, done?, path?, name?}  // 每块都回；done=true 时 path 是电脑上保存的位置（~/Downloads/手机上传/日期/文件名）
{t:'file', to, reqId, path, size, mtime, error?, dir?, entries?:[{name,isDir}], text?, truncated?, mediaType?, data?(图片 base64), binary?}  // 回应 readfile
{t:'files', to, reqId, q, files:['src/app.js', 'docs/', ...]}  // 回应 files：工作区里匹配的文件（最多 40 个，目录以 / 结尾）
```

### 手机 → 电脑

#### 独立语音聊天 v1（2026-10-27）

第一步只传文字与方案，手机用自己的 Web Speech / speechSynthesis。浏览器识别实现可能使用系统厂商服务，页面说明“声音不经过本应用中转”，不承诺浏览器识别完全离线。电脑能力 `voice:1` 与中转能力 `voice-text`、`tt-v2` 和 `client_ready.authContext` 都满足时才显示可用入口；旧端不接受新语音命令。压缩在线音频另行协商 `binaryVoice:1`，本步不声明。

每条控制命令形如 `{t:'voice',action,reqId,voiceId,sessionToken,agentEpoch,input:{...}}`。`voiceId/reqId` 是 UUID v4，`sessionToken` 是本页内存新生成的32字节随机数（64个小写十六进制字符），不得写存储、日志或URL；电脑只保留其摘要。`source/from` 一律由中转覆盖。电脑绑定 `source + agentEpoch + voiceId + token摘要 + 当前from`，克隆标签页的clientId不足以接管已有语音。每来源最多2段、全局最多8段，空闲10分钟释放；token失配不能取消或查询他人会话。

允许的action和input（其余字段/动作拒绝）：
- `start:{cwd,modelKey?,historyId?}`；`state:{}`；`models:{offset?}`；`history:{offset?}`；`messages:{before?}`（before为当前历史内的消息编号）；
- `send:{text,requestId}`；`summarize:{instruction?,requestId}`；`cancel/pause/resume/end:{}`；
- `model:{key}`；`documents:{}`；`context:{selectedPaths}`；`plan:{id}`；
- `save-plan:{planId,title,sections,revision,exportToProject?}`；`execute-plan:{planId,revision}`。手机保存已打开的方案时必须同时提供编号和版本，电脑核对该手机当前方案；缺字段的旧客户端需刷新网页。执行固定新窗口，不接受手机传来的权限或destination。

文本最长16000字符/64KiB，参考资料与方案复用电脑现有边界，整个控制JSON最多256KiB。模型/历史每页20条；state不带整份模型表或方案正文，消息按最新向前分页且每页最多20条/96KiB（不截断单条），plan另查。事件/回执最多256KiB，标题和名称等显示元数据有界；越界返回明确错误，不截断执行方案。

回执 `{t:'voice_ack',to,reqId,voiceId,agentEpoch,ok,result?,error?,code?}`；定向状态 `{t:'voice_state',to,voiceId,agentEpoch,state}` 最多每150毫秒一次，必须发送给绑定手机，禁止广播或进入relay的cachedState。会话状态含id/cwd/modelKey/phase/permissionMode/highlightExecute/updatedAt/planId/planRevision/selectedPaths和最近一页messages/nextBefore；手机按voiceId与agentEpoch匹配。模型/历史分别返回`{items,nextOffset}`，消息返回`{items,nextBefore}`。

每段语音维护最多256个已开始变更的reqId与输入摘要；相同编号/内容复用结果，异内容拒绝，未结束记录不逐出，满了明确拒绝新变更。模型发送另用requestId去重，方案执行另用已持久化的planId账本去重。手机不自动重发收费/写入/执行动作；超时或断线显示“结果待确认”，保留草稿，由用户重新打开历史核对，不能用新编号偷偷重做。

长对话状态可带 `contextNotice`：最多400字符/1600字节的单行纯文本，缺失等同空串。它说明本轮模型实际参考的近期完整对话范围；电脑保留原历史，参考文档和当前方案不静默截断。手机独立显示此提示，不能将其作为HTML、错误或执行指令。旧网页会忽略此可选字段，旧电脑不传时新版网页隐藏提示。

断线时relay给电脑发送可信内部通知`{t:'voice_disconnect',from,source}`；手机不得发送该类型或任何下划线开头类型。电脑只结束该from/source绑定的语音和音频，保留本机历史；电脑断线、关闭远程、令牌/地址变化或退出时释放所有手机语音。手机断线、authContext/agentEpoch变化、注销时立即停止识别、朗读和自动发送，清除本页token；重连不自动恢复录音或重做请求。手机可明确重新打开本机已保存历史。

执行时同时检查工作区与`remoteSafeMode`，安全开关开时使用`default`，否则沿用电脑当前权限；显示与实际执行一致。成功回执含既有handoff的`status:'started'`和`convKey`，手机跳转对应对话；`launching/unknown`不得视为已成功或重新启动。语音与已有Claude输入/任务隔离；仅点击执行按钮发起`execute-plan`，识别内容不能触发这条命令。中转不新增任何内容文件、缓存、离线队列或请求正文日志。

#### 手机在线音频 v1（需双方协商）

在上述语音身份有效的基础上，额外要求电脑`binaryVoice:1`、中转`binary-voice`、浏览器支持有界GZIP和Web Audio。未协商成功不尝试新音频命令，默认朗读保留文字并提示更新电脑/中转；手机系统声音仅作为手动选择。用户可明确选择电脑上已启用的在线服务，手机不能设置凭据、管理/激活克隆音色、下载模型或打开电脑麦克风。

继续使用`t:'voice'`及原有身份/reqId/定向voice_ack，增加下列严格action/input：
- `audio-services:{}` → `{items:[{id,vendor,region,name}]}`，仅已启用且配置完整的服务，不返回workspaceId、auth、密钥或克隆账本；
- `audio-voices:{serviceId,offset?}` → `{items,nextOffset}`，每页20个公开音色，仅系统音色与就绪且满足激活条件的复刻音色；
- `audio-asr-start:{requestId,serviceId}`、`audio-asr-finish:{requestId,lastSeq}`；
- `audio-tts-start:{requestId,serviceId,text,voice?,rate,volume}`，rate在0.5–2、volume在0–1，只影响本段手机音频，不能改桌面偏好；
- `audio-tts-read:{requestId,seq}`、`audio-cancel:{requestId}`。

电脑额外声明 `voiceLocalTts:1` 时，手机才可使用下面两项扩展；旧电脑没有此能力时不发送任何新字段：
- 直接使用电脑 Mac 声音：`audio-tts-start:{requestId,engine:'mac',text,rate,volume,fastResponse?}`。禁止携带 `serviceId` 或 `voice`，不需要在线服务，不读取或选择在线音色，不触发在线合成/音色激活。使用电脑本机默认备用声音，音量和语速仍只属于当前手机任务；开始回执 MIME 为 `audio/wav`，后续复用原有有界 gzip WAV 分块及结束回执。
- 在线合成可增加 `fastResponse:boolean`，默认 `false`，仍必须有 `serviceId`，`engine` 省略。`true` 时，从开始在线声音准备起最多等待 2000ms 获取第一份合法非空音频；超时先取消该在线请求，再用独立未取消的任务 signal 合成 Mac 备用 WAV。收到第一份音频即撤销首段计时器，不对整句套 2 秒上限；已产生/交付在线音频后发生错误只报告中断，不能混入 WAV 或重读本句。超限、未确认激活等安全拒绝不得以备用方式绕过。

电脑额外声明 `voiceDesktopTts:1`、中转已有 `binary-voice` 时，手机默认使用 `audio-tts-start:{requestId,engine:'desktop',text,rate,volume}`，禁止携带 `serviceId`、`voice`。电脑在任务开始时快照当前朗读设置：Edge/当前音色合成 MP3，Mac/当前音色合成 WAV，在线引擎使用电脑当前服务和音色（沿用激活检查）。手机不能通过此接口更改电脑设置，手机音量/语速仅作用于本任务。Edge MP3 按原有 ≤65536 字节/包、`compression:'none'` 拉取，Mac WAV 沿用 gzip；同句总量 ≤8MiB。合成器只返回音频数据，绝不在电脑播放；本机合成临时文件仍限应用数据临时目录并及时清理。

手机首次点按打开语音、说话、发送或试听时同步创建并 resume Web Audio 上下文，播放一个无声采样解锁，并在后续回复间复用该上下文，关闭面板/离开页面会取消当前播放，dispose 时关闭上下文。默认经 Web Audio `decodeAudioData` + AudioBufferSource 播放，MP3/WAV 均在手机有界收齐后解码；不依赖 iPhone 主屏幕网页的 speechSynthesis/HTMLAudio 自动播放。上下文未解锁/后台挂起、解码失败或能力缺失时明确提示原因，保留文字，不重试当前句，也不触发电脑扬声器。恢复前台后需要再次点按。撤销 `voiceDesktopTts` 时立即取消在途音频并清零，文字身份保留。中转无需新增存储或内容缓存，仍只按原协议校验并转发单包。

两项扩展仍受原语音 session/source/token/agentEpoch、音频编号去重、owner lease、全局两项、单句8MiB、取消和清零规则约束，不新增中转能力或存储。直接 Mac 与超时备用均不改用户在线服务配置；取消本轮必须同时停止在线和本机分支，迟到在线回调不能在 Mac 之后输出字节。

services/voices/tts-read为不留内容账本的读操作；start/finish/cancel沿用每段256条变更去重。音频requestId独立于控制reqId；同段内最多256个音频编号，已经使用的编号不能换控制reqId再次开始收费任务，满时拒绝新开始。手机不自动重试任何音频控制或分片，连接变化后清除本段身份。音频读/分片不得消耗256条变更额度；浏览器控制编号集合有32768项上限，待确认最多16项。

二进制沿用TTB1外壳，新类型`t:'voice_audio'`，header最多2048字节，严格白名单标量；原upload行为和532488帧上限不变。上行header为：
`{t:'voice_audio',version:1,kind:'asr',reqId,voiceId,sessionToken,agentEpoch,requestId,seq,rawBytes,compression:'gzip',codec:'pcm_s16le',sampleRate:16000,channels:1,last}`。
中转覆盖from/source，禁止手机指定to；电脑先认证全部语音身份及当前音频任务/序号，再异步解压。PCM为16kHz单声道16位小端，独立GZIP块，rawBytes为2–32768偶数；普通块至少3200字节，last:true允许更短且之后不再接收块。wire正文最多65536字节，实际解压结果必须恰等于rawBytes；解压本身具有输出硬上限，错误CRC、截断、膨胀炸弹等均拒绝。finish必须匹配最后一个已确认seq；缺失分片不能把部分录音冒充完整结果。

每块等待电脑pushRecognition完成后返回`voice_ack.result:{requestId,seq,accepted:true,fallback?}`。手机一次只发一块、录音待发缓存最多128KiB，积压超限立即停止并提示，不静默丢样本。每次录入最多300秒、9,600,000原始PCM字节及3000块；结束识别或Whisper补转另有120秒收尾期限，不续传旧录音。在线失败且完整录音已到电脑时可用现有Whisper补转；电脑临时文件保持私有并在完成/失败/取消后清理，中转不存文件。

TTS由手机消费上一包后才发送audio-tts-read。电脑先发送定向TTB1帧，再返回该reqId的voice_ack：
`{t:'voice_audio',version:1,kind:'tts',to,reqId,voiceId,agentEpoch,requestId,seq,mime,compression,rawBytes}`。
MP3已压缩，mime为audio/mpeg、compression为none，单块≤65536字节；Mac备用WAV的mime为audio/wav，独立gzip、rawBytes≤32768、wire≤65536。header不能含sessionToken/source。对应JSON结果带`{requestId,seq,done:false,binary:true,mime,compression,rawBytes}`；手机必须同时收到完全匹配的帧与回执才能交给播放器，最多保留16包/1MiB待配对数据。结束回执为`done:true`及白名单engine/voice/spokenText/fallback/notice/usage或code/error，不携字节。没有正文的结束回执不等待二进制。每句原始合成音频总量≤8MiB；WAV在手机有界收齐后才播放，MP3可逐块播放。已经播放部分后失败，不重播整句；后续句子用手机系统备用。电脑Mac备用传输结束前，即使核心已释放合成任务，适配层仍保持owner忙碌并保留可取消的身份。

全局手机音频最多2项、每个owner一项、双向各一包在途；分片/拉取等待15秒、无进展30秒；录音阶段最长300秒，TTS合成/读取阶段总计最长300秒。ASR进入finish时撤销原录音和闲置期限，另给最多120秒完成转写/Whisper补转；因此一次ASR从开始到收尾最多约420秒，而可录音时长始终不超过300秒。收尾不使用15秒分片期限，取消始终可用。关闭语音、闲置过期、手机断线、登录/电脑代际变化、关闭远程和退出，都先撤销身份再等待取消/清零，迟到解压或回包不得复活。服务配置保存期间手机也不能启动；服务变更取消全部相关音频，普通桌面声音偏好不取消手机任务。手机ASR文字事件为定向`{t:'voice_audio_text',to,voiceId,agentEpoch,requestId,text,final}`，≤64KiB、最长16000字；不进状态缓存，手机不能伪造该类型。

中转只校验头/大小/方向及已握手手机当前电脑代际，使用小header和payload视图转发，不解压、不转base64、不缓存、不记录正文、不落盘。音频与上传共享24MiB接收/22MiB发送全局预算，单目标积压限256KiB；保持WebSocket perMessageDeflate关闭。慢消费者明确失败并释放，不建立离线队列。新二进制类型需分别覆盖旧端组合、伪造身份、乱序/重复、GZIP边界、慢接收、并发上传和取消的离线回归；旧D14内存结果不代表新音频已通过。

```js
{t:'open', reqId, convKey?, sessionId?, cwd?}     // 打开一个对话，电脑回 history
{t:'send', reqId, convKey?, sessionId?, cwd?, title?, text, images?:[{mediaType:'image/png'|'image/jpeg'|'image/gif'|'image/webp', data:'<base64，不带 data: 前缀>', name}]}
                                                  // 发消息；都不给 = 新建对话。图片最多 6 张，整条消息 < 20MB（手机端先压缩到长边 ≤ 2000px）
{t:'files', reqId, q}                             // @ 后面输入的文字，查工作区文件
// 上传附件（截图、文档，任意类型，单个 ≤ 500MB）：分块发送，每块原始数据 ≤ 512KB（base64 后放 data），
// 必须等上一块的 upload_ack 回来再发下一块（顺序、流控、进度都靠它）。服务器只在内存里转发，不保存。
{t:'upload', reqId, id:'<6~64 位字母数字-_>', seq:0,1,2…, name, size, mime, data:'<base64>', last:true|false}  // seq=0 时 name/size 必填
{t:'upload_cancel', reqId, id}
{t:'readfile', reqId, path, cwd?}                 // 预览电脑上的文件或目录（相对路径按 cwd 或当前工作区解析）
// 上传完成后发消息时带上：send.files:[path...]（用 upload_ack 里的 path），电脑把它们作为附件加进这条消息
{t:'setopt', reqId, convKey, sessionId?, cwd?, model?, effort?, expectedModel?, permissionMode?}  // 切换模型 / 思考强度 / 权限模式（值必须来自 state.options）
{t:'interrupt', reqId, convKey}
{t:'permission', reqId, convKey, requestId, allow:true|false, answers?:{[question]:string}}
{t:'new', reqId}                                  // 新建空对话，ack 里返回 convKey
```

## `event.msg` 的格式（桌面事件映射）

`history.events` 里的每一项也是同样格式（只有 `user` / `assistant` 两种，且带 `history:true`）。

- `{type:'system', subtype:'init', model, ...}`：一轮开始。
- `{type:'stream_event', event:{type:'message_start'|'content_block_start'|'content_block_delta'|'content_block_stop'|'message_delta'|'message_stop', index, content_block, delta}, parent_tool_use_id}`：流式增量。`content_block.type` 有 `text` / `thinking` / `tool_use`；`delta.type` 有 `text_delta`（`delta.text`）、`thinking_delta`（`delta.thinking`）、`input_json_delta`（`delta.partial_json`）。
- `{type:'assistant', message:{id, model, content:[{type:'text',text}|{type:'thinking',thinking}|{type:'tool_use',id,name,input}], usage}, parent_tool_use_id}`：完整的一条助手消息（流式结束后也会再给一次完整的，用 `message.id` 去重）。
- `{type:'user', message:{content:[{type:'tool_result', tool_use_id, content, is_error}|{type:'text',text}]}}`：工具结果，或（历史里）用户自己的话。
- `{type:'control_request', request_id, request:{subtype:'can_use_tool', tool_name, input}}`：需要用户确认权限 → 只有当它的 request_id 出现在 state.convs[].perms 里时，手机才显示确认界面，点了发 `permission`。普通工具显示「允许 / 拒绝」；`AskUserQuestion` 显示问题、单选/多选、自填回答，提交时 `allow:true` 携带 `answers`（键为原问题文字、多选值以 `, ` 连接），跳过发 `allow:false`；电脑验证问题键和值后，沿用本地 `updatedInput:{...input,answers}` 回答路径。`ExitPlanMode` 显示安全 Markdown 计划，批准沿用电脑批准执行路径并切换 `acceptEdits`，拒绝反馈「用户希望继续完善计划，暂不执行」。`answers` 纳入 v2 操作摘要，重试不得更换答案；不接受手机替换工具原始 input。
- `{type:'result', subtype, duration_ms, num_turns, total_cost_usd, usage, is_error, result}`：这一轮结束。
- `{type:'app_error', error}` / `{type:'app_exit'}` / `{type:'app_interrupted'}`：桌面端自己补的状态。
- `{type:'app_title', title, sessionId, cwd}`：电脑主进程发出的对话标题更新，使用会话编号和工作区共同匹配。标题已按手动标题优先规则处理，电脑和手机同步显示；这是元数据，不增加正文、未读消息或运行状态。旧客户端可忽略此事件，随后 `state.convs[].title` 仍提供相同标题。中转只转发，不保存。
- `{type:'rate_limit_event', ...}`：可忽略。

工具卡片的名称、图标、logo 规则参考 `src/renderer/app.js` 里的 `toolMeta()`、`modelBrand()`、`AGENT_BRAND`；协作中心工具名形如 `mcp__helpers__run_agent`（input: agent, model, task）、`mcp__helpers__ask_model`（model, prompt）、`mcp__helpers__generate_image` / `generate_video`（model, prompt, output_path）。

## 手机管理与可靠传输 v2（D3 / D5 / D10 / D11，2026-10-27）

以下为三端共同实施的契约。新能力必须经 relay 和电脑端双方声明后才启用；旧端保持原命令行为，手机不能在旧端不支持去重时偷偷自动重发。

### 工作区、对话与定时任务

- `state.workspaces:[{cwd,name}]` 只列电脑已配置且通过路径边界检查的工作区；`state.currentWorkspace` 为电脑当前工作区。手机选择保存在本页，不修改电脑全局工作区。
- `{t:'sessions',reqId,cwd,cursor?}` 返回 `{t:'sessions',to,reqId,cwd,sessions:[{id,title,cwd,mtime,pinned}],nextCursor?}`，每页最多 60 条。游标携带最后一条的mtime/id用于稳定翻页，不以可漂移的数组offset定位；游标仅分页，不授予其他工作区访问权。
- `new` 增加可选 `cwd`；`send/new/files/open/readfile` 使用手机明确选择的目录。电脑验证目录及会话归属；不能只信手机提供的 cwd，也不能用当前焦点窗口替代请求目标。
- `{t:'session_action',reqId,opId,agentEpoch,opWindow,cwd,sessionId,action:'rename'|'pin'|'delete',title?,pinned?,confirmed?:true,stopTerminals?:true}` 返回 `ack`。重命名/置顶由主进程按单项更新，手机不得提交整份 config/titles/pinned。标题最多 120 个 Unicode 字。
- 删除必须在手机二次确认，使用电脑已有的对话删除和面板关闭流程；有运行终端时返回 `needsTerminalConfirmation:true`，手机说明会停止终端并再次确认后，以新操作编号发送 `stopTerminals:true`。未确认、关闭失败或移入废纸篓失败均不得返回成功；不会执行永久 unlink。
- 同一历史对话同时在多个电脑窗口打开时，暂时拒绝删除并提示先关闭其他窗口；避免未经确认停止另一个窗口的终端。移入废纸篓期间禁止同会话再次启动 CLI。
- `{t:'schedules',reqId}` 返回 `{t:'schedules',to,reqId,items:[{id,name,cwd,repeat,time,weekday,date,enabled,running,lastRun,lastStatus,lastSummary,lastSessionId}]}`。只发送这份元数据白名单，不发送 prompt、密钥或整个配置。
- `{t:'schedule_run',reqId,opId,agentEpoch,opWindow,id}` 复用电脑定时任务执行入口，已经运行的拒绝再开；手机安全权限开关同样生效。手机不能通过这条命令改任务提示词、模型或权限。

### 操作编号与回执

- 电脑 `state.operations={agentEpoch,opWindow,retryMs:120000}`：`agentEpoch` 是当前主进程随机身份；远程地址、令牌或启用状态变更时也会轮换，旧操作不能在新来源下重做；`opWindow` 是每 10 分钟轮换的随机窗口号。只接受当前窗口的新操作，旧窗口仅查询已登记的记录。
- `send/interrupt/permission/new/setopt/session_action/schedule_run` 在 v2 下都带 `opId`（随机 UUID）、`agentEpoch`、`opWindow`。`reqId` 仅用于某一次传输的回执匹配；重发可以更换 reqId，但操作编号、进程身份、窗口及内容必须完全不变。
- `send.opId` 同时作为 Claude 用户消息 uuid，重发不会生成新的消息身份。`interrupt` 还必须带 `runId`，它由电脑会话实例和当前发送轮次生成并放入 `state.convs[].runId`；过时轮次拒绝中断。权限请求必须仍存在于对应进程的权限表。
- relay 覆盖 `from` 和 `source`，电脑只使用中转验证过的来源。幂等账本按来源+操作编号查找，并校验操作类型、窗口及规范化内容摘要。重复且相同：已结束就返回相同结果，进行中返回 `status:'pending',ok:false`；相同编号不同内容返回 `status:'conflict',ok:false`。
- 最终回执仍是 `{t:'ack',to,reqId,opId,agentEpoch,opWindow,ok,...}`；状态可为 `done/pending/unknown/stale_epoch/conflict/busy`。pending 不等于成功；unknown 或进程身份变化要求用户核对，禁止自动重新执行。
- 账本最多 2048 条、同时执行最多 32 条，每来源最多 256 条。当前窗口内记录及正在执行的记录不能为腾容量而逐出；满时返回 busy（本次未执行）。旧窗口结束后保留至少 5 分钟，删除旧记录后同旧窗口的未知编号也不会再执行。账本仅在电脑内存中，不保存聊天正文；重启通过 agentEpoch 失效防止重做。
- 手机自动重试最多 2 分钟，带退避并等待连接、电脑在线和完整 state。所有重试使用同一操作身份；收到明确失败、unknown、stale_epoch 或超时后停止，并保留可核对的文字状态。退出登录或认证失效会停止原队列，不能重新登录后换身份重发。页面关闭不会把聊天或操作队列写到服务器。

### 来源协商与二进制帧（D14）

- 新中转在连接上发送 `{t:'relay',protocol:2,capabilities:['stable-source','binary-upload']}`。手机随后发送 `{t:'client_hello',protocol:2,clientId}`；clientId 为页面生成并保存在 sessionStorage 的随机 128-bit 身份，不能放在 URL。中转确认后返回 `{t:'client_ready',protocol:2,clientId}`。旧手机不发送此握手，继续旧文本协议。
- `client_ready` 另带 `authContext`：用域分离HMAC生成的登录代际标识，不能用于认证，不能直接返回Cookie、sessionHash或命令source。手机将待确认操作绑定该值；重连发现它变化，即使电脑epoch没变，也必须把旧操作标为unknown并停止重发。这样其他标签页重新登录并换Cookie时，不会把已执行操作在新source下执行第二次。未提供authContext的旧中转不能启用可靠重发。
- 手机初次连接不带子协议；确认新中转和新电脑能力、且没有待确认操作后，再连接 `tt-v2`。只有该连接使用 532488 字节单帧上限；旧端组合保留 20MiB 文本兼容，不能启用自动重发或续传。电脑降级时停止待确认队列并重新协商，不得自动把原操作换成新身份执行。
- 电脑 `hello.capabilities={operations:2,management:1,uploads:2,binaryUpload:1}`，`state.capabilities` 同样声明当前能力；手机只有在两端能力和自身握手都满足时启用 v2。中转不替旧电脑宣称支持这些能力。
- 新手机的每条命令由中转覆盖 `from`，并附 `source=HMAC-SHA256(agentTokenHash, JSON.stringify([sessionHash,clientId]))` 的十六进制值。agentTokenHash 取当前已认证电脑连接的身份，不能在旧连接尚未撤销时直接改用磁盘中新令牌的哈希。两个手机输入均来自中转已验证的认证状态；客户端伪造的 from/source 一律丢弃。source 仅发给电脑，不回手机、不记录到日志。
- 二进制帧：ASCII `TTB1`（4 字节）+ unsigned uint32 big-endian headerLength（4 字节）+ UTF-8 JSON header + 原始 payload。header ≤8192 字节、payload ≤524288 字节；UTF-8 必须有效，header 必须为对象且 `t:'upload'`。中转只解析并重建小 header 的路由和来源，payload 不转 base64、不落盘。
- 图片在支持 v2 时也走上述二进制上传，完成后 `send.files` 引用电脑回传路径；电脑沿用附件校验、读取图像后交给 Claude。旧电脑/中转组合继续兼容已有文本图片和上传，并明确不具备安全自动重发/续传能力。
- 压缩默认关闭。最终是否开启只能根据与部署环境一致的内存测试决定；200MiB 是服务硬上限。必须覆盖30个手机、3个500MiB合成上传、慢接收端和碎片消息；中转不保留完整文件，输入/发送缓存都要有全局预算，不能只设置单条20MiB。

### 上传续传与完整性（D13）

```js
{t:'upload_init',reqId,id,agentEpoch,opWindow,resumeToken,name,size,mime,chunkSize:524288}
{t:'upload_status',reqId,id,agentEpoch,resumeToken}
{t:'upload_cancel',reqId,id,agentEpoch,resumeToken}
// 下列 header 后跟 TTB1 原始字节，不再带 data/base64。
{t:'upload',reqId,id,agentEpoch,resumeToken,seq,offset,last,chunkHash,rootHash?}
{t:'upload_ack',to,reqId,id,seq?,ok,status:'active'|'complete'|'missing',
 received,nextSeq,prefixHash,expiresAt,done?,path?,name?,code?,error?}
```

- 浏览器在 init **之前**生成随机 256-bit resumeToken，只在当前页面持有原 File 时保存于内存；电脑只保存 token 哈希。source 与 token 同时验证，避免同 Cookie 的其他页面抢占；也防止复制标签页时相同 clientId 导致互抢。token/source 不进回执、广播或日志。
- 同 id 的 init 只有来源、token 和固定元数据相同才幂等返回当前进度；不得重置已有文件。初始回执丢失时仍可凭原 token 查询；所有错误来源检查都必须早于写入、删除、更新时间或占用任务数。
- 每次只发送一块并等待确认。seq/offset/size 均为安全非负整数；仅当前预期块可追加。最近一块相同摘要重发仅回执，不再写入；其他旧序号返回当前进度，由浏览器核对。不能只凭同名同大小文件跳过前面的字节。
- 收到匹配当前上传编号/块序号的 `code:'busy'` 时，手机在原身份下暂停并退避恢复；明确未接受的 init 重发同一个 init，块或查询则先查询已确认进度，不将 busy 当作写入成功。单上传 busy 最多 8 次恢复，暂停周期最多 12 次，每个恢复窗口最多 2 分钟；超限停止并提示核对文件，取消、电脑代际或登录身份变化后不再恢复。
- 块写入、fsync、跨卷复制及最终发布均异步；进行中查询返回 `ok:false,code:'pending'` 和已确认进度。手机等待后查询，不能重新创建上传；退出/关闭远程控制会等待正在进行的文件操作及临时文件清理。
- 每块 `chunkHash=SHA256(payload)`。链式摘要：`H0=SHA256(ASCII 'TTUP1' || uint64BE(size) || uint32BE(chunkSize))`；`Hn=SHA256(Hn-1[32字节] || uint64BE(offset) || uint32BE(payload.length) || SHA256(payload)[32字节])`。prefixHash 为当前链的十六进制值；最后一块携 rootHash，电脑同时核对总大小、最后标记和摘要才发布正式文件。允许空文件的唯一零长度 last 块，不允许普通空块续命。
- 浏览器只接受与本页已确认块或唯一待确认块一致的进度/摘要。断网保留本页 File，重连后查询并接着传；刷新或重选同名文件不自动续传。电脑断网保留半成品；主动取消、关闭远程控制、退出应用才清理本应用自己的半成品。
- 活跃+暂停任务总共最多3个；单文件500MiB；无新有效数据10分钟或总时长2小时则清理。查询、错误块和重复块不能延长寿命。临时文件在应用专属目录，不删除用户其他 .part 文件，完成时不能覆盖同名文件。
- 完成回执缓存保存 source/token哈希/路径/摘要，最多128条；当前创建窗口的记录不得因LRU而淘汰，满时拒绝新上传。至少保留至创建窗口结束后10分钟，供恢复最后ACK。记录不存在时，旧 agentEpoch/opWindow 的 init 返回 missing/unknown，禁止悄悄创建第二个文件；需要用户核对后明确重新上传。


### 工作状态计时（15.3 / C9）

`state` 可附 `stuckAfterSec`（电脑配置的卡住阈值，旧端缺省 180 秒）。每个对话的 `lastMessageAgoSec`、每个 `agentJobs` 条目的 `lastAgoSec` 都伴随 `activitySampleAt`（电脑采样时间）。手机按 `state.updatedAt - activitySampleAt` 补齐电脑缓存期间的经过时间，再按手机接收后的本地时间递增；不直接比较两台设备的绝对时钟。实际实时事件会重置对应对话的最近消息时间；无需电脑持续推送也会达到阈值变黄。不增加正文或鉴权信息。

### 手机语音动作协议

**当前未完成**：部分手机风险动作及语音控制已按最终入口校验开放，其余仍拒绝。具体范围以第二轮报告为准，不能按本节的目标协议视为已交付。

手机光球仅在网页打开且用户主动点击后监听，页面隐藏、断线、退出或语音会话关闭时立即停止录音并撤销待确认动作。网页不做后台唤醒。录音和朗读音频继续沿用上面的 `voice_audio` 二进制协议，中转只转发内存中的有界数据，不保存内容。

在既有已认证 `voice` 会话中扩展：

- `action:'app-action'`，`input:{text,targetKey?}`：`text` 为本次识别结果，长度有界；可选 `targetKey` 是手机当前选中的对话标识，电脑必须在自己拥有的工作区、窗口和会话中核对它，不把它当权限或窗口凭证。停止、关闭、发送、继续和派活时没有该标识或与电脑目标不一致必须拒绝。电脑用与桌面共享的动作目录、本地规则和工具规划器解析；非动作返回 `kind:'chat'`，用户意图不明返回澄清，不能猜目标。新建对话成功时，电脑可在 `kind:'result'` 中返回经校验的 `targetKey`，手机据此选择新对话；其他动作不得返回此字段。手机语音暂停、继续或整理方案成功时，结果可携带 `voiceControl`（`pause`、`resume` 或 `summarize`），供手机立即同步录音状态；它不能用于执行或批准其他动作。结果可返回 `kind:'result'` 与固定安全提示，或 `kind:'confirm'、一次性随机 `confirmationId`、动作标题和简短确认说明。手机不得提交动作风险等级、权限模式、目标窗口或原生确认布尔值。
- 手机请求打开语音面板时，成功结果可携带 `voiceControl:'open'`，仅在原手机请求仍有效时展开本机面板；不改变电脑的语音会话。已启用连续对话时，仍按原有连续对话规则继续开麦。
- 手机请求查看语音历史时，成功结果可携带 `voiceControl:'history'`，仅打开本机已授权的历史列表；指定序号切换历史暂不通过此动作执行。
- 手机请求结束语音时，成功结果可携带 `voiceControl:'end'`，手机在本机确认后关闭自己的语音会话；不结束电脑语音，未保存方案时先要求保存。
- 手机请求新建语音时，成功结果可携带 `voiceControl:'new'`；手机确认并结束自身旧会话得到明确回执后才在原工作区新建，未保存方案、目标变化或结束结果不明确时不新建。
- 手机请求交接方案时，可返回 `voiceControl:'handoff'` 仅打开该手机的方案页供核对；是否执行仍须用户在方案页明确点击，电脑端重新验证方案版本与手机权限。明确包含新任务的口令可先在本手机语音会话中生成独立的新方案；不确定是否沿用旧方案时提示澄清，不执行任务。取消、断线或授权变化时中止该次整理并阻止迟到方案保存。
- 手机对网页导航执行添加、上移或下移时，须在手机确认目标及添加网址，并在主进程保存前重新检查原手机身份、有效期与整份导航快照；排序仅交换同一分组的相邻站点，添加沿用桌面公开 HTTPS 校验。移除仍需在电脑上确认。
- 手机可在明确确认后停用一个已有助手；提交前在主进程核验原手机身份和助手状态，仅更新该助手开关。启用仍需电脑确认。协作中心桌面设置保存须比较读取时的版本，避免旧页面覆盖手机或其他窗口的更改；手机不接收配置、版本令牌或密钥。
- 手机请求导出对话时须确认手机选中的会话，再在电脑上选择保存位置；不替换电脑剪贴板。保存前重新核对手机授权、桌面窗口和原会话，取消、断线或目标变化后不写文件。
- 手机请求朗读回复、摘要或修改当前对话模型等操作时，必须与电脑当前对话及手机所选对话一致；电脑界面处理时再核对目标。手机文件预览只允许当前工作区的普通文件，禁止敏感路径、符号链接及硬链接；读取时绑定一次性授权，采用逐目录不跟随链接打开，断线或切换后不显示迟到结果。文件内容只在电脑面板展示，不作为语音动作回执发回手机。
- 手机切换模型或思考强度时，主进程设置写入前核验一次性授权、原手机、对话和具体设置值；断线、切换目标、过期或参数被替换则不写入。模型设置目前沿用电脑的全局模型偏好，会影响后续新消息。
- 电脑界面切换活动对话前同步撤销属于该电脑窗口的待确认动作和一次性手机凭证，避免等待上下文刷新期间沿用旧目标；已开始执行的操作不会自动重试或撤回。
- 手机新建或切换对话可使用该次动作专属的一次性界面切换许可；切换已有对话须绑定其确定的目标，同一工作区内方可执行。其他用户手动切换仍撤销原请求；成功后手机只选择电脑确认的目标。
- 手机请求复制回复时，电脑仅复制原选中对话的内容；实际写入剪贴板之前核验一次性手机授权与对话，已知密钥不会写入剪贴板。
- 离线推送只含固定事件标题，不传模型回复正文或工具内容；已连接页面仍可通过现有事件通道接收状态。
- 需要权限或任务出错时，电脑可发送固定标题的提醒，不包含工具参数、错误正文或消息内容。
- 任务提醒发送给所有已有推送订阅，不能因为另一台手机在线就漏掉离线手机；旧订阅也适用。在线网页可能同时收到网页提醒和系统通知，推送仅是提醒并不保证送达。
- 手机语音正在录入或朗读时，主动提醒以字幕显示，不中断当前录音或插入语音；空闲时可按静音设置朗读。
- `action:'app-action-confirm'`，`input:{confirmationId}`：只用于用户在手机界面点选确认。电脑在内存中保存待确认的已校验动作、参数、目标及窗口代际，绑定原手机来源、登录会话和语音会话，限时、一次使用；确认时重新校验会话、窗口、目标和权限。取消、超时、断线、登录或电脑代际变化、工作区变化均使其失效，重复请求遵守已有 `reqId` 去重约定。
- `action:'app-action-cancel'`，`input:{}`：撤销本手机语音会话的待确认动作；关闭页面或会话时电脑也会主动撤销，迟到的确认不得执行。
- 电脑主进程始终依据动作目录的 `phoneAllowed` 与实时权限判断；不允许的动作、需要电脑原生确认的动作返回「请在电脑上确认」，不能由手机提供的字段放行。手机安全模式开启时，新建任务仍使用 `default`，已有宽权限对话不能绕过电脑确认。普通动作执行后返回固定结果，动作日志仅含名称与状态，不含识别正文、路径或密钥。
- `audio-services` 公开条目增加 `canAsr` / `canTts` 两个能力布尔，仅暴露服务编号、显示名、厂商及地域；不发送地址、凭据或音色管理信息。旧手机忽略新增字段，旧电脑缺少字段时按既有能力显示。
- 电脑在本机 Whisper 模型已就绪时，可在 `audio-services` 中提供保留编号 `phone-whisper-local`（仅识别）；手机系统不支持识别时可自动选择此项。音频按原有有界分片协议传送，仅电脑本机识别，中转不存音频。
- 新能力必须由电脑明确声明后使用，旧电脑/旧网页继续原有语音聊天行为；手机收到 `kind:'chat'` 后才走既有聊天发送。中转不解释动作、不给予确认、不保存结果。主动播报与页面外既有标题推送仍遵循原先的静音和隐私规则。

此节为实施协议，完成和验收状态以第二轮报告为准。

## 二进制下载 binary-download（版本 1）

网页只在 `tt-v2` / `client_ready` 后，且中转 `relay.capabilities` 包含
`binary-download`、电脑 `state.capabilities.binaryDownload === 1` 时启用。
中转在电脑连接后也发送 `relay {protocol:2,capabilities:['binary-download']}`；电脑收到后才接受下载。
电脑 `hello.capabilities.binaryDownload === 1` 后中转才允许转发。
缺少任意能力时保持既有预览和上传功能，下载入口显示「需要更新电脑/中转」。

1. 手机 → 电脑：`{t:'download',reqId,path,cwd}`。`cwd` 必须是手机明确选择的工作区；
   中转添加可信 `from/source`，绑定原连接、登录身份和电脑连接代际。
2. 电脑 → 手机：`{t:'download_ready',to,reqId,name,mime,size,chunkSize:524288}`；
   手机验证大小/名称后发 `{t:'download_ack',reqId,seq:-1,received:0}` 开始传输。
3. 电脑 → 手机：TTB1 帧，JSON 头严格为
   `{t:'download_chunk',to,reqId,seq,offset,last}`，后接原始文件 bytes，单块最多 512 KiB。
   `seq` 从 0 起，`offset` 为累计确认字节。除最后一块以外每块 512 KiB。
   零字节文件也发送一个 `last:true` 的空块。
4. 手机收下并校验当前块后才发 `{t:'download_ack',reqId,seq,received}`。
   中转与电脑都核对精确序号和累计字节；在当前块被确认前不允许下一块。
   最后一块确认后电脑发送 `{t:'download_complete',to,reqId}`，并删除 zip/快照。
   手机仅在收到 complete 后提供本地保存按钮，避免保存不完整或发生变化的文件。
5. 手机随时可发 `{t:'download_cancel',reqId}`；电脑失败发
   `{t:'download_error',to,reqId,error}`。中转手机断线时向原电脑发
   `{t:'download_disconnect',from,source,reqId}`；电脑断线通知原手机下载失败。
   取消、错误、断线、120 秒无进展全部释放状态和电脑临时文件；不续传。

每个手机连接、每个电脑连接最多一个下载。中转只保留身份、阶段、大小、序号和计数；
不保存正文，不落盘，不将下载放入 state/离线缓存，不解析二进制正文。
发送预算同时受既有全局预算及 `MAX_FRAME_BYTES`（一个最大帧）的连接预算约束，
慢手机直接结束传输。伪造方向、旧电脑、跨手机确认和重复/乱序块不得放行。

电脑采用 readfile 相同的已配置工作区/数据目录拒绝规则，并进一步限定在显式 cwd 内。
逐目录 `openat/O_NOFOLLOW` 绑定根目录和文件 inode/dev/大小/修改时间，拒绝符号链接、
硬链接及非普通文件；拒绝 `.env*`、`*.pem`、`id_rsa*`、`*.key`、`helpers.json`、
`config.json` 和现有敏感目录。文件及最终 zip 上限均为 500 MiB。
目录先逐块读取、复制已筛选的安全快照至 `CD_DATA_DIR/remote-downloads/zip-*/stage`，
排除 `.git`、`node_modules`、敏感文件、链接和特殊文件，再以 `execFile('/usr/bin/zip',args)`
压缩；不让压缩器遍历原工作区。准备期间也可取消，子进程只按其 PID 结束。
为防止无限目录，快照最多 100000 个目录、64 层；超出明确报错。

手机下载完成后需再点「保存到手机」：有 `navigator.canShare({files})` 和 `share` 时在该次
点击手势内打开系统分享面板（具体照片/文件目标取决于 iPhone 系统和文件类型）；
否则使用 Blob URL + `a.download`。关闭分享面板可再次保存。关闭状态框、断线或刷新释放内存，
网页和 Service Worker 均不持久存储下载内容。用户要拿文件/打包代码时，Claude 回复工作区
相对路径 Markdown 链接即可，无需上传外部网站。

### 2026-12-12 · 配对网页群聊工作台

桌面状态中 `groupWork:1` 启用派活、群附件和语音草稿，`groupDesk:1` 启用工作台。老客户端按已声明的能力展示。中转沿用 `desktop_panel` 路由，无须在服务端存储插件配置。

- `group.efforts` 取当前群的成员和可用档位。`group.effort` 提交 groupId、memberId、模型 ref 和 value。电脑重查成员、模型及支持档位。
- `group.tools` 支持 list、start、call、end。start 和 call 分别触发桌面确认，再由原连接回传一次性 `group.confirm`。确认最多保留 90 秒。授权绑定 from 和 source，工具连接绑定群、服务和临时会话号，最长保留 180 秒。工具结果可插入草稿，用户决定是否发送。
- 未确认、断开或切换身份后不得重放先前请求。个人偏好、更新、管理插件和登录凭据没有工作台远程接口。
