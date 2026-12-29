/**
 * Registry of mints whose metadata we trust without hitting the indexer
 * or APL RPC. Sources its data from `@arch/swap-engine`'s network
 * configs (TESTNET_CONFIG, MAINNET_CONFIG) so there's exactly one
 * authoritative place to register a token's name / symbol / icon /
 * decimals — adding to a swap pool automatically lights up its display
 * everywhere in the wallet.
 *
 * Why we need this on top of the indexer:
 *   - APL tokens don't have on-chain Metaplex-style metadata, so a
 *     freshly-minted USDC or BTC ATA shows up as a generic "APL Token"
 *     until the indexer's offchain registry is updated (manually,
 *     centrally).
 *   - The arch-swap mints are first-party knowledge of the wallet:
 *     they're the tokens the user is meant to swap. Treating them as
 *     "unknown" is a discoverability bug; recognizing them means the
 *     Tokens page reads "Bitcoin / USD Coin" instead of base58 noise.
 *
 * Address-form gotcha:
 *   - The engine stores mints as 64-char hex.
 *   - The indexer returns mints as base58 ("ByGq...4DTz").
 *   We index by both forms so callers don't have to know which one
 *   they're holding. Case is normalized at registration; queries
 *   are case-sensitive on base58 (per Bitcoin convention) and
 *   case-insensitive on hex.
 */

import bs58 from "bs58";
import {
  TESTNET_CONFIG,
  MAINNET_CONFIG,
  type NetworkConfig,
  type TokenInfo,
  type TokenSymbol,
} from "@arch/swap-engine";

import type { NetworkId } from "../state/types";

