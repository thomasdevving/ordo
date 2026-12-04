#![allow(dead_code)]

use amm_math::{OutcomeSet, PRICE_ONE};
use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::{system_program, AccountDeserialize, InstructionData, ToAccountMetas};
use combo_amm::constants::*;
use combo_amm::instructions::{CreateClusterArgs, InitConfigArgs, RegisterLegArgs, SetLiveArgs, Side, TradeArgs};
use combo_amm::ledger;
use combo_amm::state::{outcome_hash, Cluster, ClusterParams, Config, LiveMarket, LpPosition, Position};
use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
use litesvm::LiteSVM;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_program_pack::Pack;
use solana_signer::Signer;
use solana_transaction::Transaction;

pub const USDC: u64 = 1_000_000;
pub const DFLOW: Pubkey = anchor_lang::pubkey!("pReDicTmksnPfkfiz33ndSdbe2dY43KYPg4U2dbvHvb");
pub const TOKEN_PROGRAM: Pubkey = anchor_lang::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const COMPUTE_BUDGET: Pubkey = anchor_lang::pubkey!("ComputeBudget111111111111111111111111111111");
pub const START: i64 = 1_800_000_000;
pub const HOUR: i64 = 3600;

pub struct LegFixture {
    pub ledger: Pubkey,
    pub yes_mint: Pubkey,
    pub leg: Pubkey,
}

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub mint: Pubkey,
    pub treasury: Pubkey,
    pub config: Pubkey,
    pub legs: Vec<LegFixture>,
    /// Append the live account to trade, update_base, close and resolve when
    /// the cluster is live, as the SDK does. Tests turn this off to leave it out.
    pub auto_live: bool,
    /// Owner of the leg ledgers (config.ledger_program): a fake DFlow id, or the mirror program.
    pub ledger_program: Pubkey,
}

pub type TxResult = Result<TransactionMetadata, FailedTransactionMetadata>;

pub fn program_bytes() -> Vec<u8> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/combo_amm.so");
    std::fs::read(path).expect("build the program first: cargo build-sbf --manifest-path programs/combo-amm/Cargo.toml")
}

pub fn ledger_bytes(yes_mint: &Pubkey, result: u8, settled: u8) -> Vec<u8> {
    let mut d = vec![0u8; ledger::LEDGER_LEN];
    d[0..8].copy_from_slice(&ledger::TAG.to_le_bytes());
    d[ledger::YES_MINT_OFFSET..ledger::YES_MINT_OFFSET + 32].copy_from_slice(yes_mint.as_ref());
    d[ledger::RESULT_OFFSET] = result;
    d[ledger::SETTLED_FLAG_OFFSET] = settled;
    let payout: u32 = match result {
        b'Y' => 10_000,
        _ => 0,
    };
    d[ledger::PAYOUT_OFFSET..ledger::PAYOUT_OFFSET + 4].copy_from_slice(&payout.to_le_bytes());
    d
}

pub fn ticker(s: &str) -> [u8; 48] {
    let mut t = [0u8; 48];
    t[..s.len()].copy_from_slice(s.as_bytes());
    t
}

impl Env {
    pub fn new() -> Self {
        Self::with_ledger_program(DFLOW, None)
    }

