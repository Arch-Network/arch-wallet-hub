"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const {
  parseLine,
  pageMessage,
  slackNotification,
  forwardSecurityEvents,
} = require("../lambda/security-event/event");

const TOPIC = "arn:aws:sns:us-east-1:590184001652:security";
const SLACK = "arn:aws:sns:us-east-1:590184001652:slack";

function encode(lines) {
  const payload = {
    messageType: "DATA_MESSAGE",
    logGroup: "WalletHubStack-ApiTaskDefapiLogGroup9FDF1262-QSwOGdEbh7LA",
    logEvents: lines.map((message, i) => ({ id: String(i), message })),
  };
  return {
    awslogs: {
      data: zlib.gzipSync(Buffer.from(JSON.stringify(payload))).toString("base64"),
    },
  };
}

test("parseLine accepts a HoneypotHit line and ignores request.completed", () => {
  const hit = parseLine(
    JSON.stringify({
      msg: "HoneypotHit",
      remoteAddress: "203.0.113.44",
      userAgent: "sqlmap/1.7",
      path: "/.env",
      method: "GET",
      reqId: "req-1",
    })
  );
  assert.equal(hit.msg, "HoneypotHit");
  assert.equal(parseLine(JSON.stringify({ msg: "request.completed" })), undefined);
});

test("pageMessage and Slack notification carry IP, user agent, and sampled paths", () => {
  const line = {
    msg: "RouteScan",
    remoteAddress: "186.244.247.117",
    userAgent: "Mozilla/5.0 probe",
    path: "/v1/does-not-exist-24",
    method: "GET",
    reqId: "req-scan",
    sampledPaths: ["/v1/a", "/v1/b"],
    notFoundCount: 25,
  };
  const page = pageMessage(line);
  assert.equal(page.remoteAddress, "186.244.247.117");
  assert.equal(page.userAgent, "Mozilla/5.0 probe");
  assert.equal(page.sampledPaths, "/v1/a, /v1/b");
  const slack = slackNotification(line);
  assert.match(slack.content.title, /RouteScan/);
  assert.match(slack.content.description, /186\.244\.247\.117/);
  assert.match(slack.content.description, /Mozilla\/5\.0 probe/);
  assert.match(slack.content.description, /\/v1\/a, \/v1\/b/);
});

test("Slack escaping neutralises markup in a caller-chosen user agent", () => {
  const slack = slackNotification({
    msg: "HoneypotHit",
    userAgent: "<!channel> <@U012AB3CD> `tick`",
    remoteAddress: "203.0.113.1",
    path: "/admin",
    method: "GET",
    reqId: "r",
  });
  assert.equal(slack.content.description.includes("<!channel>"), false);
  assert.match(slack.content.description, /&lt;!channel&gt;/);
});

test("forwardSecurityEvents publishes the page and the Slack copy", async () => {
  const sent = [];
  const result = await forwardSecurityEvents(
    async (params) => {
      sent.push(params);
    },
    TOPIC,
    SLACK,
    encode([
      JSON.stringify({
        msg: "PlatformAppCreated",
        remoteAddress: "198.51.100.4",
        userAgent: "wallet-hub-ci",
        appName: "Arch Wallet",
        path: "/v1/platform/apps",
        method: "POST",
        reqId: "req-app",
      }),
    ])
  );
  assert.deepEqual(result, { forwarded: 1, failed: 0 });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].TopicArn, TOPIC);
  const body = JSON.parse(sent[0].Message);
  assert.equal(body.eventName, "PlatformAppCreated");
  assert.equal(body.remoteAddress, "198.51.100.4");
  assert.equal(body.appName, "Arch Wallet");
  assert.equal(sent[1].TopicArn, SLACK);
});
