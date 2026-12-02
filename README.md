# kohane-index-desuno（KID）

![Licence: CZGD·PL-1.1](https://img.shields.io/badge/licence-CZGD%C2%B7PL--1.0-c0392b)

> **kohane-index-desuno（KID）是一个对 LLM/API 友好的独立软件**：一台跨 harness 的文件与知识索引引擎——
> 把「这是什么文件」「这台机器有什么能力」「以前记过什么」收进同一个库，让任何宿主（MCP 客户端、
> 命令行、DSH、桌面壳）都问同一套逻辑。它的记忆与索引血统来自 mim（mega-index-map），但定位早已独立。
>
> 全部 17 个工具都是 schema 化的 JSON 面，LLM 不经人转述就能直接调用；规划覆盖作编混（KPB）、
> 借力渲染、桌面工作站等很广的功能面——**集成度是设计目标，不是现状边界**。
>
> 核心是**纯 Node**（无框架依赖），因此它能被任何宿主复用；外壳与它之间只经由一层很薄的本地桥。

本仓库是**工作区**，不是一个包。交付的包在 `kohane-index-desuno/`；壳、工具与研究笔记各在其位。

---

## 1. 目录地图

| 路径 | 角色 |
|---|---|
| `kohane-index-desuno/` | **交付包**：引擎核心 + MCP 服务 + CLI（唯一要发布的东西） |
| `tools/` | **检查器族**：不变量与契约的自动化核对（不随包发布） |
| `workstation/` | **WinUI 桌面壳**（集成工作站），经本地 HTTP 桥接使用引擎 |
| `research/` (local, not published) | **本地工作笔记与证据**：设计稿、调研记录。不随仓库发布 |
| `kohane!!!/` | **persona 美术**：立绘与表情素材 |
| the local task list (not published) | 待办与当前基线 |
| `.isolation.local.json` | 与兄弟项目（只读参考源）的隔离声明 |

## 2. 三件产品

| # | 产品 | 形态 | 现状 |
|---|---|---|---|
| ① | **独立引擎** | 独立软件：17 工具全 schema 化，MCP + CLI 双入口，任何 LLM/harness 直接调用；DSH 插件只是入口之一 | **已成型** |
| ② | **DIY 索引平台** | 自己的索引/图鉴工作台（可封装、可编排） | **已并入工作站右栏**（图鉴 + 能力目录双视图） |
| ③ | **即刻文件分析** | 拖入即读的即时分析（DiskInfo 式信息密度） | **已并入工作站左栏**（状态框 + 两栏属性表） |

②③ 按最初规划合并为一个桌面工作站 `workstation/`：**编译可复现、窗口已验证、读→录→查闭环有照片为证**。

## 3. 两层能力模型

KID 是独立软件，不依赖任何第三方插件或宿主：它对「能力」有自己的**词表**，对「本机谁提供它」只留一张**本地挂接表**。

```
能力层（随包发布）      Kohane Bassline + 功能词        ← 结果里不出现任何厂商名
本地挂接层（不发布）    $DSH_HOME/library/plugins.local.json  ← 只在 op=provenance 时才显示
```

能力目录随本机而变，不写死一个数字：`library_plugin op=list` 报这台机器的条目与挂接数。

## 4. 立刻上手

```bash
# 引擎（任选其一）
node kohane-index-desuno/cli/index.mjs                      # 打印用法与工具清单
node kohane-index-desuno/cli/index.mjs sniff <某个文件>      # 立刻识读
node kohane-index-desuno/mcp/index.mjs                      # 作为 MCP stdio 服务

# 桌面工作站（先起桥，再开壳）
node workstation/engine-bridge/server.mjs                   # http://127.0.0.1:8787
workstation/build.ps1                                       # 构建（自动找 VS 的 MSBuild）
```

## 5. 验证：跑得动的才算数

```bash
cd kohane-index-desuno
npm run verify      # = npm run check + npm run selfcheck
```

| 检查 | 证明什么 |
|---|---|
| `check-unicode` | 交付文件都是合法 UTF-8：**任何文字都行，破损不行**（无替换字符、无孤立代理项、无 BOM、无杂控制字符、无回车） |
| `check-consistency` | 文档与分派一致：README/CLI 的工具清单 == 注册表，op 面自洽，无网络调用，库保持安静 |
| `check-portability` | 平台分支各有对应实现（不是只在 Windows 上能跑） |
| `check-isolation` | 交付包不引用兄弟项目、不带厂商品牌 |
| `check-contract` | 每个工具名副其实：键集关闭、op 面自洽、**未知 op 必被拒绝**、只读探针必能应答 |
| `selfcheck` | 端到端回归（签名识别、探测、分析器、库不变式、加密、能力目录、索引对账、会话读取、宿主生成、工具候选机制、FLAC 编码与独立走链、注册机音乐合成、MIDI 读谱、SoundFont 读表、FL 预置读头、kohane 格式族视图、KPB 束面、KPB 内容物自证、KPB 混音与分轨渲染、KPB 声容器与库转换、单件音色与预置抽取、采样容器探明、OPNA 借力渲染、LM4 鼓组索引、Rust 交叉验证） |

当前基线：**17 工具 · 113 签名 · 七道检查全绿**。断言数每轮都在变，所以这里不写死它——跑 `npm run selfcheck` 看当下那一个。

## 6. 桌面工作站

`workstation/` 是一台 WinUI 3 工作站：**左「即刻分析」**（DiskInfo 式信息密度：状态框、大号读数、两栏属性表）、
**右「图鉴 / 能力」**（索引与能力目录双视图）。视觉主题取自 persona 立绘——
纸白底、正红描边、茶色墨字、藏青表头；**她的表情随文件状态变**（常态 9 张 / 卍解 6 张）。

构建与运行的坑、自检钩子、桥接的库归属，都写在 `workstation/README.md` 里。

## 7. 路线

- **当前**：把本体收干净——顶层文档（本文）、发布元数据、安装验证、CI、契约与不变量已就位
- **下一步**：the local task list (not published) 里的未结项（工作区状态能力的界面深化、能力目录的个人化、发布环节）
- **规划中的追加能力**：**KPB（Kohane Processing Bundle）**——作编混作为 KID 的**封存式 DLC**：
  单独下载、装上生效、卸下复原，**离开 KID 打不开**；内部一律 kohane 自己的容器
  （`.kbb/.kbi/.kba/.kbs/.kbm/.kbw/.kbv`，体积窗口 800 MB–2 GB）。详见
  `the local design notes (kept outside the published tree)`。

- **CZGD·PL-1.1**（チーズ牛丼パブリックライセンス）· See [LICENSE](LICENSE).

**CZGD·PL-1.1**（チーズ牛丼パブリックライセンス / Cheese Gyudon Public Licence）——见仓库根的 `LICENSE`。

名字是有意的，理由写在协议前言里；权利**不限用途、不限人群、不分商业与否**，并额外许可同人、二次创作与音MAD／手书／DTM。
