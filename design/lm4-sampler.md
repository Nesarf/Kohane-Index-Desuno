# LM4 Mark II：从鼓组索引到能出声

PLAN.json 的 `lm4` 目标原本停在「64 位桥已建好，等 FL 宿主侧 GUI 测试，KID 侧再索引 content tree」。这一轮把 KID 侧做完了，走的不是插件那条路。

## 为什么不加载那个插件

`D:\LM4Mark2` 里两个 dll：`LM4-MarkII.32.dll` 1.86 MB 是真插件，`LM4-MarkII.64.dll` 88 KB 是 jBridge 的 Proxy64。Proxy64 不是插件本身，它要把调用转给 jBridge 本体再转回 32 位进程。KID 要加载它，得先有一个 jBridge 宿主。

而鼓组的内容是**纯文本配方加普通 WAV/AIFF**。读配方、读采样、按力度选层，这三件事 KID 自己做得完，做出来的声音和插件是同一批采样。走采样这条路和 SD-90 那边一致，也比走插件稳：没有 32 位进程边界，没有 jBridge 授权，没有宿主窗口。

## 三块分工

| 模块 | 做什么 |
| --- | --- |
| `lm4.mjs` | 读鼓组文本：229 个 kit 文件、136 个不同 kit、5,637 行 pad。这一轮加了 `sampleDir`、`kitSamples`、`pickPad` |
| `sample.mjs` | 读采样：PCM WAV/AIFF 解成交错 Float32Array，8/16/24/32 位整数与 32 位浮点 |
| `lm4render.mjs` | 把「MIDI 音符 + 力度」变成两声道音频：选层、重采样、力度、choke |

## 采样的真实格式

扫了 10,007 个采样里的 401 个，按目录间隔离散抽样：

| 格式 | 数量 |
| --- | --- |
| RIFF PCM 16-bit 单声道 | 139 |
| FORM AIFF 24-bit 单声道 | 93 |
| RIFF PCM 16-bit 立体声 | 75 |
| FORM AIFF 24-bit 立体声 | 36 |
| FORM AIFF 16-bit 立体声 | 30 |
| FORM AIFF 16-bit 单声道 | 28 |

全部 44.1 kHz，全部未压缩。**没有一个压缩格式**，所以 `sample.mjs` 不需要外部解码器，`ffmpeg` 在这条路上不参与。

这也决定了 `sample.mjs` 的拒绝句要写清是哪一栏不对：压缩 AIFC 报它的压缩名，未定义 WAVE 格式报它的格式号。一句「这个采样没读进来」对鼓机没有用。

## 两个真问题

**头部三行的尾逗号被当成字段的一部分。** 文本长这样：

```
vst samples,
Rock Kit,
Wizoo Acoustic Drums,
WIZOO,
```

`Rock Kit,` 的逗号是行分隔符。原来的解析 `.trim()` 不去逗号，于是 `folder` 是 `Wizoo Acoustic Drums,`。带着逗号的路径永远拼不出来。

这一条 `selfcheck` 里的断言也钉错了——它断言 `kit.name === "Rock Kit,"`，等于把错误锁住。改解析器的时候两处一起改。

**`folder` 相对 kit 文件所在目录，不是相对 content 根。** 实测：

```
相对 content 根： D:\LM4Mark2\LM4-MarkII Content\Wizoo Acoustic Drums     不存在
相对 kit 文件：   D:\LM4Mark2\LM4-MarkII Content\Wizoo Acoustic\Wizoo Acoustic Drums   1436 个文件
```

所以 `readLm4Kit` 返回的 `sampleDir` 用 `path.dirname(kit 路径)` 拼，不是用扫描根拼。这一条不靠猜，靠 `fs.existsSync` 两边都试过。

## 渲染的三个决定

**力度曲线是 `(vel / 127)` 的平方。** MIDI 的惯例是 64 号力度约 40% 幅度，平方正好给出这个数。LM4 的手册没公布它自己的曲线，所以这是一个选择，写在 `receipt.velocityCurve` 里而不是埋在代码里。

**choke 是淡出，不是切断。** 同 group 的后一个音符把前一个停在它的第一帧上，用 2 ms 淡出。直接截断是一个台阶，台阶就是一声咔。

**重采样用线性插值。** 内容全是 44.1k，引擎渲染也是 44.1k 或 48k，所以绝大多数时候这是 1:1 直通。

## dur 现在对鼓生效

上一轮这里写的是「鼓按触发处理，`dur` 不进渲染，回执里直说了」。真实内容立刻把这条推翻：Rock Kit 的 crash 采样 `49CD10303.aif` 是 **11.877 秒**，在第 5 小节落一下就把它所在的 16 秒段拖成 20.867 秒，尾巴盖住后半段。这不是尾音长的问题，是没法编曲。

