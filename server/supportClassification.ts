import type { SupportCategory, SupportPriority } from "../src/lib/supportTypes.js";

export function classifySupportMessage(message: string): {
  category: SupportCategory; priority: SupportPriority; subject: string;
} {
  const text = message.toLowerCase();
  const rules: [SupportCategory, RegExp][] = [
    ["safety", /accident|crash|injur|threat|unsafe|emergency|harass|авари|травм|угроз|опасн|напад|домог|экстренн/],
    ["documents", /document|license|insurance|registration|tlc|документ|лицензи|права\b|страхов|регистрац.*авто/],
    ["account_access", /log.?in|password|account|verification|otp|sign.?in|аккаунт|парол|войти|вход|код.*подтвержд/],
    ["fare_dispute", /fare|charg|refund|payment|paid|payout|money|commission|деньг|оплат|списан|возврат|выплат|комисси|тариф/],
    ["trip_delay", /late|delay|waiting|waited|pickup|pick.up|no.show|not.*arriv|опозд|задерж|жду|ожида|не.*приех|не.*прибы/],
    ["vehicle_condition", /vehicle|wheelchair|dirty|broken|ramp|car condition|автомобил|коляс|грязн|слом|пандус|состояни.*машин/],
    ["mta_dispatch", /\bmta\b|broker|dispatch|triplink|диспетч|брокер/],
    ["app_issue", /app\b|application|bug|screen|freez|error|приложен|ошибк|экран|завис|не.*работ/]
  ];
  const category = rules.find(([, pattern]) => pattern.test(text))?.[0] || "other";
  return {
    category,
    priority: category === "safety" ? "urgent" : category === "trip_delay" ? "high" : "medium",
    subject: message.replace(/\s+/g, " ").trim().slice(0, 110)
  };
}