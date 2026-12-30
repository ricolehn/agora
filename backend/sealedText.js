// Texts encrypted in the database (mentoring conversations, the AI assistant's conversations): AES-256-GCM, every text
// with a nonce of its own, written as "enc:v1:<nonce>:<tag>:<text>" (base64url). The key comes from a secret of the
// instance, a purpose and the record the text belongs to: a text copied to another record cannot be read there.
const crypto = require('crypto');

const PREFIX = 'enc:v1:';

/** The key for the texts of the record [id], from the instance's [secret], for one [purpose]. */
const deriveKey = (secret, id, purpose) => crypto.hkdfSync('sha256', secret, Buffer.from(String(id || '')), Buffer.from(purpose), 32);

/** [text] encrypted with [key]. */
function seal(text, key) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return `${PREFIX}${nonce.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${data.toString('base64url')}`;
}

const isSealed = (text) => typeof text === 'string' && text.startsWith(PREFIX) && text.split(':').length === 5;

/** The text in [sealed]; an error when it was changed, is no sealed text or belongs to another key. */
function unseal(sealed, key) {
  if (!isSealed(sealed)) throw new Error('not an encrypted text');
  const [nonce, tag, data] = sealed.split(':').slice(2).map((part) => Buffer.from(part, 'base64url'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = { PREFIX, deriveKey, seal, isSealed, unseal };
