import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function getGmailUrl(subject: string | null, gmailMessageId?: string | null): string | undefined {
  if (!subject && !gmailMessageId) return undefined;
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const query = subject ? encodeURIComponent(subject) : "";

  if (isIOS) {
    return `googlegmail:///search?q=${query}`;
  }
  if (isAndroid) {
    return `intent://mail.google.com/mail/u/0/#search/${query}#Intent;scheme=https;package=com.google.android.gm;end`;
  }
  return `https://mail.google.com/mail/#search/${query}`;
}
