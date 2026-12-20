# Vault Reveal — Solana Blitz v11 保底骨架（案 3′，公开 ER + VRF）

状态：**主提交案，devnet 已部署、纵切 8/8 全过**（2026-12-16 18:00 CST 决策门切保底；
单测 14/14、前端离线镜面 `app/index.html` 与 demo 脚本 `demo/DEMO-SCRIPT.md` 已备；
program `7MQR3rmgVAK1dgKEVtspfebQfR9VbDJNBEuuKTuRLrPi` 已部署 devnet，
room 1797621784 纵切 item1-8 全 pass（2026-12-19），证据 `evidence/slice-evidence-room1797621784-item8.json`；
item7 作废退款在 room 1797621785 验证；75 秒离线证据回放 demo 片已备（字幕幻灯版，非实时录屏，画面已标注 devnet evidence replay）：demo/vault-reveal-demo-offline.mp4；在线镜面 https://zhanghaozhi001.github.io/vault-reveal/app/ 。
这是 PREP.md P1-6 分支 A 的预备件：若 Private ER 本身
不可用（delegate / 权限 / 鉴权 / commit 故障），切到本案，不切同依赖 Private ER
的 Vault Heist。奖池 $1,000.00 USD（1st $500.00 / 2nd $250.00 / 3rd $150.00 /
Wizardio's Choice $100.00 USD），截止 2026-12-22 18:00 CST，内部死线
2026-12-21 18:00 CST。切换决策门 2026-12-16 18:00 CST，最迟 2026-12-17
18:00 CST 定、12-18 开工（PREP P1-6）。

## 玩法（60 秒讲清）

4 席一局，每席 1,000 模拟筹码，入场费 100 筹码进奖池（满席奖池 400）。

1. **Commit（60 秒）**：每人猜一个 0–999 的数，只把
   `sha256(domain || room || owner || guess || salt)` 哈希上链。
2. **Reveal（60 秒）**：全员提交后（或超时且至少 2 人提交）揭晓猜测+salt，
   链上验哈希；不揭晓者入场费没收进奖池。
3. **VRF 开奖**：揭晓关闭后才向 MagicBlock VRF 请求随机数，回调生成金库
   目标数（0–999），猜得最近者分奖池；并列平分，整数余数按席位序逐个补 1。

## 为什么公开 ER 也公平（不宣称隐私）

本案**放弃 Private ER 隐私宣称**，全部状态公开可读。公平靠顺序不靠保密：

- commit-reveal 防抄猜：下注期链上只有哈希，抄不到别人的数；
- VRF 请求在揭晓锁定之后才发出：目标数在猜测不可变之前不存在，任何人
  （包括能看到公开 VRF 输出的旁观者）都无法据此改猜。这正是与主案
  Insider Market 的关键差异——主案的随机要在消费前保密，本案不需要。
- VRF 超时（300 秒）整局作废退款，不许选择性重抽（PREP P1-4）；新局新
  room_id。回调重复/过期由 phase + `vrf_consumed` 一次性标记拒绝。
- 筹码是模拟的，无真实资产，不宣称 real-asset 玩法（与主案同口径）。

与官方点子 Vault Heist 的差异：那是「付费反复猜密码、猜错奖池变大」；
本案是单轮 commit-reveal 最近者通吃 + VRF 开奖，机制不同，不照抄官方题。
与 60 秒蜡烛对决相比选本案的原因：蜡烛案与 v10 赢家 PNL Royale 同型
（PREP 案 3 已判），且公开 VRF 下每根蜡烛都得「先锁预测再请求随机」、
一局多次 VRF 回调，联调面更大；本案一局一次 VRF，骨架最小。

## 与主案 Insider Market 的复用 / 删减

| 件 | 主案 | 本案 |
|---|---|---|
| 席位 | 4 席 SeatInbox PDA（私密） | 4 席 SeatState PDA（公开，同种子派生套路） |
| 阶段机 | Lobby→RandomnessPending→Trading→Frozen→Settled/Aborted | Lobby→Commit→Reveal→RandomnessPending→Settled/Aborted |
| 委托 | delegate 到 Private ER（TEE validator） | delegate 到公开 ER（validator 可选，勿钉 TEE） |
| 权限 | EphemeralPermission 私密账户 | **无**（不依赖 access-control feature） |
| 秘密账户 | SecretState（零成员私密） | **无** |
| VRF | 回调写私密收件箱 | 回调直接公开结算（`compute_payouts` 纯函数+单测） |
| 结算 | 抓内幕者分利润，余数席位序 | 最近者分奖池，余数席位序（同规则） |
| 收尾 | 揭晓后 commit+undelegate | Settled/Aborted 后 commit+undelegate |

依赖：anchor-lang 1.0.2 + ephemeral-rollups-sdk 0.16.2（features 仅
`anchor`、`vrf`，故意不带 `access-control`）+ solana-sha256-hasher 3.1.0。

## 指令一览

base layer：`create_room(room_id)` → `join_seat(seat_idx)` ×4 →
`delegate_seat` ×4 → `delegate_room`（席位必须先于房间委托：
`delegate_seat` 要读 `room.authority`，房间委托后 owner 变为
delegation program，该校验必挂）。
ER 内：`start_commit`（房主）→ `commit_guess(commitment)` ×4 →
（超时 `close_commit`）→ `reveal_guess(guess, salt)` ×4 →
`request_vrf(client_seed)` → VRF 回调 `callback_randomness` 自动结算 →
`undelegate_all`。异常路：`abort_no_reveals`、`abort_vrf_timeout`（退款作废）。

客户端算承诺（TS 伪码，字段顺序与链上 `commitment_for` 一致）：

```ts
const commitment = sha256(concat(
  utf8("vault-reveal-v1"), roomPubkey.toBytes(), ownerPubkey.toBytes(),
  u16le(guess), salt32,
));
```

VRF oracle queue：ER 内用 ephemeral queue
`5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc`（官方 roll-dice 示例
DEFAULT_EPHEMERAL_QUEUE，与主案 slice.js 同址）；切换时以当时官方文档/
示例复核一遍再用。VRF 单次成本约 500,000 lamports（示例口径），payer
在 ER 内需有余额付费。

## 本地验证（离线）

```bash
cd fallback   # 本目录（clone 后按实际路径）
cargo test --offline -p vault-reveal   # 结算/承诺/目标纯函数单测（依赖要 rustc >= 1.89）
node client/deploy.js --dry-run        # 部署计划+产物校验，零网络
node client/slice.js --dry-run         # PDA/承诺/结算样本自检，零网络
python3 client/gen-idl.py --check      # IDL 14 指令回读校验
```

`.cargo/config.toml` 为 tuna 源（同主案）；`Cargo.lock` 自主案复制后由
cargo 离线更新本地包条目。Program ID
`7MQR3rmgVAK1dgKEVtspfebQfR9VbDJNBEuuKTuRLrPi` 为 2026-12-16 本地生成
（keypair 在 `target/deploy/`，已 gitignore），**已部署 devnet**（deployed=true，
证据 `evidence/deploy-state.json`）；重生成 keypair 须同步 `declare_id` + Anchor.toml。

部署与纵切步骤见 `DEPLOY-CHECKLIST.md`；当前状态见 `STATUS.md`。
