//! The mirror never takes a result on the relayer's word alone: results are
//! proposed, wait out a challenge window and are then frozen; price legs settle
//! only from a verified Pyth update.

use anchor_lang::prelude::{AccountMeta, Pubkey};
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{system_program, InstructionData, ToAccountMetas};
use ledger_mirror::{pyth, strike, OracleArgs, CHALLENGE_SECONDS, LEDGER_LEN, ORACLE_WINDOW_SECONDS, RESULT_OFFSET, SETTLED_FLAG_OFFSET};
use litesvm::LiteSVM;
use solana_account::Account;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const START: i64 = 1_800_000_000;
const LOADER: Pubkey = anchor_lang::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
const FEED: [u8; 32] = [0xef; 32];

struct Env {
    svm: LiteSVM,
    authority: Keypair,
    relayer: Keypair,
    program_data: Pubkey,
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &ledger_mirror::ID).0
}
fn config() -> Pubkey {
    pda(&[ledger_mirror::CONFIG_SEED])
}
fn mirror(source: &Pubkey) -> Pubkey {
    pda(&[ledger_mirror::LEDGER_SEED, source.as_ref()])
}
fn proposal(source: &Pubkey) -> Pubkey {
    pda(&[ledger_mirror::PROPOSAL_SEED, source.as_ref()])
}
fn oracle(source: &Pubkey) -> Pubkey {
    pda(&[ledger_mirror::ORACLE_SEED, source.as_ref()])
}

