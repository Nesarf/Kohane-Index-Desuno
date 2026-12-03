# 参数层：从 JUCE 借的四条约定

## 为什么现在要

KID 的效果器是空 Set（`mix.mjs` 的 `implementedEffectKinds`），`assertRenderable` 会拒绝任何声明了 effects 的混音。要放出第一个 send bus 效果器，先要有参数载体：混响有 roomSize / damping / width / preDelay / mix，延迟有 time / feedback / mix，通道有 gain / pan / mute。

这些参数如果按「存实际值」的办法做，第一个要返工的地方就是范围变更：混响衰减原本存 1.8 秒，范围从 0..4 扩到 0..8，所有旧工程里的自动化曲线都不用改一个字，意思却全变了。

## 借的四条

实现是 [`param.mjs`](<D:\kohane-index-desuno\kohane-index-desuno\deps\decoders\param.mjs>)。约定全部来自 JUCE 的 `AudioProcessorParameter` 与 `NormalisableRange`（[文档](https://docs.juce.com/master/classjuce_1_1AudioProcessorParameter.html)），这些是每个宿主都已经知道怎么自动化的形状。

**一、存归一化的 0..1，不存物理值。**`toNormalised` / `fromNormalised` 一对，声明里的 min/max/default 是物理量，落在文档里的数字是 0..1。范围变了，曲线形状不变，只有映射变。

**二、映射是 `pow(proportion, skew)`。**

```
normalised = pow((v - min) / (max - min), skew)
v          = min + pow(normalised, 1/skew) * (max - min)
```

skew = 1 线性；skew > 1 让低端占更多行程。

**三、对称 skew 由中点反推。**上面那条公式有个反直觉的后果：`-60..12 dB` 配 skew=2，中点落在 -9.09 dB。而增益旋钮的正中间应该是 0 dB。JUCE 的 `symmetricalSkewFactorFromMidPoint` 就是解这个的：

```
skew = log(0.5) / log((centre - min) / (max - min))
```

声明里写 `skewFromMid: 0` 就得到让 0 dB 落在 0.5 的那个因子（约 3.802）。**这一条是最省事的部分**：不用试参数，说出中点在哪就行。

**四、四类参数与量化步数。**`continuous` / `discrete` / `boolean` / `meter`。`interval > 0` 时按 interval 量化，`numSteps()` 给出档位数（JUCE 的 `getNumSteps()`）；boolean 就是 interval=1 的两档；meter 只读。

另外照抄了 `versionHint`：id 的含义变了要涨这个数，旧工程才有迁移的依据。

## 不借的三样

GUI 绑定、`AudioProcessorValueTreeState` 的 XML 写出、以及 listener 那套通知机制。它们的存在是为了服务「插件在宿主里」这个场景，而这里服务的是混音文档 —— 文档本身就是那棵树。

## 实测的映射

`channel.gain`（-60..12 dB，`skewFromMid: 0`）：

| 归一化 | 物理值 |
| --- | --- |
| 0.00 | -60.00 dB |
| 0.25 | -10.00 dB |
| 0.50 | 0.00 dB |
| 0.75 | +6.75 dB |
| 1.00 | +12.00 dB |

`delay.time`（1..2000 ms，`skewFromMid: 200`）：

| 归一化 | 物理值 |
| --- | --- |
| 0.00 | 1.0 ms |
| 0.25 | 20.8 ms |
| 0.50 | 200.0 ms |
| 0.75 | 768.3 ms |
| 1.00 | 2000.0 ms |

对比一下用 plain skew=2 的同一组参数：中点是 -9.09 dB、1414.5 ms。两种都「能用」，但都不是旋钮该有的手感。

## 验证

`node param-test.mjs`：**304 项检查，0 失败**。覆盖

- 默认值经归一化往返后不变
- 归一化值整段（21 个采样点）往返，容差按 `interval/(max-min)` 算 —— 离散参数本来就该量化，固定容差会把正确的行为报成错
- 两端固定在 min / max，越界被夹而不是外推
- 文本往返（`formatText` ↔ `valueForText`），含 On / Off
- `numSteps` 与 interval 一致
- skew=2 时中点是 0.25（这是公式，不是缺陷）；`skewFromMid` 时中点落在 0.5
- 三种非法声明被拒：空 id、max 不大于 min、未知 kind

写测试时抓到两个自己的错：一是给离散参数用了固定容差，二是以为 skew=2 的中点是 0.5。真 bug 有一个 —— `valueForText` 不认 "On"，把它当空串转成了 0。

## 音色：`.kbi` 的 recipe

`.kbi` 从建立那天起就带着一个 `recipe` 字段，注释写着「reserved for the day the parameters are written as a kohane synthesis recipe」。这一轮它开始有内容。

形状没有新造。`.kbs` 的 `instruments[part]` 早就是 `{wave, adsr, gain, pan, sampler}`，`deps/decoders/kb-media.mjs` 的 `parseInstrument` 逐字段校验它。`.kbi` 的 recipe 用同一套词汇，于是两边是**接上**而不是**翻译**：同一个 `wave`、同一个 `adsr`，一个校验器能同时看住两个容器。

入口是 `synth` 的一个分支。score 里写 `"instrument": "x.kbi"`，读到它就取那个 `.kbi` 的 recipe 当默认音色。

只有 `wave` 与 `adsr` 会从 recipe 走进 score。`gain` 与 `pan` 在 `.kbs` 里描述一个声部，而 JSON score 是按音符给的，搬过去没有东西读它 —— 一个没人读的默认值，日后会被当成能用。合并的方向也是固定的：score 写了什么就听什么，没写的才轮到 recipe。

拒绝要写明。`.kbi` 不带 recipe 就报 `carries no recipe, so it has no tone to play`，而不是渲染一段静音 —— 静音看起来像成功，是这个仓库最想避免的那种「通过」。

实测（`tools/selfcheck.mjs` 两条判据）：一个 saw 配 0.05 / 0.2 / 0.6 / 0.3 包络的 `.kbi`，score 只写一个音符，渲染出 4,000 帧、峰值 -0.99 到 0.96；一个不带 recipe 的 `.kbi` 退出码 1 并给出那句话。

**这还不是「外部预置能出声」。**从 `.fxp` 转来的 `.kbi` 没有 recipe，而 56,186 个 Sylenth1 预置的参数是 252 个没有名字的 float。要让它们近似可演奏，得按预置的名字或角色配一个默认 recipe —— 那是下一步，前提是这里先通了。

## 按名字给一个近似

从 `.fxp` 转来的 `.kbi` 没有 recipe，而 56,186 个 Sylenth1 预置的参数是 252 个没有名字的 float —— 没人知道哪个槽是截止频率。要让它们至少能出声，只有一个诚实的来源：文件名。

先把名字数清楚，再写规则。56,194 个文件名切开之后：`bass` 8,306、`lead` 7,985、`ld` 5,448、`pluck` 2,812、`pad` 2,787、`arp` 2,771、`fx` 3,053、`bs` 2,911、`pd` 1,480、`pl` 1,274。缩写不是噪声，是这个库的习惯，所以它们和全拼一样进表。

`kbi::auto_recipe(name)` 用这张表给一个 `{wave, adsr}`。顺序具体优先于泛称：「ARP Psycho Bass」是一个用琶音弹的 bass，决定音色的是 bass；「ARP Flying Saucer」只有演奏法，那就用琶音的音色。`sub` 在 `bass` 之前，`stab` 在 `pad` 之前，`kick` 在最前。

给出的 recipe 里带 `"approximate": "name"`。这不是装饰：文档在说自己是从哪来的，读的人可以不同意。

名字里没有词就不给。`=_ Endonyx Presets _=` 这种名字拿不到任何猜测 —— 一个为「什么都没说」发明的默认值，是一个穿着读数外衣的猜想。

入口是 `kbi convert` 的 `recipe: "auto"`，默认关闭。批量转换只报事实、不写文件，所以它用不上；这一条只对真正生成 `.kbi` 的那条路有效。

实测（`tools/selfcheck.mjs` 与 Rust 单测）：`ARP Psycho Bass.fxp` 转换出来带 `{"wave":"saw","adsr":{"a":0.002,"d":0.15,"s":0.5,"r":0.08},"approximate":"name"}`；一个叫 `Zephyris` 的文件不带任何 recipe。

**它仍然不是还原。**一个 bass 预置的真实音色有滤波器、失真、共振、LFO，而这里只有振荡器和包络。它让五万多个文件从「打不开」变成「能听出是一个 bass 而不是一个 pad」，代价是把 `approximate: name` 写进每一个这样的文件里。

## 时间：一次步进

音色解决了，演奏法还没有。名字里的 `arp` 说这个预置按下去会重复，而 recipe 只说音色 —— 按一个 0.5 秒的音，出来就是一个 0.5 秒的音。

`synth::synthesize` 因此多了一层：`arp: { rate, gate }`。它在任何字段被读之前把每个音符切成等长的脉冲，每个脉冲带着原音符的音高、波形、包络，只有时间被换掉。

**它叫步进，不叫琶音器。**一个 JSON score 给每个音符恰好一个音高，没有和弦可以排序；一个承诺「按顺序走过和弦」的名字，会比它做到的多。它做的是把长音切成同一个音高的重复，这是 `arp` 和 `seq` 这两个词在预置名里最常见的含义。

两条边界。最后一步被截短，不会越过它来自的那个音符 —— 门控的脉冲只会比被代替的长音更早结束，不会更晚。一个装得下一步之内的音符原样保留：`gate` 说的是重复之间的间隔，没有重复就没有间隔可留。

`rate` 的单位是秒，0.125 是 120 BPM 的十六分音符。这是一个选择，不是读数 —— 名字说了「重复」，没说多快。它落在 `approximate: "name"` 那一戳之下，读的人一眼能看到它是选的。

**名字可以同时问两件事，而第一版让它们互相取消。**「ARP Psycho Bass」说音色是 bass、弹法是琶音。第一版把 `arp` 放进音色表，谁先命中谁决定 —— `bass` 排在前面，于是这个名字出来是一个长音，恰好是它自己说它不是的东西。端到端判据就是这样红掉的。现在演奏法是独立的第二次查找：`RECIPE_HINTS` 回答听起来像什么，`STEP_WORDS` 回答怎么弹，两个答案合进同一个 recipe。只报名不报音的 `ARP Flying Saucer` 仍然有音色，用表里 `arp` 那一行兜底。

位置很重要：展开发生在 `synthesize` 读第一个音符之前。score 不带 `arp` 时每个音符得到一步、值就是它自己声明的 `t` 与 `dur`，所以一百多个已有判据逐样本不变。

`merge_recipe` 因此放行第三个字段。它自己的规则写着「只带 `synth` 会读的 score 级默认值」，`arp` 现在就是其中之一 —— 没有它，「ARP Psycho Bass」被按成一个长音，恰好是这个名字说它不是的东西。

**这一层不懂音乐。**它不读琶音的顺序（up / down / random），不读滑音，不读和弦排列。`pitchEnv` 能表达滑音，但它是音符级的，而 recipe 是 score 级的 —— 让 recipe 给音符级默认值，是和步进不同的一件事。

## 滤波器：第三个问题

音色、演奏法之后，第三个可以被名字回答的是滤波器。它比波形更像一个乐器的身份：两个只差波形的预置听起来还是同一件乐器，而低通开合是 bass 之所以是 bass 的那一半。

**先做滤波器、没做滑音，是因为滑音这个词做不到。**`pitchEnv` 的语义是起手弯音：从低处滑上来，然后停在该在的音高。名字里的 `glide`、`slide`、`porta` 说的是另一件事 —— 从这个音滑到下一个音，那是跨音符的状态，一个音符内的包络表达不了。拿 `pitchEnv` 冒充 glide，就是给一个做不到的事穿上一件读数的外衣。能诚实交给 `pitchEnv` 的词只有 `drop`、`fall`、`dive`，而它们在预置名里更常指段落结构，不指音色，所以这一轮一个都没收。下一节写的是把这三个词收回来的那一轮：拒绝的理由是渲染器没有跨音符的状态，渲染器有了状态，理由就消失了。

词是先数再定的，而且只取整词命中。`hard` 238、`acid` 198、`dark` 143、`soft` 103、`warm` 64、`smooth` 46、`bright` 40。子串会让 `res` 命中 915 次、`dist` 403 次，而它们绝大多数是 `preset`、`distant` 这样的别的词 —— 一个数出来的假词，比一个漏掉的词更难发现。

`FILTER_HINTS` 给 `{type: "lowpass", cutoff, q}`，两个数都是选择，因为名字说的是「暗」，不是 500 Hz。`acid` 排在最前：共振低通就是那个词的全部意思。

三个问题可以同时问。「Acid Bass」是 saw 的 bass 通过一个共振低通，两个答案堆在同一个 recipe 里，谁都不取消谁。只有滤波器词、没有音色词的名字（「Dark」）用 `synth` 自己的默认音色，于是滤波器是这个 recipe 唯一改变的东西。

判据是一对：同一个 `.kbi`，一次通过 `instrument` 播放，一次把 recipe 摊平进 score 播放，两次的样本必须逐字节相同 —— 那是「合并就是合并」；然后把摊平副本里的 filter 删掉再播一次，样本必须不同 —— 那是「滤波器真的进了渲染」。两条一条不带都会允许一个自称有滤波器、实际什么都没做的实现通过。

## 滑音：第一处跨音符的状态

上一节说 `glide`、`slide`、`porta` 做不到，所以一个都没收。那一轮之后渲染器补上了这件事，三个词随之收回 —— 一个词被拒的理由消失时，它就该进来。

它是渲染器里第一件活过一个 voice 的东西，所以三条规则先写下来再写代码。

**记住什么**：前一个音符还没结束时它的音高。判定是「前一个音的终点 ≥ 当前音的开始」，也就是连奏。中间有间隔就是静音，静音不是一个可以滑来的音高，所以那种情况不滑。

**忘掉什么**：滑行窗口一过就忘。窗口之外 `base` 回到音符自己的频率，一个滑过的音与一个没滑的音在滑完之后只差相位。

**怎么走**：音高空间里匀速，不是频率空间。两个差八度的音在中点经过三全音；频率空间的中点会高得多，听起来像一条错误的曲线。

两个细节值得写下来，因为它们是「谁也没想到」的那一类：音符按 onset 稳定排序，同一时刻开始的音保持文档里的顺序，所以和弦不会被排序打乱；步进展开出的每个脉冲继承源音符的滑音起点，于是一个琶音的脉冲不会互相滑 —— 它们本来就是同一个音高，互相滑只会产生一条没有意义的曲线。

它与 `pitchEnv` 并存而不互相取代：`pitchEnv` 是一个倍率，滑音是一个绝对音高，两者相乘。一个「滑上来、再往下坠一点」的音是这两件事叠加，不是二选一。

判据钉住两个端点。前半窗口的零交叉数必须明显少于不滑的版本 —— 起手低了八度，同样时间里过不了那么多次零。滑行结束后同一个窗口的零交叉数必须与不滑的版本相差不超过一，因为相位不同而频率相同，这是「滑完就忘」能被数出来的样子。

名字表给三个时间：`glide` 0.08、`slide` 0.10、`porta` 0.15。三个数都是选择，`porta` 最慢是因为 portamento 这个词本身指一条听得出来的滑行。

## 两个容器说同一套词

`.kbi` 的 recipe 现在能说五件事，`.kbs` 的 `instruments[part]` 只能说明件（`wave`、`adsr`，加上 `gain`、`pan`、`sampler`）。两边都声称共享一套词表，而其中三个词的拼法不同 —— 一个声部想说自己过了低通，没有地方写。

这跟「一个字段的含义在两个生产者之间不同就该搬家」是同一条规则的另一面：那条说的是含义不同，这条说的是**同一个词在一个容器里有、在另一个容器里没有**。

改法是把三个词放进 part，并且让它走与 synth 相同的两级：part 自己声明的赢，没声明就用 score 的。判据钉住这个等价 —— 一个 score 上写 `filter`，与一个 part 上写同一个 `filter`，渲染出的左声道逐样本相同。

**校验只到形状。**part 层只检查 `filter`、`arp`、`glide` 是不是对象（`null` 等于没写），里面的数字交给 synth 在渲染时校验。理由是把 `filter` 的 cutoff、slope、q 规则抄到第二个地方，就是两个读者开始互相分歧的方式；而 synth 已经是这套规则唯一的 owner。

**收据里不加这三个。**lane 的 `instrument` 仍然是 `{wave, adsr, gain, pan}` 四个字段：那四个总是存在、总是同义，而这三件是可选的层，唯一的证明是样本 —— 判据比较「带它」与「不带它」渲染出的东西，而不是读回一个字段。

**这条判据第一次跑是红的，而它红出的东西比这一轮的题目更深。**JS 的 `synth.mjs` 里根本没有 `arp` 与 `glide` —— 那两样是三、四轮之前落在 Rust 的 `synth.rs` 里的，落得很干净，也有它们自己的判据，只是那些判据全都通过二进制跑。而 `.kbs` 的 lane 渲染走的是 JS。于是一个声部声明了步进，渲染时被静默吞掉，而声明它的文档看起来完全正常。

这是「两个引擎必须说同一句话」这条规则第一次真正咬到人，而它咬中的地方是判据的覆盖面，不是判据的严格度。补法是把四个函数按 Rust 的句子一句一句搬过去（`parseArp`、`parseGlide`、`arpSteps`、`glideSources`）加上渲染循环里那个 `base` 分支。搬完之后跨引擎判据自动覆盖它们，那才是这条规则本来要防的事。

一条判据同时钉住三件事：同一个 part，分别加 `filter`、加 `arp`、加 `glide`，左声道必须都与不加时不同。少任何一条，都会让一个「接受这个字段、然后在渲染时忽略它」的实现通过 —— 那正是这套词表存在的理由要防的事。 (￣ω￣)

## 下一步

参数层现在能声明了，但还没有消费者：`mix.mjs` 的 `implementedEffectKinds` 仍是空的。顺序是先把 send bus 接上（一个 reverb、一个 delay 挂到总线上），参数用这里的声明，然后 `assertRenderable` 才放行。
