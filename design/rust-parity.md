# Rust 与 JS 的采样对齐（law 9 的判据）

`rust/decoders/Cargo.toml` 写着这条规矩：

> encoders rewritten in Rust must be byte-exact with the JS originals, cross-checked by the existing JS walkers (law 9)

`synth.rs` 的开头把这个判据收窄了一句：

> the non-sine waves render bit-identical and the sine wave differs only by libm's last digit

这两句话要一起读，否则「byte-exact」会被读成「连 sin 都要逐位相同」——那件事在跨 libm 的条件下做不到，写进契约就是写了一条守不住的规则。

## 实测

工具：`D:/DaShaoHuo/cache/tmp/synth-crosscheck.mjs`（按波形分组比 MD5 与 `--dump` 的原始 f64）。

七个用例，每个都是同一份 score 同时喂给 JS 与 Rust：

| 用例 | 帧数 | MD5 | 逐样本差异 | 16 bit 后差异 |
| --- | --- | --- | --- | --- |
| sine | 39691 | 不同 | 889 / 39691（2.2%） | 0 |
| square | 39691 | 相同 | 0 | 0 |
| saw | 39691 | 相同 | 0 | 0 |
| triangle | 39691 | 相同 | 0 | 0 |
| noise | 39691 | 相同 | 0 | 0 |
| mixed（五种同发） | 15435 | 不同 | 120 / 15435（0.8%） | 0 |
| default-square（不给 wave） | 19845 | 相同 | 0 | 0 |

sine 与 mixed 的差异全部来自 `sin()`：

- 最大绝对差 **2.220446e-16**，正好是 f64 在 1.0 附近的 ULP（2^-52）
- 最大相对差 5.7e-15
- 差异样本占 2.2%（sine）与 0.8%（mixed）
- **量化到 16 bit 之后，差异样本数 0，最大 LSB 差 0**

2.22e-16 相对一个 16 bit LSB（1/32768 = 3.05e-5）是七万亿分之一。WAV 写出器再往下压 16 bit，这条差异在第 12 位上就已经消失。

## 结论

判据应当写成两层：

**采样层**：除 sine 外的波形与 JS 逐位相同。sine 允许 1 ULP 的差，来源是 libm 的 `sin()` 实现不同，不是语义分歧。

**输出层**：16 bit 量化后逐位相同。这是可以强求的那一条，也是真正影响成品的判据。

把「16 bit 无损」写成验收标准，比「byte-exact」诚实：前者是这条链实际保证的东西，后者只在前四个波形上成立，而 sine 恰好是 COLOUR 表里用得最多的波形之一（recorder、choir、bell、contrabass、acoustic bass 都是 sine）。

## 改了哪里

`rust/decoders/src/main.rs` 的 `cmd_synth` 加了 `--dump <samples.f64>`：

```
kohane-decoder synth <score.json> [--dump <samples.f64>]
```

理由是收据里的 `samplesMd5` 只能回答「是否相同」，回答不了「差多少」。而「差一个 ULP」和「差一个包络边界」在哈希面前是同一句话。有了原始样本，差值才量得出来。

## 混音层：五个用例全部逐位相同

`mix.rs` 与 `mix.mjs` 用同样的方法对了一遍：同一批 stems、同一个 mix 文档，比两边 f32 样本向量的摘要。

| 用例 | 帧数 | 样本数 | 摘要 |
| --- | --- | --- | --- |
| 两条 master | 2000 | 4000 | 相同 |
| 一条总线（gain 0.5） | 2000 | 4000 | 相同 |
| master 增益 0.37 | 1500 | 3000 | 相同 |
| stem 帧数不等 | 2000 | 4000 | 相同 |
| 八条 stem、两条总线 | 3000 | 6000 | 相同 |

**五个全部逐位相同**，用不上「16 bit 无损」那个退路。原因是混音层只有加法、乘法与取最大值，没有 `sin()` / `powf()` 这类依赖 libm 的函数 —— `pan_coeffs` 里确实有三角函数，但它不在 `mix_stems` 的路径上，pan 是在渲染链上层施加的。

`mix.rs` 顶部那句 "bit-identical, not just close" 现在有证据了。

## f32 截断点已经确定

`render-song.mjs:119` 的 `Float32Array.from(rendered.samples)`，紧接在 `synthesize` 之后、低通之前。Rust 端的 `Vec<f64>` 一进 JS 就掉到 f32，之后整条链都在 f32 上跑。

这对还没下沉的四步是个好消息：一阶低通、等功率声像、声道间延迟、按小节插值的自动化，它们要以 f32 级对齐，比合成层容易 —— 合成层那个 1 ULP 的 `f64` 差异，正是被这一次截断吃掉的。

## 复现

```
$env:RUSTUP_HOME='D:\DaShaoHuo\toolchains\rustup'
$env:CARGO_HOME='D:\DaShaoHuo\toolchains\cargo'
& 'D:\DaShaoHuo\toolchains\cargo\bin\cargo.exe' build --release --manifest-path 'D:\kohane-index-desuno\rust\decoders\Cargo.toml'
node D:\DaShaoHuo\cache\tmp\synth-crosscheck.mjs
node D:\DaShaoHuo\cache\tmp\synth-diff.mjs
node D:\DaShaoHuo\cache\tmp\mix-crosscheck.mjs
```