fn clock(ts: i64) -> anchor_lang::prelude::Clock {
    anchor_lang::prelude::Clock { unix_timestamp: ts, ..Default::default() }
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        svm.set_sysvar(&clock(START));
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/ledger_mirror.so");
        svm.add_program(ledger_mirror::ID, &std::fs::read(path).expect("run anchor build first")).unwrap();
        let authority = Keypair::new();
        let relayer = Keypair::new();
        svm.airdrop(&authority.pubkey(), 10_000_000_000).unwrap();
        svm.airdrop(&relayer.pubkey(), 10_000_000_000).unwrap();
        let program_data = Pubkey::find_program_address(&[ledger_mirror::ID.as_ref()], &LOADER).0;
        let mut acc = svm.get_account(&program_data).unwrap();
        acc.data[12] = 1;
        acc.data[13..45].copy_from_slice(authority.pubkey().as_ref());
        svm.set_account(program_data, acc).unwrap();
        let mut env = Env { svm, authority, relayer, program_data };
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::InitMirrorConfig {
                authority: env.authority.pubkey(),
                config: config(),
                program: ledger_mirror::ID,
                program_data,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ledger_mirror::instruction::InitMirrorConfig { relayer: env.relayer.pubkey() }.data(),
        };
        let a = env.authority.insecure_clone();
        env.send(&[ix], &[&a]).unwrap();
        env
    }

    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<(), String> {
        let msg = Message::new(ixs, Some(&signers[0].pubkey()));
        let tx = Transaction::new(signers, msg, self.svm.latest_blockhash());
        let res = self.svm.send_transaction(tx).map(|_| ()).map_err(|e| format!("{:?}", e.meta.logs));
        self.svm.expire_blockhash();
        res
    }

    fn warp(&mut self, to: i64) {
        self.svm.set_sysvar(&clock(to));
        self.svm.expire_blockhash();
    }

    fn relayer(&self) -> Keypair {
        self.relayer.insecure_clone()
    }

    fn create(&mut self) -> Pubkey {
        let source = Pubkey::new_unique();
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::CreateMirror {
                relayer: self.relayer.pubkey(),
                config: config(),
                mirror: mirror(&source),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ledger_mirror::instruction::CreateMirror { source }.data(),
        };
        let r = self.relayer();
        self.send(&[ix], &[&r]).unwrap();
        source
    }

    fn write(&mut self, source: Pubkey, offset: u16, bytes: Vec<u8>) -> Result<(), String> {
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::WriteMirror { relayer: self.relayer.pubkey(), config: config(), mirror: mirror(&source) }
                .to_account_metas(None),
            data: ledger_mirror::instruction::WriteMirror { source, offset, bytes }.data(),
        };
        let r = self.relayer();
        self.send(&[ix], &[&r])
    }

    fn propose(&mut self, source: Pubkey, result: u8) -> Result<(), String> {
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::ProposeResult {
                relayer: self.relayer.pubkey(),
                config: config(),
                mirror: mirror(&source),
                proposal: proposal(&source),
                oracle: oracle(&source),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ledger_mirror::instruction::ProposeResult { source, result }.data(),
        };
        let r = self.relayer();
        self.send(&[ix], &[&r])
    }

    fn challenge(&mut self, source: Pubkey, who: &Keypair) -> Result<(), String> {
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::ChallengeResult {
                authority: who.pubkey(),
                proposal: proposal(&source),
                program: ledger_mirror::ID,
                program_data: self.program_data,
            }
            .to_account_metas(None),
            data: ledger_mirror::instruction::ChallengeResult { source }.data(),
        };
        self.send(&[ix], &[who])
    }

    fn finalize(&mut self, source: Pubkey) -> Result<(), String> {
        let anyone = Keypair::new();
        self.svm.airdrop(&anyone.pubkey(), 1_000_000_000).unwrap();
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::FinalizeResult { proposer: self.relayer.pubkey(), proposal: proposal(&source), mirror: mirror(&source), oracle: oracle(&source) }
                .to_account_metas(None),
            data: ledger_mirror::instruction::FinalizeResult { source }.data(),
        };
        self.send(&[ix], &[&anyone])
    }

    fn register_oracle(&mut self, source: Pubkey, args: OracleArgs) -> Result<(), String> {
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::RegisterOracle {
                relayer: self.relayer.pubkey(),
                config: config(),
                mirror: mirror(&source),
                oracle: oracle(&source),
                proposal: proposal(&source),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: ledger_mirror::instruction::RegisterOracle { source, args }.data(),
        };
        let r = self.relayer();
        self.send(&[ix], &[&r])
    }

    fn settle_pyth(&mut self, source: Pubkey, update: Pubkey) -> Result<(), String> {
        let anyone = Keypair::new();
        self.svm.airdrop(&anyone.pubkey(), 1_000_000_000).unwrap();
        let mut accounts = ledger_mirror::accounts::SettleFromPyth { oracle: oracle(&source), mirror: mirror(&source), price_update: update }.to_account_metas(None);
        accounts.iter_mut().for_each(|m: &mut AccountMeta| m.is_signer = false);
        let ix = Instruction { program_id: ledger_mirror::ID, accounts, data: ledger_mirror::instruction::SettleFromPyth { source }.data() };
        self.send(&[ix], &[&anyone])
    }

    fn price_update(&mut self, owner: Pubkey, full: bool, feed: [u8; 32], price: i64, conf: u64, publish_time: i64) -> Pubkey {
        self.price_update_after(owner, full, feed, price, conf, publish_time, 0)
    }

    /// A price update whose previous update for the feed was published at `prev`.
    #[allow(clippy::too_many_arguments)]
    fn price_update_after(&mut self, owner: Pubkey, full: bool, feed: [u8; 32], price: i64, conf: u64, publish_time: i64, prev: i64) -> Pubkey {
        let mut d = pyth::PRICE_UPDATE_DISC.to_vec();
        d.extend_from_slice(&[7u8; 32]);
        if full {
            d.push(1);
        } else {
            d.extend_from_slice(&[0, 3]);
        }
        d.extend_from_slice(&feed);
        d.extend_from_slice(&price.to_le_bytes());
        d.extend_from_slice(&conf.to_le_bytes());
        d.extend_from_slice(&(-8i32).to_le_bytes());
        d.extend_from_slice(&publish_time.to_le_bytes());
        d.extend_from_slice(&prev.to_le_bytes());
        d.extend_from_slice(&[0u8; 24]);
        let key = Pubkey::new_unique();
        self.svm.set_account(key, Account { lamports: 1_000_000_000, data: d, owner, executable: false, rent_epoch: 0 }).unwrap();
        key
    }

    fn create_for(&mut self, source: Pubkey) -> Result<(), String> {
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::CreateMirror { relayer: self.relayer.pubkey(), config: config(), mirror: mirror(&source), system_program: system_program::ID }
                .to_account_metas(None),
            data: ledger_mirror::instruction::CreateMirror { source }.data(),
        };
        let r = self.relayer();
        self.send(&[ix], &[&r])
    }

    fn set_relayer(&mut self, who: &Keypair, relayer: Pubkey) -> Result<(), String> {
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::SetRelayer { authority: who.pubkey(), config: config(), program: ledger_mirror::ID, program_data: self.program_data }
                .to_account_metas(None),
            data: ledger_mirror::instruction::SetRelayer { relayer }.data(),
        };
        self.send(&[ix], &[who])
    }

    fn remove_oracle(&mut self, who: &Keypair, source: Pubkey) -> Result<(), String> {
        let ix = Instruction {
            program_id: ledger_mirror::ID,
            accounts: ledger_mirror::accounts::RemoveOracle {
                authority: who.pubkey(),
                program: ledger_mirror::ID,
                program_data: self.program_data,
                mirror: mirror(&source),
                oracle: oracle(&source),
            }
            .to_account_metas(None),
            data: ledger_mirror::instruction::RemoveOracle { source }.data(),
        };
        self.send(&[ix], &[who])
    }

    fn data(&self, source: &Pubkey) -> Vec<u8> {
        self.svm.get_account(&mirror(source)).unwrap().data
    }

    fn exists(&self, key: &Pubkey) -> bool {
        self.svm.get_account(key).is_some_and(|a| a.lamports > 0)
    }
}

