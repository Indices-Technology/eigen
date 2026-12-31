/**
 * Eigen's screens: plain server-rendered HTML, no JavaScript. Every dynamic
 * value goes through `esc`. Styles live in CSS (served at /assets/eigen.css)
 * so the Content-Security-Policy can forbid inline styles and all scripts.
 */

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export const CSS = `
:root{--ink:#1c1b1a;--muted:#6b6762;--line:#e3ded8;--bg:#f7f5f2;--card:#fff;--accent:#e8553d;--bad:#8a1c12;--bad-bg:#fdecea;--ok:#1d5f3a;--ok-bg:#e8f4ec}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:400px;margin:0 auto;padding:48px 16px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;margin-bottom:32px}
.brand.pair{gap:14px}
.mark{width:30px;height:34px;flex:none}
.pair .mark{width:40px;height:45px}
.arrow{width:22px;height:22px;color:var(--muted);flex:none}
.app{width:44px;height:44px;border-radius:12px;flex:none;object-fit:contain}
.tile{display:flex;align-items:center;justify-content:center;background:var(--ink);color:#fff;font-weight:800;font-size:20px}
.dot{color:#2f6bea}
h1{font-size:26px;line-height:1.2;margin:0 0 6px}
.sub{color:var(--muted);margin:0 0 28px}
label{display:block;margin:0 0 16px;font-weight:600;font-size:14px}
input{display:block;width:100%;margin-top:6px;padding:13px 14px;border:1px solid var(--line);border-radius:10px;font:inherit;background:var(--card)}
input:focus{outline:2px solid var(--ink);outline-offset:1px;border-color:transparent}
.code{letter-spacing:.4em;font-size:22px;text-align:center}
button,.button{display:block;width:100%;padding:13px;border:0;border-radius:10px;background:var(--ink);color:#fff;font:inherit;font-weight:600;cursor:pointer;text-align:center;text-decoration:none}
.secondary{background:var(--card);color:var(--ink);border:1px solid var(--line)}
.google{display:flex;align-items:center;justify-content:center;gap:10px}
.google svg{width:18px;height:18px}
.or{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:13px;margin:20px 0}
.or:before,.or:after{content:"";flex:1;height:1px;background:var(--line)}
.links{display:flex;justify-content:space-between;margin-top:20px;font-size:14px}
.links.center{justify-content:center}
a{color:var(--ink)}
.note{color:var(--muted);font-size:14px}
.alert{padding:11px 14px;border-radius:10px;margin:0 0 20px;font-size:15px}
.alert.bad{background:var(--bad-bg);color:var(--bad)}
.alert.ok{background:var(--ok-bg);color:var(--ok)}
.tabs{display:flex;gap:6px;background:#ece8e3;padding:4px;border-radius:12px;margin-bottom:24px}
.tabs a{flex:1;text-align:center;padding:8px;border-radius:9px;text-decoration:none;font-size:14px;font-weight:600;color:var(--muted)}
.tabs a.on{background:var(--card);color:var(--ink)}
.stack>*+*{margin-top:12px}
dl{margin:0 0 24px}dt{color:var(--muted);font-size:13px}dd{margin:0 0 12px;font-weight:600}
footer{margin-top:40px;color:var(--muted);font-size:12px;text-align:center}
`

const GOOGLE_ICON = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`

/** The Indices mark: a rounded top slab over four chevrons, drawn as SVG (no text). */
const MARK = `<svg class="mark" viewBox="0 0 100 112" aria-hidden="true"><g fill="none" stroke="#1c1b1a" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M50 6 92 27 50 48 8 27Z" fill="#1c1b1a"/>${[0, 1, 2, 3].map((i) => `<path d="M8 ${41 + 15 * i} 50 ${62 + 15 * i} 92 ${41 + 15 * i}"/>`).join('')}</g></svg>`
const ARROW = `<svg class="arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`

/** The app someone is signing in to (OIDC client_name / logo_uri). */
export interface App {
  name: string
  logo?: string
}

function header(app?: App) {
  if (!app) return `<div class="brand">${MARK}<span>Indices Account<span class="dot">.</span></span></div>`
  const logo = app.logo
    ? `<img class="app" src="${esc(app.logo)}" alt="${esc(app.name)}" width="44" height="44">`
    : `<span class="app tile" aria-label="${esc(app.name)}">${esc(app.name.slice(0, 1).toUpperCase())}</span>`
  return `<div class="brand pair">${MARK}${ARROW}${logo}</div>`
}

