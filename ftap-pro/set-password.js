// Run: node set-password.js "your new admin password"
const crypto = require('node:crypto');
const pw = process.argv[2];
if (!pw) { console.error('Usage: node set-password.js "your new admin password"'); process.exit(1); }
const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.scryptSync(pw, salt, 32).toString('hex');
console.log('ADMIN_SALT=' + salt);
console.log('ADMIN_HASH=' + hash);
console.log('ADMIN_TOKEN_SECRET=' + crypto.randomBytes(32).toString('hex'));
