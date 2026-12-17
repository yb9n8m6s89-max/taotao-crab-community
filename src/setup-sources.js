'use strict';
// Upstream installation/download documentation verified 2026-11-02. No mirrors.
const INSTALL_SOURCES={
 node:{url:'https://nodejs.org/en/download',source:['https://nodejs.org/en/download'],steps:['下载 macOS LTS 安装包，打开后按提示安装，再回到这里重新检测。']},
 claude:{url:'https://code.claude.com/docs/en/setup',source:['https://code.claude.com/docs/en/setup'],steps:['按官方说明安装 Claude Code。使用国产 API 时无需登录 Claude 账号。']},
 mcp:{url:'https://github.com/domdomegg/computer-use-mcp',source:['https://github.com/domdomegg/computer-use-mcp','https://github.com/steipete/macos-automator-mcp','https://github.com/microsoft/playwright-mcp'],steps:['先安装 Node.js，再在终端运行下面的命令；浏览器控制还需要安装 Chrome。']},
 codex:{url:'https://developers.openai.com/codex/cli',source:['https://developers.openai.com/codex/cli'],steps:['先安装 Node.js，再在终端运行下面的命令，装好后登录自己的账号。']},
 codebuddy:{url:'https://intl.cloud.tencent.com/zh/document/product/1300/81494',source:['https://intl.cloud.tencent.com/zh/document/product/1300/81494'],steps:['先安装 Node.js，再在终端运行下面的命令；进入 CodeBuddy 后选择中国版登录。']},
 cursor:{url:'https://cursor.com/docs/cli/overview',source:['https://cursor.com/docs/cli/overview'],steps:['按官方页面的 macOS 命令安装 Cursor Agent，装好后回来重新检测并登录。']},
 gemini:{url:'https://github.com/google-gemini/gemini-cli',source:['https://github.com/google-gemini/gemini-cli'],steps:['先安装 Node.js，再在终端运行下面的命令，装好后登录自己的账号。']},
 zcode:{url:'https://zcode.z.ai/en/docs/install',source:['https://zcode.z.ai/en/docs/install'],steps:['下载与你的 Mac 芯片对应的 ZCode，把 App 拖到「应用程序」，打开后连接自己的模型账号。'],dmg:'https://cdn-zcode.z.ai/zcode/electron/releases/3.16.3/macos-arm64/ZCode-3.16.3-mac-arm64.dmg'},
 dsh:{url:'https://github.com/deepseek-ai/deepseek-harness',source:['https://github.com/deepseek-ai/deepseek-harness'],steps:['先安装 Node.js，再在终端运行下面的命令；密钥在终端或协作中心配置。']},
 agy:{url:'https://antigravity.google/',source:['https://antigravity.google/'],steps:['安装 Antigravity CLI（agy）并登录账号后，回到这里重新检测。']},
 chrome:{url:'https://www.google.com/chrome/',source:['https://www.google.com/chrome/'],steps:['下载 Chrome，把 App 拖到「应用程序」，再回来重新检测。'],dmg:'https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg'},
 python:{url:'https://www.python.org/downloads/macos/',source:['https://www.python.org/downloads/macos/'],steps:['下载 Python 3 的 macOS 安装包，按提示安装；这是微软朗读客户端的运行环境。']},
 edge:{url:'https://github.com/rany2/edge-tts',source:['https://github.com/rany2/edge-tts'],steps:['先安装 Python 3，再在终端运行下面的命令。它是社区维护的 Edge 朗读客户端。']},
 whisper:{url:'https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.5',source:['https://github.com/ggml-org/whisper.cpp/tree/v1.9.5'],steps:['优先使用 App 内附的 Whisper 引擎；缺失时重试会下载官方源码并编译，需要 Apple 命令行工具。']},
 whisperModel:{url:'https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1',source:['https://huggingface.co/ggerganov/whisper.cpp/tree/5359861c739e955e79d9a303bcbc70fb988958b1'],steps:['下载 ggml-large-v3-turbo-q5_0.bin，放进下面的模型目录；重新检测时会校验完整 SHA-256。']},
 wake:{url:'https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html',source:['https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html','https://github.com/k2-fsa/sherpa-onnx'],steps:['点击安装会下载并校验唤醒运行库和中英文模型；手动安装需按官方说明下载模型并生成校验清单，详见安装说明。']},
 native:{url:'https://developer.apple.com/xcode/resources/',source:['https://developer.apple.com/xcode/resources/'],steps:['这些语音组件通常随 App 提供。缺失时先安装 Apple 命令行工具，再点安装从内附源码恢复；仍失败请重新获取完整 App。']},
 cmake:{url:'https://cmake.org/download/',source:['https://cmake.org/download/'],steps:['下载 macOS universal 包；也可点安装，由 App 下载并校验到自己的工具目录。']},
};
INSTALL_SOURCES.developer={url:'https://developer.apple.com/xcode/resources/',source:['https://developer.apple.com/xcode/resources/'],steps:['点击安装会打开 Apple 命令行工具安装向导；完成系统提示后，回来重新检测。']};
INSTALL_SOURCES.mcp.links=[{name:'电脑控制',url:INSTALL_SOURCES.mcp.source[0]},{name:'Mac 自动化',url:INSTALL_SOURCES.mcp.source[1]},{name:'浏览器控制',url:INSTALL_SOURCES.mcp.source[2]}];
INSTALL_SOURCES.wake.links=[{name:'唤醒模型',url:INSTALL_SOURCES.wake.source[0]},{name:'唤醒运行库',url:INSTALL_SOURCES.wake.source[1]}];
const NPM_COMPONENTS={codex:'@openai/codex',codebuddy:'@tencent-ai/codebuddy-code',gemini:'@google/gemini-cli',dsh:'@deepseek-ai/dsh'};
module.exports={INSTALL_SOURCES,NPM_COMPONENTS};
