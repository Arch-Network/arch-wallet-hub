"use strict";

const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");
const { forwardSecurityEvents } = require("./event");

const sns = new SNSClient({});

exports.handler = (event) =>
  forwardSecurityEvents(
    (params, options) => sns.send(new PublishCommand(params), options),
    process.env.TOPIC_ARN,
    process.env.SLACK_TOPIC_ARN,
    event
  );
