/** Reading a serialized Arch transaction back. The service worker loads this too, so it must not pull in arch-sdk. */
import bs58 from "bs58";
import type { ArchMessage } from "../prime/arch-message";

/** Reads little-endian fields and refuses to run past the end. */
export class Reader {
  private at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  take(length: number): Uint8Array {
    if (this.at + length > this.bytes.length) throw new Error("The transaction is cut short.");
    this.at += length;
    return this.bytes.subarray(this.at - length, this.at);
  }
  u8(): number {
    return this.take(1)[0]!;
  }
  uint(size: number): bigint {
    return this.take(size).reduceRight((n, byte) => (n << 8n) | BigInt(byte), 0n);
  }
  /** A 32-bit item count. Every item is at least a byte, so a larger one is a lie. */
  count(): number {
    const n = Number(this.uint(4));
    if (n > this.bytes.length - this.at) throw new Error("The transaction is cut short.");
    return n;
  }
  /** Borsh `bool`: any other byte is refused by the programs too. */
  bool(): boolean {
    const byte = this.u8();
    if (byte > 1) throw new Error("Not a yes or no.");
    return byte === 1;
  }
  key(): string {
    return bs58.encode(this.take(32));
  }
  done(): boolean {
    return this.at === this.bytes.length;
  }
}

/** Inverse of `archMessageBytes`. Throws unless every byte is accounted for. */
export function parseArchMessage(bytes: Uint8Array): ArchMessage {
  const r = new Reader(bytes);
  const message: ArchMessage = {
    header: {
      num_required_signatures: r.u8(),
      num_readonly_signed_accounts: r.u8(),
      num_readonly_unsigned_accounts: r.u8(),
    },
    account_keys: Array.from({ length: r.count() }, () => Array.from(r.take(32))),
    recent_blockhash: Array.from(r.take(32)),
    instructions: Array.from({ length: r.count() }, () => ({
      program_id_index: r.u8(),
      accounts: Array.from(r.take(r.count())),
      data: Array.from(r.take(r.count())),
    })),
  };
  if (!r.done()) throw new Error("The transaction has extra bytes.");
  return message;
}
