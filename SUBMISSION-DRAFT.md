# Vault Reveal 提交材料草稿（部署+纵切 8/8 已过 2026-12-19，待 profile/表单提交，demo 与 website 已托管于 GitHub/Pages）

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
never a selective redraw. Chips are simulated; no real assets. For the Play the Market theme, it turns a market-style read — where will the number land? — into a real-time, own-your-seat game loop: stake, lock a position by hash, reveal, and settle against a target nobody could front-run.

Integration evidence (devnet, room 1797621784, 2026-12-19, slice items 1-8 all pass;
item 7 abort-refund in room 1797621785):
- create_room: https://explorer.solana.com/tx/5LAyN9vSPfCJriDZBa1UtFM7LCDcUxWEPL1Xe3uRZ9jqFz1f4V3kgMm5dsQr5d4Pis9BE6GTYQzY26isHQp4ZaTh?cluster=devnet
- delegate_room (public ER): https://explorer.solana.com/tx/55dX5ToWTKJT5nchNTePoGm7R7bKPLxRsF5Z2ExjdidbciCYVL83eGCZAGqpHZmLXGRxZdvhiai9j34Gy255D5jE?cluster=devnet
- request_vrf (target=327, payouts 0,0,0,400): https://explorer.solana.com/tx/WV1wCnCPgbLLekAuyrMwLQk3S8Rd8wvzPjGTUsAWAfMLKC7T3uxsXFitdaGKA3uB1Q3as2emP9Kn9VLJ8rFntTv?cluster=devnet
- undelegate_all: https://explorer.solana.com/tx/4b6EAyUiro3bmaNMmqLZuoEtbRP6uxAqQSzoXzyqTAK68hQ1XAfu3JXWv58M5Sr56GHP1TaSaenvPC5SQVK5Ah13?cluster=devnet
- close_commit abort-refund (item 7, phase=5, seat0 cash=1000): https://explorer.solana.com/tx/3a1MzASUPa9yRqrVS5CYYC88h7JB1HSqmi9nBrcsSb6mNuvQodPtn28FptgAmBQecUiDJsyiQEr85U5UC52S2EFt?cluster=devnet

## 中文对照（给用户看，不提交）
Vault Reveal 是跑在 MagicBlock 公开 Ephemeral Rollup + VRF 上的 4 席
commit-reveal 猜数金库。每席押 100 模拟筹码，提交一个 0–999 猜数的
哈希；全员锁定并揭晓后，程序才向 MagicBlock VRF 请求随机数，猜得
最近者分奖池，并列平分、余数按席位序补。公平靠顺序不靠保密：
下注期链上只有哈希抄不到数，VRF 请求在揭晓关闭后才发出，目标数在
猜测不可变之前不存在。VRF 超时整局退款作废，绝不选择性重抽。
筹码是模拟的，无真实资产。契合 Play the Market 主题：把「数字会落在哪」的市场式判断做成实时、自有席位的游戏循环——下注、哈希锁仓、揭晓、与无人能抢跑的目标结算。

集成证据（devnet，room 1797621784，2026-12-19，纵切 item1-8 全过；
item7 作废退款在 room 1797621785）：
create / delegate_room / request_vrf（target=327）/ undelegate_all /
close_commit 的 Explorer 链接见英文段，证据文件
evidence/slice-evidence-room1797621784-item8.json。

## 表单字段待填清单
- 姓名/邮箱/居住国/角色：以 profile 实页为准（卡用户 Telegram 确认）
- 收款钱包：Solana 默认收款地址（只收不签，与操作钱包 HRuKZ…不同，确切值以 ../PROFILE-FINAL.md Payout wallet 行为准，填表时逐字回读）
- 分类 ≤3：Game / VRF / Ephemeral Rollup（以表单选项为准）
- GitHub：https://github.com/ZhangHaozhi001/vault-reveal （公开仓，2026-12-20 08:56 CST ls-remote main=3dfd6a3=本地 HEAD，证据 ../evidence/remote-head-20261220.md；2026-12-21 推仓后以 ls-remote 新 head 为准，勿引用旧 master f337953）；网站：https://zhanghaozhi001.github.io/vault-reveal/app/ （GitHub Pages 托管 app/index.html）；Pitch&Demo：https://github.com/ZhangHaozhi001/vault-reveal/blob/main/demo/vault-reveal-demo-offline.mp4 （75 秒离线证据回放片，非实时录屏）
- 链上地址：Program ID 如上；Explorer 链接已补（item1-8 证据齐）
- X 账号：@0xMogul；队友 Telegram：solo 留空（与 PROFILE-FINAL 一致；表单若必填则停下回报，不编造）
