// Offline demo source: fictional Bangalore businesses (see catalog.js). Used only when no web-search provider is configured.
const { catalog } = require('../catalog');
const name = 'demo';
const available = () => true;
async function find(event) {
  const city = String(event.city || 'Bangalore').toLowerCase();
  const sameCity = /bangalore|bengaluru/.test(city);
  // Demo data only exists for Bangalore; other cities get nothing rather than made-up local businesses.
  return sameCity ? catalog() : [];
}
module.exports = { name, available, find };
