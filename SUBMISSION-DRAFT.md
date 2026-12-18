# Vault Reveal 提交材料草稿（部署+纵切过后定稿，勿提前提交）

奖池 $1,000.00 USD，截止 2026-12-22 18:00 CST，内部死线 12-21 18:00 CST。
Program ID: `7MQR3rmgVAK1dgKEVtspfebQfR9VbDJNBEuuKTuRLrPi`（devnet 已部署 deployed=true，Explorer: https://explorer.solana.com/address/7MQR3rmgVAK1dgKEVtspfebQfR9VbDJNBEuuKTuRLrPi?cluster=devnet ）

## 项目名
Vault Reveal

## 一句话（tagline，英文/中文）
EN: Fairness by ordering, not secrecy — commit-reveal guesses, VRF drawn only after reveals lock.
中文：公平靠顺序不靠保密——哈希锁猜，揭晓锁定后才抽 VRF。

## 技术栈
Anchor 1.0.2 · ephemeral-rollups-sdk 0.16.2（anchor+vrf，无 access-control）
· MagicBlock public ER (devnet-as) · MagicBlock VRF · sBPF v3 ·
前端单文件离线镜面 app/index.html（无外部依赖）· 单测 14/14

## 英文描述（提交用，部署后补证据链接）
Vault Reveal is a 4-seat commit-reveal guessing vault on MagicBlock's
public Ephemeral Rollup with VRF. Each seat stakes 100 simulated chips and
commits a hashed guess of a number in [0, 1000). After all guesses are
locked and revealed, the program requests randomness from MagicBlock VRF;
the closest guess splits the pot, ties share equally with the integer
remainder dealt in seat order. Fairness comes from ordering, not secrecy:
commit-reveal stops copycat guesses while only hashes are public, and the
VRF request is sent only after reveals close, so the target does not exist
until guesses are immutable. A VRF timeout aborts the room with refunds —
never a selective redraw. Chips are simulated; no real assets.

Integration evidence (devnet, room 1797487322, slice items 1-6 pass;
items 7-8 pending egress window):
- create_room: https://explorer.solana.com/tx/5s7vptki8QCZ3QKvHJf7jAhVVr6PprjYT4MaK9gxmWzkA5DFFLMJCt4eTxdCTop1fGvjoBDxF3PxtEXGtBa2pnCv?cluster=devnet
- delegate_room (public ER): https://explorer.solana.com/tx/5uw2BMXJ5gLruEgvqFVgMK3hxa73Xv5uZ9aeXT46xRCS2vtx6F3MFmGBxNruYu7L3AnMKRdkN4c5tod8neopg1j4?cluster=devnet
- request_vrf (target=329, payouts 0,0,0,400): https://explorer.solana.com/tx/5VjVzFXF7HAc31q67KcCPNVPnEnrW8iYwBzLLJeVq6QkALG9CJSCWosDksT7TPX6nmoDNkYRiM2Vd4LMNuvVrhiT?cluster=devnet
- undelegate_all: https://explorer.solana.com/tx/8XySqAwJdticZfdXBG8nHL8tStKcoLhbnVZkvHxBuUQmwbZWKU2oPAG1i7QkeJ7HjHDbAsSBs9nUfRBfsASgbGR?cluster=devnet

## 中文对照（给用户看，不提交）
Vault Reveal 是跑在 MagicBlock 公开 Ephemeral Rollup + VRF 上的 4 席
commit-reveal 猜数金库。每席押 100 模拟筹码，提交一个 0–999 猜数的
哈希；全员锁定并揭晓后，程序才向 MagicBlock VRF 请求随机数，猜得
最近者分奖池，并列平分、余数按席位序补。公平靠顺序不靠保密：
下注期链上只有哈希抄不到数，VRF 请求在揭晓关闭后才发出，目标数在
猜测不可变之前不存在。VRF 超时整局退款作废，绝不选择性重抽。
筹码是模拟的，无真实资产。

集成证据（devnet，room 1797487322，纵切 item1-6 已过、7/8 待出口窗口）：
create / delegate_room / request_vrf（target=329）/ undelegate_all 的
Explorer 链接见英文段，证据文件 evidence/slice-evidence-room1797487322-item6.json。

## 表单字段待填清单
- 姓名/邮箱/居住国/角色：以 profile 实页为准（卡用户 Telegram 确认）
- 收款钱包：Solana 默认收款地址（只收不签，提交时从记忆文件取，不在此复述）
- 分类 ≤3：Game / VRF / Ephemeral Rollup（以表单选项为准）
- GitHub：待推仓后填；网站/Pitch&Demo：前端+60秒视频后填
- 链上地址：Program ID 如上；Explorer 链接已补（item7/8 证据待窗口）
- X 账号：@0xMogul；队友 Telegram：按组队口径填
