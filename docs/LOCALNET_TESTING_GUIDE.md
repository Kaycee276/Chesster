# Soroban Localnet and Freighter Testing Guide

This guide runs Chesster against a local Stellar Quickstart network instead of
public Testnet. Localnet gives you sub-second finality, a local Friendbot, and
no external RPC dependency, which makes it the fastest way to test the escrow
contract and Freighter wallet flows.

For public Testnet instructions, see
[`STELLAR_TESTNET_SETUP.md`](./STELLAR_TESTNET_SETUP.md).

## 1. Prerequisites

Install and verify the required tools:

```bash
rustup update stable
rustup target add wasm32-unknown-unknown
cargo install --locked stellar-cli
stellar --version
docker --version
```

You also need:

- Node.js 24 and pnpm 11 (the versions pinned by `.nvmrc` and `package.json`)
- A local PostgreSQL database (the repository's Docker Compose `postgres`
  service is sufficient)
- The [Freighter](https://www.freighter.app/) browser extension for wallet tests

## 2. Start the local network

Start the Stellar Quickstart container and select the `local` network:

```bash
stellar container start local --limits testnet
stellar network use local
```

The container exposes the following endpoints:

| Service            | Localnet endpoint                    |
| ------------------ | ------------------------------------ |
| Soroban RPC        | `http://localhost:8000/soroban/rpc`  |
| Horizon            | `http://localhost:8000/horizon`      |
| Friendbot          | `http://localhost:8000/friendbot`    |
| Network passphrase | `Standalone Network ; February 2017` |

Quickstart proxies both `/rpc` (used by the CLI's built-in `local` network) and
the legacy `/soroban/rpc` path to the same Soroban RPC service, so either path
works in the environment files below.

Check container logs if startup stalls:

```bash
stellar container logs local
```

## 3. Create and fund local identities

Create disposable `admin`, `coordinator`, `alice`, and `bob` identities. The
`--fund` flag calls the local Friendbot immediately:

```bash
stellar keys generate admin --network local --fund
stellar keys generate coordinator --network local --fund
stellar keys generate alice --network local --fund
stellar keys generate bob --network local --fund
```

Export their public keys for the remaining commands:

```bash
export ADMIN_ADDRESS=$(stellar keys address admin)
export COORDINATOR_ADDRESS=$(stellar keys address coordinator)
export ALICE_ADDRESS=$(stellar keys address alice)
export BOB_ADDRESS=$(stellar keys address bob)
```

Never commit secret keys or copy them into repository files. When you need the
coordinator secret for `backend/.env`, obtain it locally with:

```bash
stellar keys secret coordinator
```

## 4. Build, deploy, and initialize the escrow contract

The escrow crate produces `escrow.wasm` under the workspace target directory:

```bash
cd contracts/soroban
cargo build --target wasm32-unknown-unknown --release
```

Deploy it from the `admin` identity and capture the returned contract ID:

```bash
export CONTRACT_ID=$(stellar contract deploy \
  --network local \
  --source admin \
  --wasm target/wasm32-unknown-unknown/release/escrow.wasm)
echo "$CONTRACT_ID"
```

Initialize the contract with the `coordinator` identity. `init` accepts the
coordinator address and the admin fee in basis points (`500` = 5%):

```bash
stellar contract invoke \
  --network local \
  --source coordinator \
  --id "$CONTRACT_ID" \
  -- init \
  --coordinator "$COORDINATOR_ADDRESS" \
  --admin_bps 500
```

Configure the treasury vault and the native XLM Stellar Asset Contract (SAC).
Localnet does not pre-deploy the native SAC, so deploy it once from an existing
account before deriving its deterministic address:

```bash
stellar contract asset deploy \
  --network local \
  --source admin \
  --asset native

export XLM_SAC_ID=$(stellar contract id asset --asset native --network local)
echo "$XLM_SAC_ID"

stellar contract invoke \
  --network local \
  --source coordinator \
  --id "$CONTRACT_ID" \
  -- set_treasury_vault \
  --treasury_vault "$ADMIN_ADDRESS"

stellar contract invoke \
  --network local \
  --source coordinator \
  --id "$CONTRACT_ID" \
  -- add_whitelisted_token \
  --token "$XLM_SAC_ID"

stellar contract invoke \
  --network local \
  --source coordinator \
  --id "$CONTRACT_ID" \
  -- set_native_xlm_address \
  --native_token "$XLM_SAC_ID"
```

On the standalone local network, `$XLM_SAC_ID` resolves to
`CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4`. Always prefer the
command above so the value stays aligned with the configured network.

## 5. Configure backend and frontend environment files

Copy the example files and replace the placeholders with the values from
steps 3 and 4:

```bash
cd ../..
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

### Backend (`backend/.env`)

| Variable                     | Localnet value                                                            | Notes                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `DATABASE_URL`               | `postgresql://chesster_user:chesster_password@localhost:5432/chesster_db` | Matches the Docker Compose `postgres` service                                         |
| `SOROBAN_RPC_URL`            | `http://localhost:8000/soroban/rpc`                                       | Required by `backend/config/envValidator.js`                                          |
| `STELLAR_RPC_URL`            | `http://localhost:8000/soroban/rpc`                                       | Read by the escrow and health service clients; keep it identical to `SOROBAN_RPC_URL` |
| `STELLAR_NETWORK_PASSPHRASE` | `Standalone Network ; February 2017`                                      | Must match Freighter and the frontend exactly                                         |
| `ESCROW_CONTRACT_ADDRESS`    | `<CONTRACT_ID>`                                                           | Output of `stellar contract deploy`                                                   |
| `COORDINATOR_SECRET_KEY`     | `<stellar keys secret coordinator>`                                       | Use the local-only coordinator secret                                                 |
| `PORT`                       | `3001`                                                                    | Backend listens on `http://localhost:3001`                                            |
| `CORS_ORIGIN`                | `http://localhost:3090`                                                   | Exact frontend origin, no trailing slash                                              |
| `AUTH_ALLOWED_ORIGINS`       | `http://localhost:3090`                                                   | Wallet sign-in requires an explicit allowed origin                                    |
| `REDIS_URL`                  | `redis://localhost:6379`                                                  | Required for wallet sign-in and shared rate limiting                                  |

### Frontend (`frontend/.env`)

| Variable                          | Localnet value                       | Notes                                               |
| --------------------------------- | ------------------------------------ | --------------------------------------------------- |
| `VITE_BACKEND_URL`                | `http://localhost:3001`              | Backend API base URL                                |
| `VITE_CONTRACT_ID`                | `<CONTRACT_ID>`                      | Required by `frontend/src/utils/envValidator.ts`    |
| `VITE_ESCROW_CONTRACT_ADDRESS`    | `<CONTRACT_ID>`                      | Contract address used by `stellarService.ts`        |
| `VITE_STELLAR_RPC_URL`            | `http://localhost:8000/soroban/rpc`  | Soroban RPC endpoint                                |
| `VITE_STELLAR_NETWORK_PASSPHRASE` | `Standalone Network ; February 2017` | Compared with the wallet network by `NetworkBanner` |
| `VITE_STELLAR_HORIZON_URL`        | `http://localhost:8000/horizon`      | Used for account balance lookups                    |

The frontend does not read a variable named `VITE_ESCROW_CONTRACT_ID`; the
supported names are `VITE_CONTRACT_ID` and `VITE_ESCROW_CONTRACT_ADDRESS`.

Start PostgreSQL, apply the Prisma schema, and run both apps:

```bash
docker compose up -d postgres
pnpm --dir backend install --frozen-lockfile
pnpm --dir backend prisma:generate
pnpm --dir backend prisma:push
pnpm --dir backend dev

pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend dev
```

The frontend is available at `http://localhost:3090` and the backend at
`http://localhost:3001`.

## 6. Configure Freighter for localnet

1. Open the Freighter extension and import `alice` and `bob` using the secret
   keys printed by `stellar keys secret alice` and `stellar keys secret bob`.
2. Open **Settings** > **Networks** > **Add custom network** (the exact label
   varies slightly between Freighter releases).
3. Enter the localnet values:
   - **Network name**: `Chesster Localnet`
   - **Network passphrase**: `Standalone Network ; February 2017`
   - **Soroban RPC URL**: `http://localhost:8000/soroban/rpc`
   - **Horizon URL**: `http://localhost:8000/horizon`
4. Switch Freighter to `Chesster Localnet`, refresh
   `http://localhost:3090`, and connect the `alice` account.
5. Confirm the frontend network banner does not report a mismatch. The wallet
   and `VITE_STELLAR_NETWORK_PASSPHRASE` must match character for character.

Use `localhost` consistently in both Freighter and the environment files.
Mixing `localhost` and `127.0.0.1` can cause browser CORS or wallet network
lookup mismatches.

## 7. Run a full local wagered match

The examples below use a 10 XLM wager (`100_000_000` stroops because XLM has 7
decimal places). The native XLM SAC pulls wagers with `transfer_from`, so both
players must approve the escrow contract first:

```bash
export WAGER=100000000
export EXPIRATION_LEDGER=1000000

stellar contract invoke \
  --network local \
  --source alice \
  --id "$XLM_SAC_ID" \
  -- approve \
  --from "$ALICE_ADDRESS" \
  --spender "$CONTRACT_ID" \
  --amount "$WAGER" \
  --expiration_ledger "$EXPIRATION_LEDGER"

stellar contract invoke \
  --network local \
  --source bob \
  --id "$XLM_SAC_ID" \
  -- approve \
  --from "$BOB_ADDRESS" \
  --spender "$CONTRACT_ID" \
  --amount "$WAGER" \
  --expiration_ledger "$EXPIRATION_LEDGER"
```

Alice creates the match, Bob joins, and the coordinator resolves the result:

```bash
stellar contract invoke \
  --network local \
  --source alice \
  --id "$CONTRACT_ID" \
  -- create_match \
  --game_code LOCALNET-WAGER-1 \
  --player1 "$ALICE_ADDRESS" \
  --token "$XLM_SAC_ID" \
  --amount "$WAGER"

stellar contract invoke \
  --network local \
  --source bob \
  --id "$CONTRACT_ID" \
  -- join_match \
  --game_code LOCALNET-WAGER-1 \
  --player2 "$BOB_ADDRESS"

stellar contract invoke \
  --network local \
  --source coordinator \
  --id "$CONTRACT_ID" \
  -- resolve_match \
  --game_code LOCALNET-WAGER-1 \
  --winner "$ALICE_ADDRESS"
```

Inspect the match and verify the winner's XLM SAC balance:

```bash
stellar contract invoke \
  --network local \
  --source alice \
  --id "$CONTRACT_ID" \
  -- get_match \
  --game_code LOCALNET-WAGER-1

stellar contract invoke \
  --network local \
  --source alice \
  --id "$XLM_SAC_ID" \
  -- balance \
  --id "$ALICE_ADDRESS"
```

You can connect Freighter to `Chesster Localnet` and sign in to non-wagered
games with `alice` and `bob`. Note that
`frontend/src/services/stellarService.ts` currently hardcodes the Stellar
Testnet native SAC address in `depositXLM`, so the browser wager flow will not
match the localnet `$XLM_SAC_ID` whitelisted in step 4. Use the CLI flow above
for localnet wagered matches, or temporarily point `nativeTokenAddress` in that
file at `$XLM_SAC_ID` in an uncommitted local edit while testing.

## 8. Common pitfalls and troubleshooting

### `tx_bad_seq`

The account sequence number changed before submission, usually after a retry
or a second transaction from the same identity. Rebuild the transaction from a
fresh account lookup and submit again. Do not reuse a previously built XDR
envelope; the backend retry helper intentionally re-fetches the account on each
attempt.

### Missing trustline or `op_no_trust`

Native XLM never needs a trustline. Issued assets (for example, USDC) do require
the recipient account to trust the asset issuer before it can hold the classic
asset. Native XLM SAC transfers only require the SAC address to be whitelisted
on the escrow contract.

### `TokenNotWhitelisted`

The contract rejected the token used for the wager. Re-run
`add_whitelisted_token` with the localnet `$XLM_SAC_ID`, and verify the client
is sending that same address. A Testnet SAC address will not exist on localnet.

### Contract or storage TTL expiry

Localnet is a disposable chain. Restarting the container resets contracts and
ledgers, so redeploy and reinitialize after a restart. If a long-running
container archives contract storage, extend it with:

```bash
stellar contract extend \
  --network local \
  --source coordinator \
  --id "$CONTRACT_ID" \
  --ledgers-to-extend 518400
```

### CORS errors in the browser

Set `CORS_ORIGIN` and `AUTH_ALLOWED_ORIGINS` to the exact frontend origin,
including scheme and port (`http://localhost:3090`). Do not add a trailing
slash. Restart the backend after changing `.env`.

### Freighter shows the wrong network or `Account not found`

Confirm Freighter is switched to `Chesster Localnet` and that its passphrase is
`Standalone Network ; February 2017`. Fund the account with
`stellar keys fund <name> --network local` or recreate it with
`stellar keys generate <name> --network local --fund`.

### RPC connection refused

Check that Docker is running and the localnet container is healthy:

```bash
stellar container logs local
stellar network use local
```

The RPC endpoint must be `http://localhost:8000/soroban/rpc`.

## 9. Stop localnet

When you are finished, stop the container:

```bash
stellar container stop local
```
