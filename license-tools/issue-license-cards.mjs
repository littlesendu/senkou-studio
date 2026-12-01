const [, , countArgument = '1', daysArgument = '30'] = process.argv;
const count = Number(countArgument);
const durationDays = Number(daysArgument);
const token = process.env.SENKOU_LICENSE_ADMIN_TOKEN;
const origin = (process.env.SENKOU_SITE_ORIGIN || 'https://senkou.xyz').replace(/\/$/, '');
const route = '/api/service-entry/relay/04c5957e14044ea599e108022787061a/license';

if (!token || token.length < 32) throw Error('Set SENKOU_LICENSE_ADMIN_TOKEN to the configured 32+ character admin token.');
if (!Number.isInteger(count) || count < 1 || count > 100 || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
  throw Error('Usage: node license-tools/issue-license-cards.mjs [count 1-100] [duration-days 1-3650]');
}

const response = await fetch(origin + route, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'issue', count, durationDays })
});
const result = await response.json().catch(() => ({}));
if (!response.ok) throw Error(result.message || `Card issuance failed (${response.status}).`);
console.log(JSON.stringify(result, null, 2));
