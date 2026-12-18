//! Vault Reveal — Solana Blitz v11 FALLBACK skeleton (case 3', public ER + VRF).
//!
//! Commit-reveal guessing vault: 4 seats each stake simulated chips and
//! commit a hashed guess of a number in [0, 1000). After every guess is
//! locked and revealed, MagicBlock VRF draws the vault target; the closest
//! guess(es) split the pot. Runs on a PUBLIC Ephemeral Rollup: all state is
//! readable by anyone, and we make NO privacy claim. Fairness comes from
//! ordering, not secrecy:
//!   1. commit-reveal stops copycat guesses (only hashes are public while
//!      guesses are being placed), and
//!   2. the VRF request is sent only AFTER reveals close, so nobody —
//!      player, host, or observer of the public VRF output — can adapt a
//!      guess to the target. The target does not exist until guesses are
//!      immutable.
//!
//! Structure deliberately mirrors insider-market (seats, phase machine,
//! delegate / VRF callback / commit-undelegate patterns) minus everything
//! Private-ER-specific: no SeatInbox, no SecretState, no ephemeral
//! permissions, no TEE validator pinning. If Private ER is the failing
//! component (PREP P1-6 branch A), this shares no failure point with it
//! beyond the public ER + VRF stack itself.
//!
//! Chips are simulated (no real assets), same honesty stance as the main
//! entry. Settlement is deterministic: ties split the pot equally, the
//! integer remainder goes one chip each in seat order (PREP P1-5 style).
//! A VRF timeout aborts the whole room with refunds — never a selective
//! redraw (PREP P1-4); a new game is a new room_id.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::{
    anchor::{commit, delegate, ephemeral, vrf, vrf_callback},
    cpi::DelegateConfig,
    ephem::MagicIntentBundleBuilder,
    vrf::{
        instructions::{create_request_scoped_randomness_ix, RequestRandomnessParams},
        types::SerializableAccountMeta,
    },
};

declare_id!("7MQR3rmgVAK1dgKEVtspfebQfR9VbDJNBEuuKTuRLrPi");

pub const ROOM_SEED: &[u8] = b"vault-room";
pub const SEAT_SEED: &[u8] = b"vault-seat";
/// Domain separator for guess commitments; binds room + owner so a
/// commitment cannot be replayed in another room or by another seat.
pub const COMMIT_DOMAIN: &[u8] = b"vault-reveal-v1";

pub const SEATS: usize = 4;
pub const START_CASH: i64 = 1000;
pub const ENTRY: i64 = 100;
pub const GUESS_RANGE: u16 = 1000; // guesses and target live in [0, 1000)
pub const COMMIT_WINDOW_SECS: i64 = 60;
pub const REVEAL_WINDOW_SECS: i64 = 60;
/// After this, anyone may abort a randomness-pending room for refunds.
pub const VRF_TIMEOUT_SECS: i64 = 300;

pub mod phase {
    pub const LOBBY: u8 = 0;
    pub const COMMIT: u8 = 1;
    pub const REVEAL: u8 = 2;
    pub const RANDOMNESS_PENDING: u8 = 3;
    pub const SETTLED: u8 = 4;
    pub const ABORTED: u8 = 5;
}

/// Commitment = sha256(domain || room || owner || guess_le || salt).
/// The client computes this off-chain; `reveal_guess` recomputes on-chain.
pub fn commitment_for(room: &Pubkey, owner: &Pubkey, guess: u16, salt: &[u8; 32]) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[
        COMMIT_DOMAIN,
        room.as_ref(),
        owner.as_ref(),
        &guess.to_le_bytes(),
        salt.as_ref(),
    ])
    .to_bytes()
}

fn splitmix(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e3779b97f4a7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}

/// Vault target derived from the VRF output. Public derivation is fine here:
/// guesses were locked before the request was sent.
pub fn target_from_randomness(randomness: &[u8; 32]) -> u16 {
    let word = u64::from_le_bytes(randomness[0..8].try_into().unwrap());
    (splitmix(word ^ 0x7661756c74) % GUESS_RANGE as u64) as u16
}

