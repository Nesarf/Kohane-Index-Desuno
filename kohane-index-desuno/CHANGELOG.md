# 变更记录（CHANGELOG）

本文件记录 kohane-index-desuno 的对外变更。格式沿用「新增 / 变更 / 修复」三栏，倒序排列。

## [未发布] 0.1.0

首次成形。此版本尚未发布到 registry。

### 新增

- **引擎（17 工具，MCP stdio + CLI 双入口）**
  - 文件识读：113 条魔数签名、内容探测（不冒认）、声明与实际的**名实不符**检查
  - 库与索引：记录 / 检索 / 对账（`rebuild`、`status`、`audit`、`index`、`verify`、`review`、`prune`）
  - 能力目录：以自有品牌承载插件能力，默认输出**不含厂商名**，本地挂接表可导出/导入
  - 会话读取：多帧压缩帧 + 纯 JSONL + ZIP 归档，时区随响应
  - 工作区状态：一次调用覆盖整个仓库，暂存与工作区分开，逐文件增删行数
  - 音频：`peaks` / `sweep` / `info`，PCM WAV 与 AIFF（含 80-bit 扩展采样率）
  - 加密：敏感对象封存 + **显式复审**（放行或维持封存，两者都留理由）
- **并行**：常驻 worker 池；低于阈值自动退回单核（实测：每次重建的池子会输给 for 循环）
- **桌面工作站**（WinUI 3，另行分发）：即刻分析 + 图鉴/能力双视图，桥接隔离库
- **检查族**：`check-unicode`、`check-consistency`、`check-portability`、`check-isolation`、
  `check-contract` 五道不变量，外加 256 项端到端自检
- **文档**：包内 README（工具与 op 契约）、顶层 README、ARCHITECTURE.md
- **VST2 宿主**（`rust/vst2-host`）：无依赖的 VST2.4 宿主，加载 DLL、按 `AEffect` 的字段序取虚表、
  离线渲染成 float32 WAV。此前 `library_audio op=mix` 只认两种轨——合成器与采样鼓组——VST2 插件
  没有任何通路，这正是「KID 只会出合成器音色」的根因。实测出声：Serum（316 参数，57/87 块，
  峰值 0.3317）、Nexus 3（reFX，x64，45 参数，79/87 块，峰值 0.4203）、Augmented PERSIA
  （Arturia，2896 参数，76/130 块，峰值 0.0302）。参数表可列出（`--list-params`），`--preset`
  接标准 `.fxp`
- **Nexus 的 preset 能装了：从工程里挖 chunk，找不到 `.fxp`**。`.fxp` 的 `NEXUS2.5` 与
  `effGetChunk` 的 `NEXUS3` 对不上，这条路走不通；管用的是工程里那份——FL 的 213 事件本身是个
  壳（标记 + 固定 56 字节 FL 头 + 描述区），插件自己的状态在它之后。`tools/flp-harvest.mjs` 把
  `E:\hc-fl\prjcts` 的五个工程各挖一遍，得到 114 个 Nexus 实例的 chunk；从 `NEXUS3` 起始处切出来
  交给新增的 `--chunk`，同一个音就换了音色——BBCC 里三个实例，peak 分别是 0.420281（默认音色）
  / 0.341067（Accordion）/ 0.467250（Guitar）/ 0.567871（Guitar 2），`effGetChunk` 回读一律
  `identical to the preset`。`--dump-chunk` 把状态原样写回（2284 字节进、2284 字节出，逐字节
  相同）。切点落在 `NEXUS3` 而不是 `UXEN9`：后者是 FL 的壳，Nexus 从来看不到它，把壳整个喂进去
  正是此前每一次静音的原因
