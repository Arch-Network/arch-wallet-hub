import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import { Construct } from "constructs";

/**
 * CDK context key for the wallet-hub WAF IPv4 blocklist.
 *
 * Pass a comma-separated list (or a string array in cdk.json):
 *   cdk synth -c wafBlocklistAddresses=203.0.113.4/32,198.51.100.8/32
 *
 * Unset uses {@link DEFAULT_WAF_BLOCKLIST_ADDRESSES}. The IP set can also
 * be edited in the WAF console; the next stack update resets Addresses to
 * the list synthesized from this context, so persist console additions by
 * passing the same CIDRs here.
 */
export const WAF_BLOCKLIST_CONTEXT_KEY = "wafBlocklistAddresses";

export const DEFAULT_WAF_BLOCKLIST_ADDRESSES = [
  "172.93.163.232/32",
  "186.244.247.117/32",
];

const IPV4_CIDR =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\/(?:3[0-2]|[12]?\d)$/;

const RATE_LIMIT_WINDOW_SEC = 300;

const AUTH_RECOVERY_PATH_PREFIXES = [
  "/v1/recovery/",
  "/v1/auth/",
  "/v1/wallet-links/",
];

function wafBlocklistAddresses(scope: Construct): string[] {
  const value = scope.node.tryGetContext(WAF_BLOCKLIST_CONTEXT_KEY);
  if (value === undefined || value === null || value === "") {
    return [...DEFAULT_WAF_BLOCKLIST_ADDRESSES];
  }
  if (typeof value !== "string" && !Array.isArray(value)) {
    throw new Error(
      `WalletHubStack: context ${WAF_BLOCKLIST_CONTEXT_KEY} must be a comma-separated list of IPv4 CIDRs`
    );
  }
  const addresses = (Array.isArray(value) ? value : value.split(","))
    .map((entry) => String(entry).trim())
    .filter((entry) => entry.length > 0);
  if (
    addresses.length === 0 ||
    addresses.some((cidr) => !IPV4_CIDR.test(cidr))
  ) {
    throw new Error(
      `WalletHubStack: context ${WAF_BLOCKLIST_CONTEXT_KEY} must be a comma-separated list of IPv4 CIDRs (for example 203.0.113.4/32)`
    );
  }
  return addresses;
}

function visibility(
  metricName: string
): wafv2.CfnWebACL.VisibilityConfigProperty {
  return {
    cloudWatchMetricsEnabled: true,
    metricName,
    sampledRequestsEnabled: true,
  };
}

function uriPathPrefix(prefix: string): wafv2.CfnWebACL.StatementProperty {
  return {
    byteMatchStatement: {
      // Plain string. CloudFormation base64-encodes SearchString.
      searchString: prefix,
      fieldToMatch: { uriPath: {} },
      textTransformations: [{ priority: 0, type: "NONE" }],
      positionalConstraint: "STARTS_WITH",
    },
  };
}

function managedRule(
  name: string,
  priority: number,
  overrideAction: wafv2.CfnWebACL.OverrideActionProperty
): wafv2.CfnWebACL.RuleProperty {
  return {
    name,
    priority,
    overrideAction,
    statement: {
      managedRuleGroupStatement: {
        vendorName: "AWS",
        name,
      },
    },
    visibilityConfig: visibility(name),
  };
}

/**
 * Regional WAFv2 WebACL for the wallet-hub ALB.
 *
 * Attaches with {@link wafv2.CfnWebACLAssociation} on `alb.loadBalancerArn`.
 * That resource does not modify the load balancer or its listeners.
 */
export function attachWalletHubWaf(
  scope: Construct,
  alb: elbv2.IApplicationLoadBalancer
): wafv2.CfnWebACL {
  const blocklist = new wafv2.CfnIPSet(scope, "WalletHubBlocklist", {
    name: "wallet-hub-blocklist",
    scope: "REGIONAL",
    ipAddressVersion: "IPV4",
    addresses: wafBlocklistAddresses(scope),
    description:
      "Wallet Hub IPv4 blocklist. Override with -c wafBlocklistAddresses=203.0.113.4/32,198.51.100.8/32. A console edit holds until the next stack update, which resets Addresses to the synthesized list.",
  });

  const webAcl = new wafv2.CfnWebACL(scope, "WalletHubWebAcl", {
    name: "wallet-hub-waf",
    scope: "REGIONAL",
    defaultAction: { allow: {} },
    description:
      "Regional WebACL for the wallet-hub ALB. Rate-based and reputation rules count for a 7-day baseline before switching to Block.",
    visibilityConfig: visibility("wallet-hub-waf"),
    rules: [
      {
        name: "BlockList",
        priority: 0,
        action: { block: {} },
        statement: {
          ipSetReferenceStatement: { arn: blocklist.attrArn },
        },
        visibilityConfig: visibility("BlockList"),
      },
      {
        name: "RateLimitPerIp",
        priority: 1,
        action: { count: {} },
        statement: {
          rateBasedStatement: {
            aggregateKeyType: "IP",
            evaluationWindowSec: RATE_LIMIT_WINDOW_SEC,
            limit: 2000,
          },
        },
        visibilityConfig: visibility("RateLimitPerIp"),
      },
      {
        name: "RateLimitAuthRecovery",
        priority: 2,
        action: { count: {} },
        statement: {
          rateBasedStatement: {
            aggregateKeyType: "IP",
            evaluationWindowSec: RATE_LIMIT_WINDOW_SEC,
            limit: 100,
            scopeDownStatement: {
              orStatement: {
                statements: AUTH_RECOVERY_PATH_PREFIXES.map(uriPathPrefix),
              },
            },
          },
        },
        visibilityConfig: visibility("RateLimitAuthRecovery"),
      },
      managedRule("AWSManagedRulesKnownBadInputsRuleSet", 3, { none: {} }),
      // Count mode: CommonRuleSet body rules false-positive on signed
      // PSBTs and other hex / base64 payloads.
      managedRule("AWSManagedRulesCommonRuleSet", 4, { count: {} }),
      managedRule("AWSManagedRulesAmazonIpReputationList", 5, { count: {} }),
    ],
  });

  new wafv2.CfnWebACLAssociation(scope, "WalletHubWebAclAssociation", {
    resourceArn: alb.loadBalancerArn,
    webAclArn: webAcl.attrArn,
  });

  return webAcl;
}
