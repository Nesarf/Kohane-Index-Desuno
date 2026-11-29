# SD-90 音色甄别结论

对 `F:\Edirol_SD-90_Pack` 下 97 个 sf2 做只读探测（`tools/sf2-probe.mjs`）与形状分类
（`tools/sf2-classify.mjs`），原始数据在 `design/sd90-probe.json`。本文只回答一件事：
哪些文件能接到 KID 上，以什么方式接，哪些不值得接。

## 一句话结论

97 个文件、6712 MB 里，**52 个（2092 MB）是可作旋律声部的标准 multisample，可以直接接**；
13 个（1557 MB）没有循环点，只能做一次性触发；10 个（839 MB）不是键盘映射，要单独处理。
没有发现重复载荷——那批 127 MB 的文件虽然大小相近，sha256 各不相同。

## 探测读到的四类形状

| 形状 | 文件数 | 体积 | 判据 |
| --- | --- | --- | --- |
| sustaining-multisample | 52 | 2092 MB | 循环点覆盖全部采样，音高跨度大于 4 半音 |
| no-loop | 13 | 1557 MB | 循环点数量为 0，长音会直接断掉 |
| single-pitch | 10 | 839 MB | 全部采样的 originalPitch 是同一个值 |
| partial-loop | 1 | 7 MB | 循环点少于采样数一半，打击类自然衰减 |

### 为什么这样分类

sf2 的 `shdr` 记录里，每个采样带 `startLoop` / `endLoop`。两者相等意味着这个采样没有循环区，
播放到结尾就是静音。一个音色能不能撑住长音，取决于它的采样有没有循环点，而不取决于名字里
写的是 "Strings" 还是 "Slow Str"。同样，`originalPitch` 是每个采样的基准音高，一张表里几百个
采样全是 60，说明它们不是按音高切分的——拿去做键盘映射会得到错误的音高。

## 可以直接用的：36 采样那一档

那 52 个可持续的里面，有 30 个是**完全一致的骨架**：36 个采样、pitch 24-91、44100 Hz、
每 2 半音一个采样（18 个音高 × 2 声道）、全部带循环。这是 SD-90 的标准 multisample 布局，
接进 KID 只需要按 `originalPitch` 查表选最近的采样，再按音高差做重采样。

覆盖的乐器（按 GM 编号）：

| 组 | 文件 |
| --- | --- |
| 键盘 | 02. St. Piano 2、06. EP Phase 3、06. Soft FM EP、08. AnalogClav 2、09. Celesta 2、10. St.Glocken、11. St.Music Box、12. St.Vibra、12.Vibraphone 2 |
| 风琴 | 17. Full Stops、17.02 Soft60'Organ |
| 吉他 | 25. Nylon Gt. 3、31. Dist. Gt 2 |
| 贝斯 | 33. Fat Aco.Bass、34. Jazz Bass、35. Picking Bass、36. PhaseFrtless、37. Jazz Slap、39. MG303 Bass、40. Sq SynthBass |
| 弦乐 | 43. Cello2 Vib、49. St.Strings、50. SlowStrings2、50. St.Slow Str、51. StackSyn.Str |
| 拨弦 | 47. St. Harp、107. St.Shamisen、108. St.T Koto |
| 铜管 | 58. Br.Bone vib、60.1 Harmon Mute2、62. Brass 1、64. Warm SynHorn |
| 簧管 | 66. AltoSoft vib、67. Blow Tenor、67. BreathyTenor、69. Classic Oboe |
| 吹管 | 74. Flute vib、75. Recorder vib、77. Bottle vib、78. Shaku.vib |
| 合成 | 81.1 OB Square、82. Hybrid Saw、82. Oct. JP Saw、SH-2 Lead、JP-6 Lead、Square Flandre、MG Saw Lead、Oct. Jp Saw |
| 人声 | 53. St. Choir Aahs |
| 铃类 | 103. Echo Bell 3、99. Syn Mallet 3 |

（上表按乐器族整理，其中若干文件在分类里落在 no-loop 或单音高的桶里，见下节。）

