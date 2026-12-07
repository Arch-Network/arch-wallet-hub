import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleBridgeRequest } from "../handle";
import { toPhantomBridgeAddress, type PhantomBtcAccount, type PhantomBtcProvider } from "../phantom";

const PAYMENT = "tb1qrn7tvhdf6wnh790384ahj56u0xaa0kqgautnnz";
const ORDINALS = "tb1pgxxy0q0ld6jw0yjt3lz4ksdhr4nrtw3l2z4r2mw2v3f8dl33ugqq387jl";
const MAINNET_PAYMENT = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const MAINNET_ORDINALS = "bc1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnns4f6ks5";
const PSBT_BASE64 = "cHNidP8="; // "psbt" magic + 0xff
const PSBT_BYTES = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff]);
const SIGNED_BYTES = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff, 0x01]);
const SIGNED_BASE64 = "cHNidP8B";

const defaultAccounts = (): PhantomBtcAccount[] => [
  { address: PAYMENT, publicKey: "02cd", purpose: "payment", addressType: "p2wpkh" },
  { address: ORDINALS, publicKey: "ab", purpose: "ordinals", addressType: "p2tr" },
];

function phantom(overrides: Partial<PhantomBtcProvider> = {}): PhantomBtcProvider {
  return {
    requestAccounts: vi.fn(async () => defaultAccounts()),
    signMessage: vi.fn(async () => ({ signature: new Uint8Array([1, 2, 3]) })),
    signPSBT: vi.fn(async () => SIGNED_BYTES),
    ...overrides,
  };
}

function install(p: PhantomBtcProvider | undefined) {
  (globalThis as any).window = p ? { phantom: { bitcoin: p } } : {};
}

const connect = (network: "testnet4" | "mainnet" = "testnet4") =>
  handleBridgeRequest({ provider: "phantom", method: "connect", args: { network } });

beforeEach(() => install(undefined));
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as any).window;
});

describe("Phantom connect", () => {
  it("returns payment and ordinals separately and uses the ordinals Taproot address as the identity", async () => {
    install(phantom());
    expect(await connect()).toEqual({
      success: true,
      data: {
        provider: "phantom",
        address: ORDINALS,
        publicKeyHex: "ab",
        addresses: [
          { address: PAYMENT, publicKeyHex: "02cd", purposes: ["payment"], addressType: "p2wpkh" },
          { address: ORDINALS, publicKeyHex: "ab", purposes: ["ordinals"], addressType: "p2tr" },
        ],
        network: "testnet4",
        chainVerified: false,
      },
    });
  });

  it("reports a missing provider after waiting for late injection", async () => {
    vi.useFakeTimers();
    const pending = connect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toMatchObject({ success: false, code: "PROVIDER_MISSING" });
  });

  it("refuses addresses encoded for the other network", async () => {
    install(
      phantom({
        requestAccounts: vi.fn(async () => [
          { address: MAINNET_PAYMENT, publicKey: "02cd", purpose: "payment", addressType: "p2wpkh" },
          { address: MAINNET_ORDINALS, publicKey: "ab", purpose: "ordinals", addressType: "p2tr" },
        ]),
      }),
    );
    const res = await connect("testnet4");
    expect(res).toMatchObject({ success: false, code: "WRONG_NETWORK" });
    expect(!res.success && res.error).toMatch(/Switch Phantom to Bitcoin Testnet4/);
  });

  it("asks for Taproot when no P2TR address is returned", async () => {
    install(
      phantom({
        requestAccounts: vi.fn(async () => [
          { address: PAYMENT, publicKey: "02cd", purpose: "payment", addressType: "p2wpkh" },
        ]),
      }),
    );
    expect(await connect()).toMatchObject({ success: false, code: "UNSUPPORTED_ADDRESS" });
  });

  it("maps a 4001 rejection to USER_REJECTED", async () => {
    install(
      phantom({
        requestAccounts: vi.fn(async () => Promise.reject({ code: 4001, message: "User rejected the request." })),
      }),
    );
    expect(await connect()).toMatchObject({ success: false, code: "USER_REJECTED" });
  });
});

describe("Phantom signing", () => {
  it("signs messages with UTF-8 bytes and returns base64 signature", async () => {
    const p = phantom();
    install(p);
    const res = await handleBridgeRequest({
      provider: "phantom",
      method: "signMessage",
      args: { address: ORDINALS, message: "hi", network: "testnet4" },
    });
    expect(p.signMessage).toHaveBeenCalledWith(ORDINALS, new TextEncoder().encode("hi"));
    expect(res).toEqual({ success: true, data: { signature: "AQID", schemeHint: "bip322" } });
  });

  it("signs an Arch PSBT input 0 and returns base64", async () => {
    const p = phantom();
    install(p);
    const res = await handleBridgeRequest({
      provider: "phantom",
      method: "signPsbt",
      args: { address: ORDINALS, psbtBase64: PSBT_BASE64, network: "testnet4" },
    });
    expect(p.signPSBT).toHaveBeenCalledWith(PSBT_BYTES, {
      inputsToSign: [{ address: ORDINALS, signingIndexes: [0] }],
    });
    expect(res).toEqual({ success: true, data: { signedPsbtBase64: SIGNED_BASE64 } });
  });

  it("signs a BTC send for the exact address and input indexes", async () => {
    const p = phantom();
    install(p);
    const res = await handleBridgeRequest({
      provider: "phantom",
      method: "signBtcPsbt",
      args: { address: ORDINALS, psbtBase64: PSBT_BASE64, network: "testnet4", inputIndexes: [0, 2] },
    });
    expect(p.signPSBT).toHaveBeenCalledWith(PSBT_BYTES, {
      inputsToSign: [{ address: ORDINALS, signingIndexes: [0, 2] }],
    });
    expect(res).toEqual({ success: true, data: { signedPsbtBase64: SIGNED_BASE64 } });
  });

  it("refuses to sign when the address is for the wrong network", async () => {
    const p = phantom();
    install(p);
    const res = await handleBridgeRequest({
      provider: "phantom",
      method: "signMessage",
      args: { address: MAINNET_ORDINALS, message: "hi", network: "testnet4" },
    });
    expect(res).toMatchObject({ success: false, code: "WRONG_NETWORK" });
    expect(p.signMessage).not.toHaveBeenCalled();
  });
});

describe("toPhantomBridgeAddress", () => {
  it("drops non-Bitcoin purposes", () => {
    expect(toPhantomBridgeAddress({ address: "Sol111", publicKey: "", purpose: "solana", addressType: "" })).toBeNull();
  });

  it("infers the script type from the encoding when Phantom doesn't report a known one", () => {
    expect(
      toPhantomBridgeAddress({ address: PAYMENT, publicKey: "02", purpose: "payment", addressType: "" }),
    ).toMatchObject({
      addressType: "p2wpkh",
    });
  });
});
