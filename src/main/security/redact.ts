const TOKEN_PATTERNS: Array<[RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{16,}/g, "[redacted key]"],
  [/(?:uak|oak|ak)_[A-Za-z0-9_-]{16,}/g, "[redacted key]"],
  [/ghp_[A-Za-z0-9]{20,}/g, "[redacted token]"],
  [/github_pat_[A-Za-z0-9_]{20,}/g, "[redacted token]"],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, "[redacted token]"],
  [/\b\d{5,20}:[A-Za-z0-9_-]{30,100}\b/g, "[redacted bot token]"],
  [/AKIA[0-9A-Z]{16}/g, "[redacted key]"],
  [/AIza[0-9A-Za-z_-]{35}/g, "[redacted key]"],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted token]"],
];

const LABELLED_SECRET =
  /\b(password|passwd|pwd|passcode|secret|api[ _-]?key|access[ _-]?token|auth[ _-]?token|private[ _-]?key)\b\s*[:=]\s*["']?([^\s"',;]{4,})/gi;

const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;

const OTP_LABELLED =
  /\b((?:verification|security|one[- ]?time|authentication|login|sms|email)\s+code|otp|passcode)\b(\D{0,12})(\d{3,8})\b/gi;
const OTP_GENERIC = /(?<!\bzip )(?<!\bpostal )\b(code)\b\s*(?:is|:|=)\s*(\d{3,8})\b/gi;

const CARD_CANDIDATE = /(?:\d[ -]?){12,18}\d/g;

export function redactSecrets(text: string): string {
  if (!text) return text;
  let output = text;
  for (const [pattern, replacement] of TOKEN_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  output = output.replace(OTP_LABELLED, (_match, label: string, separator: string) => `${label}${separator}[redacted code]`);
  output = output.replace(OTP_GENERIC, (_match, label: string) => `${label}: [redacted code]`);
  output = output.replace(LABELLED_SECRET, (_match, label: string) => `${label}: [redacted]`);
  output = output.replace(SSN, "[redacted id]");
  output = output.replace(CARD_CANDIDATE, (candidate) => (isCardNumber(candidate) ? "[redacted card]" : candidate));
  return output;
}

export function redactStreamingText(text:string,secrets:readonly string[]=[]):string {
  let output=text;
  for(const secret of secrets)if(secret.length>=8){
    output=output.split(secret).join('[redacted]');
    for(let length=Math.min(secret.length-1,output.length);length>=4;length--)if(output.endsWith(secret.slice(0,length))){output=output.slice(0,-length)+'[redacted]';break;}
  }
  output=output.replace(/(?:sk-|ghp_|github_pat_|xox[baprs]-|(?:uak|oak|ak)_|AKIA|AIza|eyJ)[A-Za-z0-9_.-]*$/g,'[redacted key]');
  output=output.replace(/\b(password|passwd|pwd|passcode|secret|api[ _-]?key|access[ _-]?token|auth[ _-]?token|private[ _-]?key)\b\s*[:=]\s*["']?[^\s"',;]*$/gi,(_match,label:string)=>`${label}: [redacted]`);
  return redactSecrets(output);
}

function isCardNumber(candidate: string): boolean {
  const digits = candidate.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index--) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}
