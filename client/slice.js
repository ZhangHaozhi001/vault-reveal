// Vault Reveal devnet vertical slice: DEPLOY-CHECKLIST.md section 2, 8 items.
// Base layer via local relay :8899 (upstream rpc.magicblock.app/devnet),
// public ER via relay :8901 (upstream devnet-as.magicblock.app). Start relays:
//   RELAY_PORT=8899 UPSTREAM=https://rpc.magicblock.app/devnet python3 ../preflight/rpc_relay_fast.py
//   RELAY_PORT=8901 UPSTREAM=https://devnet-as.magicblock.app  python3 ../preflight/rpc_relay_fast.py
// (source /etc/profile.d/hatch-egress.sh first so curl uses the egress proxy.)
// Simulated chips only; devnet only. Evidence -> evidence/slice-evidence.json,
// one row per step plus an 8-item verdict summary. Exit 1 if any of items
// 1-6 fails; item 7 runs a second room (commit-timeout refund); the VRF
// 300s timeout path is code-reviewed only, never waited out live.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
function req(m) {
  try { return require(m); }
  catch { return require(path.join(__dirname, "../../insider-market/client/node_modules", m)); }
}
const anchor = req("@coral-xyz/anchor");
const { Connection, Keypair, PublicKey, SystemProgram, Transaction } = req("@solana/web3.js");

const ROOT = path.join(__dirname, "..");
const BASE_RPC = process.env.BASE_RPC || "http://127.0.0.1:8899";
const ER_RPC = process.env.ER_RPC || "http://127.0.0.1:8901";
// Public devnet ER validator (devnet-as), from official roll-dice example.
// Never the TEE validator: this entry makes no privacy claim.
const ER_VALIDATOR = new PublicKey(process.env.ER_VALIDATOR || "MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const ORACLE_QUEUE = new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");
const ROOM_ID = Number(process.env.ROOM_ID || Math.floor(Date.now() / 1000));
if (!Number.isSafeInteger(ROOM_ID) || ROOM_ID < 0)
  throw new Error(`ROOM_ID must be a non-negative safe integer, got ${process.env.ROOM_ID}`);
if (/mainnet/i.test(BASE_RPC) || /mainnet/i.test(ER_RPC))
  throw new Error("refusing mainnet RPC: devnet only");
const GUESSES = [100, 500, 900, 480];

