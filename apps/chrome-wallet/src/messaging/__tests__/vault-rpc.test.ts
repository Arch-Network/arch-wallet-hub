import { describe, expect, it, vi } from "vitest";
import { KeystoreLockedError, WrongPasswordError } from "../../crypto/keystore-public";
import { walletVault } from "../../state/wallet-vault";
import { answerVaultRequest } from "../vault-host";
import { VAULT_METHODS, decodeFromMessage, encodeForMessage, errorFromMessage, errorToMessage } from "../vault-rpc";

const overTheWire = (value: unknown) =>
  decodeFromMessage(JSON.parse(JSON.stringify(encodeForMessage(value))));

describe("vault messages", () => {
  it("are refused from anything but a wallet page", async () => {
    const getState = vi.spyOn(walletVault, "getState");
    expect(await answerVaultRequest({ method: "getState", args: [] }, false)).toEqual({
      ok: false,
      error: { name: "Error", message: "Not authorized" },
    });
    expect(getState).not.toHaveBeenCalled();
  });

  it.each(["constructor", "toString", "__proto__", "read", undefined])("can't call %s", async (method) => {
    expect(await answerVaultRequest({ method, args: [] }, true)).toMatchObject({ ok: false });
  });

  it("cover every method of the vault", () => {
    expect([...VAULT_METHODS].sort()).toEqual(Object.keys(walletVault).sort());
  });

  it("keep undefined, which JSON drops", () => {
    const args = ["a", undefined, { cap: undefined, list: [undefined, null, 1] }];
    const received = overTheWire(args) as typeof args;
    expect(received).toStrictEqual(args);
    expect(Object.keys(received[2] as object)).toContain("cap");
    expect(overTheWire(undefined)).toBeUndefined();
  });

  it("carry the errors pages tell apart", () => {
    const received = (err: unknown) => errorFromMessage(JSON.parse(JSON.stringify(errorToMessage(err))));
    expect(received(new WrongPasswordError())).toBeInstanceOf(WrongPasswordError);
    expect(received(new KeystoreLockedError())).toBeInstanceOf(KeystoreLockedError);
    expect(received(new TypeError("bad"))).toMatchObject({ name: "TypeError", message: "bad" });
    expect(received("text")).toMatchObject({ message: "text" });
  });
});
