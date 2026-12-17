# 输入纠正评测入口

此目录的三条示例均为**合成的格式示例**，不是 2026-12-17 评测的真实 50 条输入。真实消息、引用、模型回复保持本机私有，来源与汇总见 [实验记录](../../docs/experiments/input-correction-20261217.md)。

`evaluate.py` 使用 Python 标准库，只读取显式提供的输入文件，不扫描会话、SQLite 或密钥文件；不执行样本中的指令。数据为 JSON 数组，每条 `{id,text,context?,expected:[{before,alternatives,category}]}`，`category` 为 `标点` 时保留标点匹配。每条代表一个请求片段，长输入先按待测产品的分句策略导出；同一组模型必须使用相同片段与上下文。

先冻结人工标注再调用模型，至少一半真实错字、另留正常与歧义控制，别只靠标点凑数。后验认可的同义修法单列复核，不覆盖原标签/分数。脚本按纠正点计分，额外修改另看原始差异；生产原生保护需运行应用回归测试，不能把脚本原始分数直接当上线准确率。

## 离线验证（不调用模型）

```sh
python3 tools/input-correction/scoring.py
python3 tools/input-correction/evaluate.py \
  --cases tools/input-correction/cases.example.json \
  --responses tools/input-correction/responses.example.json \
  --model fixture --output /tmp/input-correction-offline-new
```

输出目录必须不存在，避免覆盖旧实验。目录/文件只授予当前用户读取权限；日志只显示样本 ID 和状态，详细输出保存在指定目录，不包含凭据。

## Compass 与其他模型

在本机已有安全环境里提供 `COMPASS_EXTERNAL_API_KEY`（不放命令行、文件或 Git），以 JSON 文件传入各模型的**已验证**请求参数：

```sh
python3 tools/input-correction/evaluate.py \
  --cases /private/path/reviewed-cases.json \
  --model gemini-3.8-flash \
  --options tools/input-correction/gemini-options.json \
  --output /private/path/new-gemini-run
```

默认使用应用当前生产提示词 `src-tauri/src/input_correction.prompt.txt`。复现历史实验时显式 `--system-file` 指定当时冻结的提示词，并保留它的 SHA256。`--options` 可传不同 API 的推理参数，脚本不替模型猜参数（比如 Luna 的 none 与 Gemini 的 low 不同）；失败不自动回退/重试。返回未提供 usage 时标记缺失，不当作免费；默认超时8秒，可用 `--timeout` 为实验显式修改。

## 本地模型

沿用完全相同的样本和提示词，对部署者已启动的 OpenAI-compatible 服务指定地址：

```sh
python3 tools/input-correction/evaluate.py \
  --cases /private/path/reviewed-cases.json \
  --base-url http://127.0.0.1:8000/v1 --model local-model \
  --output /private/path/new-local-run
```

非默认地址不会自动获得 Compass Key。需要认证时显式传 `--api-key-env LOCAL_MODEL_API_KEY`；禁用重定向，避免将凭据转发到其他目标。不因存在服务配置就探测其他机器，此工具不部署服务。

同时记录硬件、模型 revision、量化、上下文/线程/服务版本、usage 含义与模型 warmup；比较从客户端到完整响应的 p50/p95，另记超时、拒绝、误改、缓存、思考 Token 和费用缺口。图像、思考正文、工具调用不属于这条纠正协议。
