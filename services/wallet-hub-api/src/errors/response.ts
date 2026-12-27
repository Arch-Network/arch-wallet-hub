import { Type } from "@sinclair/typebox";

// Route-specific details (e.g. retry codes and masked addresses) must
// survive response serialization alongside the common error fields.
export const ErrorResponse = Type.Object({
  message: Type.String(),
  statusCode: Type.Optional(Type.Integer()),
  error: Type.Optional(Type.String()),
}, { additionalProperties: true });