现在的语义：`dur > 0` 时 voice 在 `start + dur` 处按现成的 2 ms 淡出停止；`dur = 0` 或缺省时播放采样全长，也就是旧行为。这样每一份既有文档的含义都没变，要控制尾音就在谱里写明。

实现有三处，其中一处是这轮真正的坑：

- `renderKit` 的 `ordered` 映射要带上 `dur`。第一次改完毫无效果，就是因为这层 `.map()` 只保留了 `t/midi/vel`，voice 构造读到的字段在进入循环前已被丢掉。改动生效的前提是先确认「这个字段有没有活到被读的那一行」。
- voice 的 `stopAt` 由 `dur` 给出，mute group 的切断只能缩短、不能延长它（比较后取更早的那个）。
- 输出长度按 voice 实际停止的位置算，否则 buffer 仍由最长采样决定，淡出只是让尾巴静音而不缩短文件。

一条断言钉住两端：`dur: 0.1` 得到恰好 0.1 秒，不给 `dur` 得到采样全长 0.5 秒，`receipt.durationsUsed` 分别是 1 与 0。

## mode 那一列：实测把假设否掉了

鼓组每行最后两个数是 mute group 和 **mode**。group 已经用上了。上一轮记的是「mode 观察到 0 和 1 两个值，含义无据可查」，那是只看了 Rock Kit 得出的样本不足的结论。全库扫过之后，两件事都变了。

**第一，值域不是 0 和 1。** 5,637 行 pad 的分布：

| mode | pad 行 | 出现在几个 kit | 采样大小中位数 | 名字特征 |
| --- | --- | --- | --- | --- |
| 0 | 4,685 | 131 | 92 KB | 混装 |
| 1 | 783 | 74 | 76 KB | 66% 是 hi-hat |
| 6 | 146 | 5 | 936 KB | ride（`51RD…`） |
| 4 | 17 | 5 | 1,797 KB | crash（`49CD…`） |
| 2 | 4 | 2 | 307 KB | crash |
| 3 | 2 | 2 | 1,891 KB | 无名字线索 |

非零 mode 集中在镲片：长尾采样、1.7–3.4 MB、MIDI 49/51/53 那一片。值 5 一次都没出现。

**第二，mode 不是循环标志。** 这是可测的，因为采样文件自己会说话：WAV 有 `smpl` 块，AIFF 有 `MARK`/`INST`。只读 chunk 头、不读音频，把 9,137 个被引用的不同采样全过一遍：

```
带 WAV smpl 循环的采样        68 个
其中落在 mode 0 上的          68 个
落在 mode 1/2/3/4/6 上的      0 个
```

如果 mode 是循环开关，非零 mode 上应当出现循环，实际一个都没有。反过来那 68 个带循环的，名字是 `LRim` / `LPerc` / `LKick2` / `LSnare3` 这样的 `L` 系列，加 `R8SNARE1` / `R8 CHIME` / `R8 GONG`——循环写在内容里，和 kit 的 mode 列无关。

所以现在的做法是：**循环从采样自己的 `smpl` 块读，读出来在回执里报告，但不据此播放**。`receipt.samplesWithLoop` 与 `loopSamples` 记录它，`modeInterpreted: false` 仍在——mode 依然没有解释，只是「猜它是循环」这条路被数据否掉了。要真按循环播放，得先知道 mode 的含义，或者由调用方明确要求，那是一个需要证据的决定，不是这里能替用户做的。

## 验证

**采样读取 17 项**：五种位宽的 WAV 往返、24 位立体声与 48 kHz AIFF 往返、三种拒绝句、24 个真实 LM4 采样全部解出率/声道/帧数。

**渲染 14 项**：音符落在自己的帧上、力度按平方缩放（实测比值与 `(64/127)²` 差 1e-6 以内）、mute group 切在下一个音符的第一帧并且不是硬台阶、真实 Rock Kit 的五个音符渲出 68,823 帧、三个采样、峰值 0.883、无缺失。

跑真实 kit 的时候 receipt 是：

```
68823 frames, 5 voices, 3 samples, peak 0.883, modes [0,1]
```

**全量 selfcheck 473 项全过**，exit 0；两个新模块已登记进 `media-registry.mjs`，和其它 decoder 一样接受能力目录的检查。其中 12 项是这一轮补进 selfcheck 的采样器段：位宽与拒绝句、音符落帧、力度分层与平方、mute group 的淡出包络、stem 的 gain/pan/route、循环点的读取与「不据此播放」、`.kbm` 字段往返、`op=mix` 端到端，以及「没有采样器时不出现任何采样器字段」。**七个静态检查器全绿**，`npm run verify` 的两半第一次都通过。