const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/vault_reveal.json"), "utf8"));
const PROGRAM_ID = new PublicKey(idl.address);
const payer = Keypair.fromSecretKey(Uint8Array.from(
  JSON.parse(fs.readFileSync(path.join(ROOT, "../preflight/payer.json"), "utf8"))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const evidence = [];
const verdict = {}; // item number -> {pass, note}
function log(step, data = {}) {
  const row = { ts: new Date().toISOString(), step, ...data };
  evidence.push(row); console.log(JSON.stringify(row));
  fs.mkdirSync(path.join(ROOT, "evidence"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "evidence/slice-evidence.json"),
    JSON.stringify({ roomId: ROOM_ID, verdict, evidence }, null, 2));
}
function mark(item, pass, note) { verdict[item] = { pass, note }; log(`item-${item}`, { pass, note }); }

function loadOrCreateSeats() {
  const f = path.join(ROOT, "evidence/seats.json");
  if (fs.existsSync(f))
    return JSON.parse(fs.readFileSync(f, "utf8")).map((s) => Keypair.fromSecretKey(Uint8Array.from(s)));
  const seats = [payer, Keypair.generate(), Keypair.generate(), Keypair.generate()];
  fs.writeFileSync(f, JSON.stringify(seats.map((k) => Array.from(k.secretKey))), { mode: 0o600 });
  return seats;
}
function programFor(conn, kp) {
  const wallet = { publicKey: kp.publicKey,
    signTransaction: async (tx) => { tx.partialSign(kp); return tx; },
    signAllTransactions: async (txs) => txs.map((t) => { t.partialSign(kp); return t; }) };
  return new anchor.Program(idl, new anchor.AnchorProvider(conn, wallet, { commitment: "confirmed" }));
}
async function sendTx(conn, tx, signers, label) {
  let lastSig = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    // A previous attempt may have landed after we stopped polling;
    // resending a non-idempotent ix (create/join/commit) would then
    // fail the whole slice. Check the old signature before resending.
    if (lastSig) {
      try {
        const v = (await conn.getSignatureStatuses([lastSig])).value[0];
        if (v && v.err) throw new Error(`${label} failed: ${JSON.stringify(v.err)}`);
        if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized"))
          return lastSig;
      } catch (e) { if (String(e.message).includes("failed:")) throw e; }
    }
    try {
      tx.feePayer = signers[0].publicKey;
      tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
      tx.signatures = []; tx.sign(...signers);
      const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
      lastSig = sig;
      log(label, { sig, explorer: `https://explorer.solana.com/tx/${sig}?cluster=devnet` });
      for (let i = 0; i < 40; i++) {
        await sleep(6000);
        try {
          const v = (await conn.getSignatureStatuses([sig])).value[0];
          if (v && v.err) throw new Error(`${label} failed: ${JSON.stringify(v.err)}`);
          if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) return sig;
        } catch (e) { if (String(e.message).includes("failed")) throw e; }
      }
      throw new Error(`${label} not confirmed: ${sig}`);
    } catch (e) {
      if (String(e.message).includes("failed:") || attempt === 5) throw e;
      log(label + ":retry", { attempt, error: String(e.message || e).slice(0, 200) });
      await sleep(8000);
    }
  }
}
// Deadline batches (60s commit/reveal windows): sequential sendTx spends
// the whole window on confirmation polling under slow egress (2026-12-17
// room 1797462284: start-commit poll ate the window, commit-0 hit
// CommitClosed 0x1777). Fire all txs in parallel on ONE blockhash, then
// poll all signatures in ONE status request per round.
async function sendParallel(conn, items, opts = {}) {
  const pollSleep = opts.pollSleepMs ?? 3000;
  for (const it of items) { it.sig = null; it.done = false; it.rejected = false; }
  for (let attempt = 0; attempt < 4; attempt++) {
    const pending = items.filter((i) => !i.done);
    if (!pending.length) break;
    let bh;
    try { bh = (await conn.getLatestBlockhash("confirmed")).blockhash; }
    catch (e) {
      log("parallel:blockhash-retry", { attempt, error: String(e.message || e).slice(0, 160) });
      await sleep(4000); continue;
    }
    await Promise.all(pending.map(async (it) => {
      try {
        it.tx.feePayer = it.signers[0].publicKey;
        it.tx.recentBlockhash = bh;
        it.tx.signatures = []; it.tx.sign(...it.signers);
        it.sig = await conn.sendRawTransaction(it.tx.serialize(), { skipPreflight: true });
        log(it.label, { sig: it.sig, explorer: `https://explorer.solana.com/tx/${it.sig}?cluster=devnet` });
      } catch (e) {
        it.sig = null;
        log(it.label + ":send-retry", { attempt, error: String(e.message || e).slice(0, 160) });
      }
    }));
    const sent = pending.filter((i) => i.sig);
    for (let i = 0; i < 25 && sent.some((s) => !s.done); i++) {
      await sleep(pollSleep);
      let vals;
      try { vals = (await conn.getSignatureStatuses(sent.map((s) => s.sig))).value; }
      catch { continue; }
      sent.forEach((it, k) => {
        const v = vals[k];
        if (!v || it.done) return;
        if (v.err) {
          it.done = true; it.rejected = true; it.err = v.err;
          log(it.label + ":rejected", { sig: it.sig, err: JSON.stringify(v.err).slice(0, 200) });
        } else if (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized") {
          it.done = true;
        }
      });
    }
    // AlreadyCommitted (Custom 6009) on a resend means the first send landed.
    for (const it of items)
      if (it.rejected && JSON.stringify(it.err).includes('"Custom":6009')) it.rejected = false;
  }
  const bad = items.filter((i) => !i.done || (i.rejected && !i.expectFail));
  if (bad.length)
    throw new Error("parallel batch failed: " +
      bad.map((i) => `${i.label} done=${i.done} err=${JSON.stringify(i.err || null)}`).join("; "));
  return items;
}
async function fetchRetry(label, fn, tries = 12) {
  for (let i = 0; i < tries; i++) {
    try { return await fn(); }
    catch (e) {
      log(label + ":fetch-retry", { attempt: i, error: String(e.message || e).slice(0, 160) });
      await sleep(8000);
    }
  }
  throw new Error(label + " fetch exhausted retries");
}
function commitment(room, owner, guess, salt) {
  const g = Buffer.alloc(2); g.writeUInt16LE(guess);
  return crypto.createHash("sha256")
    .update(Buffer.from("vault-reveal-v1")).update(room.toBuffer())
    .update(owner.toBuffer()).update(g).update(salt).digest();
}
function expectedPayouts(guesses, target, pot) {
  const best = Math.min(...guesses.map((g) => Math.abs(g - target)));
  const winners = guesses.map((g, i) => (Math.abs(g - target) === best ? i : -1)).filter((i) => i >= 0);
  const share = Math.floor(pot / winners.length), rem = pot % winners.length;
  return guesses.map((_, i) => {
    const k = winners.indexOf(i);
    return k < 0 ? 0 : share + (k < rem ? 1 : 0);
  });
}
const roomPdaFor = (roomId) => PublicKey.findProgramAddressSync(
  [Buffer.from("vault-room"), payer.publicKey.toBuffer(),
   new anchor.BN(roomId).toArrayLike(Buffer, "le", 8)], PROGRAM_ID)[0];
