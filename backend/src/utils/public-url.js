const DEFAULT_LOCAL_WEB_URL = 'http://localhost:5173';

function isProductionEnv(env = process.env) {
  return (
    String(env.NODE_ENV || '')
      .trim()
      .toLowerCase() === 'production'
  );
}

function resolvePublicWebUrl(env = process.env) {
  const explicit = String(env.PUBLIC_WEB_URL || '').trim();
  if (explicit) return explicit;
  const renderExternal = String(env.RENDER_EXTERNAL_URL || '').trim();
  if (renderExternal) return renderExternal;
  return DEFAULT_LOCAL_WEB_URL;
}

function hasConfiguredPublicWebUrl(env = process.env) {
  return Boolean(
    String(env.PUBLIC_WEB_URL || '').trim() || String(env.RENDER_EXTERNAL_URL || '').trim(),
  );
}

module.exports = {
  DEFAULT_LOCAL_WEB_URL,
  isProductionEnv,
  resolvePublicWebUrl,
  hasConfiguredPublicWebUrl,
};
