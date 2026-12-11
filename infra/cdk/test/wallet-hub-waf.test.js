"use strict";

require("ts-node").register({ transpileOnly: true });

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const path = require("path");
const fs = require("fs");
const cdk = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { WalletHubStack } = require("../lib/wallet-hub-stack");
const { WAF_BLOCKLIST_CONTEXT_KEY } = require("../lib/waf");

const ACCOUNT = "590184001652";
const REGION = "us-east-1";
const VPC_CONTEXT_KEY = `vpc-provider:account=${ACCOUNT}:filter.isDefault=true:region=${REGION}:returnAsymmetricSubnets=true`;
const cdkJson = require("../cdk.json");

const VPC_CONTEXT = {
  vpcId: "vpc-0abc1234def567890",
  vpcCidrBlock: "172.31.0.0/16",
  ownerAccountId: ACCOUNT,
  availabilityZones: ["us-east-1a", "us-east-1b"],
  subnetGroups: [
    {
      name: "Public",
      type: "Public",
      subnets: [
        {
          subnetId: "subnet-0abc1234def567890",
          cidr: "172.31.0.0/20",
          availabilityZone: "us-east-1a",
          routeTableId: "rtb-0abc1234def567890",
        },
        {
          subnetId: "subnet-0def567890abc1234",
          cidr: "172.31.16.0/20",
          availabilityZone: "us-east-1b",
          routeTableId: "rtb-0def567890abc1234",
        },
      ],
    },
  ],
};

const SEEDED_BLOCKLIST = ["172.93.163.232/32", "186.244.247.117/32"];

function synth(context = {}) {
  const app = new cdk.App({
    outdir: fs.mkdtempSync(path.join(os.tmpdir(), "wallet-hub-waf-")),
    context: {
      ...cdkJson.context,
      [VPC_CONTEXT_KEY]: VPC_CONTEXT,
      ...context,
    },
  });
  const stack = new WalletHubStack(app, "WalletHubStack", {
    env: { account: ACCOUNT, region: REGION },
    corsAllowOrigins: "https://hub.arch.network",
  });
  return Template.fromStack(stack);
}

function resourcesOfType(template, type) {
  return template.findResources(type);
}

function onlyResource(template, type) {
  const resources = resourcesOfType(template, type);
  const ids = Object.keys(resources);
  assert.equal(ids.length, 1, `expected one ${type}, found ${ids.join(", ")}`);
  return { id: ids[0], resource: resources[ids[0]] };
}

function visibility(metricName) {
  return {
    CloudWatchMetricsEnabled: true,
    MetricName: metricName,
    SampledRequestsEnabled: true,
  };
}

function uriPrefix(prefix) {
  return {
    ByteMatchStatement: {
      FieldToMatch: { UriPath: {} },
      PositionalConstraint: "STARTS_WITH",
      SearchString: prefix,
      TextTransformations: [{ Priority: 0, Type: "NONE" }],
    },
  };
}