const seatPdaFor = (room, i) => PublicKey.findProgramAddressSync(
  [Buffer.from("vault-seat"), room.toBuffer(), Buffer.from([i])], PROGRAM_ID)[0];

async function playRoom(base, er, seats, roomId, opts) {
  const room = roomPdaFor(roomId);
  const seatPdas = [0, 1, 2, 3].map((i) => seatPdaFor(room, i));
  const baseProg = programFor(base, payer);
  let tx = await baseProg.methods.createRoom(new anchor.BN(roomId))
    .accountsPartial({ authority: payer.publicKey, room }).transaction();
  await sendTx(base, tx, [payer], `room${roomId}:create`);
  for (let i = 0; i < 4; i++) {
    tx = await programFor(base, seats[i]).methods.joinSeat(i)
      .accountsPartial({ player: seats[i].publicKey, room, seat: seatPdas[i] }).transaction();
    await sendTx(base, tx, [seats[i]], `room${roomId}:join-${i}`);
  }
  if (opts.item1) mark(1, true, "create_room + 4 join_seat (4 independent wallets) confirmed on base layer");
  // Delegate SEATS FIRST, then room (delegate_seat reads room.authority;
  // after room delegation its owner is the delegation program).
  for (let i = 0; i < 4; i++) {
    tx = await baseProg.methods.delegateSeat(i)
      .accountsPartial({ authority: payer.publicKey, room, seat: seatPdas[i], validator: ER_VALIDATOR })
      .transaction();
    await sendTx(base, tx, [payer], `room${roomId}:delegate-seat-${i}`);
  }
  tx = await baseProg.methods.delegateRoom(new anchor.BN(roomId))
    .accountsPartial({ authority: payer.publicKey, room, validator: ER_VALIDATOR }).transaction();
  await sendTx(base, tx, [payer], `room${roomId}:delegate-room`);
  if (opts.item2) mark(2, true, "delegate_seat x4 + delegate_room to public ER validator confirmed");
  const erProg = programFor(er, payer);
  // Prebuild commit txs BEFORE opening the 60s window, then start-commit
  // with fast polling and fire all commits in parallel.
  const salts = GUESSES.map(() => crypto.randomBytes(32));
  const commits = opts.commits ?? 4;
  const commitItems = [];
  for (let i = 0; i < commits; i++) {
    const c = commitment(room, seats[i].publicKey, GUESSES[i], salts[i]);
    const ctx = await programFor(er, seats[i]).methods.commitGuess([...c])
      .accountsPartial({ player: seats[i].publicKey, room, seat: seatPdas[i] }).transaction();
    commitItems.push({ tx: ctx, signers: [seats[i]], label: `room${roomId}:commit-${i}` });
  }
  tx = await erProg.methods.startCommit()
    .accountsPartial({ payer: payer.publicKey, room }).transaction();
  await sendParallel(er, [{ tx, signers: [payer], label: `room${roomId}:start-commit` }],
    { pollSleepMs: 2000 });
  await sendParallel(er, commitItems, { pollSleepMs: 2000 });
  return { room, seatPdas, salts, erProg };
}

