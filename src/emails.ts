import { esc } from './pages.ts'

/** Transactional emails. Plain text first: it is what spam filters and screen readers trust. */

function wrap(heading: string, body: string, button: { href: string; label: string } | null, footer: string) {
  return `<!doctype html><html><body style="margin:0;background:#f7f5f2;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1c1b1a">
<div style="max-width:480px;margin:0 auto;padding:32px 16px">
<p style="font-weight:700;margin:0 0 24px">Indices Account</p>
<h1 style="font-size:22px;margin:0 0 12px">${esc(heading)}</h1>
<p style="margin:0 0 24px;line-height:1.5">${esc(body)}</p>
${button ? `<a href="${esc(button.href)}" style="display:inline-block;background:#1c1b1a;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">${esc(button.label)}</a>` : ""}
<p style="margin:24px 0 0;color:#6b6762;font-size:13px;line-height:1.5">${esc(footer)}</p>
<p style="margin:24px 0 0;color:#6b6762;font-size:12px">Indices Technology Ltd. One account for MarketX and every Indices app.</p>
</div></body></html>`
}

export function verificationEmail(link: string) {
  return {
    subject: 'Confirm your email',
    text: `Confirm this is your email for your Indices account:\n\n${link}\n\nThe link works for 24 hours. If you didn't create an account, ignore this email.`,
    html: wrap('Confirm your email', 'Tap the button to confirm this is your email for your Indices account.', { href: link, label: 'Confirm email' }, "The link works for 24 hours. If you didn't create an account, ignore this email."),
  }
}

export function resetEmail(link: string) {
  return {
    subject: 'Reset your password',
    text: `Someone asked to reset the password for your Indices account. If it was you, choose a new one here:\n\n${link}\n\nThe link works for 15 minutes and signs you out on every device. If it wasn't you, ignore this email; your password stays the same.`,
    html: wrap('Reset your password', 'Someone asked to reset the password for your Indices account. If it was you, choose a new one.', { href: link, label: 'Choose a new password' }, "The link works for 15 minutes and signs you out on every device. If it wasn't you, ignore this email; your password stays the same."),
  }
}

export function codeEmail(code: string) {
  return {
    subject: `${code} is your Indices code`,
    text: `Your Indices sign-in code is ${code}\n\nIt works for 10 minutes. Never share it: Indices staff will never ask for it. If you didn't ask for a code, ignore this email.`,
    html: wrap(`Your code is ${code}`, 'Enter this code to sign in to your Indices account. It works for 10 minutes.', null, "Never share it: Indices staff will never ask for it. If you didn't ask for a code, ignore this email."),
  }
}
