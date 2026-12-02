const DEFAULT_SENDER_NAME = 'Centro Médico Medisalud';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function linkifyEscapedText(escapedText) {
  return escapedText.replace(
    /(https?:\/\/[^\s<]+)/g,
    (url) => `<a href="${url}" style="color:#0f5c6e;word-break:break-all;">${url}</a>`,
  );
}

function renderEmailHtml({ subject = '', text = '' } = {}) {
  const paragraphs = String(text)
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block
        .split(/\r?\n/)
        .map((line) => linkifyEscapedText(escapeHtml(line)))
        .join('<br />');
      return `<p style="margin:0 0 12px 0;line-height:1.5;">${lines}</p>`;
    })
    .join('');

  return [
    '<!doctype html>',
    '<html lang="es">',
    '<body style="margin:0;padding:24px;background-color:#f6f8fa;font-family:Arial,Helvetica,sans-serif;color:#1f2937;font-size:15px;">',
    '<div style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:24px;">',
    `<div style="font-size:13px;font-weight:bold;color:#0f5c6e;margin-bottom:16px;">${escapeHtml(DEFAULT_SENDER_NAME)}</div>`,
    subject
      ? `<h1 style="margin:0 0 16px 0;font-size:18px;line-height:1.3;color:#111827;">${escapeHtml(subject)}</h1>`
      : '',
    paragraphs,
    '</div>',
    '</body>',
    '</html>',
  ].join('');
}

function parseFromAddress(rawFrom, fallbackName = DEFAULT_SENDER_NAME) {
  const raw = String(rawFrom || '').trim();
  const fallback = String(fallbackName || '').trim();
  const angleMatch = raw.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>$/);
  if (angleMatch) {
    const parsedName = angleMatch[1]
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
    const email = angleMatch[2].trim();
    const name = parsedName || fallback;
    return name ? { email, name } : { email };
  }
  return fallback ? { email: raw, name: fallback } : { email: raw };
}

function extractSendGridErrorDetail(rawBody) {
  const trimmed = String(rawBody || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
      return parsed.errors
        .map((item) => item?.message || item?.field || '')
        .filter(Boolean)
        .join('; ')
        .slice(0, 300);
    }
  } catch {
    // Cuerpo no JSON: se usa texto plano truncado.
  }
  return trimmed.slice(0, 300);
}

async function deliverEmail({ to, subject, text, html, signal }, env = process.env) {
  const htmlBody = html || renderEmailHtml({ subject, text });

  if (env.SENDGRID_API_KEY && env.SENDGRID_FROM) {
    const from = parseFromAddress(
      env.SENDGRID_FROM,
      String(env.SENDGRID_FROM_NAME || '').trim() || DEFAULT_SENDER_NAME,
    );
    const replyToRaw = String(env.SENDGRID_REPLY_TO || '').trim();
    const replyTo = replyToRaw ? parseFromAddress(replyToRaw, '') : null;

    const payload = {
      personalizations: [{ to: [{ email: to }] }],
      from,
      ...(replyTo ? { reply_to: replyTo } : {}),
      subject,
      content: [
        { type: 'text/plain', value: text },
        { type: 'text/html', value: htmlBody },
      ],
      tracking_settings: {
        click_tracking: { enable: false, enable_text: false },
        open_tracking: { enable: false },
      },
    };

    const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.SENDGRID_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal,
    });
    if (!response.ok) {
      const rawBody =
        typeof response.text === 'function' ? await response.text().catch(() => '') : '';
      const detail = extractSendGridErrorDetail(rawBody);
      throw new Error(
        detail
          ? `SendGrid respondió HTTP ${response.status}: ${detail}`
          : `SendGrid respondió HTTP ${response.status}`,
      );
    }
    return {
      status: 'ACEPTADO',
      provider: 'SendGrid',
      providerId: response.headers.get('x-message-id') || null,
    };
  }

  if (env.SMTP_HOST) {
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      secure: env.SMTP_SECURE === 'true',
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 15_000,
    });
    let result;
    try {
      result = await transporter.sendMail({
        from: env.SMTP_FROM || env.SMTP_USER,
        to,
        subject,
        text,
        html: htmlBody,
      });
    } finally {
      transporter.close();
    }
    return { status: 'ACEPTADO', provider: 'SMTP', providerId: result.messageId || null };
  }

  throw new Error('No hay un proveedor de correo configurado.');
}

module.exports = {
  deliverEmail,
  parseFromAddress,
  renderEmailHtml,
  extractSendGridErrorDetail,
};
