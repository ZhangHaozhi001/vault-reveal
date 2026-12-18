// Vault Reveal devnet deploy driver (loader-v3, sBPF v3 only).
//
// Why not `solana program deploy`: its ~30s RPC timeout cannot survive this
// egress (single requests routinely take 45-90s). Why not the old
// redeploy-v3.js shape: it signed ALL chunk txs with ONE blockhash and sent
// batches sequentially over the slow egress, so every batch after the first
// ~20 chunks carried an expired blockhash and silently never landed
// (written stuck at 20/464 for hours), and its verify step pulled the whole
// remaining ~400KB buffer in one response, which the relay always dropped.
// This driver fixes both: fresh blockhash per batch of 20, and byte-verify
// only that batch's <=18KB slice before moving on. State is saved after
// every batch, so any kill resumes where it stopped.
//
// Usage:
//   node client/deploy.js --dry-run       offline plan + artifact checks
//   node client/deploy.js                 deploy via local relay :8899
//   node client/deploy.js --close-buffer  rollback: close buffer, reclaim rent
// Env: BASE_RPC (default http://127.0.0.1:8899), BATCH (default 20).
// Devnet only. No mainnet, no real money: payer is the preflight devnet key.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
function req(m) {
  try { return require(m); }
  catch { return require(path.join(__dirname, "../../insider-market/client/node_modules", m)); }
}
const { Connection, Keypair, PublicKey, SystemProgram, Transaction,
        TransactionInstruction, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY } = req("@solana/web3.js");

const ROOT = path.join(__dirname, "..");
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const RPC = process.env.BASE_RPC || "http://127.0.0.1:8899";
if (/mainnet/i.test(RPC)) throw new Error("refusing mainnet RPC: devnet only");
const BATCH = Number(process.env.BATCH || 20);
if (!Number.isInteger(BATCH) || BATCH < 1 || BATCH > 20)
  throw new Error(`BATCH must be an integer in [1,20], got ${process.env.BATCH}`);
const CHUNK = 900;
// Env overrides let the same fixed driver resume the Insider Market deploy:
//   SO_PATH=../insider-market/target/deploy/insider_market-v3.so
//   PROGRAM_KP=../insider-market/target/deploy/insider_market-keypair.json
//   BUFFER_KP=../insider-market/evidence/deploy-buffer-v3.json
//   STATE_PATH=../insider-market/evidence/deploy-state-v3.json
//   EXPECTED_PROGRAM=Ebn3TdqmpPhhSL6fn7eziBmecVdHexkySXdhQD7c1eah
const EXPECTED_PROGRAM = process.env.EXPECTED_PROGRAM || "7MQR3rmgVAK1dgKEVtspfebQfR9VbDJNBEuuKTuRLrPi";
const SO_PATH = process.env.SO_PATH || path.join(ROOT, "target/deploy/vault_reveal-v3.so");
const PROGRAM_KP = process.env.PROGRAM_KP || path.join(ROOT, "target/deploy/vault_reveal-keypair.json");
const BUFFER_KP = process.env.BUFFER_KP || path.join(ROOT, "evidence/deploy-buffer.json");
const STATE_PATH = process.env.STATE_PATH || path.join(ROOT, "evidence/deploy-state.json");
const PAYER_KP = path.join(ROOT, "../preflight/payer.json");
const rent = (size) => (128 + size) * 6960;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadKp(p) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
}
function artifact() {
  const so = fs.readFileSync(SO_PATH);
  if (so.subarray(0, 4).toString("hex") !== "7f454c46") throw new Error("not an ELF");
  const eFlags = so.readUInt32LE(48);
  if (eFlags !== 3) throw new Error(`e_flags=${eFlags}, need sBPF v3 (devnet SIMD-0500 rejects v0)`);
  return { so, sha256: crypto.createHash("sha256").update(so).digest("hex") };
}
function plan() {
  const { so, sha256 } = artifact();
  const programKp = loadKp(PROGRAM_KP);
  if (programKp.publicKey.toBase58() !== EXPECTED_PROGRAM)
    throw new Error(`program keypair ${programKp.publicKey} != declare_id ${EXPECTED_PROGRAM}`);
  const chunks = Math.ceil(so.length / CHUNK);
  const bufferRent = rent(37 + so.length);
  const programdataRent = rent(45 + so.length);
  const programRent = rent(36);
  const feeBudget = 50_000_000; // 0.05 SOL: ~450 chunk txs + deploy + retries
  return {
    program: EXPECTED_PROGRAM, soBytes: so.length, sha256, eFlags: 3,
    chunks, chunkBytes: CHUNK, batch: BATCH, batches: Math.ceil(chunks / BATCH),
    bufferRentSol: bufferRent / 1e9, programdataRentSol: programdataRent / 1e9,
    programRentSol: programRent / 1e9, feeBudgetSol: feeBudget / 1e9,
    peakSol: (bufferRent + programdataRent + programRent + feeBudget) / 1e9,
    note: "peak = buffer rent (reclaimed at deploy) + programdata rent (locked) + fees; payer must hold peak BEFORE creating the buffer",
    rpc: RPC, bufferKeypairExists: fs.existsSync(BUFFER_KP),
    stateExists: fs.existsSync(STATE_PATH),
  };
}