    /// An environment whose ledgers belong to `ledger_program`, optionally loaded from `program_so`.
    pub fn with_ledger_program(ledger_program: Pubkey, program_so: Option<&[u8]>) -> Self {
        let mut svm = LiteSVM::new();
        if let Some(bytes) = program_so {
            svm.add_program(ledger_program, bytes).unwrap();
        }
        svm.set_sysvar(&clock(START));
        let admin = Keypair::new();
        svm.airdrop(&admin.pubkey(), 1_000_000_000_000).unwrap();

        svm.add_program(combo_amm::ID, &program_bytes()).unwrap();
        // LiteSVM deploys without an upgrade authority; give it to the admin.
        let (pd, _) = Pubkey::find_program_address(&[combo_amm::ID.as_ref()], &bpf_loader_upgradeable());
        let mut acc = svm.get_account(&pd).unwrap();
        acc.data[12] = 1;
        acc.data[13..45].copy_from_slice(admin.pubkey().as_ref());
        svm.set_account(pd, acc).unwrap();

        let mint = Pubkey::new_unique();
        let mut env = Env { svm, admin, mint, treasury: Pubkey::default(), config: Pubkey::default(), legs: vec![], auto_live: true, ledger_program };
        env.create_mint(mint);
        let treasury_owner = Pubkey::new_unique();
        env.treasury = env.token_account(&treasury_owner, 0);
        env.config = Pubkey::find_program_address(&[CONFIG_SEED], &combo_amm::ID).0;

        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::InitConfig {
                authority: env.admin.pubkey(),
                config: env.config,
                usdc_mint: mint,
                treasury: env.treasury,
                program: combo_amm::ID,
                program_data: pd,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: combo_amm::instruction::InitConfig {
                args: InitConfigArgs {
                    admin: env.admin.pubkey(),
                    ledger_program,
                    vault_fee_bps: 8000,
                    integrator_share_bps: 5000,
                },
            }
            .data(),
        };
        let admin = env.admin.insecure_clone();
        env.send(&[ix], &[&admin]).unwrap();
        env
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<anchor_lang::prelude::Clock>().unix_timestamp
    }

    pub fn warp(&mut self, to: i64) {
        self.svm.set_sysvar(&clock(to));
        self.svm.expire_blockhash();
    }

    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> TxResult {
        let mut all = vec![Instruction {
            program_id: COMPUTE_BUDGET,
            accounts: vec![],
            data: [vec![2u8], 1_400_000u32.to_le_bytes().to_vec()].concat(),
        }];
        all.extend_from_slice(ixs);
        let payer = signers[0].pubkey();
        let msg = Message::new(&all, Some(&payer));
        let tx = Transaction::new(signers, msg, self.svm.latest_blockhash());
        let res = self.svm.send_transaction(tx);
        self.svm.expire_blockhash();
        res
    }

    pub fn create_mint(&mut self, mint: Pubkey) {
        let mut data = vec![0u8; spl_token_interface::state::Mint::LEN];
        spl_token_interface::state::Mint {
            mint_authority: Some(Pubkey::new_unique()).into(),
            supply: u64::MAX / 2,
            decimals: 6,
            is_initialized: true,
            freeze_authority: None.into(),
        }
        .pack_into_slice(&mut data);
        self.set_raw(mint, TOKEN_PROGRAM, data);
    }

    pub fn token_account(&mut self, owner: &Pubkey, amount: u64) -> Pubkey {
        let key = Pubkey::new_unique();
        let mut data = vec![0u8; spl_token_interface::state::Account::LEN];
        spl_token_interface::state::Account {
            mint: self.mint,
            owner: *owner,
            amount,
            delegate: None.into(),
            state: spl_token_interface::state::AccountState::Initialized,
            is_native: None.into(),
            delegated_amount: 0,
            close_authority: None.into(),
        }
        .pack_into_slice(&mut data);
        self.set_raw(key, TOKEN_PROGRAM, data);
        key
    }

    pub fn balance(&self, token_account: &Pubkey) -> u64 {
        let acc = self.svm.get_account(token_account).unwrap();
        spl_token_interface::state::Account::unpack(&acc.data).unwrap().amount
    }

    pub fn set_raw(&mut self, key: Pubkey, owner: Pubkey, data: Vec<u8>) {
        let lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        self.svm
            .set_account(
                key,
                solana_account::Account { lamports, data, owner, executable: false, rent_epoch: 0 },
            )
            .unwrap();
    }

    pub fn set_ledger(&mut self, leg: usize, result: u8, settled: u8) {
        let f = &self.legs[leg];
        let (ledger, mint) = (f.ledger, f.yes_mint);
        let owner = self.ledger_program;
        self.set_raw(ledger, owner, ledger_bytes(&mint, result, settled));
    }