test("WebACL, blocklist IP set, and ALB association synthesize with the seeded rules", () => {
  const template = synth();

  const ipSet = onlyResource(template, "AWS::WAFv2::IPSet");
  assert.deepEqual(ipSet.resource.Properties, {
    Name: "wallet-hub-blocklist",
    Scope: "REGIONAL",
    IPAddressVersion: "IPV4",
    Addresses: SEEDED_BLOCKLIST,
    Description:
      "Wallet Hub IPv4 blocklist. Override with -c wafBlocklistAddresses=203.0.113.4/32,198.51.100.8/32. A console edit holds until the next stack update, which resets Addresses to the synthesized list.",
  });

  const webAcl = onlyResource(template, "AWS::WAFv2::WebACL");
  assert.equal(webAcl.resource.Properties.Name, "wallet-hub-waf");
  assert.equal(webAcl.resource.Properties.Scope, "REGIONAL");
  assert.deepEqual(webAcl.resource.Properties.DefaultAction, { Allow: {} });
  assert.deepEqual(
    webAcl.resource.Properties.VisibilityConfig,
    visibility("wallet-hub-waf")
  );

  const rules = webAcl.resource.Properties.Rules;
  assert.deepEqual(
    rules.map((rule) => rule.Priority),
    [0, 1, 2, 3, 4, 5]
  );
  assert.deepEqual(
    rules.map((rule) => rule.Name),
    [
      "BlockList",
      "RateLimitPerIp",
      "RateLimitAuthRecovery",
      "AWSManagedRulesKnownBadInputsRuleSet",
      "AWSManagedRulesCommonRuleSet",
      "AWSManagedRulesAmazonIpReputationList",
    ]
  );

  assert.deepEqual(rules[0], {
    Name: "BlockList",
    Priority: 0,
    Action: { Block: {} },
    Statement: {
      IPSetReferenceStatement: {
        Arn: { "Fn::GetAtt": [ipSet.id, "Arn"] },
      },
    },
    VisibilityConfig: visibility("BlockList"),
  });

  assert.deepEqual(rules[1], {
    Name: "RateLimitPerIp",
    Priority: 1,
    Action: { Count: {} },
    Statement: {
      RateBasedStatement: {
        AggregateKeyType: "IP",
        EvaluationWindowSec: 300,
        Limit: 2000,
      },
    },
    VisibilityConfig: visibility("RateLimitPerIp"),
  });

  assert.deepEqual(rules[2], {
    Name: "RateLimitAuthRecovery",
    Priority: 2,
    Action: { Count: {} },
    Statement: {
      RateBasedStatement: {
        AggregateKeyType: "IP",
        EvaluationWindowSec: 300,
        Limit: 100,
        ScopeDownStatement: {
          OrStatement: {
            Statements: [
              uriPrefix("/v1/recovery/"),
              uriPrefix("/v1/auth/"),
              uriPrefix("/v1/wallet-links/"),
            ],
          },
        },
      },
    },
    VisibilityConfig: visibility("RateLimitAuthRecovery"),
  });

  assert.deepEqual(rules[3], {
    Name: "AWSManagedRulesKnownBadInputsRuleSet",
    Priority: 3,
    OverrideAction: { None: {} },
    Statement: {
      ManagedRuleGroupStatement: {
        VendorName: "AWS",
        Name: "AWSManagedRulesKnownBadInputsRuleSet",
      },
    },
    VisibilityConfig: visibility("AWSManagedRulesKnownBadInputsRuleSet"),
  });

  assert.deepEqual(rules[4].OverrideAction, { Count: {} });
  assert.equal(
    rules[4].Statement.ManagedRuleGroupStatement.Name,
    "AWSManagedRulesCommonRuleSet"
  );
  assert.deepEqual(rules[4].VisibilityConfig, visibility("AWSManagedRulesCommonRuleSet"));

  assert.deepEqual(rules[5].OverrideAction, { Count: {} });
  assert.equal(
    rules[5].Statement.ManagedRuleGroupStatement.Name,
    "AWSManagedRulesAmazonIpReputationList"
  );
  assert.deepEqual(
    rules[5].VisibilityConfig,
    visibility("AWSManagedRulesAmazonIpReputationList")
  );

  for (const rule of rules) {
    assert.equal(rule.VisibilityConfig.CloudWatchMetricsEnabled, true);
    assert.equal(rule.VisibilityConfig.SampledRequestsEnabled, true);
    assert.equal("Action" in rule && "OverrideAction" in rule, false);
  }

  const association = onlyResource(template, "AWS::WAFv2::WebACLAssociation");
  const alb = onlyResource(template, "AWS::ElasticLoadBalancingV2::LoadBalancer");
  assert.equal(alb.id, "Alb16C2F182");
  assert.equal(alb.resource.Properties.Name, "wallet-hub-alb");
  assert.equal(alb.resource.Properties.Scheme, "internet-facing");
  assert.equal(alb.resource.Properties.Type, "application");
  assert.deepEqual(association.resource.Properties.ResourceArn, { Ref: alb.id });
  assert.deepEqual(association.resource.Properties.WebACLArn, {
    "Fn::GetAtt": [webAcl.id, "Arn"],
  });

  const listeners = resourcesOfType(
    template,
    "AWS::ElasticLoadBalancingV2::Listener"
  );
  const listenerIds = Object.keys(listeners);
  assert.deepEqual(listenerIds, ["AlbHttpListener00C8B33E"]);
  assert.equal(listeners[listenerIds[0]].Properties.Port, 80);
  assert.equal(listeners[listenerIds[0]].Properties.Protocol, "HTTP");
  assert.equal(listeners[listenerIds[0]].Properties.Certificates, undefined);
});

test("wafBlocklistAddresses context replaces the seeded blocklist", () => {
  const fromList = synth({
    [WAF_BLOCKLIST_CONTEXT_KEY]: "203.0.113.4/32, 198.51.100.8/32",
  });
  assert.deepEqual(
    onlyResource(fromList, "AWS::WAFv2::IPSet").resource.Properties.Addresses,
    ["203.0.113.4/32", "198.51.100.8/32"]
  );

  const fromArray = synth({
    [WAF_BLOCKLIST_CONTEXT_KEY]: ["192.0.2.10/32"],
  });
  assert.deepEqual(
    onlyResource(fromArray, "AWS::WAFv2::IPSet").resource.Properties.Addresses,
    ["192.0.2.10/32"]
  );
});

test("a malformed wafBlocklistAddresses context fails synthesis", () => {
  assert.throws(
    () => synth({ [WAF_BLOCKLIST_CONTEXT_KEY]: "172.93.163.232" }),
    /wafBlocklistAddresses/
  );
  assert.throws(
    () => synth({ [WAF_BLOCKLIST_CONTEXT_KEY]: 2000 }),
    /wafBlocklistAddresses/
  );
});
