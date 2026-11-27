// Usage: node set-password.js "your new password"
// Prints two lines to set as environment variables (or paste into server.js).
const crypto = require('crypto');
const pw = process.argv[2];
if (!pw) { console.error('Usage: node set-password.js "your new password"'); process.exit(1); }
const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.scryptSync(pw, salt, 32).toString('hex');
console.log('ADMIN_SALT=' + salt);
console.log('ADMIN_HASH=' + hash);