    pub fn register_leg(&mut self, name: &str, kickoff: i64) -> TxResult {
        let ledger = Pubkey::new_unique();
        let yes_mint = Pubkey::new_unique();
        let owner = self.ledger_program;
        self.set_raw(ledger, owner, ledger_bytes(&yes_mint, 0, 0));
        let leg = Pubkey::find_program_address(&[LEG_SEED, ledger.as_ref()], &combo_amm::ID).0;
        let res = self.register_leg_raw(ledger, leg, yes_mint, name, kickoff);
        if res.is_ok() {
            self.legs.push(LegFixture { ledger, yes_mint, leg });
        }
        res
    }

    pub fn register_leg_raw(&mut self, ledger: Pubkey, leg: Pubkey, yes_mint: Pubkey, name: &str, kickoff: i64) -> TxResult {
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::RegisterLeg {
                admin: self.admin.pubkey(),
                config: self.config,
                leg,
                ledger,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: combo_amm::instruction::RegisterLeg {
                args: RegisterLegArgs { yes_mint, ticker: ticker(name), kickoff },
            }
            .data(),
        };
        let admin = self.admin.insecure_clone();
        self.send(&[ix], &[&admin])
    }

    pub fn user(&mut self, usdc: u64) -> (Keypair, Pubkey) {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 100_000_000_000).unwrap();
        let ta = self.token_account(&kp.pubkey(), usdc);
        (kp, ta)
    }

    pub fn read<T: AccountDeserialize>(&self, key: &Pubkey) -> T {
        let acc = self.svm.get_account(key).unwrap();
        T::try_deserialize(&mut acc.data.as_slice()).unwrap()
    }

    pub fn cluster(&self, key: &Pubkey) -> Cluster {
        let acc = self.svm.get_account(key).unwrap();
        bytemuck::pod_read_unaligned::<Cluster>(&acc.data[8..8 + std::mem::size_of::<Cluster>()])
    }

    pub fn config_account(&self) -> Config {
        self.read(&self.config)
    }
}

pub fn clock(ts: i64) -> anchor_lang::prelude::Clock {
    anchor_lang::prelude::Clock { slot: (ts - START).max(0) as u64 + 1, unix_timestamp: ts, ..Default::default() }
}

pub fn bpf_loader_upgradeable() -> Pubkey {
    anchor_lang::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111")
}

// ---------------------------------------------------------------------------
// Cluster helpers
// ---------------------------------------------------------------------------

pub struct ClusterHandle {
    pub key: Pubkey,
    pub vault: Pubkey,
    pub creator: Keypair,
    pub keeper: Keypair,
    pub legs: Vec<usize>,
}

/// Anchor's event authority PDA, which signs the program's self-CPI for each event.
pub fn event_authority() -> Pubkey {
    Pubkey::find_program_address(&[b"__event_authority"], &combo_amm::ID).0
}

pub fn cluster_address(creator: &Pubkey, id: u64) -> Pubkey {
    Pubkey::find_program_address(&[CLUSTER_SEED, creator.as_ref(), &id.to_le_bytes()], &combo_amm::ID).0
}

pub fn live_address(cluster: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[LIVE_SEED, cluster.as_ref()], &combo_amm::ID).0
}

pub fn vault_address(cluster: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[VAULT_SEED, cluster.as_ref()], &combo_amm::ID).0
}

pub fn lp_address(cluster: &Pubkey, owner: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[LP_SEED, cluster.as_ref(), owner.as_ref()], &combo_amm::ID).0
}

pub fn position_address(cluster: &Pubkey, owner: &Pubkey, set: &OutcomeSet) -> Pubkey {
    Pubkey::find_program_address(
        &[POSITION_SEED, cluster.as_ref(), owner.as_ref(), &outcome_hash(&set.0)],
        &combo_amm::ID,
    )
    .0
}

/// Convert probabilities into a base vector summing to exactly 2^63.
pub fn to_base(probs: &[f64]) -> Vec<u64> {
    let total: f64 = probs.iter().sum();
    let mut out: Vec<u64> = probs.iter().map(|p| (p / total * PRICE_ONE as f64) as u64).collect();
    let sum: u128 = out.iter().map(|&v| v as u128).sum();
    let diff = PRICE_ONE as i128 - sum as i128;
    let (i, _) = out.iter().enumerate().max_by_key(|(_, v)| **v).unwrap();
    out[i] = (out[i] as i128 + diff) as u64;
    out
}

