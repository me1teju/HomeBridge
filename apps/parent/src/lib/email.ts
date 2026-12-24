// Check an email BEFORE we send a code to it, so typos don't waste emails
// (and the parent doesn't wait for a code that never comes).
//  1. Looks like an email?
//  2. A typo of a common provider? ("gmial.com" → "Did you mean gmail.com?")
//  3. Can that domain receive email at all? (asks public DNS for its mail
//     servers; only the part after "@" is looked up, never the full address)

const COMMON = ['gmail.com', 'yahoo.com', 'yahoo.co.in', 'outlook.com', 'hotmail.com', 'rediffmail.com', 'icloud.com', 'live.com'];

// How many letters differ between two words (small "edit distance").
function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// Does this domain have mail servers? true / false, or null if we couldn't check (no internet).
async function domainTakesEmail(domain: string): Promise<boolean | null> {
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
      headers: { accept: 'application/dns-json' },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { Status: number; Answer?: { type: number }[] };
    if (json.Status === 3) return false; // the domain doesn't exist
    if ((json.Answer ?? []).some((a) => a.type === 15)) return true; // has mail servers
    // No mail servers listed: some domains still take mail on their main address.
    const a = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=A`, {
      headers: { accept: 'application/dns-json' },
    });
    const aj = (await a.json()) as { Answer?: unknown[] };
    return (aj.Answer ?? []).length > 0;
  } catch {
    return null;
  }
}

// Returns a message to show, or null if the email looks fine.
export async function checkEmail(raw: string): Promise<string | null> {
  const email = raw.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email)) return 'Please enter a valid email, like name@gmail.com.';

  const [user, domain] = email.split('@');
  if (!COMMON.includes(domain)) {
    const close = COMMON.find((c) => distance(domain, c) <= 2);
    if (close) return `Did you mean ${user}@${close}? Please check the spelling.`;
  }

  const ok = await domainTakesEmail(domain);
  if (ok === false) return `"${domain}" can't receive email. Please check the part after the @.`;
  return null; // fine (or we couldn't check: let the server try)
}
