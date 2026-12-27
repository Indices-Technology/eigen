import * as Sentry from '@sentry/node'

// Every failure in Eigen is a
// console.error (route errors, oidc-provider server errors, WhatsApp/email/
// Google failures, cleanup), so capturing those covers everything. No request
// data, no IPs: errors only, and nothing that identifies a person.
export function initSentry(dsn: string) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || 'production',
    release: process.env.RAILWAY_GIT_COMMIT_SHA,
    serverName: 'eigen',
    // Sentry 11 collects all of these by default; we send none of them.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      graphQL: { document: false, variables: false },
    },
    tracesSampleRate: 0,
    integrations: [Sentry.captureConsoleIntegration({ levels: ['error'] })],
    beforeSend(event) {
      delete event.request
      delete event.user
      return event
    },
  })
}
