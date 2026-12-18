#!/usr/bin/env python3
"""Generate target/idl/vault_reveal.json by hand (anchor idl build needs a
nightly download the slow egress cannot fetch). Discriminators are the
standard sha256 formulas; delegate/vrf/commit macro-injected accounts mirror
the insider-market IDL, which was cross-checked against SDK macro source and
the official examples. Run: python3 client/gen-idl.py [--check]
--check regenerates in memory and diffs against the file on disk."""
import hashlib, json, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "target/idl/vault_reveal.json"
PROGRAM_ID = "7MQR3rmgVAK1dgKEVtspfebQfR9VbDJNBEuuKTuRLrPi"
DELEGATION = "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh"
# base58 decode for the const program bytes in buffer PDA seeds
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
def b58decode(s):
    n = 0
    for c in s:
        n = n * 58 + B58.index(c)
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big")
    pad = len(s) - len(s.lstrip("1"))
    return b"\x00" * pad + raw

def disc(kind, name):
    return list(hashlib.sha256(f"{kind}:{name}".encode()).digest()[:8])

def delegate_accounts(field):
    return [
        {"name": f"buffer_{field}", "writable": True, "pda": {
            "seeds": [{"kind": "const", "value": list(b"buffer")},
                      {"kind": "account", "path": field}],
            "program": {"kind": "const", "value": list(b58decode(PROGRAM_ID))}}},
        {"name": f"delegation_record_{field}", "writable": True, "pda": {
            "seeds": [{"kind": "const", "value": list(b"delegation")},
                      {"kind": "account", "path": field}],
            "program": {"kind": "account", "path": "delegation_program"}}},
        {"name": f"delegation_metadata_{field}", "writable": True, "pda": {
            "seeds": [{"kind": "const", "value": list(b"delegation-metadata")},
                      {"kind": "account", "path": field}],
            "program": {"kind": "account", "path": "delegation_program"}}},
    ]

def ix(name, accounts, args):
    return {"name": name, "discriminator": disc("global", name),
            "accounts": accounts, "args": args}

W = {"writable": True}
WS = {"writable": True, "signer": True}
S = {"signer": True}
SYS = {"name": "system_program", "address": "11111111111111111111111111111111"}
def a(name, **kw):
    return {"name": name, **kw}
def seats(**kw):
    return [a(f"seat{i}", **kw) for i in range(4)]

instructions = [
    ix("create_room", [a("authority", **WS), a("room", **W), SYS],
       [{"name": "room_id", "type": "u64"}]),
    ix("join_seat", [a("player", **WS), a("room", **W), a("seat", **W), SYS],
       [{"name": "seat_idx", "type": "u8"}]),
    ix("delegate_room",
       [a("authority", **S)] + delegate_accounts("room") +
       [a("room", **W), a("validator", optional=True),
        a("owner_program", address=PROGRAM_ID),
        a("delegation_program", address=DELEGATION), SYS],
       [{"name": "room_id", "type": "u64"}]),
    ix("delegate_seat",
       [a("authority", **S), a("room")] + delegate_accounts("seat") +
       [a("seat", **W), a("validator", optional=True),
        a("owner_program", address=PROGRAM_ID),
        a("delegation_program", address=DELEGATION), SYS],
       [{"name": "seat_idx", "type": "u8"}]),
    ix("start_commit", [a("payer", **WS), a("room", **W)], []),
    ix("commit_guess", [a("player", **WS), a("room", **W), a("seat", **W)],
       [{"name": "commitment", "type": {"array": ["u8", 32]}}]),
    ix("close_commit", [a("payer", **WS), a("room", **W)] + seats(**W), []),
    ix("reveal_guess", [a("player", **WS), a("room", **W), a("seat", **W)],
       [{"name": "guess", "type": "u16"},
        {"name": "salt", "type": {"array": ["u8", 32]}}]),
    ix("request_vrf",
       [a("payer", **WS), a("room", **W)] + seats() +
       [a("oracle_queue", **W),
        a("program_identity", pda={"seeds": [{"kind": "const", "value": list(b"identity")}]}),
        a("vrf_program", address="Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz"),
        a("slot_hashes", address="SysvarS1otHashes111111111111111111111111111"),
        SYS],
       [{"name": "client_seed", "type": "u8"}]),
    ix("callback_randomness",
       [a("vrf_program_identity", signer=True, address="9irBy75QS2BN81FUgXuHcjqceJJRuc9oDkAe8TKVvvAw"), a("room", **W)] + seats(**W),
       [{"name": "randomness", "type": {"array": ["u8", 32]}},
        {"name": "client_seed", "type": "u8"}]),
    ix("abort_no_reveals", [a("payer", **WS), a("room", **W)] + seats(**W), []),
    ix("abort_vrf_timeout", [a("payer", **WS), a("room", **W)] + seats(**W), []),
    ix("undelegate_all",
       [a("payer", **WS), a("room", **W)] + seats(**W) +
       [a("magic_program", address="Magic11111111111111111111111111111111111111"),
        a("magic_context", writable=True, address="MagicContext1111111111111111111111111111111")], []),
    ix("process_undelegation",
       [a("base_account", **W), a("buffer"), a("payer", **W),
        a("system_program")],
       [{"name": "account_seeds", "type": {"vec": "bytes"}}]),
]

def fields(spec):
    return [{"name": n, "type": t} for n, t in spec]

types = [
    {"name": "RoomState", "type": {"kind": "struct", "fields": fields([
        ("authority", "pubkey"), ("room_id", "u64"), ("phase", "u8"),
        ("seat_count", "u8"), ("seats", {"array": ["pubkey", 4]}),
        ("commit_count", "u8"), ("reveal_count", "u8"), ("pot", "i64"),
        ("commit_deadline", "i64"), ("reveal_deadline", "i64"),
        ("vrf_requested_at", "i64"), ("vrf_consumed", "bool"),
        ("target", "i32"), ("winners_mask", "u8"),
        ("final_equity", {"array": ["i64", 4]}), ("bump", "u8")])}},
    {"name": "SeatState", "type": {"kind": "struct", "fields": fields([
        ("room", "pubkey"), ("owner", "pubkey"), ("seat_idx", "u8"),
        ("cash", "i64"), ("committed", "bool"),
        ("commitment", {"array": ["u8", 32]}), ("revealed", "bool"),
        ("guess", "i32"), ("payout", "i64"), ("bump", "u8")])}},
]

idl = {
    "address": PROGRAM_ID,
    "metadata": {"name": "vault_reveal", "version": "0.1.0", "spec": "0.1.0"},
    "instructions": instructions,
    "accounts": [{"name": n, "discriminator": disc("account", n)}
                 for n in ("RoomState", "SeatState")],
    "types": types,
}

if "--check" in sys.argv:
    on_disk = json.loads(OUT.read_text())
    assert on_disk == idl, "IDL on disk differs from generator output"
    print(f"IDL check OK: {len(instructions)} instructions, {OUT}")
else:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(idl, indent=2) + "\n")
    print(f"wrote {OUT}: {len(instructions)} instructions")
