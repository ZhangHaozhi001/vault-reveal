# 评委路径预演（Vault Reveal，$1,000.00 USD，2026-12-22 18:00 CST 截）

评委大概率顺序：表单描述 → GitHub README → demo 视频 → Explorer 证据 →
（少数）clone 跑测试。每步必须 30 秒内给到答案：

1. **表单一句话**：commit-reveal + VRF-after-reveal，公平靠顺序不靠保密
   （SUBMISSION-DRAFT 英文首段即此口径，勿改成隐私宣称）。
2. **README 首屏**：状态行必须与事实一致——未部署写未部署，部署后改
   Program ID + Explorer + 纵切 verdict 表，禁止超前宣称。
3. **Demo 90 秒内**：commit 哈希 → reveal → VRF 请求在揭晓后 → 结算 →
   退款路（DEMO-SCRIPT 分镜）。
4. **Explorer 证据**：delegate/commit/reveal/request/callback/undelegate
   六类交易各至少一条，链接来自 slice-evidence.json，不手抄。
5. **clone 复现**：`cargo test --offline -p vault-reveal` 14/14；
   `node client/deploy.js --dry-run`、`node client/slice.js --dry-run`、
   `python3 client/gen-idl.py --check` 三条离线命令 README 已列。
6. **差异化答疑**：与 Vault Heist（付费反复猜）不同型；与主案
   Insider Market（Private ER 保密随机）差异是公开 ER 也公平；
   筹码模拟、无真实资产，诚实标注。
7. **已知短板答疑**：4 席固定、host 不 start 无大厅取消路（devnet
   租金级锁定）、VRF 超时路代码审+单测覆盖未实等 300 秒——如实说。

提交前终检：表单字段逐项对实页、GitHub 远端 head=本地、视频链接
可播、Explorer 链接逐条点开、收款钱包为默认只收地址。
