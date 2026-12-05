# 用户在等第一个 token，还是在等后面的 token？

**这节要学会：** 把一次“模型答得慢”拆成能验证的假设。约 25 分钟。先读[推理压测](LLM平台_02_推理压测与首字延迟.md)，再把这里的判断用在自己的结果上。

模型接到提示词后先处理已有上下文（**prefill**），利用其输出计算第一个生成 token；随后在已有状态上一步步生成后续 token（**decode**）。这是对本地自回归实验的简化。实际服务还会排队、编码和传输；第一个 token 到达客户端的时间绝不是单独一次 GPU prefill 内核耗时。

![一次请求从发出到连续收到三个 token 的计时位置](assets/llm-release/timing.png)

[编辑原图 SVG](assets/llm-release/timing.svg)。TTFT 从请求发出算起；第一个 token 到最后一个 token 的间隔不含 TTFT。图中省略网络分段，箭头不表示各阶段等长。

## 为什么第一个输出不需要把提示再跑一遍？

先忽略排队，只看普通因果语言模型的一条序列。把三个输入 ID 记作 `[p0,p1,p2]`，词表大小 V。处理完这三个位置后，各层 K/V 已覆盖位置 0–2；最后一个输入位置的 logits 是一个 V 维向量，回答“接下来哪个 token 可能出现”。从这个向量采样得到首个输出 `y0`。注意：**选出了 y0，不等于模型已经计算了 y0 在每一层的 K/V**。为了得到 `y1`，把 `y0` 作为位置 3 的输入，并让各层引用先前三个位置的缓存；追加后长度才是 4。不把 0–2 重喂，也不能忘掉它们。没有缓存时重算四个位置也能得到同一条件分布，只是做了重复工作。停止 token 或预算耗尽时是否真的执行下一步，则看实现。

做一个十几行的等价性检查。使用第 01 篇选定的 MLX 解释器。`Model` 是真实 Qwen3 模型类，下面**随机初始化一层极小网络**，不读取 4B 权重、不测语义质量，也不把两种执行次序要求成逐 bit 相等：

```bash
LAB_PY="${LAB_PY:-.venv/llm-lab/bin/python}"
if [ ! -x "$LAB_PY" ]; then LAB_PY="$PWD/../machine_study/.venv/bin/python"; fi
"$LAB_PY" - <<'PY'
import mlx.core as mx
from mlx_lm.models.qwen3 import Model, ModelArgs
from mlx_lm.models.cache import make_prompt_cache
mx.random.seed(17)
m = Model(ModelArgs(model_type="qwen3", hidden_size=32, num_hidden_layers=1,
    intermediate_size=64, num_attention_heads=4, num_key_value_heads=2, head_dim=8,
    vocab_size=32, rms_norm_eps=1e-6, max_position_embeddings=64,
    rope_theta=10000., tie_word_embeddings=True))
m.eval()
c = make_prompt_cache(m)
p = mx.array([[2, 5, 3]])
first = m(p, cache=c)
y = mx.argmax(first[:, -1, :], axis=-1)[:, None]
print("prefill:", first.shape, "cache:", c[0].offset)
step = m(y, cache=c)[:, -1, :]
full = m(mx.concatenate([p, y], axis=1))[:, -1, :]
error = mx.max(mx.abs(step - full)).item()
print("next:", step.shape, "cache:", c[0].offset, "max diff:", error)
assert c[0].offset == 4 and error < 1e-4
PY
```

