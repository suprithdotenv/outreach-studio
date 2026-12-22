// Google Places adapter (Places API v1 text search) for local businesses near the event. Optional: needs GOOGLE_PLACES_KEY.
const name = 'places';
const key = () => process.env.GOOGLE_PLACES_KEY || '';
const available = () => !!key();

const QUERIES = { club: ['cafe', 'gym', 'coaching centre', 'print shop'], community: ['sports store', 'gym', 'cafe', 'restaurant'], fest: ['restaurant', 'gym', 'coworking space'], ngo: ['company'], creator: ['brand'], agency: ['company'], startup: ['coworking space'] };

async function find(event, { fetchImpl = fetch, perQuery = 5 } = {}) {
  const out = [];
  for (const q of QUERIES[event.segment] || ['cafe']) {
    const r = await fetchImpl('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key(), 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.websiteUri,places.nationalPhoneNumber,places.userRatingCount,places.primaryTypeDisplayName' },
      body: JSON.stringify({ textQuery: `${q} in ${event.city || 'Bangalore'}`, maxResultCount: perQuery }),
    });
    if (!r.ok) throw new Error(`Places HTTP ${r.status}`);
    const j = await r.json();
    for (const p of j.places || []) {
      const nm = p.displayName && p.displayName.text; if (!nm) continue;
      const site = /^https:\/\//i.test(p.websiteUri || '') ? p.websiteUri : null;
      const routes = [];
      if (site) routes.push({ type: 'page', value: site, source_url: site, confidence: 'medium', verified: false, label: 'Business website' });
      if (p.nationalPhoneNumber) routes.push({ type: 'phone', value: p.nationalPhoneNumber, source_url: `https://www.google.com/maps/place/?q=place_id:${p.id}`, confidence: 'medium', verified: false, label: 'Listed phone' });
      out.push({ name: nm, city: event.city || 'Bangalore', website: site, category: (p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || q, tier: (p.userRatingCount || 0) > 800 ? 'small' : 'micro', size_hint: p.userRatingCount ? `${p.userRatingCount} Google reviews` : null, description: p.formattedAddress || null,
        evidence: [{ id: 'e1', kind: 'other', claim: `Listed on Google Maps at ${p.formattedAddress || 'the event city'}`, url: `https://www.google.com/maps/place/?q=place_id:${p.id}` }], routes, source: 'places' });
    }
  }
  return out;
}
module.exports = { name, available, find };
