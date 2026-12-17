import type { ComplianceDocument, Driver } from "../src/types.js";

const required = ["driver_license", "tlc_license", "custom", "registration", "inspection", "insurance"];

/** Active alone is not approval: staff must also verify the required documents. */
export function getApplicationDecision(driver: Pick<Driver, "id" | "status">,
  documents: Pick<ComplianceDocument, "driverId" | "docType" | "status" | "fileUrl">[]) {
  if (driver.status === "rejected" || driver.status === "suspended") return "rejected";
  if (documents.some(doc => doc.driverId === driver.id && required.includes(doc.docType) &&
    ["rejected", "expired"].includes(doc.status))) return "rejected";
  const verified = required.every(kind => documents.some(doc => doc.driverId === driver.id &&
    doc.docType === kind && doc.status === "verified" && Boolean(doc.fileUrl)));
  return driver.status === "active" && verified ? "approved" : "pending_review";
}
