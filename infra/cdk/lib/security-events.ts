import * as path from "path";
import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cloudwatchActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as destinations from "aws-cdk-lib/aws-logs-destinations";
import * as sns from "aws-cdk-lib/aws-sns";
import { Construct } from "constructs";

const SECURITY_MSGS = [
  "HoneypotHit",
  "RouteScan",
  "ProbePayload",
  "ApiKeyMisuse",
  "PlatformAppCreated",
  "PlatformAdminDenied",
] as const;

export interface SecurityEventsProps {
  readonly logGroupName: string;
  readonly topic: sns.Topic;
  readonly slackTopic?: sns.Topic;
}

/**
 * Pages the fields on each Hub security log line (client IP, user agent,
 * path). Metric alarms still fire from ApiErrorAlarms; this forwarder is
 * what puts those fields on the email and Slack page.
 */
export class SecurityEvents extends Construct {
  constructor(scope: Construct, id: string, props: SecurityEventsProps) {
    super(scope, id);

    const forwarderLogs = new logs.LogGroup(this, "ForwarderLogs", {
      retention: logs.RetentionDays.ONE_YEAR,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const forwarder = new lambda.Function(this, "Forwarder", {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: "index.handler",
      code: lambda.Code.fromAsset(path.join(__dirname, "../lambda/security-event")),
      timeout: cdk.Duration.seconds(10),
      memorySize: 128,
      logGroup: forwarderLogs,
      description: "Pages wallet-hub HoneypotHit, RouteScan, and related security log lines.",
      environment: {
        TOPIC_ARN: props.topic.topicArn,
        ...(props.slackTopic ? { SLACK_TOPIC_ARN: props.slackTopic.topicArn } : {}),
      },
      retryAttempts: 0,
    });
    props.topic.grantPublish(forwarder);
    props.slackTopic?.grantPublish(forwarder);

    logs.LogGroup.fromLogGroupName(this, "ApiLogs", props.logGroupName).addSubscriptionFilter(
      "Filter",
      {
        destination: new destinations.LambdaDestination(forwarder),
        filterPattern: logs.FilterPattern.any(
          ...SECURITY_MSGS.map((msg) => logs.FilterPattern.stringValue("$.msg", "=", msg))
        ),
      }
    );

    new cloudwatch.Alarm(this, "ForwarderErrors", {
      alarmDescription: `A wallet-hub security log line was not paged. The line is still in log group ${props.logGroupName}. The error is in the forwarder's log group.`,
      metric: forwarder.metricErrors({
        statistic: cloudwatch.Stats.SUM,
        period: cdk.Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(props.topic));
  }
}
