#!/bin/sh
# One entrypoint for every Railway service; SERVICE picks which one runs.
#   SERVICE       relayer | keeper | lister | indexer | blinks
#   RPC_URL       devnet RPC (default https://api.devnet.solana.com)
#   KEYPAIR_JSON  relayer, keeper and lister only: the signing keypair as a JSON byte array
#   DATA_DIR      indexer only: a mounted volume; the indexer keeps its snapshot there
set -eu
: "${SERVICE:?set SERVICE to relayer, keeper, lister, indexer or blinks}"
export RPC_URL="${RPC_URL:-https://api.devnet.solana.com}"
ROOT="$(pwd)"
KEY=/tmp/service-keypair.json
if [ -n "${KEYPAIR_JSON:-}" ]; then
  umask 077
  printf '%s' "$KEYPAIR_JSON" > "$KEY"
fi

case "$SERVICE" in
  relayer) exec pnpm --filter @predictorial/relayer start --keypair "$KEY" --sources "$ROOT/deploy/devnet/sources.json" --oracles "$ROOT/deploy/devnet/oracles.json" --interval "${INTERVAL:-20}" ;;
  keeper) exec pnpm --filter @predictorial/keeper start --keypair "$KEY" --specs "$ROOT/deploy/devnet/specs.json" --interval "${INTERVAL:-30}" --live --hedge ;;
  lister) exec pnpm --filter @predictorial/lister start run --keypair "$KEY" --interval "${INTERVAL:-900}" ;;
  indexer) exec pnpm --filter @predictorial/indexer start --port "${PORT:-8787}" --interval "${INTERVAL:-15}" ;;
  blinks) exec pnpm --filter @predictorial/blinks start --port "${PORT:-8788}" --base "https://${RAILWAY_PUBLIC_DOMAIN:-localhost}" ;;
  *) echo "unknown SERVICE: $SERVICE" >&2; exit 1 ;;
esac
