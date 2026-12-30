// The receipts of the books (the folder uploads): the file a name stands for, who uploaded it and who may open it.
// Asked by the receipt routes (routes/finance.js) and by the AI assistant's receipts lookup (aiTools.js).
const fs = require('fs');
const path = require('path');
const { dataDir, uploadDir } = require('./context');
const { can } = require('./permissions');

/** The path of the receipt [name] - null for a name that points out of the receipts folder. */
function receiptPath(name) {
  const file = path.resolve(path.join(uploadDir, path.basename(String(name || ''))));
  return file.startsWith(path.resolve(uploadDir) + path.sep) ? file : null;
}

// Who uploaded which receipt: a member may only see receipts they uploaded themselves (a filename written into
// their own request is not proof - request data is written by the member)
const receiptOwnersFile = path.join(dataDir, 'receipt-owners.json');
let receiptOwners = null;

function loadReceiptOwners() {
  if (receiptOwners) return receiptOwners;
  try {
    receiptOwners = JSON.parse(fs.readFileSync(receiptOwnersFile, 'utf8')) || {};
  } catch {
    receiptOwners = {};
  }
  return receiptOwners;
}

// Writes one after another, each through a temporary file: two uploads at once used to write the file in parallel
// (an older state could win, or a half-written file be read after a restart)
let receiptOwnersWrite = Promise.resolve();
function rememberReceiptOwner(filename, uid) {
  if (!filename || !uid) return;
  const owners = loadReceiptOwners();
  owners[filename] = uid;
  receiptOwnersWrite = receiptOwnersWrite.then(async () => {
    const temp = `${receiptOwnersFile}.tmp`;
    await fs.promises.writeFile(temp, JSON.stringify(owners), 'utf8');
    await fs.promises.rename(temp, receiptOwnersFile);
  }).catch((err) => console.warn('[Receipts] Could not store the uploader:', err.message));
}

/**
 * Receipts belong to the books: those who see or manage the finances open them, and whoever uploaded the file. A
 * system admin (the owner too) without these rights is a member like any other here, as for events (v3.0.0).
 */
const mayOpenReceipt = (user, filename) => can(user, 'view_finances') || loadReceiptOwners()[filename] === user.uid;

module.exports = { receiptPath, rememberReceiptOwner, mayOpenReceipt };
