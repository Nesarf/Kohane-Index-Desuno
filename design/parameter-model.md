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

## 下一步

参数层现在能声明了，但还没有消费者：`mix.mjs` 的 `implementedEffectKinds` 仍是空的。顺序是先把 send bus 接上（一个 reverb、一个 delay 挂到总线上），参数用这里的声明，然后 `assertRenderable` 才放行。