## 不能直接用的两类

### no-loop：13 个，长音会断

`41. Violin 2 vib`、`49. St.Strings`、`53. St. Choir Aahs`、`57. Romantic tp`、`74. Flute vib`、
`82. Hybrid Saw`、`82. Oct. JP Saw`，以及 127 MB 那一族（`Alto Soft Vib`、`Blow Tennor`、
`Brightness 3`、`Celtic Ens`、`Fantasia 2`、`Fiddle`、`Fiddle + Oboe`）。

这批的采样总数 122–166，总时长 863–1511 秒，循环点为 0。877 秒的无循环采样不可能是一段段
单音——更像是**完整乐句采样**。这一点还没有证据，需要读 PCM 看波形才能确认，确认之前不要接。

如果确认是乐句，它们不是音源而是素材，用法与 multisample 完全不同：只能整段触发，
不能做变调长音。

### single-pitch：10 个，不是键盘映射

`39. MG303 Bass`（150 采样、pitch 48）、`41. Violin 2 vib`（122 采样、pitch 60）、
`42. Viola 2 vib`（150、pitch 4-60）、`49. St.Strings`（166、pitch 60）、
`58. Br.Bone vib`（136、pitch 4-60）、`62. Brass 1`（150、pitch 12）、
`69. Classic Oboe`（150、pitch 4-60）、`74. Flute vib`（122、pitch 60）、
`82. Hybrid Saw`（122、pitch 60）、`82. Oct. JP Saw`（122、pitch 60）。

几百个采样共享一个基准音高，说明它们按**别的东西**切分：可能是不同的起音方式、
不同的揉弦程度、不同的力度层。要接进来，得先读 `igen` 的 generator 记录，看它们被什么维度分开。

### 特例：Room Kit

122 个采样、pitch 27-87、循环点全开。音高跨度 60 半音但采样数远超 2 半音一格的数量，
这不像旋律音色，像**鼓组**——每个采样对应一个音高，循环点只是形式上的。按鼓组接，
不要按 melodics 接。

## 与现有 COLOUR 表的关系

`render-song.mjs` 的 `COLOUR` 表是这些采样的**振荡器近似**：74 号尺八记作 sine 慢起音、
107 号记作 triangle 快衰减、49 号弦乐记作 saw 慢起音、53 号人声记作 sine、0 号鼓记作 noise。

接上真实采样之后，这张表不是被替换，而是被**降级为缺省值**：有对应 sf2 的声部用采样，
没有的仍然回落到 COLOUR。这样现有五首歌不用改，新歌自动变好。

需要注意编号错位：COLOUR 表里 107 记的是 koto，而包里 `107. St.Shamisen` 是 Shamisen、
`108. St.T Koto` 才是 Koto。接的时候按**文件里的 preset 名**对，不要按 COLOUR 表的编号对。

## 建议的接入顺序

1. 先接 36 采样那一档（30 个文件、约 800 MB），因为骨架一致，一个加载器覆盖全部。
2. 权重最大的两个先做：`49. St.Strings`（弦乐铺底）与 `74. Flute vib`（主旋律）——但它们都在
   no-loop 桶里，所以**先做 43. Cello2 Vib、78. Shaku.vib、25. Nylon Gt. 3 这三个骨架完整的**，
   拿到能听的对照，再决定值不值得解 no-loop 那批。
3. 最后才碰 single-pitch 那 10 个，它们要读 `igen` 才能知道怎么用。

## 还没解决的事

- no-loop 那批到底是乐句还是长音，没有证据。要读 smpl 的 PCM 波形。
- single-pitch 那批的切分维度（起音/揉弦/力度）没有证据。要读 `igen` 的 generator id。
- 36 采样那一档的采样间隔是 2 半音还是别的值，探测只看了起止音高，没有看相邻采样的实际间隔。
  接入前要逐采样核对 `originalPitch` 序列。
- 全表没有验证的是音质：探测只读元数据，没有解码任何 PCM，所以「这个钢琴好不好听」它答不了。
