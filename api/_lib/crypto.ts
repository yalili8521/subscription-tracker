// AES-256-GCM for Gmail OAuth tokens at rest. Key derived from the session secret.
import crypto from "crypto";
import { TOKEN_SECRET } from "./auth.js";

const ENCRYPT_KEY = crypto.createHash("sha256").update(TOKEN_SECRET).digest();

export function encrypt(text: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", ENCRYPT_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return iv.toString("hex") + ":" + tag.toString("hex") + ":" + encrypted.toString("hex");
}

export function decrypt(data: string): string {
  const [ivHex, tagHex, encHex] = data.split(":");
  if (!ivHex || !tagHex || !encHex) return data; // unencrypted legacy token
  const decipher = crypto.createDecipheriv("aes-256-gcm", ENCRYPT_KEY, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return decipher.update(Buffer.from(encHex, "hex"), undefined, "utf8") + decipher.final("utf8");
}
