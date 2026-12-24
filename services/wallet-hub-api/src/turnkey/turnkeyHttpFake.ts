import http from "node:http";
import { generateKeyPairSync } from "node:crypto";

export type TurnkeyHttpFake = {
  baseUrl: string;
  userEmail: string | null;
  createCalls: number;
  failCreate: boolean;
  close: () => Promise<void>;
};

function p256Hex() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const priv = privateKey.export({ format: "jwk" });
  const pub = publicKey.export({ format: "jwk" });
  const x = Buffer.from(pub.x!, "base64url");
  const y = Buffer.from(pub.y!, "base64url");
  const prefix = y[y.length - 1]! % 2 === 0 ? "02" : "03";
  return {
    apiPublicKey: prefix + x.toString("hex"),
    apiPrivateKey: Buffer.from(priv.d!, "base64url").toString("hex").padStart(64, "0"),
  };
}

export function turnkeyTestKeys() {
  return p256Hex();
}

/** Local Turnkey HTTP stand-in. The real TurnkeyService talks to this. */
export async function startTurnkeyHttpFake(opts: {
  parentOrganizationId: string;
  verificationToken: string;
  userEmail?: string | null;
}): Promise<TurnkeyHttpFake> {
  const state: TurnkeyHttpFake = {
    baseUrl: "",
    userEmail: opts.userEmail ?? null,
    createCalls: 0,
    failCreate: false,
    close: async () => undefined,
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      const url = req.url ?? "";
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      const send = (payload: unknown, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (url === "/public/v1/submit/init_otp") {
        return send({
          activity: {
            id: "act-init",
            status: "ACTIVITY_STATUS_COMPLETED",
            organizationId: opts.parentOrganizationId,
            result: { initOtpResultV2: { otpId: "otp-1", otpEncryptionTargetBundle: "bundle-target" } },
          },
        });
      }
      if (url === "/public/v1/submit/verify_otp") {
        return send({
          activity: {
            id: "act-verify",
            status: "ACTIVITY_STATUS_COMPLETED",
            organizationId: opts.parentOrganizationId,
            result: { verifyOtpResult: { verificationToken: opts.verificationToken } },
          },
        });
      }
      if (url === "/public/v1/query/get_user") {
        return send({
          user: {
            userId: body.userId,
            userEmail: state.userEmail,
          },
        });
      }
      if (url === "/public/v1/submit/create_sub_organization") {
        state.createCalls += 1;
        if (state.failCreate) {
          return send({ message: "create failed" }, 500);
        }
        return send({
          activity: {
            id: "act-create",
            status: "ACTIVITY_STATUS_COMPLETED",
            organizationId: opts.parentOrganizationId,
            result: {
              createSubOrganizationResultV4: {
                subOrganizationId: "sub-org-1",
                rootUserIds: ["root-user-1"],
                wallet: { walletId: "wallet-1", addresses: ["tb1p-new"] },
              },
            },
          },
        });
      }
      if (url === "/public/v1/query/get_wallet_accounts") {
        return send({
          accounts: [{ address: "tb1p-new", publicKey: "02" + "aa".repeat(32) }],
        });
      }
      if (url === "/public/v1/query/get_activity") {
        return send({
          activity: { id: body.activityId, status: "ACTIVITY_STATUS_COMPLETED", organizationId: body.organizationId },
        });
      }
      send({ message: `unhandled ${url}` }, 404);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake Turnkey did not bind");
  state.baseUrl = `http://127.0.0.1:${address.port}`;
  state.close = () =>
    new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  return state;
}
