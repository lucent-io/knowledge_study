# 模型文件没变，为什么仍是两次发布？

**这节要学会：** 给定一次评测结果，能回答“测的是哪套完整服务”，而不只报一个模型名。约 20 分钟；只需 Python 3。先做过[双版本发布](LLM平台_01_双版本模型发布与指定访问.md)会更直观。

## 从一条坏结果往回找

昨天 A 对话正常，今天 B 开始把用户的问题复述一遍。权重文件没有改，并不能排除发布变更：如果 B 的聊天模板忘了追加助手起始标记，模型看到的 token 序列就已经不同。相反，一条输出碰巧一样，也不能证明两次请求命中了同一版。

把**模型修订**和**服务发布**分别编号。前者回答“拿的是哪个仓库、哪个不可变 revision 的哪些文件”；后者还要回答“谁把输入变成 token、加载了哪些适配器、引擎如何启动、默认怎样解码”。运行时的请求参数也要记录：同一发布下，请求覆盖了 max_tokens 并不是另一次发版，却会影响这条结果能否复现。

![制品文件摘要与服务配置共同决定发布指纹](assets/llm-release/manifest-identity.png)

[可编辑 SVG](assets/llm-release/manifest-identity.svg)。同一个制品可被不同发布引用；一次请求应记录实际选中的发布及覆盖参数，而不是只记一个可漂移的默认别名。

| 记录什么 | 不记录的具体代价 |
| --- | --- |
| 权重、分片索引、配置及不可变 revision；制品校验和 | 同一个模型名或浮动分支，可能在两次部署间已更新；有一片没下载完也不能标为就绪。 |
| Tokenizer、聊天模板、特殊 token 及其版本 | 同一句话可能被编码成不同序列，或提前停止；模型能启动也可能答不对。 |
| 可选适配器及其对应基座；引擎版本、量化和默认解码配置 | 相同权重在不同组合下可能无法加载，或质量和开销不同。 |

## 动手：只变一个字段

在仓库根目录运行：

```bash
python3 examples/llm_release_lab/concepts.py manifest
```

脚本生成两份小清单，只把 B 的模板从 `chat-01` 换成 `chat-02`。预期：A、B 的指纹不同，`weights_unchanged=True`；仅把 A 的字段顺序反过来，指纹不变。打开 [concepts.py](examples/llm_release_lab/concepts.py)，看它先用稳定的 JSON 编码，再计算哈希；不用 Python 进程间可能不同的 `hash()`。**这是清单练习，不是在生成或校验真实模型权重。** 截短指纹适合本例展示，生产制品完整性校验应保存完整摘要；摘要也不证明制品来源可信。

