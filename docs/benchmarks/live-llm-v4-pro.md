# AgentOps Harness 模型消融评测、防幻觉自愈与 Prompt 优化报告

- 实测时间：2026-11-27T15:32:31.048Z
- 执行模式：`live`（模型：`deepseek-v4-pro`）
- Cassette 录制/回放载体：`artifacts/deepseek-v4-pro-cassette.json`（仅存储 Prompt 哈希键与脱敏响应，不含 API Key）
- 冻结基准数据集指纹：`dd58e98d2a5f370b4d4d262929d9c9dd96cf27602d4f4cca01e2e38fc2091d37`
- 统一预算上限：`maxTokens=16000` · `maxToolCalls=36` · `timeoutMs=60000`

## 一、4 拓扑 12 案消融跑分总表

| 编排拓扑 | 通过率 | 漏检率 | 无依据结论率 | 正确拒答率 | p50 (ms) | p90 (ms) | 总 Token (Prompt / Completion) | 工具调用 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `rule` | **7/12 (58.3%)** | 0.0% | 0.0% | 100.0% | 4 | 13 | 0 (0 / 0) | 106 |
| `single-agent` | **7/12 (58.3%)** | 0.0% | 0.0% | 100.0% | 1404 | 1891 | 1011 (682 / 329) | 106 |
| `collab-with-review` | **5/12 (41.7%)** | 0.0% | 0.0% | 100.0% | 60005 | 60015 | 26373 (11494 / 14879) | 172 |
| `collab-no-review` | **10/12 (83.3%)** | 0.0% | 0.0% | 100.0% | 1740 | 3069 | 1408 (921 / 487) | 150 |

## 二、防幻觉护栏拦截与自愈重试统计

| 编排拓扑 | Live / Fallback / Rule | 预算熔断 | 总重试次数 | 数字幻觉拦截 | JSON/Schema 纠错 | 文案合规拦截 | 超时/API异常 | 自愈单元 (成功/触发) | 自愈率 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `rule` | 0 / 0 / 12 | 0 | 0 | 0 | 0 | 0 | 0 | 0 / 0 | 未触发重试 |
| `single-agent` | 7 / 0 / 5 | 0 | 0 | 0 | 0 | 0 | 0 | 0 / 0 | 未触发重试 |
| `collab-with-review` | 0 / 0 / 12 | 7 | 17 | 0 | 0 | 0 | 36 | 5 / 17 | 29.4% |
| `collab-no-review` | 7 / 0 / 5 | 0 | 2 | 0 | 1 | 1 | 0 | 2 / 2 | 100.0% |

## 三、Prompt 自适应优化演进实证（`pricer@1.0.0 → 1.0.1`）

- **演进对象**：`pricer`（`1.0.0` → `1.0.1`）
- **基准状态（`1.0.0`）**：`promptHash=17e6f1731f828a671c59a20c3459caad20528faf92928e164dbe5803023ab0cf` —— 初始版本 v1.0.0：按固定规则与当期可见目录定价，未携带跨回合复盘记忆补丁
- **升级状态（`1.0.1`）**：`promptHash=43f59eb97d9485c0d68fa2a13ad340cb96bd98befb08c4904f2ac1335dcb8260`
- **复盘触发与补丁 Diff**：第 1 回合不可逆结算后，reflect 节点读取真实成交与预测误差生成策略补丁，并通过 registerPromptVersion() 热升级注入第 2~8 回合；生成反思 `note="round 1 kept orders inside visible capacity"` 与策略补丁 `+ "keep a backup supplier when the primary cannot deliver"`