/// Pure settlement math, unit-tested below. `guesses[i] = None` means the
/// seat never revealed (stake forfeited into the pot, no payout).
/// Returns per-seat payout from the pot; payouts always sum to `pot`
/// when at least one seat revealed.
pub fn compute_payouts(guesses: &[Option<u16>; SEATS], target: u16, pot: i64) -> [i64; SEATS] {
    let mut payouts = [0i64; SEATS];
    let best = guesses
        .iter()
        .flatten()
        .map(|g| g.abs_diff(target))
        .min();
    let best = match best {
        Some(b) => b,
        None => return payouts,
    };
    let winners: Vec<usize> = (0..SEATS)
        .filter(|&i| guesses[i].map(|g| g.abs_diff(target)) == Some(best))
        .collect();
    let n = winners.len() as i64;
    let share = pot / n;
    let remainder = pot % n;
    for (k, &i) in winners.iter().enumerate() {
        payouts[i] = share + if (k as i64) < remainder { 1 } else { 0 };
    }
    payouts
}

#[ephemeral]
#[program]
pub mod vault_reveal {
    use super::*;

    /// Base layer: create the room. All state is public from birth.
    pub fn create_room(ctx: Context<CreateRoom>, room_id: u64) -> Result<()> {
        let room = &mut ctx.accounts.room;
        room.authority = ctx.accounts.authority.key();
        room.room_id = room_id;
        room.phase = phase::LOBBY;
        room.seat_count = 0;
        room.seats = [Pubkey::default(); SEATS];
        room.commit_count = 0;
        room.reveal_count = 0;
        room.pot = 0;
        room.commit_deadline = 0;
        room.reveal_deadline = 0;
        room.vrf_requested_at = 0;
        room.vrf_consumed = false;
        room.target = -1;
        room.winners_mask = 0;
        room.final_equity = [0; SEATS];
        room.bump = ctx.bumps.room;
        Ok(())
    }

    /// Base layer, Lobby only: take a seat. One seat per wallet.
    pub fn join_seat(ctx: Context<JoinSeat>, seat_idx: u8) -> Result<()> {
        require!((seat_idx as usize) < SEATS, GameError::BadSeat);
        let room = &mut ctx.accounts.room;
        require!(room.phase == phase::LOBBY, GameError::WrongPhase);
        require!(
            room.seats[seat_idx as usize] == Pubkey::default(),
            GameError::SeatTaken
        );
        for s in room.seats.iter() {
            require!(*s != ctx.accounts.player.key(), GameError::AlreadySeated);
        }
        room.seats[seat_idx as usize] = ctx.accounts.player.key();
        room.seat_count += 1;

        let seat = &mut ctx.accounts.seat;
        seat.room = room.key();
        seat.owner = ctx.accounts.player.key();
        seat.seat_idx = seat_idx;
        seat.cash = START_CASH;
        seat.committed = false;
        seat.commitment = [0; 32];
        seat.revealed = false;
        seat.guess = -1;
        seat.payout = 0;
        seat.bump = ctx.bumps.seat;
        Ok(())
    }

    /// Delegate the room to the (public) ER. `validator` is optional:
    /// pass the public devnet ER validator at switch time, never a TEE one.
    pub fn delegate_room(ctx: Context<DelegateRoom>, room_id: u64) -> Result<()> {
        if ctx.accounts.room.owner != &ephemeral_rollups_sdk::id() {
            let authority = ctx.accounts.authority.key();
            ctx.accounts.delegate_room(
                &ctx.accounts.authority,
                &[ROOM_SEED, authority.as_ref(), &room_id.to_le_bytes()],
                DelegateConfig {
                    validator: ctx.accounts.validator.as_ref().map(|v| v.key()),
                    ..Default::default()
                },
            )?;
        }
        Ok(())
    }

    pub fn delegate_seat(ctx: Context<DelegateSeat>, seat_idx: u8) -> Result<()> {
        if ctx.accounts.seat.owner != &ephemeral_rollups_sdk::id() {
            let room_key = ctx.accounts.room.key();
            ctx.accounts.delegate_seat(
                &ctx.accounts.authority,
                &[SEAT_SEED, room_key.as_ref(), &[seat_idx]],
                DelegateConfig {
                    validator: ctx.accounts.validator.as_ref().map(|v| v.key()),
                    ..Default::default()
                },
            )?;
        }
        Ok(())
    }