回到实验 01：保留两条流的发布标识与配置指纹，并写下本次请求的解码上限。问自己：其中哪个能证明“逻辑发布不同”，哪个不能证明“权重不同”？如果一个结果只存了 `model=latest`，日后指向另一个快照，就无法据此恢复原发布。[Hugging Face 对本地 refs、blobs 和 snapshots 的解释](https://huggingface.co/docs/huggingface_hub/guides/manage-cache)能帮你区分“可移动的名字”和“确定的文件集合”。

**验收：** 给你一次异常响应，你能把排查缩小到输入构造、模型制品、运行配置或路由中的一类，并列出复跑所需的确切版本；不把“有一个指纹”当成“已经验证模型质量”。[返回学习计划](LLM平台_00_能力学习计划.md)

## 对照真实服务重算一次，不用重新读取 2 GiB 权重

从根目录运行以下只读探针；它取[已保存的发布清单](examples/llm_release_lab/results/sample-macos-mlx.json)，复用 [server.py](examples/llm_release_lab/server.py) 的 `encoded`，并不会加载模型：

```bash
python3 examples/llm_release_lab/release_research.py manifest
python3 -m unittest discover -s examples/llm_release_lab -p test_release_research.py -v
```

对每个发布去掉输出字段 `fingerprint` 再编码并做 SHA-256，否则会出现“摘要自己包括自己”的循环。你会得到 A 以 `9ff6e2ffba41` 开头、B 以 `e71b1ce8f580` 开头，`matches_record=True`。两份清单的文件摘要相等，实际不同字段只有 `release` 和 `max_output_tokens`。探针另做两次对照：反转所有顶层字段的插入次序，摘要不变；只把 A 的上限从 128 改成 127，摘要改变。**这是从归档证据复核清单一致性，没有重新验证磁盘文件字节，也不是签名验证。**

沿服务实现看两层摘要，才能解释“为什么能复算”：

- `artifact_id(path)` 按文件名排序，对匹配的权重、配置、模板、分词器等文件分别读取字节流做 SHA-256，再把 `文件名 UTF-8 + 空字节分隔符 + 定长的文件摘要` 逐个纳入总摘要。改同名文件内容、交换分片文件名都会改结果；模型目录名不是输入。它是**本实验的文件选择规则**，不是“目录中所有内容均已验证”。生产应按模型格式列出所有必需件并核对分片索引所声明的集合，不能靠“至少找到一个权重文件”证明齐套。
- `Engine.__init__` 把制品摘要和已知服务配置放入清单；`encoded` 固定字段排序，使用 UTF-8 编码的 Python JSON。小实验 `concepts.py` 使用紧凑分隔符且只显示短摘要，**两种编码不能混用来核对 ID**。若未来多个语言共同生成 ID，要固定 schema 版本、字段类型、缺省值、序列化与摘要算法，或者明确采用同一规范；仅说“所有服务都按 JSON 排序”还不够。[RFC 8785 对规范化 JSON 的定义](https://www.rfc-editor.org/rfc/rfc8785)是公开参照，不意味着本实验的序列化已经实现了该 RFC。

## 读一次真实张量头：文件齐全，是否就能装进正确的层？

先分清**文件、张量、层**这三层契约。以下是真实的[固定快照](https://huggingface.co/mlx-community/Qwen3-4B-Instruct-2507-4bit/tree/50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b)：`model.safetensors.index.json` 的 `weight_map` 是「张量名 → 文件名」，不是张量的 shape 表；每个 [safetensors 文件的头部](https://github.com/huggingface/safetensors/blob/v0.5.3/README.md#format)才给出 dtype、shape 和数据范围。文件个数与张量个数都不是模型层数。本机快照有索引，但 904 个张量都映射到同一个权重文件，不能因文件名含 `index` 就推断一定有多片。

用第 01 篇配置好的 MLX 解释器在本机读取索引和张量头；不用把权重载入 GPU，也不重新下载。这个针对固定快照的检查要求索引和文件目录逐项对应；若别的模型采用共享权重、转换时重命名或可选模块，需先确定该格式的导出契约，不要照搬键集合。

```bash
LAB_PY="${LAB_PY:-.venv/llm-lab/bin/python}"
if [ ! -x "$LAB_PY" ]; then LAB_PY="$PWD/../machine_study/.venv/bin/python"; fi
"$LAB_PY" - <<'PY'
from pathlib import Path
import json
from huggingface_hub import snapshot_download
from safetensors import safe_open
p = Path(snapshot_download("mlx-community/Qwen3-4B-Instruct-2507-4bit",
    revision="50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b", local_files_only=True))
wm = json.loads((p / "model.safetensors.index.json").read_text())["weight_map"]
for name in sorted(set(wm.values())):
    with safe_open(str(p / name), framework="numpy") as f:
        assert set(f.keys()) == {k for k in wm if wm[k] == name}
        for k in f.keys():
            if k in ("model.layers.0.self_attn.q_proj.weight", "model.layers.0.self_attn.q_proj.scales"):
                t = f.get_slice(k)
                print(k, t.get_shape(), t.get_dtype())
print(len(wm), len(set(wm.values())))
PY
```

应读到投影权重 `[4096, 320] U32`、缩放参数 `[4096, 40] BF16`，最后是 `904 1`。为什么不是未量化的 `[4096, 2560]`？本例逻辑输入维 2560，输出维为 32 个查询头 × 128；沿输入轴每 8 个 4-bit 数占一个 32-bit 单元，所以每行 320 个打包单元；按 64 个输入一组缩放，每行有 40 组。**U32 是磁盘中打包张量的类型，不是说每个权重占 32 bit，也不是 KV cache 精度。** 文件摘要验证字节身份；张量目录验证齐套；与该架构及量化布局对照才验证可装载性。交给下一篇的是不可变文件清单、摘要与格式说明，任何缺片、错键或不兼容布局先拦下，最后仍要由实际 worker 加载和探测。

## 目录不断更新时，校验过的就是加载的那一份吗？

设控制面先扫描 `model/current` 并记下文件摘要 H1，过一会儿再通知 worker 按这个目录名加载。两次之间发布流程已经将分词器换成新版。**第一次计算 H1 没有错，但它描述的是之前的字节；worker 拿到的不一定是同一份。** 这是检查到使用之间的时间差（TOCTOU），跟哈希碰撞无关。一个生产设计可以这样收口：

1. 先将所有分片、索引、Tokenizer、配置写到新制品目录，把文件清单和摘要与可信发布源核对；不把写了一半的目录公布为可用。仅本地重算并和同一目录里自带的摘要对比，不足以证明来源。
2. 以不可变版本或内容摘要发布，worker 从这个不可变引用打开文件。A 在服务时绝不原地改 A 的文件；需要变更就创建 B。对于允许符号链接的缓存，前提也包括被指向的 blob 不会被改写。若无法保障不可变，须对**实际消费的同一份快照**校验后加载，不把“先扫描过另一个同名目录”视为通过。
3. 只有同一制品完成加载、短推理和质量门槛后才允许切默认指针，记录旧指针。切指针失败时 A 仍对外，B 可留作排查；若多个发布者可同时切换，可用期望旧代际防止较晚的陈旧操作覆盖新选择。缺少旧副本或旧制品时，只有指纹不能完成回滚。

本机服务会对选定文件算摘要，并按已解析快照加载、做短推理；它**假定模型目录在启动时不被修改**，没有实现独立签名校验、分布式发布事务或不可变存储。不要把上面的设计边界写成实验已经验证的保障。

## 同一个训练断点，为什么不能直接晋级上线？

沿[贯穿案例](LLM平台_全生命周期实战.md)追 B 的来历：`data-v3 → run-17 → ckpt-120 → 导出适配器` 是**如何产生它**；基座、适配器、Tokenizer、模板、运行参数组成服务清单，回答的是**部署的究竟是什么**。而 `holdout-v2` 和判分规则只参与评测，不应被画成训练输入。把三类关系记成一个可修改的“模型名 B”，日后发现漏答就分不清是训练变了、模板变了，还是评分口径变了。

反例：评测完成后只改模板，让模型把生效日期置于答案开头。训练 run、断点、权重字节都没变，服务输入序列却可能不同；不能沿用旧发布指纹下的质量结论给新清单放行。把评测记录绑定到「被测发布指纹、评测集快照、判分规则版本」，晋级前逐项比对；任一项不同就重新收集受影响的证据，而不是重新训练一遍。本节脚本能核对清单指纹；它不会替你保存训练谱系或评测集。

## 自测

1. **两个服务的清单字段完全相同，但一个摘要不同，应立即断定权重变了吗？** 不能。先比不可变文件摘要，再比清单 schema、字符编码、键顺序、空格和数值表示；如果算法或序列化协议不同，等价内容也可能产生不同摘要。
2. **发布 A 和 B 文件摘要相同、发布指纹不同，压测结果一定不同吗？** 不一定。本例只有名字和输出上限变了，若两边只请求 8 个 token，差异并未触发；需要身份核对与能触发变化的行为验证，两者作用不同。
3. **H1 校验完，worker 从同一名字加载，为什么还不能把 H1 当运行证据？** 名字可能在两次操作之间重新指向或覆盖。需要绑定实际加载的不可变制品，并由 worker 在响应或可关联的运行记录里报告该发布身份；这仍不能替代输出质量评测。
