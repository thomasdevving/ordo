//! Writes sdk/test/fixtures/cluster.json: real account bytes and trade results
//! the TypeScript SDK checks its decoders and quotes against.
//! Run with `cargo test -p combo-amm --test fixtures -- --ignored`.

mod common;

use amm_math::OutcomeSet;
use base64::Engine;
use combo_amm::instructions::Side;
use common::*;
use solana_signer::Signer;

/// The program emits events through a self-CPI (emit_cpi!), so they never reach
/// the logs. Rebuild the "Program data: <base64>" lines that the SDK's
/// eventLinesFromTransaction produces from those inner instructions.
fn event_lines(tx: &litesvm::types::TransactionMetadata) -> Vec<String> {
    const TAG: [u8; 8] = [0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d];
    tx.inner_instructions
        .iter()
        .flatten()
        .filter(|i| i.instruction.data.len() >= 16 && i.instruction.data[..8] == TAG)
        .map(|i| format!("Program data: {}", base64::engine::general_purpose::STANDARD.encode(&i.instruction.data[8..])))
        .collect()
}

#[test]
#[ignore]
fn dump_sdk_fixture() {
    let mut env = Env::new();
    env.register_leg("KXEPLGAME-ARS", START + 48 * HOUR).unwrap();
    env.register_leg("KXEPLTOTAL-O25", START + 48 * HOUR).unwrap();
    let c = env.create_cluster(&[0, 1], OutcomeSet::full(4), &[0.30, 0.20, 0.15, 0.35]);
    let (lp, lp_ta) = env.user(5_000 * USDC);
    env.deposit(&c, &lp, &lp_ta, 5_000 * USDC).unwrap();
    env.open(&c).unwrap();
    let (t, ta) = env.user(10_000 * USDC);
    let both = OutcomeSet::from_states(&[3]);
    let first = env.buy(&c, &t, &ta, both, 120 * USDC).unwrap();
    env.warp(START + 12 * HOUR);

    let b64 = |d: &[u8]| base64::engine::general_purpose::STANDARD.encode(d);
    let cluster_before = env.svm.get_account(&c.key).unwrap().data;
    let set = OutcomeSet::from_states(&[1, 3]);
    let bal = env.balance(&ta);
    let res = env.trade(&c, &t, &ta, set, Side::Buy, false, 75 * USDC, u64::MAX, None).unwrap();
    let paid = bal - env.balance(&ta);
    let pos = env.position(&c, &t.pubkey(), set);
    let position_data = env.svm.get_account(&position_address(&c.key, &t.pubkey(), &set)).unwrap().data;

    let json = serde_json::json!({
        "cluster": c.key.to_string(),
        "creator": c.creator.pubkey().to_string(),
        "now": START + 12 * HOUR,
        "clusterData": b64(&cluster_before),
        "trade": {
            "set": format!("{:016x}{:016x}{:016x}{:016x}", set.0[0], set.0[1], set.0[2], set.0[3]),
            "shares": (75 * USDC).to_string(),
            "cost": pos.net_cost.to_string(),
            "paid": paid.to_string(),
        },
        "positionData": b64(&position_data),
        "owner": t.pubkey().to_string(),
        "logs": event_lines(&first).into_iter().chain(event_lines(&res)).collect::<Vec<_>>(),
    });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../sdk/test/fixtures/cluster.json");
    std::fs::create_dir_all(std::path::Path::new(path).parent().unwrap()).unwrap();
    std::fs::write(path, serde_json::to_string_pretty(&json).unwrap()).unwrap();
}