    /// ER: host opens the commit window once all seats are filled
    /// (bot-filled training seats use the same join path).
    pub fn start_commit(ctx: Context<RoomOnly>) -> Result<()> {
        let room = &mut ctx.accounts.room;
        require!(room.phase == phase::LOBBY, GameError::WrongPhase);
        require!(
            ctx.accounts.payer.key() == room.authority,
            GameError::NotAuthority
        );
        require!(room.seat_count as usize == SEATS, GameError::SeatsNotFull);
        room.phase = phase::COMMIT;
        room.commit_deadline = Clock::get()?.unix_timestamp + COMMIT_WINDOW_SECS;
        Ok(())
    }

    /// ER: commit a hashed guess; ENTRY chips move into the pot.
    /// Last commit auto-opens the reveal window.
    pub fn commit_guess(ctx: Context<SeatAction>, commitment: [u8; 32]) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;
        require!(room.phase == phase::COMMIT, GameError::WrongPhase);
        require!(now <= room.commit_deadline, GameError::CommitClosed);
        let seat = &mut ctx.accounts.seat;
        require!(seat.owner == ctx.accounts.player.key(), GameError::NotSeatOwner);
        require!(!seat.committed, GameError::AlreadyCommitted);
        require!(seat.cash >= ENTRY, GameError::InsufficientCash);
        seat.cash -= ENTRY;
        seat.committed = true;
        seat.commitment = commitment;
        room.pot += ENTRY;
        room.commit_count += 1;
        if room.commit_count as usize == SEATS {
            room.phase = phase::REVEAL;
            room.reveal_deadline = now + REVEAL_WINDOW_SECS;
        }
        Ok(())
    }

    /// ER: after the commit deadline, anyone advances the room.
    /// Fewer than 2 commits aborts with refunds to whoever committed.
    pub fn close_commit(mut ctx: Context<AllSeats>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(ctx.accounts.room.phase == phase::COMMIT, GameError::WrongPhase);
        require!(now > ctx.accounts.room.commit_deadline, GameError::CommitOpen);
        let room = &mut ctx.accounts.room;
        if room.commit_count >= 2 {
            room.phase = phase::REVEAL;
            room.reveal_deadline = now + REVEAL_WINDOW_SECS;
        } else {
            let AllSeats { room, seat0, seat1, seat2, seat3, .. } = &mut ctx.accounts;
            refund_committed(room, &mut [seat0, seat1, seat2, seat3]);
            room.phase = phase::ABORTED;
        }
        Ok(())
    }

    /// ER: reveal guess + salt; must match the earlier commitment.
    pub fn reveal_guess(ctx: Context<SeatAction>, guess: u16, salt: [u8; 32]) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;
        require!(room.phase == phase::REVEAL, GameError::WrongPhase);
        require!(now <= room.reveal_deadline, GameError::RevealClosed);
        require!(guess < GUESS_RANGE, GameError::BadGuess);
        let seat = &mut ctx.accounts.seat;
        require!(seat.owner == ctx.accounts.player.key(), GameError::NotSeatOwner);
        require!(seat.committed && !seat.revealed, GameError::NothingToReveal);
        let expected = commitment_for(&room.key(), &seat.owner, guess, &salt);
        require!(expected == seat.commitment, GameError::CommitmentMismatch);
        seat.revealed = true;
        seat.guess = guess as i32;
        room.reveal_count += 1;
        Ok(())
    }

    /// ER: request the vault target from VRF. Only after every committed
    /// guess is revealed, or the reveal deadline passed with at least one
    /// reveal (non-revealers forfeit their stake into the pot). Zero
    /// reveals past the deadline aborts with refunds instead — see
    /// `abort_no_reveals`.
    pub fn request_vrf(ctx: Context<RequestVrf>, client_seed: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let room = &mut ctx.accounts.room;
        require!(room.phase == phase::REVEAL, GameError::WrongPhase);
        let all_revealed = room.reveal_count == room.commit_count;
        require!(
            all_revealed || (now > room.reveal_deadline && room.reveal_count >= 1),
            GameError::RevealOpen
        );
        room.phase = phase::RANDOMNESS_PENDING;
        room.vrf_requested_at = now;

        let metas = vec![
            SerializableAccountMeta {
                pubkey: ctx.accounts.room.key(),
                is_signer: false,
                is_writable: true,
            },
            SerializableAccountMeta {
                pubkey: ctx.accounts.seat0.key(),
                is_signer: false,
                is_writable: true,
            },
            SerializableAccountMeta {
                pubkey: ctx.accounts.seat1.key(),
                is_signer: false,
                is_writable: true,
            },
            SerializableAccountMeta {
                pubkey: ctx.accounts.seat2.key(),
                is_signer: false,
                is_writable: true,
            },
            SerializableAccountMeta {
                pubkey: ctx.accounts.seat3.key(),
                is_signer: false,
                is_writable: true,
            },
        ];
        let mut caller_seed = [0u8; 32];
        caller_seed[..32].copy_from_slice(ctx.accounts.room.key().as_ref());
        caller_seed[0] ^= client_seed;
        let ix = create_request_scoped_randomness_ix(RequestRandomnessParams {
            payer: ctx.accounts.payer.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: ID,
            callback_discriminator: instruction::CallbackRandomness::DISCRIMINATOR.to_vec(),
            caller_seed,
            accounts_metas: Some(metas),
            callback_args: Some(vec![client_seed]),
            ..Default::default()
        });
        ctx.accounts
            .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
        Ok(())
    }

    /// VRF callback (ER): draw the target and settle exactly once.
    /// Duplicate / stale callbacks are rejected by phase + consumed flag.
    pub fn callback_randomness(
        mut ctx: Context<CallbackRandomnessCtx>,
        randomness: [u8; 32],
        _client_seed: u8,
    ) -> Result<()> {
        require!(
            ctx.accounts.room.phase == phase::RANDOMNESS_PENDING,
            GameError::WrongPhase
        );
        require!(!ctx.accounts.room.vrf_consumed, GameError::AlreadyConsumed);
        ctx.accounts.room.vrf_consumed = true;
        let room = &mut ctx.accounts.room;

        let target = target_from_randomness(&randomness);
        let pot = room.pot;
        let CallbackRandomnessCtx { room, seat0, seat1, seat2, seat3, .. } = &mut ctx.accounts;
        let seats = [seat0, seat1, seat2, seat3];
        let mut guesses = [None; SEATS];
        for (i, seat) in seats.iter().enumerate() {
            if seat.revealed {
                guesses[i] = Some(seat.guess as u16);
            }
        }
        let payouts = compute_payouts(&guesses, target, pot);
        let mut mask = 0u8;
        for (i, seat) in seats.into_iter().enumerate() {
            seat.payout = payouts[i];
            seat.cash += payouts[i];
            if payouts[i] > 0 {
                mask |= 1 << i;
            }
            room.final_equity[i] = seat.cash;
        }
        room.target = target as i32;
        room.winners_mask = mask;
        room.phase = phase::SETTLED;
        Ok(())
    }

    /// ER: reveal deadline passed and nobody revealed — refund and abort.
    pub fn abort_no_reveals(mut ctx: Context<AllSeats>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(ctx.accounts.room.phase == phase::REVEAL, GameError::WrongPhase);
        require!(now > ctx.accounts.room.reveal_deadline, GameError::RevealOpen);
        require!(ctx.accounts.room.reveal_count == 0, GameError::RevealOpen);
        let AllSeats { room, seat0, seat1, seat2, seat3, .. } = &mut ctx.accounts;
        refund_committed(room, &mut [seat0, seat1, seat2, seat3]);
        room.phase = phase::ABORTED;
        Ok(())
    }

    /// ER: VRF never answered — refund committed stakes and abort the room.
    /// No selective redraw: a new game needs a new room (PREP P1-4).
    pub fn abort_vrf_timeout(mut ctx: Context<AllSeats>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(
            ctx.accounts.room.phase == phase::RANDOMNESS_PENDING,
            GameError::WrongPhase
        );
        require!(
            now > ctx.accounts.room.vrf_requested_at + VRF_TIMEOUT_SECS,
            GameError::VrfNotTimedOut
        );
        let AllSeats { room, seat0, seat1, seat2, seat3, .. } = &mut ctx.accounts;
        refund_committed(room, &mut [seat0, seat1, seat2, seat3]);
        room.phase = phase::ABORTED;
        Ok(())
    }

    /// ER: commit + undelegate room and seats back to the base layer.
    /// Only after settlement or abort; everything is public either way.
    pub fn undelegate_all(ctx: Context<UndelegateAll>) -> Result<()> {
        require!(
            ctx.accounts.room.phase == phase::SETTLED
                || ctx.accounts.room.phase == phase::ABORTED,
            GameError::WrongPhase
        );
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[
            ctx.accounts.room.to_account_info(),
            ctx.accounts.seat0.to_account_info(),
            ctx.accounts.seat1.to_account_info(),
            ctx.accounts.seat2.to_account_info(),
            ctx.accounts.seat3.to_account_info(),
        ])
        .build_and_invoke()?;
        Ok(())
    }
}

