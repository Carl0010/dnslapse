# dnslapse

**Early warning when a domain that your email, website or DNS relies on is about to be lost.**

Your DNS points at other companies: an email service in your SPF record, a DMARC report address, a shop behind `www`, a mail server. If one of those companies lets its domain expire, a stranger can buy it. They could then send email that passes your checks, read your reports, or show their own page on your address. Nothing breaks on your side, so nobody notices.

`dnslapse` finds every outside domain you rely on and tells you when one is slipping away.

```console
$ npx github:Carl0010/dnslapse acme.example

Checked 1 name and 5 outside domains behind it: 1 critical, 1 warning.

CRITICAL  dmarc-digest.example
  Nobody has it registered. The registry has no entry for it and DNS says it does not exist.
  Whoever gets it next could receive your DMARC reports, which list the systems that send your email.
  Used by:
    acme.example, DMARC reports: _dmarc.acme.example sends reports to dmarc-digest.example

WARNING  sunnymailer.example
  It appears to be lapsing. Its registrar says it was only paid until 1 December 2026. The registry
  already shows 1 December 2027, which is not proof of payment. Whoever gets it next could send
  email that passes your sender check.
  Used by:
    acme.example, email sender rules (SPF): acme.example has include:mail.sunnymailer.example
```

It needs no account and no API key, and it only reads public data. It needs Node.js 22 or later.

## Why expiry dates are not enough

Registries such as `.com` move the expiry date forward by a year on the renewal day, before anyone has paid. For the next few weeks an unpaid domain looks safe until next year. Only the registrar, the shop that sold it, knows better.

We measured this on 22 December 2026 with 1,319 two-word `.com` names. Of those, 209 had passed a renewal date in the last 60 days, and the registrar gave a readable answer for 122. **Eight of the 122 had run past their paid date while the registry showed a date in 2027.**

So `dnslapse` asks the registry first. When a renewal date has just passed, it asks the registrar as well.

## Run it every week for free

Add this to a **private** repository as `.github/workflows/dnslapse.yml`:

```yaml
name: dnslapse
on:
  schedule:
    - cron: "17 6 * * 1"
  workflow_dispatch:
permissions:
  contents: read
  issues: write
concurrency: dnslapse
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: Carl0010/dnslapse@v0
        with:
          domains: |
            example.com
            shop.example.com
```

You get one issue when something is at risk. It updates itself, comments when a new problem appears, and closes when all is well. If a registry did not answer, the issue stays open.

In a public repository the Action stops before it checks anything, because its report would tell strangers which domain to buy. You can accept that with `allow-public: true`.

| Input | Meaning | Default |
| --- | --- | --- |
| `domains` | Your domains, one per line | |
| `file` | A file with one domain per line. Needs `actions/checkout` first | |
| `ignore` | Outside domains that you accept | |
| `level` | Lowest level that opens an issue: `critical`, `warning` or `notice` | `warning` |
| `allow-public` | Allow reports in a public repository | `false` |

## What it looks at

| In your DNS | What a stranger could do with a lapsed domain |
| --- | --- |
| Name servers | Redirect your website and email |
| Mail servers (MX) | Receive your email |
| SPF, including the records of your vendors | Send email that passes your sender check |
| DKIM names used by common mail services | Sign email in your name |
| `www`, `autodiscover`, `mta-sts` and any subdomain you list | Show their own page on your address |
| DMARC and TLS report addresses | Read reports about your email |

It also checks your own domains, and warns 30 days before they expire.

## What the levels mean

| Level | When |
| --- | --- |
| **Critical** | Nobody has the domain registered, or the registry is about to delete it |
| **Warning** | It is past its paid date, on hold, on a registrar's "expired" name server, or was registered in the last 90 days, which can mean a new owner |
| **Notice** | Worth knowing, no action yet: a renewal date is close, or a source did not answer |

A renewal date that is merely close is only a notice for outside domains, because nearly all of them are renewed. In a live run on 121 well-known organisations, none of the 358 outside domains behind them caused a critical finding or a warning.

## Command line

Run it without installing through `npx github:Carl0010/dnslapse`, or install it once:

```
npm install -g github:Carl0010/dnslapse
```

```
dnslapse example.com shop.example.com
dnslapse --file domains.txt --ignore vendor.example
dnslapse example.com --all          # list every outside domain
dnslapse example.com --json         # for scripts
```

The exit code is `0` when all is well, `1` when something needs attention, and `2` when the check could not run or is incomplete. Run `dnslapse --help` for all options.

## Limits

- It cannot list your subdomains. Name the ones that point at a vendor.
- It tries common DKIM names only. Unusual ones are missed.
- Some country endings, such as `.co` and `.eu`, have no open registry data that it can use. There it notices a lapse once the domain is gone, not before.
- Some registrars do not answer. It then says that the renewal could not be confirmed.
- It checks who holds a domain, not abandoned cloud accounts. [BadDNS](https://github.com/blacklanternsecurity/baddns) looks for those.

## Similar tools

- [rua-tool](https://github.com/joegarbett/rua-tool) finds lapsing domains in DMARC report addresses, for researchers who warn others.
- [dmarc-dangle](https://github.com/revadeio/dmarc-dangle) finds unregistered domains in DMARC and SPF records. It is archived.
- Many expiry checkers watch the domains that you own. `dnslapse` is about the ones that you do not.

## Development

```
npm install
npm run check
```

This runs the type check, the tests and the build. The tests use no network. `dist/` is committed because GitHub Actions runs it directly.

## Licence

MIT. See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for the bundled code.