- **修掉两处让每个插件都渲染静音的 event 结构错误**：其一，`kVstMidiType` 是 **1** 而非 0，
  枚举从 1 起算，`type = 0` 是「无效」而不是「MIDI」，插件于是静默丢弃每一个音符；其二，
  `VstMidiEvent` 的 `midiData` 在偏移 **24**，通用 `VstEvent` 那个 16 字节尾巴让它看起来在 16，
  写在 16 处正好落进插件读 `noteLength` 的位置，于是即便类型对了 `midiData` 仍是全零。两处
  都不报错、只出静音，与「ROMpler 没载 preset」的症状一模一样——所以「Nexus 因为没 preset
  才不出声」这个结论是错的，带一个默认音色它就能发声
- **文档**：`design/vst2-host.md`——通路的起因、两处 bug 的记法（含 `VstMidiEvent` 的字段表）、
  实测清单、`.fxp` 的 `NEXUS2.5` 与 `effGetChunk` 的 `NEXUS3` 两种格式为何对不上、32 位插件
  的限制、以及仍未做的部分
- **按谱渲染**（`--notes`）：一行一个音符，`pitch start duration [velocity]`，时间以秒计；
  音符按所在 block 分桶，渲染长度跟着谱走。实测 14 个音的旋律：Serum 767 块中 681 块有输出、
  峰值 0.3317；Nexus 767 块全有输出、峰值 0.5149。此前一次渲染只发一个音符——够证明出声，
  不够配一段曲
- **32 位宿主**：`i686-pc-windows-gnu` 目标 + MSYS2 的 `mingw32` gcc（`i686-w64-mingw32` 16.2.0），
  经 `.cargo/config.toml` 指过去，产物 1,399,362 字节。加载 EDIROL Orchestral 时插件先打出
  242 行鼓组映射，随后在它自己的 `effOpen` 里访问冲突——位数不匹配这一层解决了，剩下的
  是那个插件自己在初始化时要的东西
- **谱面里点名插件**：`.kbm` 的轨可以带 `vst2: { plugin, preset }`，`mix` 就把它交给独立进程
  渲染、把 float32 WAV 读回来当 stem 混。为了让这条路通，改了三处：`readKbm`（JS 与 Rust 两份）
  原先只保留 `sampler`，`vst2` 字段被丢掉；`dispatch.rs` 遇到带 `vst2` 的 mix 答 `handled:false`，
  与 `sampler` 同一条理由——把它的音符当振荡器事件渲染，会得到一件错乐器的像样编曲；
  `library_audio.mjs` 新增 `readFloat32Wav`（混音器要两路样本，riff 读取器只答元数据）与
  `runVst2Host`（起进程，不加载）。端到端实测：8 个音的谱、一条 lead 轨、无 preset、Serum，
  238,592 帧、5.41 秒，导出的 16 位 WAV 峰值约 0.18

- **KID 有了内载 agent**：`lib/agent/` 与 `cli/agent.mjs`，17 个工具不再只能由外部 harness 驱动。此前 MCP 与 CLI 两个出口都要求外面先有一个会思考的东西；现在多了一层后端契约——`chat()` 一律交回 `content` / `toolCalls` / `usage`——远端 API 与本地权重因此走同一条路，换后端是改配置而不是第二套代码。线路格式取 OpenAI 的 chat-completions：本地的几个运行器（Ollama、llama.cpp 的 server、LM Studio、vLLM）都模仿它，托管侧本来就讲它，支持本地模型于是只多一个适配器
  - 工具权限是梯子而非开关：`none|read|write|danger` 决定什么不经询问就能跑。只读按 **op** 判——`library_index op=status` 是读，同一个工具的 `op=rebuild` 是写，未列出的 op 按写处理；`library_decrypt` 与 `library_adb` 定在危险级。越级的调用先问，没人可问时拒绝并把理由交回模型
  - 后端答 400 且话里提到 tool/function 时，循环就地切到文本协议（`<tool_call>` 块）重试一次，而不是让整回合失败。「本地模型也能用」的实际含义就在这一步
  - 会话落 `.kas`：JSONL，一行一个事件，追加写。末行写坏只损失那一个事件，重放时点名损失的是第几行。超过内联预算的工具结果截断，全文写到临时文件并把路径交给模型——否则 3000 条的 `library_query` 放不进上下文
  - 身份与行为分两层写（`lib/agent/persona.mjs`）：行为压过身份，欢快的语气买不来一个编造的路径。`PERSONA_VERSION` 随会话头落盘
  - 实测：远端后端两步走完，第 0 步调 `library_environment`，第 1 步如实转述 harness cli、库 2134 条、编码 936、签名 113 条；`--dry-run` 的离线后端不开任何 socket，自检可以驱动整条回路

