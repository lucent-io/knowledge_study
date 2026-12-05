# 双版本模型发布：怎样证明这次请求真的打到了 B？

**本节做什么：**在自己的 Mac 上启动一个真实的本地语言模型，保留基线 A，注册候选 B，使同一个问题能指定打到 A 或 B。然后切一次默认版本、回退一次、制造一次候选加载失败。完成标准不是看见两个版本名，而是**路由身份、制品指纹、真实输出和失败行为**都对得上。预留约 30–45 分钟；首次安装和下载时间另算。

## 1. 先分清两种“版本”

**模型制品**是权重、分词器、配置等实际文件。**服务发布**是“用哪份制品、用哪套运行时、按什么规则对外服务”的组合。这台 16 GB Mac 的默认练习只把一份 4 bit 量化权重载入内存，发布 A 允许最多生成 128 个 token，B 允许最多 96 个；其他变量保持一致。它们是真实的**配置发布版本**，不是两个训练出来的 checkpoint，也不是两套隔离的 Pod。

为什么先做这个简化？如果只改上限，那么 A、B 都答出同一个答案，并不说明路由无效。反而可以做一个能证伪的预测：短请求两者都成功，但请求“最多 97 个 token”应当只被 B 拒绝。后面可以用第二份本地模型测试真正的权重变更。

![同一服务里，A、B 两个发布配置使用同一份本地模型](assets/llm-release/releases.png)

[可编辑 SVG](assets/llm-release/releases.svg)。这是实验的真实逻辑边界，不代表两个发布有独立显存、工作队列或故障隔离。

## 2. 终端一：选择运行环境，启动服务

需要 Apple Silicon、可运行 MLX 的 macOS、约 2.2 GiB 的模型文件，以及足够内存容纳权重、KV cache 和运行时。实验不是远程 API 调用，不需要密钥，不把提问发到云端。每次启动会读取文件计算摘要并做短推理；第一次相对慢。**在仓库根目录运行所有命令。**

这台电脑已经有可运行的解释器和固定版本的模型缓存。首选下面这条，不用重新安装或下载：

```bash
cd "$HOME/Documents/knowledge_study"  # 已在仓库根目录可跳过；其他位置请换成自己的路径
LAB_PY="$PWD/../machine_study/.venv/bin/python"
HF_HUB_OFFLINE=1 "$LAB_PY" examples/llm_release_lab/server.py
```

如果换了一台 Apple Silicon Mac，没有上面的解释器，先进入自己的仓库目录。以下是**另一条路径**（需要 uv；会安装依赖、显式下载模型；已缓存时不重复取权重）。缓存指向精确 revision，不是滚动的 main：

```bash
uv venv --python 3.14 .venv/llm-lab
uv pip install --python .venv/llm-lab/bin/python -r examples/llm_release_lab/requirements-mlx.txt
.venv/llm-lab/bin/hf download mlx-community/Qwen3-4B-Instruct-2507-4bit --revision 50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b
LAB_PY=.venv/llm-lab/bin/python
HF_HUB_OFFLINE=1 "$LAB_PY" examples/llm_release_lab/server.py
```