fn sol_above_100(settle_time: i64) -> OracleArgs {
    OracleArgs { feed_id: FEED, strike_type: strike::GREATER, floor: Some(9_999), cap: None, expo: -2, settle_time }
}

#[test]
fn relayer_copies_bytes_but_not_results() {
    let mut env = Env::new();
    let s = env.create();
    env.write(s, 0, 16u64.to_le_bytes().to_vec()).unwrap();
    assert_eq!(&env.data(&s)[..8], &16u64.to_le_bytes());
    // Writing over the result or flag with the same (empty) bytes is fine.
    env.write(s, RESULT_OFFSET as u16, vec![0, 0, 0]).unwrap();
    // Changing them is not.
    let err = env.write(s, RESULT_OFFSET as u16, vec![b'Y']).unwrap_err();
    assert!(err.contains("ResultNeedsProposal"), "{err}");
    let err = env.write(s, (SETTLED_FLAG_OFFSET - 2) as u16, vec![0, 0, 1]).unwrap_err();
    assert!(err.contains("ResultNeedsProposal"), "{err}");
    assert!(env.write(s, (LEDGER_LEN - 1) as u16, vec![1, 2]).unwrap_err().contains("OutOfBounds"));
}

#[test]
fn proposal_waits_out_the_window_then_freezes() {
    let mut env = Env::new();
    let s = env.create();
    assert!(env.propose(s, b'X').unwrap_err().contains("BadResult"));
    env.propose(s, b'Y').unwrap();
    // A second proposal for the same leg can't replace the first.
    assert!(env.propose(s, b'N').is_err());
    assert!(env.finalize(s).unwrap_err().contains("InWindow"));
    env.warp(START + CHALLENGE_SECONDS - 1);
    assert!(env.finalize(s).unwrap_err().contains("InWindow"));
    env.warp(START + CHALLENGE_SECONDS);
    env.finalize(s).unwrap();
    let d = env.data(&s);
    assert_eq!((d[RESULT_OFFSET], d[SETTLED_FLAG_OFFSET]), (b'Y', 1));
    assert_eq!(&d[564..568], &10_000u32.to_le_bytes());
    assert!(!env.exists(&proposal(&s)), "proposal rent goes back to the relayer");
    // Settled is final.
    assert!(env.write(s, 0, vec![1]).unwrap_err().contains("Settled"));
    assert!(env.propose(s, b'N').unwrap_err().contains("Settled"));
}

#[test]
fn upgrade_authority_can_strike_a_proposal_in_its_window() {
    let mut env = Env::new();
    let s = env.create();
    env.propose(s, b'N').unwrap();
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    assert!(env.challenge(s, &stranger).unwrap_err().contains("Unauthorized"));
    let relayer = env.relayer();
    assert!(env.challenge(s, &relayer).unwrap_err().contains("Unauthorized"));
    let authority = env.authority.insecure_clone();
    env.challenge(s, &authority).unwrap();
    assert!(!env.exists(&proposal(&s)));
    env.warp(START + CHALLENGE_SECONDS);
    assert!(env.finalize(s).is_err(), "nothing left to finalize");
    assert_eq!(env.data(&s)[SETTLED_FLAG_OFFSET], 0);
    // The relayer can propose again; once the window passes, a challenge is too late.
    env.propose(s, b'Y').unwrap();
    env.warp(START + 2 * CHALLENGE_SECONDS);
    assert!(env.challenge(s, &authority).unwrap_err().contains("WindowOver"));
    env.finalize(s).unwrap();
}

