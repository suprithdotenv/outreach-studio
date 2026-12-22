// DEMO DATA ONLY: fictional Bangalore businesses used when no web-search provider is configured (RESEARCH_MOCK or no LLM).
// Every row is stored with source 'demo' and shown with a "Demo" badge. Names, pages and addresses are made up (reserved .example domains).
const E = (kind, claim, slug) => ({ kind, claim: `${claim} (demo data)`, url: `https://example.com/demo/${slug}` });
const R = (type, value, slug, confidence = 'high', label = '') => ({ type, value, source_url: `https://example.com/demo/${slug}`, confidence, verified: false, label });

const C = [
  // micro / local
  { name: 'Koramangala Cup Cafe', category: 'cafe', tier: 'micro', area: 'Koramangala', size: '2 outlets', tags: ['student', 'tech', 'food', 'music'], audience: 'college students and young professionals',
    ev: [E('sponsored_event', 'Gave free coffee for a college hackathon in 2025', 'kcc-1'), E('local_marketing', 'Runs a student discount card near campuses', 'kcc-2')], routes: [R('walk_in', 'Owner is at the counter 3 to 5 pm on weekdays', 'kcc-2', 'medium', 'Walk in'), R('email', 'hello@koramangalacup.example', 'kcc-2', 'medium', 'Published on the contact page')] },
  { name: 'IronNest Fitness Indiranagar', category: 'gym', tier: 'micro', area: 'Indiranagar', size: '1 gym', tags: ['fitness', 'sports', 'running', 'student'], audience: 'young adults and runners',
    ev: [E('sponsored_event', 'Sponsored a local 5k run in 2025', 'ironnest-1'), E('sponsorship_page', 'Has a "community partnerships" page asking for event details', 'ironnest-2')], routes: [R('form', 'https://example.com/demo/ironnest-2', 'ironnest-2', 'high', 'Partnership form')] },
  { name: 'BrightPath Coaching HSR', category: 'coaching centre', tier: 'micro', area: 'HSR Layout', size: '3 centres', tags: ['student', 'education', 'tech', 'coding'], audience: 'school and college students',
    ev: [E('campus_programme', 'Hosts a student ambassador programme', 'brightpath-1')], routes: [R('phone', '+91 80 0000 0001', 'brightpath-1', 'medium', 'Front desk phone'), R('email', 'admissions@brightpath.example', 'brightpath-1', 'medium', 'Role inbox on the site')] },
  { name: 'PrintPoint Jayanagar', category: 'print shop', tier: 'micro', area: 'Jayanagar', size: '1 shop', tags: ['student', 'print', 'cultural', 'tech'], audience: 'college clubs and small businesses',
    ev: [E('sponsored_event', 'Offers discounted banners to college fests', 'printpoint-1')], routes: [R('walk_in', 'Owner takes event orders in person', 'printpoint-1', 'medium', 'Walk in'), R('phone', '+91 80 0000 0002', 'printpoint-1', 'medium', 'Shop phone')] },
  { name: 'Smoothie Junction Malleshwaram', category: 'cafe', tier: 'micro', area: 'Malleshwaram', size: '1 outlet', tags: ['fitness', 'food', 'student', 'sports'], audience: 'students and families',
    ev: [E('local_marketing', 'Posts about community events on Instagram weekly', 'sj-1')], routes: [R('email', 'owner@smoothiejunction.example', 'sj-1', 'medium', 'Published on the contact page')] },
  { name: 'PixelCraft Merch Studio', category: 'merch and gifting', tier: 'micro', area: 'Whitefield', size: '1 studio', tags: ['student', 'tech', 'design', 'cultural'], audience: 'clubs, teams and startups',
    ev: [E('sponsored_event', 'Supplied t-shirts for a tech meetup in 2024', 'pixelcraft-1')], routes: [R('form', 'https://example.com/demo/pixelcraft-1', 'pixelcraft-1', 'high', 'Contact form')] },
  { name: 'RunBangalore Sports Store', category: 'sports retail', tier: 'micro', area: 'Basavanagudi', size: '2 stores', tags: ['running', 'sports', 'fitness'], audience: 'runners and weekend athletes',
    ev: [E('sponsored_event', 'Gives vouchers as prizes for neighbourhood runs', 'runb-1'), E('sponsorship_page', 'Lists "event partnerships" on its website', 'runb-2')], routes: [R('email', 'events@runbangalore.example', 'runb-2', 'high', 'Listed for event requests')] },
  // small business / startup
  { name: 'Greenleaf Organics', category: 'D2C food brand', tier: 'small', area: 'Bangalore', size: 'D2C, about 40 staff', tags: ['food', 'fitness', 'student', 'sports', 'environment'], audience: 'health-conscious young adults',
    ev: [E('sponsored_event', 'Sampled products at two college fests in 2025', 'greenleaf-1'), E('campus_programme', 'Runs a campus ambassador programme', 'greenleaf-2')], routes: [R('email', 'partnerships@greenleaf.example', 'greenleaf-2', 'high', 'Partnerships inbox on the site')] },
  { name: 'Pixelhive Studios', category: 'startup', tier: 'small', area: 'Indiranagar', size: 'early-stage startup', tags: ['tech', 'coding', 'startups', 'design', 'gaming'], audience: 'developers and designers',
    ev: [E('sponsored_event', 'Sponsored a hackathon prize in 2025', 'pixelhive-1'), E('local_marketing', 'Hiring interns from colleges', 'pixelhive-2')], routes: [R('email', 'founders@pixelhive.example', 'pixelhive-1', 'medium', 'Founders inbox on the site')] },
  { name: 'FitFuel Nutrition', category: 'D2C nutrition brand', tier: 'small', area: 'Bangalore', size: 'D2C, about 25 staff', tags: ['fitness', 'running', 'sports', 'student'], audience: 'gym-goers and runners',
    ev: [E('sponsored_event', 'Sponsored a city half-marathon expo stall in 2025', 'fitfuel-1'), E('sponsorship_page', 'Has an events and partnerships page', 'fitfuel-2')], routes: [R('form', 'https://example.com/demo/fitfuel-2', 'fitfuel-2', 'high', 'Partnership form')] },
  { name: 'UrbanDesk Coworking', category: 'coworking chain', tier: 'small', area: 'Koramangala', size: '4 locations', tags: ['startups', 'tech', 'coding', 'student'], audience: 'startups and freelancers',
    ev: [E('sponsored_event', 'Hosts community meetups and gives venue space', 'urbandesk-1')], routes: [R('email', 'community@urbandesk.example', 'urbandesk-1', 'high', 'Community team inbox')] },
  { name: 'BookBarn Reads', category: 'bookstore chain', tier: 'small', area: 'Bangalore', size: '6 stores', tags: ['student', 'cultural', 'education', 'art'], audience: 'students and readers',
    ev: [E('sponsored_event', 'Supports literary fests with book vouchers', 'bookbarn-1')], routes: [R('email', 'events@bookbarn.example', 'bookbarn-1', 'medium', 'Published on the events page')] },
  // mid-size
  { name: 'LearnLoop Edtech', category: 'edtech', tier: 'mid', area: 'Bangalore', size: 'about 300 staff', tags: ['student', 'tech', 'coding', 'education', 'startups'], audience: 'college students',
    ev: [E('campus_programme', 'Runs a campus partnerships team with a published application', 'learnloop-1'), E('sponsored_event', 'Title sponsor of an inter-college coding contest in 2025', 'learnloop-2')], routes: [R('form', 'https://example.com/demo/learnloop-1', 'learnloop-1', 'high', 'Campus partnerships form')] },
  { name: 'Namma Bank (Bangalore region)', category: 'regional bank', tier: 'mid', area: 'Bangalore', size: 'regional bank, 60 branches', tags: ['student', 'finance', 'cultural', 'sports'], audience: 'students and young earners',
    ev: [E('campus_programme', 'Student account programme with college tie-ups', 'namma-1'), E('sponsored_event', 'Sponsored a college fest in 2025', 'namma-2')], routes: [R('form', 'https://example.com/demo/namma-1', 'namma-1', 'high', 'Regional marketing request form')] },
  { name: 'SwiftRide Mobility', category: 'mobility startup', tier: 'mid', area: 'Bangalore', size: 'about 500 staff', tags: ['tech', 'student', 'startups', 'running'], audience: 'young commuters',
    ev: [E('sponsored_event', 'Sponsored a city cycling event in 2025', 'swiftride-1')], routes: [R('email', 'brand@swiftride.example', 'swiftride-1', 'medium', 'Brand team inbox on the site')] },
  { name: 'CityPlex Cinemas', category: 'cinema chain', tier: 'mid', area: 'Bangalore', size: '12 screens', tags: ['student', 'cultural', 'music', 'art'], audience: 'students and families',
    ev: [E('sponsored_event', 'Gives ticket vouchers for college cultural fests', 'cityplex-1')], routes: [R('form', 'https://example.com/demo/cityplex-1', 'cityplex-1', 'high', 'Marketing tie-up form')] },
  // large
  { name: 'FizzUp Beverages (campus programme)', category: 'national beverage brand', tier: 'large', area: 'India', size: 'national brand', tags: ['student', 'sports', 'music', 'cultural', 'running'], audience: 'youth',
    ev: [E('campus_programme', 'Official campus programme application page', 'fizzup-1'), E('sponsored_event', 'Sponsors national college festivals', 'fizzup-2')], routes: [R('programme', 'https://example.com/demo/fizzup-1', 'fizzup-1', 'high', 'Campus programme application')] },
  { name: 'Voltix Telecom (youth marketing)', category: 'national telecom', tier: 'large', area: 'India', size: 'national brand', tags: ['student', 'tech', 'music', 'gaming'], audience: 'young adults',
    ev: [E('sponsorship_page', 'Routes sponsorship through an agency form', 'voltix-1')], routes: [R('form', 'https://example.com/demo/voltix-1', 'voltix-1', 'medium', 'Agency intake form')] },
  // CSR / foundation
  { name: 'Silicon Garden Foundation', category: 'corporate foundation', tier: 'csr', area: 'Bangalore', size: 'CSR arm of a tech company', tags: ['education', 'environment', 'health', 'student', 'cultural'], audience: 'beneficiary communities',
    ev: [E('csr_mandate', 'Funds education and environment programmes in Bangalore', 'sgf-1'), E('sponsorship_page', 'Accepts proposals through a published application', 'sgf-2')], routes: [R('form', 'https://example.com/demo/sgf-2', 'sgf-2', 'high', 'CSR proposal application')] },
  { name: 'Namma Nagara Trust', category: 'charitable trust', tier: 'csr', area: 'Bangalore', size: 'city trust', tags: ['health', 'education', 'cultural', 'environment'], audience: 'city residents',
    ev: [E('csr_mandate', 'Grants for community health and civic projects', 'nnt-1')], routes: [R('email', 'grants@nammanagara.example', 'nnt-1', 'medium', 'Grants desk, published')] },
  { name: 'GreenTech Industries CSR', category: 'corporate CSR', tier: 'csr', area: 'Bangalore', size: 'manufacturer CSR team', tags: ['environment', 'education', 'health', 'tech'], audience: 'communities near its plants',
    ev: [E('csr_mandate', 'Annual CSR report lists environment and skilling partners', 'gtcsr-1')], routes: [R('email', 'csr@greentech.example', 'gtcsr-1', 'medium', 'CSR head inbox, published')] },
];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const catalog = () => C.map((c) => ({
  name: c.name, city: 'Bangalore', website: `https://example.com/demo/${slug(c.name)}`, category: c.category, tier: c.tier, size_hint: c.size,
  description: `${c.name} (${c.category}), ${c.area}. Serves ${c.audience}. DEMO DATA: fictional.`, tags: c.tags, area: c.area,
  evidence: c.ev.map((e, i) => ({ id: `e${i + 1}`, ...e })), routes: c.routes, source: 'demo',
}));