impl Env {
    #[allow(clippy::too_many_arguments)]
    pub fn create_cluster_with(
        &mut self,
        id: u64,
        legs: &[usize],
        valid: OutcomeSet,
        prior: &[u64],
        params: ClusterParams,
        inline_prior: usize,
    ) -> (ClusterHandle, TxResult) {
        let creator = Keypair::new();
        let keeper = Keypair::new();
        self.svm.airdrop(&creator.pubkey(), 100_000_000_000).unwrap();
        self.svm.airdrop(&keeper.pubkey(), 1_000_000_000).unwrap();
        let key = cluster_address(&creator.pubkey(), id);
        let vault = vault_address(&key);
        let mut accounts = combo_amm::accounts::CreateCluster { event_authority: event_authority(), program: combo_amm::ID,
            creator: creator.pubkey(),
            config: self.config,
            cluster: key,
            vault,
            mint: self.mint,
            token_program: TOKEN_PROGRAM,
            system_program: system_program::ID,
        }
        .to_account_metas(None);
        for &l in legs {
            accounts.push(AccountMeta::new_readonly(self.legs[l].leg, false));
        }
        let first = inline_prior.min(prior.len());
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts,
            data: combo_amm::instruction::CreateCluster {
                args: CreateClusterArgs {
                    id,
                    valid: valid.0,
                    keeper: keeper.pubkey(),
                    params,
                    prior: prior[..first].to_vec(),
                },
            }
            .data(),
        };
        let mut res = self.send(&[ix], &[&creator]);
        if res.is_ok() {
            let mut off = first;
            while off < prior.len() {
                let end = (off + 64).min(prior.len());
                res = self.update_base(&key, &creator, off as u16, prior[off..end].to_vec());
                if res.is_err() {
                    break;
                }
                off = end;
            }
        }
        (ClusterHandle { key, vault, creator, keeper, legs: legs.to_vec() }, res)
    }

    pub fn create_cluster(&mut self, legs: &[usize], valid: OutcomeSet, probs: &[f64]) -> ClusterHandle {
        let id = rand_id();
        let (h, res) = self.create_cluster_with(id, legs, valid, &to_base(probs), ClusterParams::default(), 64);
        res.expect("create_cluster");
        h
    }

    pub fn update_base(&mut self, cluster: &Pubkey, authority: &Keypair, offset: u16, values: Vec<u64>) -> TxResult {
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: [
                combo_amm::accounts::UpdateBase { event_authority: event_authority(), program: combo_amm::ID, authority: authority.pubkey(), cluster: *cluster }
                    .to_account_metas(None),
                self.live_meta(cluster, true),
            ]
            .concat(),
            data: combo_amm::instruction::UpdateBase { offset, values }.data(),
        };
        self.send(&[ix], &[authority])
    }

    /// The live account meta when the cluster has gone live (and auto_live is on).
    pub fn live_meta(&self, cluster: &Pubkey, writable: bool) -> Vec<AccountMeta> {
        let live = self.auto_live && self.svm.get_account(cluster).is_some_and(|a| a.data.len() > 8) && self.cluster(cluster).live == 1;
        match (live, writable) {
            (false, _) => vec![],
            (true, true) => vec![AccountMeta::new(live_address(cluster), false)],
            (true, false) => vec![AccountMeta::new_readonly(live_address(cluster), false)],
        }
    }

    pub fn set_live_as(&mut self, cluster: &ClusterHandle, signer: &Keypair, args: SetLiveArgs) -> TxResult {
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::SetLive {
                event_authority: event_authority(),
                program: combo_amm::ID,
                keeper: signer.pubkey(),
                cluster: cluster.key,
                live: live_address(&cluster.key),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: combo_amm::instruction::SetLive { args }.data(),
        };
        self.send(&[ix], &[signer])
    }

    pub fn set_live(&mut self, cluster: &ClusterHandle, args: SetLiveArgs) -> TxResult {
        let keeper = cluster.keeper.insecure_clone();
        self.set_live_as(cluster, &keeper, args)
    }

    pub fn live(&self, cluster: &ClusterHandle) -> LiveMarket {
        self.read(&live_address(&cluster.key))
    }

    pub fn deposit(&mut self, cluster: &ClusterHandle, owner: &Keypair, owner_token: &Pubkey, amount: u64) -> TxResult {
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::DepositLiquidity { event_authority: event_authority(), program: combo_amm::ID,
                owner: owner.pubkey(),
                cluster: cluster.key,
                lp_position: lp_address(&cluster.key, &owner.pubkey()),
                vault: cluster.vault,
                owner_token: *owner_token,
                mint: self.mint,
                token_program: TOKEN_PROGRAM,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
            data: combo_amm::instruction::DepositLiquidity { amount }.data(),
        };
        self.send(&[ix], &[owner])
    }

    pub fn open(&mut self, cluster: &ClusterHandle) -> TxResult {
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::OpenCluster { event_authority: event_authority(), program: combo_amm::ID, creator: cluster.creator.pubkey(), cluster: cluster.key }
                .to_account_metas(None),
            data: combo_amm::instruction::OpenCluster {}.data(),
        };
        let creator = cluster.creator.insecure_clone();
        self.send(&[ix], &[&creator])
    }

    #[allow(clippy::too_many_arguments)]
    pub fn trade(
        &mut self,
        cluster: &ClusterHandle,
        trader: &Keypair,
        trader_token: &Pubkey,
        set: OutcomeSet,
        side: Side,
        by_amount: bool,
        quantity: u64,
        limit: u64,
        integrator: Option<Pubkey>,
    ) -> TxResult {
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::Trade { event_authority: event_authority(), program: combo_amm::ID,
                trader: trader.pubkey(),
                config: self.config,
                cluster: cluster.key,
                position: position_address(&cluster.key, &trader.pubkey(), &set),
                vault: cluster.vault,
                trader_token: *trader_token,
                treasury: self.treasury,
                integrator_token: integrator,
                mint: self.mint,
                token_program: TOKEN_PROGRAM,
                system_program: system_program::ID,
            }
            .to_account_metas(None)
            .into_iter()
            .chain(self.live_meta(&cluster.key, false))
            .collect(),
            data: combo_amm::instruction::Trade {
                args: TradeArgs { outcome_set: set.0, set_hash: outcome_hash(&set.0), side, by_amount, quantity, limit },
            }
            .data(),
        };
        self.send(&[ix], &[trader])
    }

    pub fn buy(&mut self, c: &ClusterHandle, t: &Keypair, ta: &Pubkey, set: OutcomeSet, shares: u64) -> TxResult {
        self.trade(c, t, ta, set, Side::Buy, false, shares, u64::MAX, None)
    }

    pub fn sell(&mut self, c: &ClusterHandle, t: &Keypair, ta: &Pubkey, set: OutcomeSet, shares: u64) -> TxResult {
        self.trade(c, t, ta, set, Side::Sell, false, shares, 0, None)
    }

    pub fn close(&mut self, cluster: &ClusterHandle) -> TxResult {
        let payer = Keypair::new();
        self.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: [
                combo_amm::accounts::CloseCluster { event_authority: event_authority(), program: combo_amm::ID, cluster: cluster.key }.to_account_metas(None),
                self.live_meta(&cluster.key, false),
            ]
            .concat(),
            data: combo_amm::instruction::CloseCluster {}.data(),
        };
        self.send(&[ix], &[&payer])
    }

    pub fn resolve(&mut self, cluster: &ClusterHandle) -> TxResult {
        let mut accounts = combo_amm::accounts::ResolveCluster { event_authority: event_authority(), program: combo_amm::ID, config: self.config, cluster: cluster.key, book: hedge_book(&cluster.key) }
            .to_account_metas(None);
        for &l in &cluster.legs {
            accounts.push(AccountMeta::new_readonly(self.legs[l].leg, false));
            accounts.push(AccountMeta::new_readonly(self.legs[l].ledger, false));
        }
        accounts.extend(self.live_meta(&cluster.key, false));
        self.resolve_with(cluster, accounts)
    }

    pub fn resolve_with(&mut self, _cluster: &ClusterHandle, accounts: Vec<AccountMeta>) -> TxResult {
        let payer = Keypair::new();
        self.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts,
            data: combo_amm::instruction::ResolveCluster {}.data(),
        };
        self.send(&[ix], &[&payer])
    }

    pub fn void(&mut self, cluster: &ClusterHandle) -> TxResult {
        let payer = Keypair::new();
        self.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::VoidCluster { event_authority: event_authority(), program: combo_amm::ID, cluster: cluster.key }.to_account_metas(None),
            data: combo_amm::instruction::VoidCluster {}.data(),
        };
        self.send(&[ix], &[&payer])
    }

    pub fn claim(&mut self, cluster: &ClusterHandle, owner: &Keypair, owner_token: &Pubkey, set: OutcomeSet) -> TxResult {
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::Claim { event_authority: event_authority(), program: combo_amm::ID,
                owner: owner.pubkey(),
                cluster: cluster.key,
                position: position_address(&cluster.key, &owner.pubkey(), &set),
                vault: cluster.vault,
                owner_token: *owner_token,
                mint: self.mint,
                token_program: TOKEN_PROGRAM,
                book: hedge_book(&cluster.key),
            }
            .to_account_metas(None),
            data: combo_amm::instruction::Claim {}.data(),
        };
        self.send(&[ix], &[owner])
    }

    pub fn withdraw_lp(&mut self, cluster: &ClusterHandle, owner: &Keypair, owner_token: &Pubkey) -> TxResult {
        let ix = Instruction {
            program_id: combo_amm::ID,
            accounts: combo_amm::accounts::WithdrawLp { event_authority: event_authority(), program: combo_amm::ID,
                owner: owner.pubkey(),
                cluster: cluster.key,
                lp_position: lp_address(&cluster.key, &owner.pubkey()),
                vault: cluster.vault,
                owner_token: *owner_token,
                mint: self.mint,
                token_program: TOKEN_PROGRAM,
                book: hedge_book(&cluster.key),
            }
            .to_account_metas(None),
            data: combo_amm::instruction::WithdrawLp {}.data(),
        };
        self.send(&[ix], &[owner])
    }

    pub fn position(&self, cluster: &ClusterHandle, owner: &Pubkey, set: OutcomeSet) -> Position {
        self.read(&position_address(&cluster.key, owner, &set))
    }

    pub fn lp_position(&self, cluster: &ClusterHandle, owner: &Pubkey) -> LpPosition {
        self.read(&lp_address(&cluster.key, owner))
    }

    /// Prices of every state, as floats, from the cluster's current base and liabilities.
    pub fn prices(&self, cluster: &ClusterHandle) -> Vec<f64> {
        let c = self.cluster(&cluster.key);
        let n = c.num_states();
        let mut out = vec![0u64; n];
        let sum = amm_math::lmsr::quote(&c.base[..n], &c.lean[..n], &c.valid_set(), &mut out).unwrap();
        out.iter().map(|&p| p as f64 / sum as f64).collect()
    }

    /// Invariants that must hold after every instruction.
    pub fn check_invariants(&self, cluster: &ClusterHandle) {
        let c = self.cluster(&cluster.key);
        let vault = self.balance(&cluster.vault);
        assert_eq!(vault, c.cash, "vault balance must equal cash");
        assert!(c.cash as i128 >= c.max_valid_liability() as i128, "solvency: cash {} < max liability {}", c.cash, c.max_valid_liability());
    }
}

pub fn rand_id() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(1);
    N.fetch_add(1, Ordering::Relaxed)
}

pub fn error_name(res: &TxResult) -> String {
    match res {
        Ok(_) => "ok".into(),
        Err(e) => e.meta.logs.iter().find(|l| l.contains("Error Code:")).cloned().unwrap_or_else(|| format!("{:?}", e.err)),
    }
}

pub fn expect_err(res: TxResult, code: &str) {
    let name = error_name(&res);
    assert!(name.contains(code), "expected {code}, got {name}");
}

/// Simple deterministic generator so fuzz runs are reproducible.
pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    pub fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// The cluster's hedge book PDA (passed to resolve, claim and withdraw).
pub fn hedge_book(cluster: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[combo_amm::constants::HEDGE_SEED, cluster.as_ref()], &combo_amm::ID).0
}