## 接进混音器

上一轮停在「`lm4render` 产出 `{l, r}`，还没接到 `mixStems`」。这一段接完了。

**`.kbm` 的音轨可以声明音源。** 加了一个可选字段 `sampler: { kit }`，值是 LM4 鼓组文本的路径，**相对 `.kbm` 文件本身**——和 `folder` 相对 kit 文件是同一个道理：文档跟着内容走。字段只在声明时写入，所以这一轮之前写出的每一份 `.kbm` 字节不变；selfcheck 里那条「没有采样器就一个 `sampler` 字样都不出现」的断言就是钉这个的。

**`kitStem` 是采样器与混音器之间的接缝。** 它返回 `{frames, l, r, route}`，和 `renderStemTask` 产出的 stem 同形，所以 `mixStems` 不需要知道一根 stem 是合成的还是采样的。

**pan 用 balance，不用等功率。** 这一处和单声道音轨不同，理由在信号本身：等功率律对单声道源成立，因为它保住总功率随移动不变；鼓采样自己已经带声像，中心位置两边各乘 0.707 会让整条鼓轨降 3 dB 并把声像挤到中间。balance 保持近侧不动、只衰减远侧，居中的立体声鼓组原样通过。receipt 里的 `panLaw` 写明用的是哪一种，因为两者的电平不可互比，而调用方要拿鼓轨和合成轨对电平。端点也钉死了：`cos(π/2)` 在双精度里是 6.1e-17 不是 0，硬右移会在左声道留下 1e-14 的残差，所以 `p >= 1` 直接取 0。

**采样器轨在行内渲染，不进 worker 池。** 池里的 `stems` 任务只认 synth 的入参。把 kit 交给 worker，每个 worker 都会把同一批采样重解一遍；而一条轨一次 `renderKit` 调用本来就有 per-render 解码缓存，正好让解码只发生一次。回执里 `samplerTracks` / `samplers` / `samplerNote` 三个字段只在真有采样器轨时出现——恒为 0 的字段在给人看的回执里是噪声。

**那句共享的 note 保持两边一致。** Rust 的 `dispatch` 不执行采样器，所以采样器的说明放在自己的 `samplerNote` 里，不接到两个引擎逐字比对的那一行上。让一句只有一侧做得到的话出现在共享句子里，交叉核对会立刻发现，而且发现得对。

**Rust 侧同步到字节。** `write_kbm` 的 track 在 effects 之后按需追加 `sampler`，`read_kbm` 的两句拒绝与 JS 逐字相同（`sampler is not an object` / `sampler names no kit`）。fixture 里放了一正一反：`tracks[0]` 声明的 sampler 必须原样写进字节，`tracks[1]` 的 `kit: ""` 必须被写入端丢掉。`cargo test` 的写字节一致、读回执一致、拒绝句一致三项全过。

端到端的一份真实回执（鼓轨 16 个音符、4 个采样）：

```
frames 98025, samplerTracks 1, voices 16, distinctSamples 4, missing [],
modesSeen [0,1], panLaw "balance", bytes 392144
```

## 顺手还掉的欠账

跑 `npm run check` 的时候，七个静态检查器红了 8 条，全是一类：代码进了，记录没跟上。

- `deps/manifest.json` 里 `mixer`、`lm4`、`kb-media` 三条的 bytes 与 sha256 停在上一个版本。改文件时没跟着改登记，于是「记录的字节等于文件的字节」这条自证失效了。三条一起刷新后 `check-deps` 报 20 个条目、27 个随包脚本、无未记账 import。
- `library_flp` 的三条契约问题加文档缺口。`op` 的描述写成了自然语言句子，而契约检查按 `a (default) | b | c` 这个格式解析 op 名，于是「宣告了 op 却列不出两个」；拒绝句没带 `allowed:`；`SAFE_PROBE` 表里没有它的条目；README 与 CLI 头注释还写着 16 个工具。

其中一处是真正的顺序错误，不只是文案：`library_flp` 的 `execute` 先判 `path` 再判 `op`，于是探针 `{op: "definitely-not-an-op"}` 拿到的是 `missing path`——一个请求把 op 写错了，回答却说他少了路径。op 现在先判。selfcheck 里那条 `refuses a missing path` 也跟着改成分辨「缺路径」与「op 不认识」两条断言，否则它钉的仍然是旧的先后顺序。

## 下一步

`mode` 仍然没解释，这一条不变。往下可以走的两条：给效果槽加数量上限（现在总线效果链不设限），以及把 `.kbs` 里 `dur` 对鼓的意义定下来——现在鼓按触发处理，`dur` 不进渲染，回执里直说了。
