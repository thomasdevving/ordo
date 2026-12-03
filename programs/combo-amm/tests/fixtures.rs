//! Writes sdk/test/fixtures/cluster.json: real account bytes and trade results
//! the TypeScript SDK checks its decoders and quotes against.
//! Run with `cargo test -p combo-amm --test fixtures -- --ignored`.

mod common;

use amm_math::OutcomeSet;
use base64::Engine;
use combo_amm::instructions::Side;
use common::*;
use solana_signer::Signer;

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
        "logs": first.logs.iter().chain(res.logs.iter()).cloned().collect::<Vec<_>>(),
    });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../sdk/test/fixtures/cluster.json");
    std::fs::create_dir_all(std::path::Path::new(path).parent().unwrap()).unwrap();
    std::fs::write(path, serde_json::to_string_pretty(&json).unwrap()).unwrap();
}
