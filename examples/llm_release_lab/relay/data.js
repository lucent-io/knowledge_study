window.RELAY_DATA = {
  "candidate": "2487b390f27deeea7b21c51567db4ce588bc0baee52610b43604e20bc1e10bf7",
  "baseline": "e5847920bc15a65c3168f24fa95f604ad9ec7bd180f36d3154e4ddbc0312c94f",
  "stages": [
    {
      "name": "训练",
      "action": "冻结二维单位矩阵，用 4 组样本训练秩为 1 的 LoRA 适配器：只把输入第一维翻倍。",
      "product": "第 30 步的 checkpoint，包含参数 a、b、动量 va、vb 和步数 step。",
      "verify": "从磁盘重读断点，确认步数为 30，并核对所需张量；不依赖训练循环里留下的对象。",
      "fact": "4 个样本 · 30 次更新",
      "files": [
        {
          "name": "training.json",
          "url": "evidence/training.json"
        }
      ]
    },
    {
      "name": "导出",
      "action": "从断点提取推理需要的 a、b，把冻结基座与适配器分别写出。",
      "product": "发布包：base.safetensors、adapter.safetensors、manifest.json。",
      "verify": "逐张量对比导出文件与断点的 a、b，同时固定清单和文件摘要；优化器状态不随发布包交付。",
      "fact": "2 个权重文件 · 1 份清单",
      "files": [
        {
          "name": "training.json",
          "url": "evidence/training.json"
        },
        {
          "name": "release.json",
          "url": "evidence/release.json"
        }
      ]
    },
    {
      "name": "加载",
      "action": "在新进程中按期望的 B 指纹装载文件，校验摘要、名称、形状和精度。",
      "product": "已通过初步数值检查的 B；对输入 [1.5, 0.25]，输出约 [3.000475, 0.25]。",
      "verify": "用固定输入对照期望 [3, 0.25]。身份检查确认装对了文件，数值检查确认基本计算没有接错。",
      "fact": "最大绝对误差约 0.000475",
      "files": [
        {
          "name": "release.json",
          "url": "evidence/release.json"
        },
        {
          "name": "loading.json",
          "url": "evidence/loading.json"
        }
      ]
    },
    {
      "name": "评测",
      "action": "用 6 组未参与训练或加载检查的输入，同时评估基座 A 与候选 B。",
      "product": "与 B 指纹绑定的评测报告；A 通过 2/6，B 通过 6/6。",
      "verify": "每组两个维度的最大绝对误差均须不超过 0.02，B 六组全过且通过数高于 A，才获准接本机演练流量。",
      "fact": "A 2/6 · B 6/6",
      "files": [
        {
          "name": "evaluation.json",
          "url": "evidence/evaluation.json"
        }
      ]
    },
    {
      "name": "上线",
      "action": "核对报告批准的指纹，将本机演练客户端的默认路由从 A 指向 B。",
      "product": "同一个未点名版本的请求：A 返回 [0.5, −0.25]，上线后 B 返回约 [1.000158, −0.25]。",
      "verify": "检查新请求的实际返回版本、指纹和值；路由切换成功不等于请求已命中候选。",
      "fact": "首个切换后请求命中 B · 6.782 ms",
      "files": [
        {
          "name": "evaluation.json",
          "url": "evidence/evaluation.json"
        },
        {
          "name": "http-events.json",
          "url": "evidence/http-events.json"
        }
      ]
    },
    {
      "name": "回滚",
      "action": "给一次 B 请求注入 160 ms 延迟，超过预设的 100 ms 门槛后把新请求切回 A。",
      "product": "故障请求实测 170.584 ms；回切时 B 有 1 条在途请求，结束后才卸载 B。",
      "verify": "观察 after-switch 实际命中 A，旧请求 old-B 仍由 B 完成；B 在途数归零后再确认 after-retire 仍是 A。",
      "fact": "新流回 A · B 在途 1 → 0",
      "files": [
        {
          "name": "http-events.json",
          "url": "evidence/http-events.json"
        }
      ]
    }
  ],
  "requests": [
    {
      "id": "baseline",
      "version": "A",
      "ms": 14.81,
      "x": [
        0.5,
        -0.25
      ],
      "y": [
        0.5,
        -0.25
      ],
      "sha": "e5847920bc15a65c3168f24fa95f604ad9ec7bd180f36d3154e4ddbc0312c94f"
    },
    {
      "id": "published",
      "version": "B",
      "ms": 6.782,
      "x": [
        0.5,
        -0.25
      ],
      "y": [
        1.0001583099365234,
        -0.25
      ],
      "sha": "2487b390f27deeea7b21c51567db4ce588bc0baee52610b43604e20bc1e10bf7"
    },
    {
      "id": "fault-B",
      "version": "B",
      "ms": 170.584,
      "x": [
        0.5,
        -0.25
      ],
      "y": [
        1.0001583099365234,
        -0.25
      ],
      "sha": "2487b390f27deeea7b21c51567db4ce588bc0baee52610b43604e20bc1e10bf7"
    },
    {
      "id": "after-switch",
      "version": "A",
      "ms": 8.049,
      "x": [
        0.5,
        -0.25
      ],
      "y": [
        0.5,
        -0.25
      ],
      "sha": "e5847920bc15a65c3168f24fa95f604ad9ec7bd180f36d3154e4ddbc0312c94f"
    },
    {
      "id": "old-B",
      "version": "B",
      "ms": 186.632,
      "x": [
        0.5,
        -0.25
      ],
      "y": [
        1.0001583099365234,
        -0.25
      ],
      "sha": "2487b390f27deeea7b21c51567db4ce588bc0baee52610b43604e20bc1e10bf7"
    },
    {
      "id": "after-retire",
      "version": "A",
      "ms": 7.014,
      "x": [
        0.5,
        -0.25
      ],
      "y": [
        0.5,
        -0.25
      ],
      "sha": "e5847920bc15a65c3168f24fa95f604ad9ec7bd180f36d3154e4ddbc0312c94f"
    }
  ],
  "evalRows": [
    {
      "id": "e1",
      "input": [
        1.25,
        -0.5
      ],
      "expected": [
        2.5,
        -0.5
      ],
      "aError": 1.25,
      "bError": 0.00039577484130859375,
      "aPass": false,
      "bPass": true
    },
    {
      "id": "e2",
      "input": [
        -2,
        3
      ],
      "expected": [
        -4,
        3
      ],
      "aError": 2,
      "bError": 0.00063323974609375,
      "aPass": false,
      "bPass": true
    },
    {
      "id": "e3",
      "input": [
        0,
        0.5
      ],
      "expected": [
        0,
        0.5
      ],
      "aError": 0,
      "bError": 0,
      "aPass": true,
      "bPass": true
    },
    {
      "id": "e4",
      "input": [
        0,
        -3
      ],
      "expected": [
        0,
        -3
      ],
      "aError": 0,
      "bError": 0,
      "aPass": true,
      "bPass": true
    },
    {
      "id": "e5",
      "input": [
        0.125,
        2
      ],
      "expected": [
        0.25,
        2
      ],
      "aError": 0.125,
      "bError": 0.000039577484130859375,
      "aPass": false,
      "bPass": true
    },
    {
      "id": "e6",
      "input": [
        -0.375,
        -2
      ],
      "expected": [
        -0.75,
        -2
      ],
      "aError": 0.375,
      "bError": 0.00011873245239257812,
      "aPass": false,
      "bPass": true
    }
  ],
  "evidence": [
    {
      "name": "training.json",
      "url": "evidence/training.json",
      "caption": "训练步数、断点张量与导出一致性"
    },
    {
      "name": "release.json",
      "url": "evidence/release.json",
      "caption": "原始发布清单指纹与两个文件摘要"
    },
    {
      "name": "loading.json",
      "url": "evidence/loading.json",
      "caption": "加载检查与固定输入的数值对照"
    },
    {
      "name": "evaluation.json",
      "url": "evidence/evaluation.json",
      "caption": "6 组独立输入的误差与放行结论"
    },
    {
      "name": "http-events.json",
      "url": "evidence/http-events.json",
      "caption": "实测请求、路由切换与排空事件（已去除端口）"
    }
  ]
};