fn refund_committed(room: &mut RoomState, seats: &mut [&mut Account<SeatState>; SEATS]) {
    for (i, seat) in seats.iter_mut().enumerate() {
        if seat.committed {
            seat.cash += ENTRY;
            room.pot -= ENTRY;
        }
        room.final_equity[i] = seat.cash;
    }
    debug_assert_eq!(room.pot, 0);
}

#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct CreateRoom<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = authority,
        space = 8 + RoomState::SIZE,
        seeds = [ROOM_SEED, authority.key().as_ref(), &room_id.to_le_bytes()],
        bump
    )]
    pub room: Account<'info, RoomState>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(seat_idx: u8)]
pub struct JoinSeat<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut)]
    pub room: Account<'info, RoomState>,
    #[account(
        init,
        payer = player,
        space = 8 + SeatState::SIZE,
        seeds = [SEAT_SEED, room.key().as_ref(), &[seat_idx]],
        bump
    )]
    pub seat: Account<'info, SeatState>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct DelegateRoom<'info> {
    pub authority: Signer<'info>,
    /// CHECK: room PDA to delegate
    #[account(mut, del, seeds = [ROOM_SEED, authority.key().as_ref(), &room_id.to_le_bytes()], bump)]
    pub room: UncheckedAccount<'info>,
    /// CHECK: public ER validator to pin (optional)
    pub validator: Option<UncheckedAccount<'info>>,
}

