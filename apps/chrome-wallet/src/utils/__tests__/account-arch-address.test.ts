import { describe, it, expect } from "vitest";
import { aplTokenOwnerAddress, localArchAddress } from "../account-arch-address";
import { deriveArchAccountAddress } from "../sdk";

const PUBKEY = "ab".repeat(32);
const BTC = "tb1prmkx3hvhttcga8z0n28jalzca0wemn8fp5gaj5lncw6cy4lcrnnszpve2m";

describe("localArchAddress", () => {
  it("prefers the stored Arch address", () => {
    expect(localArchAddress({ archAddress: "stored", publicKeyHex: PUBKEY })).toBe("stored");
  });

  it("derives from the public key when none is stored", () => {
    expect(localArchAddress({ publicKeyHex: PUBKEY })).toBe(deriveArchAccountAddress(PUBKEY));
  });

  it("is empty when neither is known, instead of keeping an old address", () => {
    expect(localArchAddress({ publicKeyHex: "" })).toBe("");
  });

  it("does not throw on a malformed public key", () => {
    expect(() => localArchAddress({ publicKeyHex: "z" })).not.toThrow();
  });
});

describe("aplTokenOwnerAddress", () => {
  it("uses the derived Arch address like the Dashboard, not the BTC address", () => {
    expect(aplTokenOwnerAddress({ publicKeyHex: PUBKEY, btcAddress: BTC })).toBe(deriveArchAccountAddress(PUBKEY));
  });

  it("falls back to the BTC address when no Arch address is known", () => {
    expect(aplTokenOwnerAddress({ publicKeyHex: "", btcAddress: BTC })).toBe(BTC);
  });
});