#[test]
fn price_legs_settle_only_from_a_verified_pyth_update() {
    let mut env = Env::new();
    let s = env.create();
    let settle = START + 3_600;
    assert!(env
        .register_oracle(s, OracleArgs { strike_type: strike::BETWEEN, cap: None, ..sol_above_100(settle) })
        .unwrap_err()
        .contains("BadStrike"));
    assert!(env.register_oracle(s, sol_above_100(START - 1)).unwrap_err().contains("BadStrike"));
    env.register_oracle(s, sol_above_100(settle)).unwrap();
    // The relayer can't route around the oracle.
    assert!(env.propose(s, b'N').unwrap_err().contains("OracleLeg"));

    let receiver = pyth::RECEIVER_PROGRAM;
    let good = env.price_update(receiver, true, FEED, 10_050_000_000, 5_000_000, settle + 30);
    // Not yet published past the settle time.
    let early = env.price_update(receiver, true, FEED, 10_050_000_000, 5_000_000, settle - 1);
    assert!(env.settle_pyth(s, early).unwrap_err().contains("OutsideWindow"));
    let late = env.price_update(receiver, true, FEED, 10_050_000_000, 5_000_000, settle + ORACLE_WINDOW_SECONDS + 1);
    assert!(env.settle_pyth(s, late).unwrap_err().contains("OutsideWindow"));
    let partial = env.price_update(receiver, false, FEED, 10_050_000_000, 5_000_000, settle + 30);
    assert!(env.settle_pyth(s, partial).unwrap_err().contains("BadPriceUpdate"));
    let other_feed = env.price_update(receiver, true, [1; 32], 10_050_000_000, 5_000_000, settle + 30);
    assert!(env.settle_pyth(s, other_feed).unwrap_err().contains("WrongFeed"));
    let forged = env.price_update(Pubkey::new_unique(), true, FEED, 10_050_000_000, 5_000_000, settle + 30);
    assert!(env.settle_pyth(s, forged).unwrap_err().contains("BadPriceUpdate"));
    let vague = env.price_update(receiver, true, FEED, 10_050_000_000, 500_000_000, settle + 30);
    assert!(env.settle_pyth(s, vague).unwrap_err().contains("LowConfidence"));

    env.settle_pyth(s, good).unwrap();
    let d = env.data(&s);
    assert_eq!((d[RESULT_OFFSET], d[SETTLED_FLAG_OFFSET]), (b'Y', 1));
    let below = env.price_update(receiver, true, FEED, 9_000_000_000, 5_000_000, settle + 60);
    assert!(env.settle_pyth(s, below).unwrap_err().contains("Settled"), "first verified settle wins");
}

#[test]
fn price_below_the_strike_settles_no() {
    let mut env = Env::new();
    let s = env.create();
    let settle = START + 60;
    env.register_oracle(s, sol_above_100(settle)).unwrap();
    env.warp(settle + 10);
    let at_strike = env.price_update(pyth::RECEIVER_PROGRAM, true, FEED, 9_999_000_000, 1_000_000, settle + 5);
    env.settle_pyth(s, at_strike).unwrap();
    assert_eq!(env.data(&s)[RESULT_OFFSET], b'N', "above means strictly above");
}

#[test]
fn the_layout_the_amm_checks_is_write_once() {
    let mut env = Env::new();
    let s = env.create();
    let mint = Pubkey::new_unique();
    env.write(s, 0, 16u64.to_le_bytes().to_vec()).unwrap();
    env.write(s, 488, mint.to_bytes().to_vec()).unwrap();
    // Rewriting the same bytes is fine; changing them would void every pool on the leg.
    env.write(s, 0, 16u64.to_le_bytes().to_vec()).unwrap();
    for (offset, bytes) in [(0u16, vec![0u8; 8]), (3, vec![1]), (488, vec![0u8; 32]), (500, vec![9])] {
        let err = env.write(s, offset, bytes).unwrap_err();
        assert!(err.contains("LayoutFrozen"), "{err}");
    }
    // Other bytes still copy over.
    env.write(s, 200, vec![7u8; 32]).unwrap();
}