#[delegate]
#[derive(Accounts)]
#[instruction(seat_idx: u8)]
pub struct DelegateSeat<'info> {
    pub authority: Signer<'info>,
    // Seats must be delegated BEFORE the room: once the room is delegated
    // its owner is the delegation program and this Account<> check fails.
    #[account(constraint = room.authority == authority.key() @ GameError::NotAuthority)]
    pub room: Account<'info, RoomState>,
    /// CHECK: seat PDA to delegate
    #[account(mut, del, seeds = [SEAT_SEED, room.key().as_ref(), &[seat_idx]], bump)]
    pub seat: UncheckedAccount<'info>,
    /// CHECK: public ER validator to pin (optional)
    pub validator: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct RoomOnly<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub room: Account<'info, RoomState>,
}

#[derive(Accounts)]
pub struct SeatAction<'info> {
    #[account(mut)]
    pub player: Signer<'info>,
    #[account(mut)]
    pub room: Account<'info, RoomState>,
    #[account(
        mut,
        seeds = [SEAT_SEED, room.key().as_ref(), &[seat.seat_idx]],
        bump = seat.bump,
        constraint = seat.room == room.key()
    )]
    pub seat: Account<'info, SeatState>,
}

#[derive(Accounts)]
pub struct AllSeats<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub room: Account<'info, RoomState>,
    #[account(mut, seeds = [SEAT_SEED, room.key().as_ref(), &[0u8]], bump = seat0.bump, constraint = seat0.room == room.key() && seat0.seat_idx == 0)]
    pub seat0: Account<'info, SeatState>,
    #[account(mut, seeds = [SEAT_SEED, room.key().as_ref(), &[1u8]], bump = seat1.bump, constraint = seat1.room == room.key() && seat1.seat_idx == 1)]
    pub seat1: Account<'info, SeatState>,
    #[account(mut, seeds = [SEAT_SEED, room.key().as_ref(), &[2u8]], bump = seat2.bump, constraint = seat2.room == room.key() && seat2.seat_idx == 2)]
    pub seat2: Account<'info, SeatState>,
    #[account(mut, seeds = [SEAT_SEED, room.key().as_ref(), &[3u8]], bump = seat3.bump, constraint = seat3.room == room.key() && seat3.seat_idx == 3)]
    pub seat3: Account<'info, SeatState>,
}