/// Writes sdk/test/fixtures/live.json: a cluster trading in play, its live
/// account, an in-play trade, and the exact instructions the SDK must build.
/// Run with `cargo test -p combo-amm --test fixtures -- --ignored`.
#[test]
#[ignore]
fn dump_live_fixture() {
    use anchor_lang::solana_program::instruction::Instruction;
    use anchor_lang::{InstructionData, ToAccountMetas};
    use combo_amm::instructions::SetLiveArgs;
    use combo_amm::state::outcome_hash;

    let kickoff = START + 48 * HOUR;
    let mut env = Env::new();
    env.register_leg("KXNBAGAME-BOS", kickoff).unwrap();
    env.register_leg("KXNBATOTAL-O220", kickoff).unwrap();
    let c = env.create_cluster(&[0, 1], OutcomeSet::full(4), &[0.30, 0.20, 0.15, 0.35]);
    let (lp, lp_ta) = env.user(5_000 * USDC);
    env.deposit(&c, &lp, &lp_ta, 5_000 * USDC).unwrap();
    env.open(&c).unwrap();
    env.warp(kickoff - HOUR);
    let args = SetLiveArgs { live_until: kickoff + 3 * HOUR, suspended: false, live_fee_bps: 150, max_stale: 20 };
    let set_live_res = env.set_live(&c, args).unwrap();
    let (t, ta) = env.user(10_000 * USDC);
    env.buy(&c, &t, &ta, OutcomeSet::from_states(&[3]), 40 * USDC).unwrap();

    env.warp(kickoff + 600);
    let base = env.cluster(&c.key).base[..4].to_vec();
    let keeper = c.keeper.insecure_clone();
    env.update_base(&c.key, &keeper, 0, base.clone()).unwrap();
    env.warp(kickoff + 610);

    let b64 = |d: &[u8]| base64::engine::general_purpose::STANDARD.encode(d);
    let cluster_before = env.svm.get_account(&c.key).unwrap().data;
    let live_data = env.svm.get_account(&live_address(&c.key)).unwrap().data;
    let set = OutcomeSet::from_states(&[1, 3]);
    let bal = env.balance(&ta);
    env.trade(&c, &t, &ta, set, combo_amm::instructions::Side::Buy, false, 60 * USDC, u64::MAX, None).unwrap();
    let paid = bal - env.balance(&ta);
    let pos = env.position(&c, &t.pubkey(), set);

    let metas = |ix: &Instruction| -> serde_json::Value {
        ix.accounts.iter().map(|m| serde_json::json!([m.pubkey.to_string(), m.is_writable, m.is_signer])).collect()
    };
    let dump = |ix: Instruction| serde_json::json!({ "accounts": metas(&ix), "data": b64(&ix.data) });

    let set_live_ix = Instruction {
        program_id: combo_amm::ID,
        accounts: combo_amm::accounts::SetLive {
            event_authority: event_authority(),
            program: combo_amm::ID,
            keeper: c.keeper.pubkey(),
            cluster: c.key,
            live: live_address(&c.key),
            system_program: anchor_lang::system_program::ID,
        }
        .to_account_metas(None),
        data: combo_amm::instruction::SetLive { args }.data(),
    };
    let update_ix = Instruction {
        program_id: combo_amm::ID,
        accounts: [
            combo_amm::accounts::UpdateBase { event_authority: event_authority(), program: combo_amm::ID, authority: c.keeper.pubkey(), cluster: c.key }
                .to_account_metas(None),
            env.live_meta(&c.key, true),
        ]
        .concat(),
        data: combo_amm::instruction::UpdateBase { offset: 0, values: base.clone() }.data(),
    };
    let trade_ix = Instruction {
        program_id: combo_amm::ID,
        accounts: combo_amm::accounts::Trade {
            event_authority: event_authority(),
            program: combo_amm::ID,
            trader: t.pubkey(),
            config: env.config,
            cluster: c.key,
            position: position_address(&c.key, &t.pubkey(), &set),
            vault: c.vault,
            trader_token: ta,
            treasury: env.treasury,
            integrator_token: None,
            mint: env.mint,
            token_program: TOKEN_PROGRAM,
            system_program: anchor_lang::system_program::ID,
        }
        .to_account_metas(None)
        .into_iter()
        .chain(env.live_meta(&c.key, false))
        .collect(),
        data: combo_amm::instruction::Trade {
            args: combo_amm::instructions::TradeArgs {
                outcome_set: set.0,
                set_hash: outcome_hash(&set.0),
                side: combo_amm::instructions::Side::Buy,
                by_amount: false,
                quantity: 60 * USDC,
                limit: u64::MAX,
            },
        }
        .data(),
    };
    let close_ix = Instruction {
        program_id: combo_amm::ID,
        accounts: [
            combo_amm::accounts::CloseCluster { event_authority: event_authority(), program: combo_amm::ID, cluster: c.key }.to_account_metas(None),
            env.live_meta(&c.key, false),
        ]
        .concat(),
        data: combo_amm::instruction::CloseCluster {}.data(),
    };
    let mut resolve_accounts = combo_amm::accounts::ResolveCluster { event_authority: event_authority(), program: combo_amm::ID, config: env.config, cluster: c.key, book: common::hedge_book(&c.key) }
        .to_account_metas(None);
    for &l in &c.legs {
        resolve_accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new_readonly(env.legs[l].leg, false));
        resolve_accounts.push(anchor_lang::solana_program::instruction::AccountMeta::new_readonly(env.legs[l].ledger, false));
    }
    resolve_accounts.extend(env.live_meta(&c.key, false));
    let resolve_ix = Instruction { program_id: combo_amm::ID, accounts: resolve_accounts, data: combo_amm::instruction::ResolveCluster {}.data() };

    // The instructions must actually work, not just match.
    env.warp(kickoff + 3 * HOUR);
    let payer = solana_keypair::Keypair::new();
    env.svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    env.send(&[close_ix.clone()], &[&payer]).unwrap();
    env.set_ledger(0, b'Y', 1);
    env.set_ledger(1, b'N', 1);
    env.send(&[resolve_ix.clone()], &[&payer]).unwrap();
    assert_eq!(env.cluster(&c.key).realized_state, 1);

    let json = serde_json::json!({
        "cluster": c.key.to_string(),
        "keeper": c.keeper.pubkey().to_string(),
        "trader": t.pubkey().to_string(),
        "traderToken": ta.to_string(),
        "treasury": env.treasury.to_string(),
        "mint": env.mint.to_string(),
        "ledgers": c.legs.iter().map(|&l| env.legs[l].ledger.to_string()).collect::<Vec<_>>(),
        "kickoff": kickoff,
        "now": kickoff + 610,
        "clusterData": b64(&cluster_before),
        "liveData": b64(&live_data),
        "base": base.iter().map(|v| v.to_string()).collect::<Vec<_>>(),
        "trade": {
            "set": format!("{:016x}{:016x}{:016x}{:016x}", set.0[0], set.0[1], set.0[2], set.0[3]),
            "shares": (60 * USDC).to_string(),
            "cost": pos.net_cost.to_string(),
            "paid": paid.to_string(),
        },
        "setLiveLogs": event_lines(&set_live_res),
        "ix": {
            "setLive": dump(set_live_ix),
            "updateBase": dump(update_ix),
            "trade": dump(trade_ix),
            "close": dump(close_ix),
            "resolve": dump(resolve_ix),
        },
    });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../sdk/test/fixtures/live.json");
    std::fs::write(path, serde_json::to_string_pretty(&json).unwrap()).unwrap();
}