本机结果是 `(1,3,32) / 3 → (1,32) / 4`，增量和整段重算的最后一行 logits 最大绝对差约 `9.54e-7`；比较的是全部 32 个分数，不只是贪心选择碰巧相同。[Qwen3 的 Attention](https://github.com/ml-explore/mlx-lm/blob/v0.31.3/mlx_lm/models/qwen3.py)对 Q、K 按现有 offset 应用位置旋转，随后更新 K/V，再用当前 Q 与有效缓存计算注意力。若实现跨执行器交接，decode 侧要拿到**同一请求、同一模型/适配器和上下文**的逐层 K/V、有效位置，以及已选的 token；只传 UTF-8 文本或令缓存 offset 重置为零不能等价续算。如果缓存不可用，应选择明确的重算路径，不能冒充命中。

这段演示按数学依赖拆了两趟；[MLX-LM v0.31.3 的 generate_step](https://github.com/ml-explore/mlx-lm/blob/v0.31.3/mlx_lm/generate.py)的实际调度并非固定这两个计时块：可分块处理提示，保留最后一个提示 token 交给 `_step`，取 `logits[:, -1, :]` 采样；还可在向 Python 调用方交回当前 token 前异步提交后一步。因此“客户端刚收到首 token”不是“一定刚好缓存了 3 个位置”的同步屏障。下文的计时要从实际观测点解释，不能从这四个 token 的数学顺序猜设备耗时。

## 先用三个时间戳定位

```bash
python3 examples/llm_release_lab/concepts.py stages
```

| 合成请求 | 首个 token 到达 | 后续 token 的相邻间隔 | 服务端报告排队 |
| --- | ---: | --- | ---: |
| baseline | 100 ms | 20、20、20 ms | 10 ms |
| queued | 300 ms | 20、20、20 ms | 210 ms |
| slow_decode | 100 ms | 80、80、80 ms | 10 ms |

三者都“能回答”。第二行相对第一行多出的 200 ms 有排队增量作证，先看并发、接纳和执行器；扩大最大输出长度并不会消除这 200 ms。第三行首 token 没变，但后续持续慢，才去查生成阶段、显存带宽、同批请求和传输缓冲。**时间模式只用于缩小排查范围**：客户端被攒包也能制造长间隔；要拿服务端发 token 的时间和客户端收到的时间各自算间隔对照，不要直接相减不同主机的时钟。

## 回到真实压测

1. 用实验 02 先比较**同一个发布**的长输入和短输入；从结果读取实际输入、输出 token 数。客户端记第一次 token 事件，不把响应头或元信息当 token。首个 token 可能还没拼成第一个可见汉字。
2. TTFT 上升，先对照排队；排队没有变，长输入才是解释之一。检查预热、输入缓存、设备负载是否同样。只比较两种相反的输入/输出组合不能独立估出每个因素的贡献：要归因输入，再做一对**相同输出上限**的对照。
3. 若有 N 个输出 token，单请求平均后续间隔为 `(最后到达时间 - 首个到达时间)/(N-1)`，N 小于 2 则无此指标。这个均值抹平了中途卡顿，不能替代逐间隔分布。输出上限只是上限，模型提前结束不等于服务丢 token。

## 用原始记录做一次归因，而不是比较两张 P95 图

在仓库根目录运行；读取已经存好的真实 MLX 样本，不启动模型：

```bash
python3 examples/llm_release_lab/capacity_research.py timing
```

取[原始结果](examples/llm_release_lab/results/sample-macos-mlx.json)的 `runs.burst.requests` 内 **id=0**：发布 B，310 个输入 token，收到 8 个 token 事件。下面所有数来自**同一条成功请求**，不是把四个分位数拼成一条请求。

| 从哪里计到哪里 | 本次观测 | 能回答的问题 |
| --- | ---: | --- |
| 客户端实际发起 → 收到第一行 token | 1323.841 ms | 发出请求的人等了多久？不含压测器预定发出到实际发起的滞后。 |
| 服务端提交执行器 → worker 开始 | 0.059 ms | 本地串行执行器是否让这条请求长时间等候？ |
| worker 开始 → 生成器交回第一步 | 1320.852 ms | 问题主要落在这一段；不是纯 prefill 时间。 |
| 客户端 TTFT − 服务端提交到第一步 | 2.929 ms | 两段时长之差，混有调用前的 HTTP 处理、第一步后的排队/写出、客户端读行等；不能命名为网络 RTT。 |

为什么能切出这三段？[服务端](examples/llm_release_lab/server.py)在提交任务时记录 `submitted`，进入 `Engine.run` 时记录 `start`，**先**用聊天模板分词，再迭代生成器，在第一次交回结果时记录 `first`。服务上报的是 `start-submitted` 和 `first-submitted`，二者做差才是 `first-start`。[客户端](examples/llm_release_lab/bench.py)独立计时，以第一条 token 事件到达为终点。两边用各自时钟计算时长，不能拿客户端的绝对时间戳减服务端时间戳。样本有 7 个后续间隔，均值 19.680 ms，最长约 29.503 ms；平均值并不代表每个字都以固定速度到达。失败或首 token 前就超时的请求没有这样的完整链路，不能从成功样本推断它们都快。

## 一个反例：再多采一百次 TTFT 也拆不出 GPU 时间

假设你看到了稳定的 `first-start=100 ms`。两种完全不同的内部执行都能产生同一条观测：

| 教学构造，并非上述样本的实测 | 模板与分词 | 输入模型计算 | 其余首步开销（采样、同步、交回等） |
| --- | ---: | ---: | ---: |
| A | 5 ms | 80 ms | 15 ms |
| B | 25 ms | 35 ms | 40 ms |

把 100 ms 直接报成“GPU prefill 慢”，对 B 选错了优化对象。应该先在同一 worker 内给分词前后加点，再按请求记录命中的前缀 token 数、输入长度和引擎阶段；要给 GPU 内核时间下结论，还要用设备事件或 profiler。异步设备上的 Python 函数返回可能只说明计算已提交，不代表设备已完成。同步计时会改变流水线，单独取样，不要默认给所有生产请求加全局同步。[vLLM 的服务指标](https://docs.vllm.ai/en/stable/usage/metrics/)把等待、prefill、decode 与首 token 分开报告；引擎阶段直方图也不等于某个 GPU 内核的执行时间，更不能用 `P95(TTFT) - P95(排队)` 得出剩余阶段的 P95。

**如何判断该改哪里？** 有两种便宜的证伪实验。其一，固定发布、输出上限、请求间隔和预热，只改输入长度，并且分别标记前缀缓存命中/未命中；如果分词时长没变而引擎输入阶段随**新计算的**输入 token 数增大，再查 prefill。其二，保留同一请求的服务端逐 token 写出间隔和客户端逐 token 到达间隔；若前者均匀、后者成团，先查写出后的缓冲和下游读取，不先扩 GPU。本地样本**没有**逐 token 服务端写出时间；后一个实验是建议添加的探针，不是既有证据。

**知识链：** 请求里程碑 → 同一请求同口径的时长 → 划出可归因范围 → 补缺失探针或设计对照 → 再决定优化分词、调度、模型计算还是传输。[返回学习计划](LLM平台_00_能力学习计划.md)

## 新版本首字慢了：是新模型慢，还是它碰上的请求更难？

[规则问答](LLM平台_全生命周期实战.md)为了不漏生效日期，可能调整提示模板或检索拼接顺序。在有前缀缓存的引擎里，即使总输入长度相同，新模板也可能让本来可复用的开头失效。做个反事实：设相同负载、输入长度下，缓存命中的首 token 均为 100 ms，未命中均为 600 ms。A 有 10% 未命中，平均 150 ms；B 有 50% 未命中，平均 350 ms。**两类请求各自都没变慢，混合平均却慢了 200 ms。** 这是教学构造，不是前面 MLX 样本测出了前缀命中率。

先按版本、输入长度、可复用的前缀 token 数以及同等到达负载分层，再对相同问题分别冷、热重放，记录队列和 worker 到首步的时间。如果组内接近、差异来自命中占比，就优先检查模板和缓存边界；若同样未命中、排队也相近，B 仍变慢，才继续对比分词和引擎计算。把有效日期保留下来再做优化，别为了恢复漂亮的 TTFT 把必要证据删掉。

## 自测

1. 看到示例中 1320.852 ms，你能当场排除什么、还不能排除什么？ 答：可以排除“此样本主要慢在提交后的 worker 队列”；不能区分分词、模型输入计算、首步采样和同步，也不能排除其它请求在队列中很慢。
2. 两次请求 TTFT 相同，A 的首个文本片段为空，B 非空，用户是否同样快看见内容？ 答：不一定。协议首 token 与首个可见文本不是同一事件；看客户端 `first_visible_ms`，并先约定空白是否算可见。
3. 缓存上线后长提示的 TTFT 下降，能说 decode 已优化吗？ 答：不能。先比较未命中与命中的输入计算量，再看相同负载下首 token 之后的逐步间隔和完成长度；两段是不同的问题。