#[vrf]
#[derive(Accounts)]
pub struct RequestVrf<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub room: Account<'info, RoomState>,
    #[account(constraint = seat0.room == room.key() && seat0.seat_idx == 0)]
    pub seat0: Account<'info, SeatState>,
    #[account(constraint = seat1.room == room.key() && seat1.seat_idx == 1)]
    pub seat1: Account<'info, SeatState>,
    #[account(constraint = seat2.room == room.key() && seat2.seat_idx == 2)]
    pub seat2: Account<'info, SeatState>,
    #[account(constraint = seat3.room == room.key() && seat3.seat_idx == 3)]
    pub seat3: Account<'info, SeatState>,
    /// CHECK: validated by the ephemeral VRF program
    #[account(mut)]
    pub oracle_queue: UncheckedAccount<'info>,
}

#[vrf_callback]
#[derive(Accounts)]
pub struct CallbackRandomnessCtx<'info> {
    #[account(mut)]
    pub room: Account<'info, RoomState>,
    // The callback account list is chosen by whoever called request_vrf;
    // pin every seat to this room + index so settlement can never write
    // into another room's seats.
    #[account(mut, constraint = seat0.room == room.key() && seat0.seat_idx == 0)]
    pub seat0: Account<'info, SeatState>,
    #[account(mut, constraint = seat1.room == room.key() && seat1.seat_idx == 1)]
    pub seat1: Account<'info, SeatState>,
    #[account(mut, constraint = seat2.room == room.key() && seat2.seat_idx == 2)]
    pub seat2: Account<'info, SeatState>,
    #[account(mut, constraint = seat3.room == room.key() && seat3.seat_idx == 3)]
    pub seat3: Account<'info, SeatState>,
}

#[commit]
#[derive(Accounts)]
pub struct UndelegateAll<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub room: Account<'info, RoomState>,
    // Anyone may trigger undelegation of a finished room, but only with
    // that room's own seats — never another (live) room's seats.
    #[account(mut, constraint = seat0.room == room.key() && seat0.seat_idx == 0)]
    pub seat0: Account<'info, SeatState>,
    #[account(mut, constraint = seat1.room == room.key() && seat1.seat_idx == 1)]
    pub seat1: Account<'info, SeatState>,
    #[account(mut, constraint = seat2.room == room.key() && seat2.seat_idx == 2)]
    pub seat2: Account<'info, SeatState>,
    #[account(mut, constraint = seat3.room == room.key() && seat3.seat_idx == 3)]
    pub seat3: Account<'info, SeatState>,
}

#[account]
pub struct RoomState {
    pub authority: Pubkey,
    pub room_id: u64,
    pub phase: u8,
    pub seat_count: u8,
    pub seats: [Pubkey; SEATS],
    pub commit_count: u8,
    pub reveal_count: u8,
    pub pot: i64,
    pub commit_deadline: i64,
    pub reveal_deadline: i64,
    pub vrf_requested_at: i64,
    pub vrf_consumed: bool,
    pub target: i32, // -1 until the VRF callback lands
    pub winners_mask: u8,
    pub final_equity: [i64; SEATS],
    pub bump: u8,
}
impl RoomState {
    pub const SIZE: usize = 32 + 8 + 1 + 1 + 32 * SEATS + 1 + 1 + 8 + 8 + 8 + 8 + 1 + 4 + 1
        + 8 * SEATS + 1 + 64;
}