#[test]
fn a_prefunded_mirror_address_can_still_be_created() {
    let mut env = Env::new();
    let source = Pubkey::new_unique();
    // Anyone can send lamports to the PDA before the relayer creates it.
    env.svm.set_account(mirror(&source), Account { lamports: 890_880, data: vec![], owner: system_program::ID, executable: false, rent_epoch: 0 }).unwrap();
    env.create_for(source).unwrap();
    let acc = env.svm.get_account(&mirror(&source)).unwrap();
    assert_eq!((acc.owner, acc.data.len()), (ledger_mirror::ID, LEDGER_LEN));
    env.write(source, 0, 16u64.to_le_bytes().to_vec()).unwrap();
}

#[test]
fn only_the_upgrade_authority_replaces_the_relayer() {
    let mut env = Env::new();
    let next = Keypair::new();
    let r = env.relayer();
    let err = env.set_relayer(&r, next.pubkey()).unwrap_err();
    assert!(err.contains("Unauthorized"), "{err}");
    let a = env.authority.insecure_clone();
    env.set_relayer(&a, next.pubkey()).unwrap();
    // The old key can no longer write.
    let s = Pubkey::new_unique();
    assert!(env.create_for(s).is_err());
}

#[test]
fn a_leg_settles_one_way_only() {
    let mut env = Env::new();
    let s = env.create();
    env.propose(s, b'Y').unwrap();
    let err = env.register_oracle(s, sol_above_100(START + 3600)).unwrap_err();
    assert!(err.contains("ProposalPending"), "{err}");
}

#[test]
fn strikes_must_make_sense() {
    let mut env = Env::new();
    let s = env.create();
    let inverted = OracleArgs { feed_id: FEED, strike_type: strike::BETWEEN, floor: Some(200), cap: Some(100), expo: -2, settle_time: START + 3600 };
    assert!(env.register_oracle(s, inverted).unwrap_err().contains("BadStrike"));
    let huge = OracleArgs { expo: 30, ..sol_above_100(START + 3600) };
    assert!(env.register_oracle(s, huge).unwrap_err().contains("BadStrike"));
}

#[test]
fn only_the_first_pyth_update_after_settle_time_counts() {
    let mut env = Env::new();
    let s = env.create();
    let settle = START + 3600;
    env.register_oracle(s, sol_above_100(settle)).unwrap();
    env.warp(settle + 20 * 60);
    let receiver = pyth::RECEIVER_PROGRAM;
    // An update from later in the window, after the price has moved: refused.
    let later = env.price_update_after(receiver, true, FEED, 9_000_000_000, 5_000_000, settle + 14 * 60, settle + 14 * 60 - 1);
    assert!(env.settle_pyth(s, later).unwrap_err().contains("OutsideWindow"));
    // The update that spans the settle time decides it.
    let first = env.price_update_after(receiver, true, FEED, 10_050_000_000, 5_000_000, settle + 1, settle - 1);
    env.settle_pyth(s, first).unwrap();
    assert_eq!(env.data(&s)[RESULT_OFFSET], b'Y');
}

#[test]
fn the_upgrade_authority_can_hand_a_price_leg_back_to_proposals() {
    let mut env = Env::new();
    let s = env.create();
    env.register_oracle(s, sol_above_100(START + 3600)).unwrap();
    assert!(env.propose(s, b'Y').unwrap_err().contains("OracleLeg"));
    // The relayer can't drop the oracle to propose a result of its choosing.
    let r = env.relayer();
    assert!(env.remove_oracle(&r, s).unwrap_err().contains("Unauthorized"));
    let a = env.authority.insecure_clone();
    env.remove_oracle(&a, s).unwrap();
    assert!(!env.exists(&oracle(&s)));
    // Now it settles like a game leg: proposal, window, finalize.
    env.propose(s, b'N').unwrap();
    env.warp(START + 31 * 60);
    env.finalize(s).unwrap();
    assert_eq!((env.data(&s)[RESULT_OFFSET], env.data(&s)[SETTLED_FLAG_OFFSET]), (b'N', 1));
}