- **Canc 烘出来了**：`dist/canc/` 里是 81 小节、149.538 秒的谱面（162.5 BPM、5/4、C Mixolydian）、五轨 mix 与 27,167,636 字节的立体声 WAV。五条轨全部走 VST2：主旋律 Irish Whistle、钢琴基底 Pluck1、竖琴点缀 Pluck2、铺底 Saw Pad、低音 Cello Solo，音色都是从 `E:\hc-fl\prjcts` 挖出的 Nexus chunk。渲染 39.3 秒，输出 154.011 秒（多出来的是混响尾），12 桶峰值 0.183 到 0.805，前奏弱、主体满、没有削波

### 变更

- 「交付文件必须 ASCII」的旧口径改为**编码正确性**：任何文字都可以，但不得有替换字符、孤立代理项、
  BOM、杂控制字符或回车（`check-ascii` → `check-unicode`）
- 工具数与签名数随版本推进：14 → 17 工具
- 「不加载第三方二进制」这条旧红线**退役**。它被当成不可动摇的前提守了很久，代价是谱面渲染只能发四个
  振荡器的声音——一个不能上真音色的 DAW。取而代之的是 `kid-plugin-host` 早已在用的形状：独立进程、
  显式开关、产物是可测的文件，渲染器不把插件装进自己的地址空间

### 修复

- `.kbm` 的 `vst2` 块只认 `plugin` 与 `preset`，`chunk` 被解析器丢掉，于是每条 VST2 轨都回落到插件的默认音色——看着配置了，实际没配。两份解析器（JS 与 Rust）都补上 `chunk`，`library_audio` 的 mix 把它作为 `--chunk` 传给宿主，receipt 也带上这一列。实测：五个 chunk 各渲染同一个音，峰值 0.399139 / 0.827071 / 0.826192 / 1.007531 / 0.858789，rms 0.107982 / 0.068054 / 0.141633 / 0.160508 / 0.170050
- `check-deps` 的外部 URL 门**从来没生效过**：判据里多了一个「整个文件不以注释起头」的条件，而每个交付文件的头都是注释，于是但凡有注释就整段跳过。改成逐行判断，并按清单条目判断——只有写明 `network: true` 的文件可以有外部端点；回环地址（`127.0.0.1` / `localhost`）不算外部依赖，`lib/core.mjs` 里那条 `http://127.0.0.1:8100` 的候选环境记录因此是数据而不是请求。修好之后它立刻抓出了 `lib/agent/provider.mjs` 的 7 条端点与 `lib/core.mjs` 的那一条回环
- `deps/manifest.json` 里 `kb-media` 的字节数与 sha256 落后于文件（30850 → 31804）：上一轮给 `.kbm` 加 `vst2` 轨时改了文件没改清单
- `library_detect` 对未知 op 照做不误 → 现在先拒绝并列出可接受的 op
- 状态栏工具数恒为 0（对桥返回的嵌套数组取根长度）→ 读取 `tools` 字段
- 桥会继承外层 `DSH_HOME` 写进机器级库 → 默认本地隔离，共用需显式开关
- 索引校验把「地址」当「路径」（`scheme://`、`host:port`）→ 已区分
- `review revoke` 对**已封存**记录报错，导致最该判断的记录无法判断 → 改为保留密文并记录判断