#[account]
pub struct SeatState {
    pub room: Pubkey,
    pub owner: Pubkey,
    pub seat_idx: u8,
    pub cash: i64,
    pub committed: bool,
    pub commitment: [u8; 32],
    pub revealed: bool,
    pub guess: i32, // -1 until revealed
    pub payout: i64,
    pub bump: u8,
}
impl SeatState {
    pub const SIZE: usize = 32 + 32 + 1 + 8 + 1 + 32 + 1 + 4 + 8 + 1 + 32;
}

#[error_code]
pub enum GameError {
    #[msg("seat index out of range")]
    BadSeat,
    #[msg("wrong phase")]
    WrongPhase,
    #[msg("seat already taken")]
    SeatTaken,
    #[msg("wallet already seated")]
    AlreadySeated,
    #[msg("seats not full")]
    SeatsNotFull,
    #[msg("not the room authority")]
    NotAuthority,
    #[msg("not the seat owner")]
    NotSeatOwner,
    #[msg("commit window closed")]
    CommitClosed,
    #[msg("commit window still open")]
    CommitOpen,
    #[msg("already committed")]
    AlreadyCommitted,
    #[msg("insufficient cash")]
    InsufficientCash,
    #[msg("reveal window closed")]
    RevealClosed,
    #[msg("reveal window still open")]
    RevealOpen,
    #[msg("guess out of range")]
    BadGuess,
    #[msg("nothing to reveal")]
    NothingToReveal,
    #[msg("commitment mismatch")]
    CommitmentMismatch,
    #[msg("randomness already consumed")]
    AlreadyConsumed,
    #[msg("vrf not timed out yet")]
    VrfNotTimedOut,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closest_guess_takes_pot() {
        let guesses = [Some(100), Some(500), Some(900), None];
        assert_eq!(compute_payouts(&guesses, 480, 400), [0, 400, 0, 0]);
    }

    #[test]
    fn tie_splits_with_seat_order_remainder() {
        // Seats 0 and 1 equidistant; pot 401 -> 201 / 200 (remainder first).
        let guesses = [Some(400), Some(600), Some(0), Some(999)];
        assert_eq!(compute_payouts(&guesses, 500, 401), [201, 200, 0, 0]);
    }

    #[test]
    fn non_revealer_forfeits_and_never_wins() {
        let guesses = [None, Some(10), Some(990), None];
        let payouts = compute_payouts(&guesses, 500, 400);
        assert_eq!(payouts.iter().sum::<i64>(), 400);
        assert_eq!(payouts[0], 0);
        assert_eq!(payouts[3], 0);
    }

    #[test]
    fn no_reveals_pays_nobody() {
        assert_eq!(compute_payouts(&[None; SEATS], 500, 400), [0; SEATS]);
    }

    #[test]
    fn target_stays_in_range() {
        for b in 0u8..=255 {
            let mut r = [0u8; 32];
            r[0] = b;
            r[7] = b.wrapping_mul(31);
            assert!(target_from_randomness(&r) < GUESS_RANGE);
        }
    }

