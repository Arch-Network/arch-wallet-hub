"use strict";

require("ts-node").register({ transpileOnly: true });

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const path = require("path");
const fs = require("fs");
const cdk = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { WalletHubMonitoringStack } = require("../lib/monitoring-stack");

function synth() {
  const app = new cdk.App({
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), "wallet-hub-monitoring-")),
  });
  const stack = new WalletHubMonitoringStack(app, "WalletHubMonitoringStack", {
    env: { account: "590184001652", region: "us-east-1" },
  });
  return Template.fromStack(stack);
}

test("security metric filters and the RouteScan description name the caller fields", () => {
  const template = synth();
  const filters = template.findResources("AWS::Logs::MetricFilter");
  const patterns = Object.values(filters).map((resource) => resource.Properties.FilterPattern);
  for (const msg of [
    "HoneypotHit",
    "PlatformAppCreated",
    "RouteScan",
    "ProbePayload",
    "ApiKeyMisuse",
    "PlatformAdminDenied",
  ]) {
    assert.equal(
      patterns.some((pattern) => String(pattern).includes(msg)),
      true,
      `missing metric filter for ${msg}`
    );
  }

  const alarms = template.findResources("AWS::CloudWatch::Alarm");
  const routeScan = Object.values(alarms).find((resource) =>
    String(resource.Properties.AlarmDescription).includes("sampledPaths")
  );
  assert.ok(routeScan, "RouteScan alarm description names sampledPaths");
  assert.match(String(routeScan.Properties.AlarmDescription), /userAgent/);
  assert.match(String(routeScan.Properties.AlarmDescription), /remoteAddress/);

  const subscriptions = template.findResources("AWS::Logs::SubscriptionFilter");
  const security = Object.values(subscriptions).find((resource) =>
    String(resource.Properties.FilterPattern).includes("HoneypotHit")
  );
  assert.ok(security, "security events are forwarded from the API log group");
});