async function rpcBatch(payload) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 110000);
  try {
    const res = await fetch(RPC, { method: "POST", signal: ctl.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    return await res.json();
  } finally { clearTimeout(t); }
}
async function rpcCall(method, params) {
  const j = await rpcBatch({ jsonrpc: "2.0", id: 1, method, params });
  if (!j || j.error) throw new Error(`${method}: ${JSON.stringify(j && j.error).slice(0, 200)}`);
  return j.result;
}
async function retry(label, fn, tries = 10) {
  for (let i = 0; i < tries; i++) {
    try { return await fn(); }
    catch (e) { console.log(label, "retry", i, String(e.message || e).slice(0, 160)); await sleep(6000); }
  }
  throw new Error(label + " exhausted retries");
}

async function main() {
  const args = process.argv.slice(2);
  const p = plan();
  console.log(JSON.stringify(p, null, 2));
  if (args.includes("--dry-run")) { console.log("DRY-RUN OK: no network, nothing sent"); return; }

  const { so } = artifact();
  const payer = loadKp(PAYER_KP);
  const programKp = loadKp(PROGRAM_KP);
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  let bufferKp;
  if (fs.existsSync(BUFFER_KP)) bufferKp = loadKp(BUFFER_KP);
  else {
    bufferKp = Keypair.generate();
    fs.writeFileSync(BUFFER_KP, JSON.stringify(Array.from(bufferKp.secretKey)), { mode: 0o600 });
    console.log("generated buffer keypair", bufferKp.publicKey.toBase58());
  }
  const conn = new Connection(RPC, { commitment: "confirmed" });
  console.log("payer", payer.publicKey.toBase58(), "buffer", bufferKp.publicKey.toBase58());

  let state = fs.existsSync(STATE_PATH)
    ? JSON.parse(fs.readFileSync(STATE_PATH, "utf8"))
    : { written: [], bufferCreated: false, deployed: false };
  if (state.soSha256 && state.soSha256 !== p.sha256)
    throw new Error("state was for a different .so; close the old buffer (--close-buffer), delete state, rerun");
  state.soSha256 = p.sha256; state.soBytes = p.soBytes;
  const save = () => fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  save();

  const existing = await retry("getProgram", () => conn.getAccountInfo(programKp.publicKey));
  if (existing && existing.executable) {
    console.log("already deployed + executable:", programKp.publicKey.toBase58());
    state.deployed = true; save(); return;
  }
  if (existing) throw new Error("program account exists but is not executable; manual inspection needed");

  async function sendAndConfirm(tx, signers, label) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const bh = await retry(label + ":blockhash", () => conn.getLatestBlockhash("confirmed"));
      tx.recentBlockhash = bh.blockhash; tx.feePayer = payer.publicKey;
      tx.signatures = []; tx.sign(...signers);
      let sig;
      try { sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true }); }
      catch (e) { console.log(label, "send retry", attempt, String(e.message || e).slice(0, 160)); await sleep(6000); continue; }
      console.log(label, "sig", sig);
      for (let i = 0; i < 30; i++) {
        await sleep(8000);
        try {
          const st = (await conn.getSignatureStatuses([sig])).value[0];
          if (st && st.err) throw new Error(label + " tx error " + JSON.stringify(st.err));
          if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
        } catch (e) { if (String(e.message).includes("tx error")) throw e; }
      }
      console.log(label, "not confirmed, resending fresh");
    }
    throw new Error(label + " never confirmed");
  }
  const closeBufferTx = () => new Transaction().add(new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: bufferKp.publicKey, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([5, 0, 0, 0]),
  }));

  if (args.includes("--close-buffer")) {
    const info = await retry("getBuffer", () => conn.getAccountInfo(bufferKp.publicKey));
    if (!info) { console.log("no buffer account; nothing to roll back"); return; }
    await sendAndConfirm(closeBufferTx(), [payer], "close-buffer");
    state.bufferCreated = false; state.written = []; save();
    console.log("buffer closed, rent reclaimed to payer");
    return;
  }

  // Balance gate BEFORE creating the buffer (main-case lesson: never
  // discover the double-rent peak halfway through).
  // If the buffer already exists its rent is already paid; only the
  // programdata rent + fees remain to be covered.
  const need = state.bufferCreated
    ? Math.ceil((p.programdataRentSol + p.programRentSol + p.feeBudgetSol) * 1e9)
    : Math.ceil(p.peakSol * 1e9);
  for (let i = 0; ; i++) {
    const bal = await retry("balance", () => conn.getBalance(payer.publicKey));
    console.log("payer balance", bal / 1e9, "SOL, peak need", need / 1e9);
    if (bal >= need) break;
    if (i >= 10) throw new Error("payer cannot reach peak balance via faucet; aborting before buffer creation");
    try { console.log("airdrop", await conn.requestAirdrop(payer.publicKey, 1e9)); }
    catch (e) { console.log("airdrop err", String(e.message || e).slice(0, 160)); }
    await sleep(15000);
  }

  if (!state.bufferCreated) {
    const bufInfo = await retry("getBuffer", () => conn.getAccountInfo(bufferKp.publicKey));
    if (bufInfo) {
      if (!bufInfo.owner.equals(LOADER)) throw new Error("buffer account owner is not the loader");
      if (bufInfo.data.length !== 37 + so.length) throw new Error("buffer size mismatch for this .so");
      const authority = new PublicKey(bufInfo.data.subarray(5, 37));
      if (!authority.equals(payer.publicKey)) throw new Error("buffer authority is not payer");
      console.log("buffer already exists and matches; resuming writes");
    } else {
      const space = 37 + so.length;
      const tx = new Transaction()
        .add(SystemProgram.createAccount({
          fromPubkey: payer.publicKey, newAccountPubkey: bufferKp.publicKey,
          lamports: rent(space), space, programId: LOADER }))
        .add(new TransactionInstruction({
          programId: LOADER,
          keys: [
            { pubkey: bufferKp.publicKey, isSigner: false, isWritable: true },
            { pubkey: payer.publicKey, isSigner: false, isWritable: false },
          ],
          data: Buffer.from([0, 0, 0, 0]),
        }));
      await sendAndConfirm(tx, [payer, bufferKp], "create-buffer");
    }
    state.bufferCreated = true; save();
  }

  const offsets = [];
  for (let o = 0; o < so.length; o += CHUNK) offsets.push(o);
  const written = new Set(state.written);

  async function verifySlice(batchOffsets) {
    // One small dataSlice read per batch (<=18KB), never the whole buffer.
    const start = Math.min(...batchOffsets);
    const end = Math.min(Math.max(...batchOffsets) + CHUNK, so.length);
    const result = await rpcCall("getAccountInfo",
      [bufferKp.publicKey.toBase58(), { encoding: "base64",
        dataSlice: { offset: 37 + start, length: end - start } }]);
    const data = Buffer.from(result.value.data[0], "base64");
    const ok = [];
    for (const o of batchOffsets) {
      const chunk = so.subarray(o, Math.min(o + CHUNK, so.length));
      if (data.subarray(o - start, o - start + chunk.length).equals(chunk)) ok.push(o);
    }
    return ok;
  }

  // Pre-verify in batch-sized slices: earlier runs may have landed chunks
  // without local confirmation.
  for (let i = 0; i < offsets.length; i += BATCH) {
    const batch = offsets.slice(i, i + BATCH).filter((o) => !written.has(o));
    if (!batch.length) continue;
    try {
      for (const o of await verifySlice(batch)) written.add(o);
    } catch (e) { console.log("pre-verify slice failed:", String(e.message || e).slice(0, 140)); }
    state.written = [...written].sort((x, y) => x - y); save();
    console.log(`pre-verify progress ${written.size}/${offsets.length}`);
  }

  for (let round = 0; written.size < offsets.length; round++) {
    if (round > 80) throw new Error("write rounds exhausted; state saved, rerun to resume");
    const remaining = offsets.filter((o) => !written.has(o));
    const batch = remaining.slice(0, BATCH);
    // Fresh blockhash for THIS batch only.
    const bh = await retry("write:blockhash", () => conn.getLatestBlockhash("confirmed"));
    const payload = batch.map((offset, j) => {
      const bytes = so.subarray(offset, Math.min(offset + CHUNK, so.length));
      const data = Buffer.alloc(16 + bytes.length);
      data.writeUInt32LE(1, 0); data.writeUInt32LE(offset, 4);
      data.writeBigUInt64LE(BigInt(bytes.length), 8); bytes.copy(data, 16);
      const tx = new Transaction().add(new TransactionInstruction({
        programId: LOADER,
        keys: [
          { pubkey: bufferKp.publicKey, isSigner: false, isWritable: true },
          { pubkey: payer.publicKey, isSigner: true, isWritable: false },
        ],
        data,
      }));
      tx.recentBlockhash = bh.blockhash; tx.feePayer = payer.publicKey; tx.sign(payer);
      return { jsonrpc: "2.0", id: j, method: "sendTransaction",
               params: [tx.serialize().toString("base64"), { encoding: "base64", skipPreflight: true }] };
    });
    try {
      const arr = await rpcBatch(payload);
      if (!Array.isArray(arr)) throw new Error("batch non-array " + JSON.stringify(arr).slice(0, 160));
      const sent = arr.filter((r) => r.result).length;
      console.log(`round ${round}: sent ${sent}/${batch.length} (written ${written.size}/${offsets.length})`);
    } catch (e) {
      console.log(`round ${round}: batch send failed:`, String(e.message || e).slice(0, 160));
    }
    await sleep(15000);
    try {
      for (const o of await verifySlice(batch)) written.add(o);
    } catch (e) { console.log("verify slice failed:", String(e.message || e).slice(0, 140)); }
    state.written = [...written].sort((x, y) => x - y); save();
    console.log(`round ${round}: written total ${written.size}/${offsets.length}`);
  }
  console.log("all chunks written and byte-verified");

  const [programData] = PublicKey.findProgramAddressSync([programKp.publicKey.toBuffer()], LOADER);
  const deployData = Buffer.alloc(12);
  deployData.writeUInt32LE(2, 0);
  deployData.writeBigUInt64LE(BigInt(so.length), 4);
  const tx = new Transaction()
    .add(SystemProgram.createAccount({
      fromPubkey: payer.publicKey, newAccountPubkey: programKp.publicKey,
      lamports: rent(36), space: 36, programId: LOADER }))
    .add(new TransactionInstruction({
      programId: LOADER,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: programData, isSigner: false, isWritable: true },
        { pubkey: programKp.publicKey, isSigner: false, isWritable: true },
        { pubkey: bufferKp.publicKey, isSigner: false, isWritable: true },
        { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: payer.publicKey, isSigner: true, isWritable: false },
      ],
      data: deployData,
    }));
  const sig = await sendAndConfirm(tx, [payer, programKp], "deploy");
  const info = await retry("verify-executable", () => conn.getAccountInfo(programKp.publicKey));
  if (!info || !info.executable) throw new Error("deploy sent but program not executable on readback");
  const pd = await retry("verify-programdata", () => conn.getAccountInfo(programData));
  state.deployed = true; state.deploySig = sig;
  state.programData = programData.toBase58();
  state.explorer = `https://explorer.solana.com/address/${EXPECTED_PROGRAM}?cluster=devnet`;
  save();
  console.log("DEPLOYED executable=true owner=" + info.owner.toBase58() +
              " programdataLamports=" + (pd && pd.lamports) + " sig=" + sig);
  console.log(state.explorer);
}
main().catch((e) => { console.error("FATAL", e.message || e); process.exit(1); });