    #[test]
    fn payouts_always_sum_to_pot_when_anyone_revealed() {
        // Exhaustive-ish sweep: every target, several guess patterns/pots.
        let patterns: [[Option<u16>; SEATS]; 4] = [
            [Some(0), Some(333), Some(666), Some(999)],
            [Some(500), Some(500), None, Some(501)],
            [None, None, Some(42), None],
            [Some(250), Some(750), Some(250), Some(750)],
        ];
        for guesses in patterns {
            for target in 0..GUESS_RANGE {
                for pot in [200i64, 300, 400, 401] {
                    let p = compute_payouts(&guesses, target, pot);
                    assert_eq!(p.iter().sum::<i64>(), pot);
                    assert!(p.iter().all(|&x| x >= 0));
                    for i in 0..SEATS {
                        if guesses[i].is_none() {
                            assert_eq!(p[i], 0);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn winner_is_always_a_closest_revealer() {
        let guesses = [Some(100), Some(900), None, Some(899)];
        for target in 0..GUESS_RANGE {
            let p = compute_payouts(&guesses, target, 400);
            let best = [100u16, 900, 899].iter().map(|g| g.abs_diff(target)).min().unwrap();
            for (i, g) in guesses.iter().enumerate() {
                if p[i] > 0 {
                    assert_eq!(g.unwrap().abs_diff(target), best);
                }
            }
        }
    }

    #[test]
    fn target_distribution_is_not_degenerate() {
        // 4096 deterministic pseudo-random inputs; every decile of
        // [0,1000) must be hit, no single value may dominate.
        let mut buckets = [0u32; 10];
        let mut counts = [0u32; GUESS_RANGE as usize];
        for i in 0..4096u64 {
            let mut r = [0u8; 32];
            r[..8].copy_from_slice(&splitmix(i).to_le_bytes());
            let t = target_from_randomness(&r);
            buckets[(t / 100) as usize] += 1;
            counts[t as usize] += 1;
        }
        assert!(buckets.iter().all(|&b| b > 200), "buckets {buckets:?}");
        assert!(*counts.iter().max().unwrap() < 40);
    }

    #[test]
    fn commitment_binds_room_owner_guess_and_salt() {
        let room = Pubkey::new_unique();
        let owner = Pubkey::new_unique();
        let salt = [7u8; 32];
        let base = commitment_for(&room, &owner, 123, &salt);
        assert_eq!(base, commitment_for(&room, &owner, 123, &salt));
        assert_ne!(base, commitment_for(&room, &owner, 124, &salt));
        assert_ne!(base, commitment_for(&room, &owner, 123, &[8u8; 32]));
        assert_ne!(base, commitment_for(&Pubkey::new_unique(), &owner, 123, &salt));
        assert_ne!(base, commitment_for(&room, &Pubkey::new_unique(), 123, &salt));
    }

    #[test]
    fn boundary_guesses_and_three_way_tie() {
        // Guess 0 and 999 are both legal; equidistant three-way tie on an
        // odd pot deals the remainder in seat order (134/133/133).
        let guesses = [Some(400), Some(500), Some(600), Some(999)];
        assert_eq!(compute_payouts(&guesses, 500, 400), [0, 400, 0, 0]);
        let tie = [Some(499), Some(500), Some(501), Some(0)];
        assert_eq!(compute_payouts(&tie, 500, 401), [0, 401, 0, 0]);
        let three = [Some(499), Some(499), Some(499), None];
        assert_eq!(compute_payouts(&three, 500, 400), [134, 133, 133, 0]);
        let edge = [Some(0), Some(999), None, None];
        assert_eq!(compute_payouts(&edge, 0, 200), [200, 0, 0, 0]);
        assert_eq!(compute_payouts(&edge, 999, 200), [0, 200, 0, 0]);
    }

    #[test]
    fn single_revealer_takes_whole_pot_including_forfeits() {
        // 4 committed (pot 400), only seat 2 revealed: it takes all 400,
        // forfeited stakes included, however far its guess was.
        let guesses = [None, None, Some(0), None];
        assert_eq!(compute_payouts(&guesses, 999, 400), [0, 0, 400, 0]);
    }

    #[test]
    fn four_way_tie_and_zero_pot_and_gap_remainder() {
        let all_same = [Some(500), Some(500), Some(500), Some(500)];
        assert_eq!(compute_payouts(&all_same, 500, 401), [101, 100, 100, 100]);
        assert_eq!(compute_payouts(&all_same, 500, 0), [0, 0, 0, 0]);
        // Winners in seats 1 and 3 (non-revealers between): remainder
        // goes to the earlier WINNER, not to seat 0.
        let gap = [None, Some(499), None, Some(501)];
        assert_eq!(compute_payouts(&gap, 500, 301), [0, 151, 0, 150]);
    }

    #[test]
    fn target_is_deterministic_and_salt_changes_commitment_at_bounds() {
        let r = [42u8; 32];
        assert_eq!(target_from_randomness(&r), target_from_randomness(&r));
        let room = Pubkey::new_unique();
        let owner = Pubkey::new_unique();
        assert_ne!(
            commitment_for(&room, &owner, 0, &[1u8; 32]),
            commitment_for(&room, &owner, 999, &[1u8; 32])
        );
        assert_ne!(
            commitment_for(&room, &owner, 0, &[1u8; 32]),
            commitment_for(&room, &owner, 0, &[2u8; 32])
        );
    }
}