export interface KnownTokenMeta {
  /** Display name, e.g. "Bitcoin". */
  name: string;
  /** Short ticker, e.g. "BTC". */
  symbol: string;
  /** The engine's canonical symbol for this mint, before any display
   *  override. This is the asset the mint actually represents (aBTC's
   *  engine symbol is "BTC"), so it — not `symbol` — is what pricing
   *  and pool routing key off. Null for tokens the engine doesn't trade. */
  engineSymbol: TokenSymbol | null;
  /** The asset a vault share is priced in: its price is that asset's times the
   *  share's value (`prime-share-value`). Null for anything but a vault share. */
  shareOf: TokenSymbol | null;
  /** Decimals — authoritative; overrides any indexer-supplied value. */
  decimals: number;
  /** Asset path relative to the extension's public dir, e.g. "/tokens/btc.svg".
   *  May be `undefined` if no icon is shipped; UI components fall back
   *  to a glyph in that case. */
  icon?: string;
  /** Mint in both forms, for callers that want to display alongside. */
  mintHex: string;
  mintBase58: string;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (clean.length !== 64) throw new Error(`Expected 32-byte mint hex, got ${clean.length / 2} bytes`);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Arch Prime's own token marks (`public/tokens/`), so a token looks the same in both products. */
export const TOKEN_MARKS = {
  btc: "/tokens/btc.svg",
  archBtc: "/tokens/arch-btc.svg",
  usd: "/tokens/usd.svg",
  primeBtc: "/tokens/prime-btc.svg",
  primeUsd: "/tokens/prime-usd.svg",
} as const;

interface TokenDisplay {
  symbol: string;
  name: string;
  icon?: string;
}

const ABTC: TokenDisplay = { symbol: "aBTC", name: "Arch Bitcoin", icon: TOKEN_MARKS.archBtc };
const AUSD: TokenDisplay = { symbol: "aUSD", name: "Arch USD", icon: TOKEN_MARKS.usd };

/**
 * Wallet-only display overrides for engine-supplied token metadata.
 *
 * The engine treats `symbol` as a strict union type ("BTC" | "USDC" |
 * "USDT") because it's used as a routing key for pool lookups. That
 * works at the protocol layer, but it leaks into UI naming: the
 * APL-wrapped asset is *not* native L1 BTC, and showing both as plain
 * "BTC" confuses users that hold sats on the Bitcoin side AND
 * wrapped-BTC on Arch.
 *
 * Keys: 64-char lowercase hex mint addresses, so a look-alike token
 * that merely calls itself "aUSD" never gets the name or the mark.
 * The engine continues to refer to the asset by its canonical key for
 * quote/routing purposes.
 */
const DISPLAY_OVERRIDES: Record<string, TokenDisplay> = {
  // Testnet (live CLAMM aBTC / aUSD)
  "a180e0b6a44745fdf44537e8c76836301122b719a19dfa4d21f7169f234f9276": ABTC,
  "fdf39ea6a422926dbb7b133b0d98669197f171bc3fda7dedf867578ee1ecec0b": AUSD,
  // Mainnet
  "5b29d2ff08829791698237a6d056ec9fab29187072819b7bf7a43e431f027f18": ABTC,
  "b8586267326264db356ca4c92b61dee74b4510cb95488897191d18520b3b18a4": AUSD,
};

/**
 * Arch Prime tokens the swap engine doesn't trade. Mints and decimals are
 * Arch Prime's own registry (`packages/sdk/src/registry` in arch-prime).
 * They carry no engine symbol. A vault share (`shareOf`) is worth its
 * vault's NAV, not one bitcoin or one dollar.
 */
const PRIME_TOKENS: Record<NetworkId, Array<TokenDisplay & { decimals: number; mint: string; shareOf?: TokenSymbol }>> = {
  mainnet: [
    {
      symbol: "primeBTC", name: "Prime Bitcoin", icon: TOKEN_MARKS.primeBtc, decimals: 8, shareOf: "BTC",
      mint: "9e928ffe139436e2baabb05317c69ed5eb2676646f8bd2d65e2faae6a8e3867c",
    },
    {
      symbol: "primeUSD", name: "Prime USD", icon: TOKEN_MARKS.primeUsd, decimals: 6, shareOf: "USDT",
      mint: "a5a8683f428935ac46055c8708e95f3c9c139639419015a9702441b19ed81b04",
    },
    // Coins and stocks bridged from other chains.
    { symbol: "aETH", name: "Ethereum", decimals: 9, mint: "6324a86882144d078e27694605059c9b4cc38549394622f0b51cde92c2f09481" },
    { symbol: "aHYPE", name: "Hyperliquid", decimals: 9, mint: "097b60f32490d480c17e47528d6531d2ab01a1812ef8024036abd37cb33e144c" },
    { symbol: "aBNB", name: "BNB", decimals: 9, mint: "457fa71ad5266f6cd59c8325e8965cd2f17c7238943241cc767e08dff26e7198" },
    { symbol: "aLINK", name: "Chainlink", decimals: 9, mint: "897333ef6344699daeb5312b5bed7dff607eae167e555c6bc10333e95cf3767c" },
    { symbol: "aUNI", name: "Uniswap", decimals: 9, mint: "e68c92dead3cd7a427cace321d9a86528433bd941ef73973d74039df0ca97f20" },
    { symbol: "aENA", name: "Ethena", decimals: 9, mint: "db7b17aa7c76be49abdc8cb4af1b83e18753f0903a15a8dff93982a605793b7a" },
    { symbol: "aPEPE", name: "Pepe", decimals: 4, mint: "a30b11f77ff9a33920ea25c8a0e3b4e3acb96be8ce501f03d709877f1f431740" },
    { symbol: "aQNT", name: "Quant", decimals: 9, mint: "28adef62ddbab26db1975cb1785506e764ca00ec75c2b24fcb73173d94bf352a" },
    { symbol: "aSHIB", name: "Shiba Inu", decimals: 4, mint: "dce6272e774d2107519b1cdf31f9da1b01ab09b1e228f9a678ef16c05153c898" },
    { symbol: "aSOL", name: "Solana", decimals: 9, mint: "0cbf07f2cedeb38e97ea4439618b49fadfbb5917df46ac8ede83a2ef24b70feb" },
    { symbol: "aBONK", name: "Bonk", decimals: 5, mint: "14d647686b9650e95920d9634b13b5c3dc967cfe0af1d2e835caea11aef5d159" },
    { symbol: "aFARTCOIN", name: "Fartcoin", decimals: 6, mint: "1b2d50cc3a121e973fb871c283b3f40b8e0982d6d744b7a6e23c6117e5ea9032" },
    { symbol: "aSPX", name: "SPX6900", decimals: 8, mint: "050d47a91010e05a8398923c99dbd5134b4e40eaa0ee7c3da7d5ce1f53857f73" },
    { symbol: "aPAXG", name: "PAX Gold", decimals: 9, mint: "95bf009268e89e50a2b29faddef6669a69c8e03b5ec5cb5107c9fc95041aed5c" },
    { symbol: "aSPYx", name: "SP500 xStock", decimals: 8, mint: "1257038e7c42a5b6265d9e0009c66c949c11e5c3d58c99d7cd820a32b260bc43" },
  ],
  testnet4: [
    { ...ABTC, decimals: 8, mint: "8eaa71af851ce2e33e062f648a72f072ea3ff7e4734c898d35213f7f75b2f495" },
    { ...AUSD, decimals: 6, mint: "b777dde3980c8269fbab860d921deb2a155f9e423bc4686b5cf7c731d899073c" },
    {
      symbol: "primeBTC", name: "Prime Bitcoin", icon: TOKEN_MARKS.primeBtc, decimals: 8, shareOf: "BTC",
      mint: "0e0c872533ab069fc099e068faa9f46894e467901f446d7d6ec5a92e5f8c2f6f",
    },
    {
      symbol: "primeUSD", name: "Prime USD", icon: TOKEN_MARKS.primeUsd, decimals: 6, shareOf: "USDT",
      mint: "7168649ad19ed0dc1918870b2a98eaca0bf1398d4847ff8eaab06a202da91884",
    },
  ],
};

function buildRegistry(
  config: NetworkConfig,
  primeTokens: (typeof PRIME_TOKENS)[NetworkId],
): { byHex: Map<string, KnownTokenMeta>; byBase58: Map<string, KnownTokenMeta> } {
  const byHex = new Map<string, KnownTokenMeta>();
  const byBase58 = new Map<string, KnownTokenMeta>();
  const add = (mint: string, meta: Omit<KnownTokenMeta, "mintHex" | "mintBase58">) => {
    const mintHex = mint.toLowerCase();
    let mintBase58: string;
    try {
      mintBase58 = bs58.encode(hexToBytes(mintHex));
    } catch {
      // Skip malformed entries silently — fail-open so a config typo
      // doesn't take down the whole UI.
      return;
    }
    const entry = { ...meta, mintHex, mintBase58 };
    byHex.set(mintHex, entry);
    byBase58.set(mintBase58, entry);
  };
  for (const { mint, shareOf = null, ...display } of primeTokens) add(mint, { ...display, shareOf, engineSymbol: null });
  for (const token of Object.values(config.tokens) as TokenInfo[]) {
    if (!token?.mint) continue;
    const { symbol, name, icon } = applyDisplayOverridesByMintHex(token, token.mint);
    add(token.mint, { symbol, name, icon, engineSymbol: token.symbol, shareOf: null, decimals: token.decimals });
  }
  return { byHex, byBase58 };
}

// Memoize per network so the bs58 conversion runs once at module load.
const REGISTRY: Record<NetworkId, ReturnType<typeof buildRegistry>> = {
  testnet4: buildRegistry(TESTNET_CONFIG, PRIME_TOKENS.testnet4),
  mainnet: buildRegistry(MAINNET_CONFIG, PRIME_TOKENS.mainnet),
};

/**
 * Resolve metadata for a known mint. Accepts either form:
 *   - 64-char hex (case-insensitive)
 *   - base58 string (case-sensitive — the indexer always returns this form)
 *
 * Returns `null` when the mint isn't in the registry; callers should
 * then fall back to indexer / RPC enrichment.
 */
export function lookupKnownToken(
  mint: string,
  network: NetworkId,
): KnownTokenMeta | null {
  const reg = REGISTRY[network];
  if (!reg || !mint) return null;
  // Distinguish hex (64 lowercase-or-mixed hex chars) from base58. We
  // probe both maps; the constraints don't overlap in practice but the
  // double check is cheap and removes one decision the caller would
  // otherwise have to make.
  const normalizedHex = mint.toLowerCase();
  if (/^[0-9a-f]{64}$/.test(normalizedHex)) {
    const hit = reg.byHex.get(normalizedHex);
    if (hit) return hit;
  }
  return reg.byBase58.get(mint) ?? null;
}

/**
 * Enumerate every known token for a network. Useful for "supported
 * assets" pickers / empty-state hero illustrations.
 */
export function listKnownTokens(network: NetworkId): KnownTokenMeta[] {
  return Array.from(REGISTRY[network]?.byHex.values() ?? []);
}

/**
 * Apply the wallet's display overrides (symbol, name, icon) to
 * engine-supplied metadata given a hex mint. Returns the input unchanged if
 * the mint isn't in the overrides table.
 *
 * Use this from surfaces that already hold an engine `TokenInfo`
 * (e.g. the Swap UI) instead of round-tripping through the registry.
 */
export function applyDisplayOverridesByMintHex<T extends { symbol: string; name: string }>(
  base: T,
  mintHex: string | null | undefined,
): T {
  if (!mintHex) return base;
  const key = mintHex.toLowerCase();
  const override = DISPLAY_OVERRIDES[key];
  return override ? { ...base, ...override } : base;
}