export function layout(title: string, body: string, app?: App) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} · Indices Account</title>
<link rel="stylesheet" href="/assets/eigen.css">
</head><body><main>
${header(app)}
${body}
<footer>One account for every Indices app</footer>
</main></body></html>`
}

const alert = (msg?: { bad?: string; ok?: string }) =>
  msg?.bad ? `<p class="alert bad" role="alert">${esc(msg.bad)}</p>` : msg?.ok ? `<p class="alert ok" role="status">${esc(msg.ok)}</p>` : ''

export interface LoginView {
  uid: string
  tab: 'password' | 'code'
  google: boolean
  identifier?: string
  msg?: { bad?: string; ok?: string }
  app?: App
}

export function loginPage(v: LoginView) {
  const base = `/interaction/${esc(v.uid)}`
  // With Google on offer, no autofocus: a focused field opens the phone keyboard
  // over the page and invites typing, when one tap on Google is the faster way.
  const focus = v.google ? '' : 'autofocus'
  const form = v.tab === 'password'
    ? `<form method="post" action="${base}/login" class="stack">
        <label>Email or phone<input name="identifier" autocomplete="username" required ${focus} value="${esc(v.identifier)}"></label>
        <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
        <button type="submit">Sign in</button>
      </form>
      <div class="links"><a href="${base}/forgot">Forgot password?</a><a href="${base}/signup">Create account</a></div>`
    : `<form method="post" action="${base}/code" class="stack">
        <label>Phone or email<input name="identifier" autocomplete="username" placeholder="0801 234 5678 or you@example.com" required ${focus} value="${esc(v.identifier)}"></label>
        <button type="submit">Send code</button>
      </form>
      <p class="note">Phones get the code on WhatsApp, emails by email. New here? We create your account when you confirm the code.</p>`
  return layout('Sign in', `
    <h1>Sign in</h1>
    <p class="sub">Use your Indices Account to continue${v.app ? ` to <strong>${esc(v.app.name)}</strong>` : ''}.</p>
    ${alert(v.msg)}
    ${v.google ? `<a class="button secondary google" href="${base}/google">${GOOGLE_ICON}Continue with Google</a><div class="or">or</div>` : ''}
    <nav class="tabs">
      <a href="${base}?tab=code" class="${v.tab === 'code' ? 'on' : ''}">Sign-in code</a>
      <a href="${base}?tab=password" class="${v.tab === 'password' ? 'on' : ''}">Password</a>
    </nav>
    ${form}`, v.app)
}

export function codePage(uid: string, target: string, msg?: { bad?: string; ok?: string }, app?: App) {
  const base = `/interaction/${esc(uid)}`
  const email = target.includes('@')
  return layout('Enter code', `
    <h1>${email ? 'Check your email' : 'Check WhatsApp'}</h1>
    <p class="sub">We sent a 6-digit code to ${esc(target)}.</p>
    ${alert(msg)}
    <form method="post" action="${base}/code/verify" class="stack">
      <input type="hidden" name="identifier" value="${esc(target)}">
      <label>Code<input name="code" class="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus></label>
      <button type="submit">Continue</button>
    </form>
    <form method="post" action="${base}/code" class="links center">
      <input type="hidden" name="identifier" value="${esc(target)}">
      <button type="submit" class="secondary">Send a new code</button>
    </form>
    <div class="links center"><a href="${base}?tab=code">Use a different ${email ? 'email' : 'number'}</a></div>`, app)
}

export function signupPage(uid: string, v: { email?: string; msg?: { bad?: string }; app?: App } = {}) {
  const base = `/interaction/${esc(uid)}`
  return layout('Create account', `
    <h1>Create your account</h1>
    <p class="sub">With email and password. Prefer a code? <a href="${base}?tab=code">Sign in with a code</a>.</p>
    ${alert(v.msg)}
    <form method="post" action="${base}/signup" class="stack">
      <label>Email<input name="email" type="email" autocomplete="email" required autofocus value="${esc(v.email)}"></label>
      <label>Password<input name="password" type="password" autocomplete="new-password" minlength="12" required></label>
      <p class="note">At least 12 characters, with a capital letter, a small letter, a number and a symbol.</p>
      <button type="submit">Create account</button>
    </form>
    <div class="links center"><a href="${base}">I already have an account</a></div>`, v.app)
}

export function forgotPage(uid: string, v: { identifier?: string; msg?: { bad?: string; ok?: string }; app?: App } = {}) {
  const base = `/interaction/${esc(uid)}`
  return layout('Reset password', `
    <h1>Reset your password</h1>
    <p class="sub">Enter your email for a reset link, or your phone for a WhatsApp code.</p>
    ${alert(v.msg)}
    <form method="post" action="${base}/forgot" class="stack">
      <label>Email or phone<input name="identifier" autocomplete="username" required autofocus value="${esc(v.identifier)}"></label>
      <button type="submit">Continue</button>
    </form>
    <div class="links center"><a href="${base}">Back to sign in</a></div>`, v.app)
}

export function phoneResetPage(uid: string, phone: string, msg?: { bad?: string; ok?: string }, app?: App) {
  const base = `/interaction/${esc(uid)}`
  return layout('Reset password', `
    <h1>Choose a new password</h1>
    <p class="sub">Enter the code we sent to ${esc(phone)} on WhatsApp.</p>
    ${alert(msg)}
    <form method="post" action="${base}/forgot/phone" class="stack">
      <input type="hidden" name="phone" value="${esc(phone)}">
      <label>Code<input name="code" class="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus></label>
      <label>New password<input name="password" type="password" autocomplete="new-password" minlength="12" required></label>
      <button type="submit">Save and sign in</button>
    </form>`, app)
}

export function resetLinkPage(token: string, msg?: { bad?: string }) {
  return layout('Reset password', `
    <h1>Choose a new password</h1>
    <p class="sub">You will be signed out on every device.</p>
    ${alert(msg)}
    <form method="post" action="/reset" class="stack">
      <input type="hidden" name="token" value="${esc(token)}">
      <label>New password<input name="password" type="password" autocomplete="new-password" minlength="12" required autofocus></label>
      <p class="note">At least 12 characters, with a capital letter, a small letter, a number and a symbol.</p>
      <button type="submit">Save password</button>
    </form>`)
}

export function messagePage(title: string, text: string, link?: { href: string; label: string }) {
  return layout(title, `<h1>${esc(title)}</h1><p class="sub">${esc(text)}</p>${link ? `<a class="button" href="${esc(link.href)}">${esc(link.label)}</a>` : ''}`)
}

export function homePage(account: { email: string | null; phone: string | null; hasPassword: boolean } | null, msg?: { bad?: string; ok?: string }) {
  if (!account) {
    return layout('Indices Account', `
      <h1>Indices Account</h1>
      <p class="sub">The one account you use to sign in to MarketX and every other Indices app. To sign in, open the app and tap Sign in.</p>
      ${alert(msg)}`)
  }
  return layout('Your account', `
    <h1>Your account</h1>
    <p class="sub">You are signed in to Indices on this device.</p>
    ${alert(msg)}
    <dl>
      <dt>Email</dt><dd>${esc(account.email ?? 'Not added')}</dd>
      <dt>Phone</dt><dd>${esc(account.phone ?? 'Not added')}</dd>
    </dl>
    <form method="post" action="/account/password" class="stack">
      <h2 class="sub">${account.hasPassword ? 'Change password' : 'Set a password'}</h2>
      ${account.hasPassword ? '<label>Current password<input name="current" type="password" autocomplete="current-password" required></label>' : ''}
      <label>New password<input name="password" type="password" autocomplete="new-password" minlength="12" required></label>
      <button type="submit">Save password</button>
    </form>
    <div class="or"></div>
    <div class="stack">
      <form method="post" action="/account/signout-everywhere"><button type="submit" class="secondary">Sign out on all devices</button></form>
      <a class="button secondary" href="/session/end">Sign out on this device</a>
    </div>`)
}

export function logoutPage(form: string) {
  return layout('Sign out', `
    <h1>Sign out?</h1>
    <p class="sub">You will be signed out of Indices on this device.</p>
    ${form.replace('<form', '<form class="stack"')}
    <button type="submit" form="op.logoutForm" name="logout" value="yes">Sign out</button>`)
}
