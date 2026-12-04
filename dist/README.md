KID 的产出目录
====================================================================

这一份是什么
--------------------------------------------------------------------

  这里是 KID 跑出来的东西，不是 KID 本身。它有 246,920,199 字节，
  而整个目录都在 .gitignore 里 —— 每一个字节都能从仓库里被跟踪的源重建出来，
  所以它不该进 git 历史。

  分成三块：曲子、带曲子的 exe、两个 Linux 二进制。

aegirine/ —— 曲子
--------------------------------------------------------------------

  Aegirine，150 BPM、256 小节、412.78 秒。

    aegirine.wav            72,814,436   44.1 kHz、16 位、立体声，就是这首
    aegirine-roundtrip.wav  72,814,436   同一份音频回读后再渲染一遍，用来对账
    aegirine.kpb            25,708,408   封好的包，AES-256-GCM 装着上面那份音频
    aegirine.kba            18,310,276   音频的无损容器
    aegirine.kbb               210,574   六个鼓音色烘成的采样库
    aegirine.kbs               755,054   谱面：八个声部、9,699 个音
    aegirine.kbm                 1,888   混音：13 条轨、4 条总线、主增益 0.78
    aegirine.kbv                   152   视图：88 条通道、四色调色板
    aegirine.kbw                 2,755   波形包络（284,431 帧一桶）
    report.json                  7,312   这一次构建的读数

  四个容器（kbs、kbm、kbv、kbw）在 design/aegirine/ 里另有一份，
  那一份是被 git 跟踪的，是这首曲子能重来的根据。这里这一份是这次构建
  落下来的产物；两边内容一样，但只有 design/ 那份会进版本。

  重跑：

    node tools/aegirine-build.mjs

  它会读到 D:/LM4Mark2 下的 LM4 鼓组（那是唯一留在仓库外的输入）、
  烘鼓、合成、混音、封包、再跑一遍回读验证，全部落回这个目录。
  想换输出位置就设 KOHANE_aegirine_OUT。

  采样本身不放在这里：构建时从 D:/LM4Mark2 读，读完不留副本。
  上一次的副本在 DaShaoHuo/cache/tmp/aegirine-kits，那是临时区，可以删。

kohane-embed.exe —— 带曲子的那个 exe
--------------------------------------------------------------------

  28,082,252 字节。整个 aegirine.kpb 被 include_bytes 塞进可执行文件里，
  所以它不需要旁边有文件就能自证：跑起来会打字节数、sha256、marker、
  version 和 sealed。它读出来的 sha256 与 aegirine/aegirine.kpb 是同一个。

  注意：这一份是某一时刻从 rust/embed/target/release/ 拷过来的。
  重跑 cargo build 之后，target 里那份会更新，这一份还是旧的 ——
  想让它跟上就再拷一次。它属于「交付物快照」，不是构建输出本身。

linux/ —— 两个 Linux 二进制
--------------------------------------------------------------------

    kohane-decoder          1,874,128   ELF 64-bit LSB pie, static-pie linked
    kohane-embed           26,338,528   同一个 ELF 形状，带着 25 MB 的 payload

  交叉编译出来的，不是在那台机器上编的。三个值：

    rustup target add x86_64-unknown-linux-musl
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=<GNU 工具链里的 rust-lld>
    cargo build --release --target x86_64-unknown-linux-musl

  两个都在这台机器的 Nyarch 实例里真的跑过：decoder 打 usage、答 capabilities、
  读得懂 aegirine.kbb；embed 打的五个值与 Windows 那个 exe 一字不差。
  详细读数在 design/LINUX.txt。

  这里没有 kid-plugin-host 和 kohane-fl-host：前者卡在 -ldl 与 -lxcb
  （musl 静态链接按构造拿不到 glibc 侧的库，这个 crate 要发行版自己的工具链），
  后者的链接行里有 -lkernel32 与 -luser32，源码直接调 Win32。
