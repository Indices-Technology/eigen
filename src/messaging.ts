/**
 * Outbound messages: WhatsApp codes (Meta Cloud API) and emails (Resend).
 * Same APIs and template as MarketX (server/queues/whatsapp.queue.ts,
 * server/utils/email/emailService.ts), called directly: sign-in waits for the
 * send, so a failure is shown to the person instead of silently queued.
 *
 * Without credentials (local dev only; an https issuer refuses to start, see
 * config.ts) messages are printed to the console instead.
 */

const GRAPH_API_VERSION = 'v21.0' // MarketX's, kept in step

export interface MessagingConfig {
  whatsapp?: { token: string; phoneNumberId: string; template: string; language: string }
  email?: { resendApiKey: string; from: string }
  /** Dev/tests only: unsent messages land here instead of the console. */
  devOutbox?: { to: string; text: string }[]
}

function devSend(config: MessagingConfig, to: string, text: string) {
  if (config.devOutbox) config.devOutbox.push({ to, text })
  else console.log(`[dev] message to ${to}:\n${text}`)
}

export async function sendWhatsAppCode(config: MessagingConfig, to: string, code: string) {
  if (!config.whatsapp) return devSend(config, to, `Your Indices code is ${code}`)
  const { token, phoneNumberId, template, language } = config.whatsapp
  const res = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: to.replace(/^\+/, ''), // Meta wants digits only
      type: 'template',
      template: {
        name: template,
        language: { code: language },
        components: [
          // MarketX's authentication template: {{1}} = code, {{2}} = purpose.
          { type: 'body', parameters: [{ type: 'text', text: code }, { type: 'text', text: 'Indices sign-in' }] },
          // The copy-code button needs the code again, as its own component.
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
        ],
      },
    }),
  })
  if (!res.ok) {
    // Never include the code in errors or logs.
    throw new Error(`WhatsApp send failed (${res.status}): ${(await res.text().catch(() => '')).slice(0, 300)}`)
  }
}

export async function sendEmail(config: MessagingConfig, to: string, subject: string, text: string, html: string) {
  if (!config.email) return devSend(config, to, `${subject}\n${text}`)
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.email.resendApiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ from: config.email.from, to, subject, text, html }),
  })
  if (!res.ok) throw new Error(`Email send failed (${res.status}): ${(await res.text().catch(() => '')).slice(0, 300)}`)
}
