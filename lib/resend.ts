import { Resend } from 'resend';

const resendApiKey = process.env.RESEND_API_KEY;

if (!resendApiKey && process.env.NODE_ENV === 'production') {
  console.warn('[Resend] RESEND_API_KEY is not set. Email sending will fail.');
}

export const resend = new Resend(resendApiKey || 're_dummy_key_for_build');