// Fictional businesses that have marked themselves "open to sponsor" (seeded for demos; see scripts/seed-demo.js).
const OPEN_TO_SPONSOR = [
  { name: 'Koramangala Cup Cafe', slug: 'koramangala-cup-cafe', city: 'Bangalore', categories: ['cafe', 'food'], audience: 'college students and young professionals', budget_min: 2000, budget_max: 25000, sponsor_types: ['cash', 'in_kind'], description: 'We back student events within 5 km. Coffee, snacks and small cash. (demo)', contact_email: 'hello@koramangalacup.example' },
  { name: 'FitFuel Nutrition', slug: 'fitfuel-nutrition', city: 'Bangalore', categories: ['fitness', 'sports'], audience: 'gym-goers and runners', budget_min: 10000, budget_max: 100000, sponsor_types: ['cash', 'in_kind'], description: 'Looking to sponsor runs, fitness weekends and sports leagues. (demo)', contact_email: 'partnerships@fitfuel.example' },
  { name: 'Pixelhive Studios', slug: 'pixelhive-studios', city: 'Bangalore', categories: ['tech', 'startups'], audience: 'developers and designers', budget_min: 5000, budget_max: 50000, sponsor_types: ['cash'], description: 'We sponsor hackathons and design meetups. (demo)', contact_email: 'founders@pixelhive.example' },
];

module.exports = { catalog, OPEN_TO_SPONSOR, slug };
