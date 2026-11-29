// Redaction applied to every email before anything leaves the server for a model.
// Pure functions, no I/O. The eval set and the tests import these directly.

export function redactText(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/\b\d{10,19}\b/g, "[redacted-number]")
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, "[redacted-date]")
    .replace(/\b\d{3,4}\b/g, "[redacted-short-number]");
}

const SIGNAL_REGEX = /(receipt|invoice|billing|renewal|subscription|membership|charged|amount|total|payment|monthly|yearly|weekly|quarterly|plan|next bill|autopay|due)/i;
const CURRENCY_REGEX = /[$€£¥]|\b(?:USD|EUR|GBP|CAD|AUD|JPY|INR)\b/i;

export const MAX_SIGNAL_LINES = 12;
export const MAX_LINE_LENGTH = 180;

/** The at most 12 redacted lines of the body that mention billing. This is all the model sees of the body. */
export function buildBodySignals(bodyText: string): string[] {
  return bodyText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => SIGNAL_REGEX.test(line) || CURRENCY_REGEX.test(line))
    .slice(0, MAX_SIGNAL_LINES)
    .map((line) => redactText(line).substring(0, MAX_LINE_LENGTH));
}

export function senderDomain(sender: string): string {
  const match = sender.match(/@([\w.-]+)/);
  return match ? match[1].toLowerCase() : "unknown";
}