看到 `READY http://127.0.0.1:18765 releases=['A', 'B']` 后保持这个终端运行。默认不开公网端口。没有可用快照时脚本会退出，不会默默下载或改用模拟器；这不是为 Linux/CUDA 编写的推理后端。安装与模型说明：[MLX-LM 上游](https://github.com/ml-explore/mlx-lm) · [本实验固定的模型快照](https://huggingface.co/mlx-community/Qwen3-4B-Instruct-2507-4bit/tree/50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b)。

## 3. 终端二：发两次真请求，验明身份

```bash
cd "$HOME/Documents/knowledge_study"  # 其他位置请换成自己的仓库路径
API=http://127.0.0.1:18765
curl -fsS "$API/healthz"
curl -fsS "$API/releases" | python3 -m json.tool
for r in A B; do
  curl -fsSN "$API/generate" -H 'Content-Type: application/json' \
    -d "{\"release\":\"$r\",\"prompt\":\"Only output the number: 17+25=\",\"max_tokens\":12}"
done
```

**先看清单。** `/releases` 中 A 和 B 的 `weights_and_tokenizer_sha256` 应相同；它来自所选制品文件的实际字节。两份发布的 `fingerprint` 应不同：它还涵盖发布名、生成上限、系统提示词、采样方式、输入限制和主要运行库版本。它不是签名、镜像摘要或供应链证明。服务不是把客户端传来的字符串照抄进响应，而是从已注册的发布配置选运行参数和后端，再从那份配置取标识。

**再看一个响应。** 每行是一个完整 JSON 事件，不是一行一个汉字。首行 `meta` 和末行 `done` 的身份应相同，且等于清单里的发布。中间 `token` 是引擎产生的逐 token 事件，不按空格拆文本。本地用上述固定模型实跑，两边输出片段都是 `"4"`、`"2"`、`""`；末行 `finish_reason=stop`，提示 33 token、生成 3 token。最后的空文本是结束 token；分词器也可能先缓冲文本，因此**事件数、字数、首个可见字符不是一个概念**。这组数字是本次观察，不拿它当所有模型的金样。

**用一次反例检验 B 的规则。** 以下请求故意不加 curl 的 `-f`，这样看得到错误体和状态码：

```bash
for r in A B missing; do
  curl -sS -w '\nHTTP %{http_code}\n' "$API/generate" -H 'Content-Type: application/json' \
    -d "{\"release\":\"$r\",\"prompt\":\"Only output OK.\",\"max_tokens\":97}"
done
```

预期 A 可正常结束（97 是上限，不是强制生成长度）；B 因上限 96 返回 **400**；未知版本返回 **404**，绝不改打 A。若输入实际编码超过 4096 token，会在推理工作线程返回流内 `error`，此时外层 HTTP 可能已是 200；**一个完整成功请求必须有对应版本的 `done`**。

## 4. 切默认路由，再用请求证明真的回来了

```bash
for r in B A; do
  curl -fsS "$API/default" -H 'Content-Type: application/json' -d "{\"release\":\"$r\"}"
  curl -fsSN "$API/generate" -H 'Content-Type: application/json' \
    -d '{"prompt":"Only output OK.","max_tokens":6}'
done
```

第二个请求特意**不写 release**。第一次应在 `done` 看到 B，第二次看到 A。在一次调用开始时，服务会保存选中的发布配置；已经在生成的流不跟着切换。这里回退的是**单进程内默认指针**，A 仍在内存。不能据此声称集群旧版一定有容量，或者已经传给用户的 token 可以撤回。想一次跑完机器断言，可用标准库脚本（会短暂切默认版本，结束时还原）：

```bash
python3 examples/llm_release_lab/test_server.py
```

预期最后一行以 `PASS:` 开头。**要继续做[第 02 节推理压测](LLM平台_02_推理压测与首字延迟.md)，此时保持 A、B 均就绪，先不要关服务。**

## 5. 压测之后做故障演练：候选制品不完整，基线能否服务？

先在终端一按 **Ctrl-C** 停掉刚才自己启动的服务，不要同时把两套 4B 权重加载进 16 GB 机器。保持在仓库根目录，用同一解释器重启；一个新建的空目录代表“发布到了不存在的权重”，不破坏真实缓存：

```bash
EMPTY_CANDIDATE=$(mktemp -d)
HF_HUB_OFFLINE=1 "$LAB_PY" examples/llm_release_lab/server.py --candidate-model-dir "$EMPTY_CANDIDATE"
```

这次启动应只列 A。回到终端二：

```bash
curl -fsS "$API/releases" | python3 -m json.tool
python3 examples/llm_release_lab/test_server.py --expect-rejected
```

应看到三件事：`rejected.B` 有缺制品文件的错误；把默认切到 B 得 **404**；A 仍能返回完整的真实输出。这里验证的是**启动时逐份准入**，不是热更新失败时原进程无损切换。回到正常实验：终端一 Ctrl-C，再不带 `--candidate-model-dir` 运行第 2 节的启动命令。结束所有练习时 Ctrl-C；新建的空目录可选用 `rmdir "$EMPTY_CANDIDATE"` 清理，模型缓存不需要删除。

如果你有足够内存、另一个可用的**本地 MLX 文本对话模型**，也可把 `--candidate-model-dir` 指向那份实际快照；服务将分别加载权重和分词器，分别做就绪探针。此时制品摘要也应不同。别拿不同权重、不同请求长度、不同生成预算的一次耗时差，直接推出“新版更快”。

**本次真实复跑记录**：默认 A、B 的发布指纹前 12 位分别为 `9ff6e2ffba41`、`e71b1ce8f580`，默认路由 B → A 两轮都返回了目标身份；空目录作为 B 时，清单给出 `incomplete model`，切换 B 得到 404，未点名的请求仍由 A 回答 `42`。两条 `test_server.py` 命令均通过。这是同机同权重配置发布和缺件拦截的结果，不是独立双集群高可用测试。

## 6. 排查与验收

| 你看到什么 | 先查什么 |
| --- | --- |
| 连接被拒绝，或读到完全不一样的健康响应 | 等终端一打印本次启动的 READY；查看前台异常。端口被其他程序用时，不要结束其他服务；两端都改到未占用端口，启动用 `--port`。 |
| 服务说找不到模型、或内存压力很大 | 对照固定 revision 查离线缓存；模型在其他目录时用 `--model-dir`。先用一份权重共享的默认路线。这里不测大模型可部署的最大上下文。 |
| A、B 输出一样 | 同权重、同提示、贪心解码时属预期；回到 97 token 的反例，用指纹与状态码验版本。 |
| 请求越多 TTFT 越长 | 本实验**单推理工作线程、请求串行、最多 16 个已接纳任务**，无连续批处理。超过上限返回 429；排队与模型执行的耗时不能混为一谈。 |

交付自己的证据：记下 A、B 各一个指纹、一次显式请求的实际 token 数、一次候选被拒绝时 A 的输出。能解释“配置可以回滚，但不等于生产容量已恢复”，再进[压测实验](LLM平台_02_推理压测与首字延迟.md)和[容量回滚](LLM平台_06_发布就绪与容量回滚.md)。[实验源码](examples/llm_release_lab/server.py) · [返回学习计划](LLM平台_00_能力学习计划.md)。

## 7. 对照源码：是在哪一刻绑定版本的？

在 [server.py](examples/llm_release_lab/server.py) 里沿三个位置走一遍。

1. **注册前。** `Engine.__init__` 把路径解析到物理目录；`loaded[path]` 只加载一次制品，A 和 B 则各自执行一次短探针。只有检查通过，才写入 `backends[key]` 与 `releases[key]`。若候选抛异常，记录在 `rejected`；若基线抛异常，没有安全默认版本，进程不能宣布 READY。注意本实验是**启动后提供一份就绪表**，不是多进程原子发布协议。
2. **入队前。** `Handler.do_POST` 优先取请求写明的版本，否则读当时的默认；查表得到具体 `spec` 并校验该版的预算，再把 `spec` 传入单工作线程。默认指针之后切成 B，先前排队的 A 不会重新查默认而漂到 B。这靠的是本实现注册表创建后不再修改；如果生产支持原地改配置，就要换成不可变快照或代际，而不能只保存一个可变字典引用。
3. **执行和验收时。** `Engine.run` 用 `spec["release"]` 找到后端，`meta/done` 标同一指纹。客户端除核对字段，还要用服务行为独立检验：例如 B 收到 97 token 预算必须拒绝。硬编码“我就是 B”的响应也能通过单一标签检查；即使元数据正确，也不能仅靠它证明某条指令确实在指定 GPU 执行。

**离线做一个错路由反例**（无需启动服务）：从留存的真机样本取出一个 B 的成功请求；只在内存里把响应指纹换成 A 的，保持请求仍声称 B，并不修改原始 JSON。

```bash
python3 examples/llm_release_lab/release_research.py identity
```

预期先显示本轮成功请求 12/12 与清单吻合，再显示反例 `REJECT`。此探针检查历史数据内部一致性；它不会重新获取运行中的模型，更不是另一次推理验收。

## 从文件到能接请求的实例，中间发生了什么？

拿到 [03 制品清单](LLM平台_03_模型制品与发布指纹.md) 后，发布控制面知道“要跑什么”，但还没有任何实例证明“跑得起来”。沿 [MLX-LM v0.31.3 的普通加载路径](https://github.com/ml-explore/mlx-lm/blob/v0.31.3/mlx_lm/utils.py)看这两步：入口 `load` 调用 `load_model`；后者读配置、枚举 `model*.safetensors` 并按键收集权重，构造匹配架构，按需转换权重键和量化模块，调用 `model.load_weights(..., strict=strict)`。默认非 lazy 路径还执行 `mx.eval(model.parameters())`，之后 `load` 加载分词器；普通 `load_model` 的 glob 并不是逐项校验索引文件的 `weight_map`。严格加载、文件清单校验与真正执行一次预测是三个不同动作。

本实验的 worker 随后用**该版本自己的分词器**套聊天模板，用它的后端运行 `Reply OK.`、`max_tokens=1` 的真实短推理。判断条件是生成器给出了结果且最后一步的生成 token 计数为 1；**不是**断言文本等于 “OK”，也不是第 10 篇的业务质量验收。形状错可能在加载阶段就被拒；若模板错但仍能形成合法 token，短探针完全可能成功，必须用固定输入 ID 的回归或目标任务判分再发现它。默认 A/B 复用模型参数，不会在每次改默认路由时重新加载或编译整份权重。

在多副本平台上，建议 worker 将 `实例身份、启动代次、实际发布指纹、就绪探针结果` 一起交给路由层，路由层只接纳与期望发布相符的**当前**代次。反例：Pod P 上一代为 B，重启后实际上装了 A；旧探针的“P 已就绪”姗姗来迟，按地址或 Pod 名去重便可能把 A 接进 B 的池。按实例代次和指纹拒绝这张迟到回执，等新实例重新验收。这个多副本契约是工程设计；本机脚本只验证单进程就绪、点名和切默认，不实现集群注册中心。

## 切到 B 后仍有人说“没答生效日期”，先查哪条请求？

在[贯穿案例](LLM平台_全生命周期实战.md)中，`case-17` 是一次规则问答漏答日期。假设请求 R1 在 10:00:00 被入口绑定到 A，10:00:01 默认路由切到 B，10:00:03 用户才看完 R1。此时 R1 的整条响应都来自 A 是**正确行为**；按响应结束时间把它算给 B，会把历史问题错误归因给新发布。反过来，若已观测到某个入口加载了新规则，此后新建、未显式点名的请求仍命中 A，才应查规则传播、粘滞或旁路调用，不能用“旧流没排空”解释。

操作时把同一个请求的三样证据对上：入口决定的目标与规则代际、worker 实际返回的发布指纹，以及最终送进模型的片段和它们的版本。前两项相符，仍不代表检索给过生效日期。若日期没有进入最终上下文，先修证据链；若证据已给足，再固定上下文做 A/B [配对评测](LLM平台_10_模型离线评测与上线门禁.md)。两种失败都应保留在端到端评测里，但只有后者能单独检验生成侧是否改好。路由代际和业务证据是案例需要的生产观测项，不是本节服务已有的字段。

## 自测

1. **A、B 都输出 42，为什么不能据此判断错路由？** 同制品、同提示、同采样且都未触及不同上限时，结果相同属正常。检查请求绑定的指纹，再用 97 token 预算触发 A/B 有区别的规则。
2. **默认 A 的请求已入队但还没执行，此刻改默认 B，会用谁？** 当前代码会用 A；在查表并提交任务时就绑定了 A 的 `spec`。重新发出的未指定请求才用 B。
3. **B 短探针成功，能立即向它开放全部长请求吗？** 不能。探针只证明这套制品能生成一个 token；还没验证长上下文显存、真实业务质量、同等流量下排队或基线回切容量。每一项需要自己的门槛和证据。