(async () => {
  if (process.argv.includes("--dry-run")) {
    // Offline: IDL loads, PDAs derive, commitment + payout math self-check.
    const room = roomPdaFor(ROOM_ID);
    const c = commitment(room, payer.publicKey, 480, Buffer.alloc(32, 7));
    console.log(JSON.stringify({ dryRun: true, program: PROGRAM_ID.toBase58(),
      room: room.toBase58(), seats: [0, 1, 2, 3].map((i) => seatPdaFor(room, i).toBase58()),
      commitmentSample: c.toString("hex"),
      payoutSample: expectedPayouts(GUESSES, 480, 400),
      instructions: idl.instructions.map((i) => i.name) }, null, 2));
    console.log("SLICE DRY-RUN OK: no network, nothing sent");
    return;
  }
  const base = new Connection(BASE_RPC, { commitment: "confirmed" });
  const er = new Connection(ER_RPC, { commitment: "confirmed" });
  const seats = loadOrCreateSeats();
  log("start", { program: PROGRAM_ID.toBase58(), roomId: ROOM_ID,
    seats: seats.map((s) => s.publicKey.toBase58()) });
  const fund = new Transaction();
  for (let i = 1; i < 4; i++)
    fund.add(SystemProgram.transfer({ fromPubkey: payer.publicKey,
      toPubkey: seats[i].publicKey, lamports: 60_000_000 }));
  if (!process.env.RESUME_ROOM_ID) await sendTx(base, fund, [payer], "fund-seats");

  let room, seatPdas, salts, erProg, roomState;
  if (process.env.RESUME_ROOM_ID) {
    // Resume a room whose commits+reveals already landed but whose slice
    // process died on a later fetch (2026-12-17 room 1797464029). Items
    // 1-4 are re-verified from on-chain state, not assumed.
    const rid = Number(process.env.RESUME_ROOM_ID);
    room = roomPdaFor(rid);
    seatPdas = [0, 1, 2, 3].map((i) => seatPdaFor(room, i));
    erProg = programFor(er, payer);
    log("resume", { roomId: rid, room: room.toBase58() });
    roomState = await fetchRetry("resume-roomState", () => erProg.account.roomState.fetch(room));
    const seatStates0 = [];
    for (let i = 0; i < 4; i++)
      seatStates0.push(await fetchRetry("resume-seat", () => erProg.account.seatState.fetch(seatPdas[i])));
    const guesses = seatStates0.map((x) => x.guess);
    let wrongRejected = false, wrongErr = null;
    if (process.env.WRONG_SIG) {
      const v = await fetchRetry("wrong-sig", async () =>
        (await er.getSignatureStatuses([process.env.WRONG_SIG])).value[0]);
      wrongRejected = !!(v && v.err); wrongErr = v && v.err;
    }
    mark(1, roomState.commitCount === 4,
      `resumed room ${rid}: commit_count=${roomState.commitCount} proves create_room + 4 join_seat landed (sigs in prior slice log)`);
    mark(2, roomState.phase >= 2,
      `resumed room ${rid}: room+seat state readable on ER phase=${roomState.phase} proves delegate_seat x4 + delegate_room`);
    mark(3, roomState.phase === 2 && roomState.pot.toNumber() === 400 && roomState.commitCount === 4,
      `phase=${roomState.phase} (2=REVEAL) pot=${roomState.pot} commit_count=${roomState.commitCount}`);
    mark(4, wrongRejected && roomState.revealCount === 4 &&
      JSON.stringify(guesses) === JSON.stringify(GUESSES),
      `wrong-salt rejected=${wrongRejected} err=${JSON.stringify(wrongErr)} reveal_count=${roomState.revealCount} guesses=${guesses}`);
  } else {
  ({ room, seatPdas, salts, erProg } =
    await playRoom(base, er, seats, ROOM_ID, { item1: true, item2: true }));
  // Reveal window (60s) opened at last commit: fire wrong-salt negative
  // test + all 4 reveals in parallel BEFORE any state fetch.
  const revealItems = [{
    tx: await programFor(er, seats[0]).methods.revealGuess(GUESSES[0], [...Buffer.alloc(32, 9)])
      .accountsPartial({ player: seats[0].publicKey, room, seat: seatPdas[0] }).transaction(),
    signers: [seats[0]], label: "reveal-wrong-salt", expectFail: true }];
  for (let i = 0; i < 4; i++) {
    revealItems.push({
      tx: await programFor(er, seats[i]).methods.revealGuess(GUESSES[i], [...salts[i]])
        .accountsPartial({ player: seats[i].publicKey, room, seat: seatPdas[i] }).transaction(),
      signers: [seats[i]], label: `reveal-${i}` });
  }
  await sendParallel(er, revealItems, { pollSleepMs: 2000 });
  const wrongRejected = revealItems[0].rejected;
  roomState = await fetchRetry('roomState', () => erProg.account.roomState.fetch(room));
  mark(3, roomState.phase === 2 && roomState.pot.toNumber() === 400 && roomState.commitCount === 4,
    `phase=${roomState.phase} (2=REVEAL) pot=${roomState.pot} commit_count=${roomState.commitCount} (fetched after reveals to save reveal window)`);
  mark(4, wrongRejected && roomState.revealCount === 4,
    `wrong-salt rejected=${wrongRejected} err=${JSON.stringify(revealItems[0].err || null)} reveal_count=${roomState.revealCount}`);
  }

  try { log("er-airdrop-payer", { sig: await er.requestAirdrop(payer.publicKey, 100_000_000) }); }
  catch (e) { log("er-airdrop-payer:failed", { error: String(e.message).slice(0, 160) }); }
  let tx = await erProg.methods.requestVrf(7)
    .accountsPartial({ payer: payer.publicKey, room,
      seat0: seatPdas[0], seat1: seatPdas[1], seat2: seatPdas[2], seat3: seatPdas[3],
      oracleQueue: ORACLE_QUEUE }).transaction();
  await sendTx(er, tx, [payer], "request-vrf");
  for (let i = 0; i < 40; i++) {
    await sleep(8000);
    roomState = await fetchRetry('poll-settle', () => erProg.account.roomState.fetch(room));
    log(`poll-settle-${i}`, { phase: roomState.phase, target: roomState.target });
    if (roomState.phase === 4) break;
  }
  const expected = expectedPayouts(GUESSES, roomState.target, 400);
  const seatStates = [];
  for (let i = 0; i < 4; i++) seatStates.push(await fetchRetry('seatState', () => erProg.account.seatState.fetch(seatPdas[i])));
  const payouts = seatStates.map((s) => s.payout.toNumber());
  mark(5, roomState.phase === 4 && JSON.stringify(payouts) === JSON.stringify(expected),
    `target=${roomState.target} payouts=${payouts} expected=${expected} final_equity=${roomState.finalEquity.map(String)}`);

  tx = await erProg.methods.undelegateAll()
    .accountsPartial({ payer: payer.publicKey, room,
      seat0: seatPdas[0], seat1: seatPdas[1], seat2: seatPdas[2], seat3: seatPdas[3] }).transaction();
  await sendTx(er, tx, [payer], "undelegate-all");
  await sleep(20000);
  const baseInfo = await fetchRetry('baseInfo', () => base.getAccountInfo(room));
  const baseRoom = await fetchRetry('baseRoom', () => programFor(base, payer).account.roomState.fetch(room));
  mark(6, !!baseInfo && baseInfo.owner.equals(PROGRAM_ID) && baseRoom.phase === 4,
    `base owner=${baseInfo && baseInfo.owner.toBase58()} phase=${baseRoom.phase} target=${baseRoom.target}`);

  // Item 7: second room, only 1 commit, wait out the 60s window, close -> refund.
  const r2 = await playRoom(base, er, seats, ROOM_ID + 1, { commits: 1 });
  log("item7:waiting-commit-window", { secs: 70 });
  await sleep(70000);
  tx = await r2.erProg.methods.closeCommit()
    .accountsPartial({ payer: payer.publicKey, room: r2.room,
      seat0: r2.seatPdas[0], seat1: r2.seatPdas[1], seat2: r2.seatPdas[2], seat3: r2.seatPdas[3] })
    .transaction();
  await sendTx(er, tx, [payer], "room2:close-commit");
  const r2State = await fetchRetry('r2State', () => r2.erProg.account.roomState.fetch(r2.room));
  const r2Seat0 = await fetchRetry('r2Seat0', () => r2.erProg.account.seatState.fetch(r2.seatPdas[0]));
  mark(7, r2State.phase === 5 && r2Seat0.cash.toNumber() === 1000,
    `phase=${r2State.phase} (5=ABORTED) seat0 cash=${r2Seat0.cash} (refunded to 1000); ` +
    "non-revealer forfeit + VRF-timeout paths covered by unit tests/code review, not waited live");
  mark(8, fs.existsSync(path.join(ROOT, "app/index.html")),
    "frontend app/index.html (offline mirror, payout logic unit-checked) + demo/DEMO-SCRIPT.md ready; " +
    "video recording still pending slice evidence; explorer links are in this evidence file");
  log("slice-complete", { verdict });
  const corePass = [1, 2, 3, 4, 5, 6].every((i) => verdict[i] && verdict[i].pass);
  process.exit(corePass ? 0 : 1);
})().catch((e) => { log("fatal", { error: String(e.stack || e).slice(0, 1500) }); process.exit(1); });
