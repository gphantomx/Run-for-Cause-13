const env = process.env;
const production = env.NODE_ENV === 'production';

export const config = {
  production,
  port: Number(env.PORT || 3000),
  baseUrl: (env.BASE_URL || 'http://localhost:3000').replace(/\/$/, ''),
  databaseUrl: env.DATABASE_URL || 'postgres://localhost/rfc13',
  razorpay: {
    apiBase: (env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1').replace(/\/$/, ''),
    keyId: env.RAZORPAY_KEY_ID || '',
    keySecret: env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || '',
    // Razorpay's documentation gives both 2 and 15 minutes as the shortest QR
    // life, and 2 hours as the longest. 20 minutes satisfies all of them.
    qrMinutes: Number(env.QR_MINUTES || 20),
    linkHours: Number(env.LINK_HOURS || 48),
  },
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 465),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || 'RFC 13 <no-reply@localhost>',
    replyTo: env.MAIL_REPLY_TO || undefined,
    perMinute: Number(env.MAIL_PER_MINUTE || 30),
  },
};

if (production) {
  const required = ['BASE_URL', 'DATABASE_URL', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET',
    'RAZORPAY_WEBHOOK_SECRET', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM'];
  const missing = required.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing settings in .env: ${missing.join(', ')}`);
  if (env.RAZORPAY_API_BASE) throw new Error('RAZORPAY_API_BASE is for testing only and must not be set in production');
  if (!config.baseUrl.startsWith('https://')) throw new Error('BASE_URL must start with https:// in production');
}
