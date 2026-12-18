# Vault Reveal 部署 / 纵切清单（已切为主提交案，按此执行）

前提：2026-12-16 18:00 CST 决策门判定切保底（或最迟 12-17 18:00 定、
12-18 开工）。内部提交死线 2026-12-21 18:00 CST，官方截止
2026-12-22 18:00 CST。奖池 $1,000.00 USD。本清单每项留证据
（tx 签名 / Explorer 链接 / 录屏时间戳），同 PREP P1-1 口径。

## 0. 切换前置（先于一切部署动作）

- [ ] 与主案协调出口/中继占用：部署走本地中继 8899（base）/8901（ER），
      不与主案续传抢同一出口窗口，保底先行。
- [ ] **payer 余额先算后充**（主案 deploy 根因即 payer 余额不足垫
      programdata 租金，本案不许重蹈）：先 `anchor build` 看 .so 大小，
      programdata 租金 ≈ (so 字节 + 128) × 6,960 lamports（主案 .so
      470,624 字节 ≈ 3.28 SOL 锁定；部署中途 buffer 账户还要再垫一份
      同量级、部署后回收）。payer 峰值需求 ≈ 2 × 租金 + 费用，余额
      不够先补水再 deploy，不许裸跑撞墙。
- [ ] devnet 补水路径复核：MagicBlock devnet RPC 自带 faucet
      （PREP 2026-12-13 实测），经本地中继转发；补水后独立回读余额。
- [ ] 公开 ER 入口与 validator 复核：devnet ER RPC
      （https://devnet.magicblock.app 一类）与 delegate 时钉的 validator
      pubkey 以官方文档现值为准，**不要**沿用主案 TEE validator。
- [ ] VRF ephemeral queue 复核：
      `5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc`（roll-dice 示例
      DEFAULT_EPHEMERAL_QUEUE）；payer 在 ER 内预留 VRF 费
      （约 500,000 lamports/次）。

## 1. 构建与部署（devnet）

- [x] `anchor build`（anchor 1.0.2，工具链
      ~/workspace/solana-blitz-v11/toolchain/anchor-root/bin/anchor；
      CARGO_HOME 指向 toolchain/cargo-home2，tuna 源已在 .cargo/）。
- [x] 核对 IDL 生成、declare_id 与 Anchor.toml 的 program ID 一致
      （7MQR3rmgVAK1dgKEVtspfebQfR9VbDJNBEuuKTuRLrPi，已部署 devnet，
      keypair 在 target/deploy/vault_reveal-keypair.json）。
- [x] `node client/deploy.js`（自研 loader-v3 驱动：每批 20 块新鲜
      blockhash + 18KB 切片字节验 + 逐批落盘；勿用 anchor/solana CLI
      deploy，其约 30 秒 RPC 超时扛不住本出口）。部署后脚本回读
      executable 才报 DEPLOYED，再 Explorer 查 programdata 租金。
- [x] 记 program ID + 部署 tx 进提交材料（SUBMISSION-DRAFT.md 已含 Explorer 链接）。

## 2. 纵切验收（一整局真跑通才算，逐项留证据）

1. [x] create_room + 4 席 join_seat（至少 2 个独立钱包真人席，其余可
       明示 bot 训练席，走同一 join 入口）。
2. [x] delegate_seat ×4 → delegate_room（席位先于房间） 进公开 ER 成功，Explorer/ER
       RPC 可查委托状态。
3. [x] start_commit → 4 席 commit_guess（哈希上链、奖池=400）。
4. [x] reveal_guess ×4 验哈希通过；错 salt/错 guess 被拒实测一次。
5. [x] request_vrf 发出、回调返回、target 落账、结算分池正确
       （手算最近者/并列/余数与链上 final_equity 对账）。
6. [x] undelegate_all 回 base layer 成功，公开证据 Explorer 可查。
7. [ ] 异常路各测一次（可新开 room）：commit 不满 2 人超时作废退款；
       不揭晓者没收；VRF 超时作废退款（等 300 秒或改常量测后改回）。
8. [ ] 前端一键进局、60 秒内打完一局、结算页直达带 devnet 参数的
       Explorer 证据链接（评委 10 分钟路径）。

## 3. 前端与 demo（离线镜面已备，链上版纵切过后接）

- [x] 离线镜面前端 `app/index.html`（commit 哈希→reveal→结算可玩，
      明示 offline mirror，不冒充链上）。
- [ ] 链上前端：连钱包、建房/入席、输猜测数（本地生成 salt 只存内存、
      绝不落 localStorage、算承诺哈希）、揭晓、看开奖与分池。bot 席自动
      commit/reveal 保证单人可玩，bot 明示。
- [ ] demo 视频 ≤60 秒讲清：commit 哈希 → reveal → VRF 开奖 → 分池，
      带 Explorer 证据镜头。文案不宣称隐私、不宣称真实资产。
- [ ] GitHub 仓库可访问（提交表单必填），README 用本目录版改正式版。

## 4. 提交（内部死线 2026-12-21 18:00 CST）

- [ ] build.magicblock.app 表单逐字段复核必填/可选（PREP 记与早前
      直读有出入，以开放后实页为准）：姓名/邮箱/居住国/角色/收款钱包
      （Solana 领奖地址，只收不签）/项目名/描述/分类≤3/网站/GitHub/
      Pitch & Demo/Explorer 链接/链上地址/X 账号/队友 Telegram。
- [ ] 集成证据只报实际所用组件：公开 ER delegation + VRF 请求/回调，
      附 tx 链接；不报 Private ER、不凑组件（PREP P2-3）。
- [ ] 提交前查库查重（自己/别人雷同作品）+ RECHECK 文件落盘
      （RECHECK.md 已累计多轮，提交前补终轮）。

## 工期估算（切换后）

部署+纵切 0.5 天（骨架已编译通过、纯函数单测已备）→ 前端 1 天 →
demo+提交 0.5 天。合计约 2 天，与 PREP P1-6 分支 A 估时一致；
12-18 开工、12-20 可交，留 1 天修集成证据。
