/** OTP email settings shared by recovery, sign-in, and confirmation. */
export function buildOtpEmailCustomization(
  config: Record<string, unknown>
): Record<string, unknown> | undefined {
  const customization: Record<string, unknown> = {};
  const rawJson = config.TURNKEY_OTP_EMAIL_CUSTOMIZATION_JSON;
  if (typeof rawJson === "string" && rawJson.trim()) {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("TURNKEY_OTP_EMAIL_CUSTOMIZATION_JSON must be a JSON object");
    }
    Object.assign(customization, parsed);
  }

  // Legacy INIT_OTP_AUTH reads appName from inside emailCustomization.
  // INIT_OTP_V3 does not: initOtpEmailParams lifts it to the top level.
  const envMappings: Array<[string, string]> = [
    ["TURNKEY_OTP_EMAIL_APP_NAME", "appName"],
    ["TURNKEY_OTP_EMAIL_LOGO_URL", "logoUrl"],
    ["TURNKEY_OTP_EMAIL_MAGIC_LINK_TEMPLATE", "magicLinkTemplate"],
    ["TURNKEY_OTP_EMAIL_TEMPLATE_ID", "templateId"],
    ["TURNKEY_OTP_EMAIL_SENDER_NAME", "sendFromEmailName"],
    ["TURNKEY_OTP_EMAIL_SENDER_ADDRESS", "sendFromEmailAddress"],
    ["TURNKEY_OTP_EMAIL_REPLY_TO_ADDRESS", "replyToEmailAddress"]
  ];
  for (const [envKey, turnkeyKey] of envMappings) {
    const value = config[envKey];
    if (typeof value === "string" && value.trim()) {
      customization[turnkeyKey] = value.trim();
    }
  }

  return Object.keys(customization).length ? customization : undefined;
}
