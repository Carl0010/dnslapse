/** Providers that people often type into mail records. Used only to explain a dead domain. */
const PROVIDERS = [
  "google.com", "googlemail.com", "outlook.com", "office365.us", "microsoft.com", "onmicrosoft.com",
  "amazonses.com", "amazonaws.com", "sendgrid.net", "mailgun.org", "mandrillapp.com", "mcsv.net",
  "mailchimp.com", "sparkpostmail.com", "postmarkapp.com", "zoho.com", "zoho.in", "zoho.eu", "zohomail.com",
  "salesforce.com", "pardot.com", "exacttarget.com", "hubspot.com", "hubspotemail.net", "zendesk.com",
  "freshdesk.com", "freshemail.io", "helpscoutemail.com", "intercom.io", "klaviyo.com", "shopify.com",
  "mimecast.com", "pphosted.com", "proofpoint.com", "messagelabs.com", "barracudanetworks.com",
  "protonmail.ch", "fastmail.com", "messagingengine.com", "secureserver.net", "ovh.com", "ovh.net",
  "ionos.com", "gandi.net", "hostinger.com", "titan.email", "rackspace.com", "emailsrvr.com",
  "dmarcian.com", "agari.com", "valimail.com", "vali.email", "easydmarc.com", "easydmarc.us", "dmarcly.com",
  "ondmarc.com", "uriports.com", "report-uri.com", "cloudflare.com", "cloudflare.net", "brevo.com",
  "sendinblue.com", "mailjet.com", "mailerlite.com", "createsend.com", "elasticemail.com", "smtp2go.com",
];

/** Returns the known domain that this one is probably a misspelling of. */
export function probablyMeant(domain: string, own: string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = domain.length >= 10 ? 3 : 2;
  for (const known of [...own, ...PROVIDERS]) {
    if (known === domain) return undefined;
    const distance = editDistance(domain, known);
    if (distance < bestDistance) [best, bestDistance] = [known, distance];
  }
  return best;
}

/** Counts typing slips: a letter missing, extra, wrong, or swapped with its neighbour. */
export function editDistance(a: string, b: string): number {
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let cost = Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cost = Math.min(cost, rows[i - 2]![j - 2]! + 1);
      }
      row.push(cost);
    }
    rows.push(row);
  }
  return rows[a.length]![b.length]!;
}