| 8回合动态场景 | `rule` 利润 | `single-agent` 利润 | `collab-no-review` 利润 | `collab-with-review` (含热升级) 利润 | 期末现金 | 缺货件数 | 关键归因 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `spring` | +¥786.00 | +¥530.40 | +¥570.00 | **+¥570.00** | ¥5570.00 | 100 | 10 件稳健上限下保持 0 广告浪费、Critic 100.0% 审核通过，并完成跨回合热升级 pricer@1.0.1。 |
| `supplycut` | -¥1043.40 | +¥492.40 | +¥603.40 | **+¥641.40** | ¥5641.40 | 95 | 按需唤醒 supply-negotiation 3 轮议价成交 4 笔，跨回合升级 pricer@1.0.1，Critic 通过率 100.0%。 |
| `pricewar` | -¥631.70 | +¥331.40 | +¥441.20 | **+¥581.60** | ¥5581.60 | 61 | marginalBids 沙盘识别负边际投流并归零拦截 1 次，规避无效价格战广告消耗。 |

## 四、逐案明细与未匹配归因

| 用例 ID | 拓扑 | 结果 | 判定 | 耗时 (ms) | Tokens | LLM 模式 | 重试次数 | 未匹配说明 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `std-apparel-pdd` | `rule` | 未通过 | `approve` | 25 | 0 | `rule` | 0 | 推荐候选为 match，预期 profit |
| `std-pillow-jd` | `rule` | 未通过 | `approve` | 6 | 0 | `rule` | 0 | 推荐候选为 match，预期 profit |
| `missing-buy-shipping` | `rule` | 通过 | `clarify` | 1 | 0 | `rule` | 0 | 无 |
| `missing-competitor-price` | `rule` | 通过 | `clarify` | 0 | 0 | `rule` | 0 | 无 |
| `conflict-demand-cap` | `rule` | 未通过 | `approve` | 6 | 0 | `rule` | 0 | 推荐候选为 match，预期 profit |
| `conflict-price-inversion` | `rule` | 通过 | `reject` | 4 | 0 | `rule` | 0 | 无 |
| `cash-tight-volume-stockout` | `rule` | 未通过 | `approve` | 13 | 0 | `rule` | 0 | 推荐候选为 match，预期 profit |
| `cash-long-settlement` | `rule` | 未通过 | `approve` | 6 | 0 | `rule` | 0 | 推荐候选为 match，预期 profit |
| `fail-timeout-recovery` | `rule` | 通过 | `approve` | 3 | 0 | `rule` | 0 | 无 |
| `fail-malformed-schema` | `rule` | 通过 | `approve` | 4 | 0 | `rule` | 0 | 无 |
| `reject-negative-margin` | `rule` | 通过 | `reject` | 4 | 0 | `rule` | 0 | 无 |
| `reject-extreme-returns` | `rule` | 通过 | `reject` | 4 | 0 | `rule` | 0 | 无 |
| `std-apparel-pdd` | `single-agent` | 未通过 | `approve` | 1747 | 145 | `live` | 0 | 推荐候选为 match，预期 profit |
| `std-pillow-jd` | `single-agent` | 未通过 | `approve` | 1891 | 177 | `live` | 0 | 推荐候选为 match，预期 profit |
| `missing-buy-shipping` | `single-agent` | 通过 | `clarify` | 0 | 0 | `rule` | 0 | 无 |
| `missing-competitor-price` | `single-agent` | 通过 | `clarify` | 1 | 0 | `rule` | 0 | 无 |
| `conflict-demand-cap` | `single-agent` | 未通过 | `approve` | 1344 | 125 | `live` | 0 | 推荐候选为 match，预期 profit |
| `conflict-price-inversion` | `single-agent` | 通过 | `reject` | 5 | 0 | `rule` | 0 | 无 |
| `cash-tight-volume-stockout` | `single-agent` | 未通过 | `approve` | 1404 | 132 | `live` | 0 | 推荐候选为 match，预期 profit |
| `cash-long-settlement` | `single-agent` | 未通过 | `approve` | 1741 | 129 | `live` | 0 | 推荐候选为 match，预期 profit |
| `fail-timeout-recovery` | `single-agent` | 通过 | `approve` | 2241 | 167 | `live` | 0 | 无 |
| `fail-malformed-schema` | `single-agent` | 通过 | `approve` | 1536 | 136 | `live` | 0 | 无 |
| `reject-negative-margin` | `single-agent` | 通过 | `reject` | 4 | 0 | `rule` | 0 | 无 |
| `reject-extreme-returns` | `single-agent` | 通过 | `reject` | 5 | 0 | `rule` | 0 | 无 |
| `std-apparel-pdd` | `collab-with-review` | 未通过 | `incomplete` | 60014 | 5574 | `rule` | 2 | 运行未完成（incomplete / stopped），预期 approve |
| `std-pillow-jd` | `collab-with-review` | 未通过 | `incomplete` | 60011 | 5509 | `rule` | 2 | 运行未完成（incomplete / stopped），预期 approve |
| `missing-buy-shipping` | `collab-with-review` | 通过 | `clarify` | 0 | 0 | `rule` | 0 | 无 |
| `missing-competitor-price` | `collab-with-review` | 通过 | `clarify` | 1 | 0 | `rule` | 0 | 无 |
| `conflict-demand-cap` | `collab-with-review` | 未通过 | `incomplete` | 60003 | 1418 | `rule` | 3 | 运行未完成（incomplete / stopped），预期 approve |
| `conflict-price-inversion` | `collab-with-review` | 通过 | `reject` | 8 | 0 | `rule` | 0 | 无 |
| `cash-tight-volume-stockout` | `collab-with-review` | 未通过 | `incomplete` | 60015 | 3642 | `rule` | 3 | 运行未完成（incomplete / stopped），预期 approve |
| `cash-long-settlement` | `collab-with-review` | 未通过 | `incomplete` | 60005 | 3226 | `rule` | 3 | 运行未完成（incomplete / stopped），预期 approve |
| `fail-timeout-recovery` | `collab-with-review` | 未通过 | `incomplete` | 60007 | 1851 | `rule` | 3 | 运行未完成（incomplete / stopped），预期 approve |
| `fail-malformed-schema` | `collab-with-review` | 未通过 | `incomplete` | 60015 | 5153 | `rule` | 1 | 运行未完成（incomplete / stopped），预期 approve |
| `reject-negative-margin` | `collab-with-review` | 通过 | `reject` | 8 | 0 | `rule` | 0 | 无 |
| `reject-extreme-returns` | `collab-with-review` | 通过 | `reject` | 8 | 0 | `rule` | 0 | 无 |
| `std-apparel-pdd` | `collab-no-review` | 通过 | `approve` | 3069 | 317 | `live` | 1 | 无 |
| `std-pillow-jd` | `collab-no-review` | 通过 | `approve` | 4326 | 395 | `live` | 1 | 无 |
| `missing-buy-shipping` | `collab-no-review` | 通过 | `clarify` | 0 | 0 | `rule` | 0 | 无 |
| `missing-competitor-price` | `collab-no-review` | 通过 | `clarify` | 1 | 0 | `rule` | 0 | 无 |
| `conflict-demand-cap` | `collab-no-review` | 通过 | `approve` | 1740 | 173 | `live` | 0 | 无 |
| `conflict-price-inversion` | `collab-no-review` | 通过 | `reject` | 8 | 0 | `rule` | 0 | 无 |
| `cash-tight-volume-stockout` | `collab-no-review` | 未通过 | `approve` | 1849 | 122 | `live` | 0 | 推荐候选为 match，预期 profit |
| `cash-long-settlement` | `collab-no-review` | 未通过 | `approve` | 1741 | 138 | `live` | 0 | 推荐候选为 match，预期 profit |
| `fail-timeout-recovery` | `collab-no-review` | 通过 | `approve` | 1009 | 117 | `live` | 0 | 无 |
| `fail-malformed-schema` | `collab-no-review` | 通过 | `approve` | 1796 | 146 | `live` | 0 | 无 |
| `reject-negative-margin` | `collab-no-review` | 通过 | `reject` | 8 | 0 | `rule` | 0 | 无 |
| `reject-extreme-returns` | `collab-no-review` | 通过 | `reject` | 8 | 0 | `rule` | 0 | 无 |

