import type { RequestHandler } from "express";

// Filter response copies only: never change stored orders or driver records.
const financialKey = /commission|atComm|marginRate|marginPercent/i;
const financialSentence = /commission|комисси|\bmargin(?:s)?\b|AT\s*(?:15%|Comm\b)|(?:15%\s*(?:AT|MTA|broker))|(?:ставк[аиу]\s*(?:12%|15%))/i;

export function redactFinancialText(text: string): string {
  // Financial sentences in generated reports are withheld in full, rather
  // than replacing a percentage while leaving the amount or formula behind.
  return text.split(/(?<=[.!?])\s+|\n/u)
    .filter(part => !financialSentence.test(part))
    .join("\n");
}

export function operationalResponse(value: unknown, redactText = false, redactMetadata = false): any {
  if (Array.isArray(value)) return value
    .filter(item => !(item && typeof item === "object" &&
      /commission/i.test(String(item.type ?? item.rewardType ?? ""))))
    .map(item => operationalResponse(item, redactText, redactMetadata));
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(source)
      .filter(([key]) => !financialKey.test(key))
      .map(([key, item]) => [key, operationalResponse(item,
        (redactText && !/^(?:fullName|name|userName|driverName|passengerName|phone|email|address|avatarUrl|fileUrl)$/i.test(key)) ||
        (redactMetadata && /^(?:notes|description)$/i.test(key)), redactMetadata)]));
  }
  return redactText && typeof value === "string" ? redactFinancialText(value) : value;
}

export const restrictFinancialResponses: RequestHandler = (req, res, next) => {
  if (req.path.startsWith("/finance/")) return next();
  const json = res.json.bind(res);
  const report = /^\/(?:ai(?:-agent|\/agent)|marketing|analytics|app-analytics|drivers\/[^/]+\/ai-assessments?|referrals)(?:\/|$)/.test(req.path);
  // System metadata can describe a financial policy despite innocuous field
  // names. Limit this to record metadata; never rewrite SOS/support messages
  // or driver identity, contact details, document names and document URLs.
  const metadata = /^\/(?:brokers|employees|drivers)(?:\/|$)/.test(req.path);
  res.json = (body: unknown) => {
    const privateResponse = String(res.getHeader("Cache-Control") || "").includes("private");
    res.setHeader("Cache-Control", privateResponse ? "private, no-store" : "no-store");
    return json(operationalResponse(body, report, metadata));
  };
  next();
};
