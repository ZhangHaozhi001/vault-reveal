# Vault Reveal Demo 脚本（60–90 秒，部署+纵切过后录制）

奖池 $1,000.00 USD，截止 2026-12-22 18:00 CST。录制前置：devnet 已部署、
slice.js 纵切 1–7 过、evidence/slice-evidence.json 有 Explorer 链接。
未满足前置只许录离线镜面版并在画面标注 offline mirror，绝不冒充链上。

## 分镜（英文旁白 / 中文对照）

| 时间 | 画面 | EN narration | 中文对照 |
|---|---|---|---|
| 0–8s | app/index.html 首屏，标题+一句话 | "Vault Reveal: a four-seat guessing vault where fairness comes from ordering, not secrecy." | 四席猜数金库，公平靠顺序不靠保密。 |
| 8–20s | 输入猜数 480，点 Commit，哈希出现 | "Each seat stakes 100 simulated chips and commits only a hash of their guess. Nobody can copy it." | 每席押100模拟筹码，只上哈希，抄不到数。 |
| 20–32s | 点 Reveal，四席猜数亮出 | "After reveals close, guesses are immutable — and only then do we request randomness." | 揭晓关闭后猜测不可变，这时才请求随机数。 |
| 32–48s | Explorer：delegate→commit→reveal→request_vrf 交易逐条闪过 | "On MagicBlock's public Ephemeral Rollup: delegate, commit, reveal, then a VRF request." | 公开ER上委托、提交、揭晓、再请求VRF。 |
| 48–62s | callback 结算 + undelegate 交易，final_equity 特写 | "The VRF callback settles exactly once. Closest guess takes the pot; ties split, remainder in seat order." | VRF回调只结算一次，最近者分奖池，并列平分余数按席序。 |
| 62–75s | 第二房退款证据（item7）+ 代码 abort 路径 | "Timeouts refund. There is never a selective redraw." | 超时退款，绝不选择性重抽。 |
| 75–90s | README 架构图/指令表 + Program ID | "Simulated chips, no real assets. Program ID and evidence links are in the repo." | 模拟筹码无真实资产，Program ID与证据链接在仓里。 |

## 录制清单
- [ ] 浏览器全屏 1080p，关通知，鼠标轨迹慢；终端字体 ≥16px
- [ ] Explorer 每条交易停留 ≥2 秒，URL 可读（devnet cluster 参数在）
- [ ] 旁白英文录制或字幕二选一，中文对照只给用户审、不进成片
- [ ] 成片 ≤90 秒，文件名 vault-reveal-demo.mp4，ffprobe 核时长/分辨率
- [ ] 上传后回读播放，链接填 SUBMISSION-DRAFT 与表单 Pitch&Demo 字段
- [ ] 画面不出现私钥、助记词、payer.json 内容、个人邮箱通知
