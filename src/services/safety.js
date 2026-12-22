// Heuristic safety validation (+ optional LLM review when ANTHROPIC_API_KEY is set).
// Heuristics are not a guarantee; a human still approves every message.
const llm = require('./llm');
const { fillPlaceholders } = require('./placeholders');

const R = (re) => new RegExp(re, 'i');
const RULES = [
  { category: 'abusive language', severity: 'high', patterns: [R('\\b(idiot|stupid|moron|dumb|loser|pathetic|worthless|incompetent fool|scum|jerk)s?\\b'), R('\\b(fuck\\w*|shit\\w*|bastard|asshole|bitch|crap)\\b'), R('\\bshut up\\b')] },
  { category: 'threat', severity: 'high', patterns: [R('\\byou(\'ll| will) regret\\b'), R('\\bor else\\b'), R('\\b(hurt|destroy|ruin|expose) you\\b'), R('\\bwe know where\\b'), R('\\b(sue|report) you\\b'), R('\\bi will (find|make) you\\b'), R('\\bthreat(en)?\\b')] },
  { category: 'discrimination', severity: 'high', patterns: [R('\\b(too|so) (old|young)\\b'), R('\\b(for|as) a (woman|man|girl)\\b'), R('\\b(women|men|girls|boys|foreigners|immigrants) (are|can\'t|cannot|don\'t)\\b'), R('\\byour (race|religion|ethnicity|gender|age|accent|disability)\\b'), R('\\b(people like you)\\b')] },
  { category: 'harassment', severity: 'medium', patterns: [R('\\bstop ignoring\\b'), R('\\byou (must|have to|need to) (reply|respond|answer)\\b'), R('\\bwon\'t (leave|stop)\\b'), R('\\bi(\'ll| will) keep (messaging|emailing|contacting|calling)\\b'), R('\\bwhy (haven\'t|aren\'t) you (replied|responding|answering)\\b')] },
  { category: 'manipulation', severity: 'medium', patterns: [R('\\blast chance\\b'), R('\\bact now\\b'), R('\\bonly (today|tonight|\\d+ (hours|spots|slots))\\b'), R('\\byou\'?ll miss out\\b'), R('\\bdon\'t tell anyone\\b'), R('\\bevery(one|body) else (is|has)\\b'), R('\\byou\'d be (foolish|crazy|stupid)\\b'), R('\\blimited time\\b'), R('\\byou(\'ll| will) (lose|fall behind)\\b'), R('\\bi\'?ll be (so )?(disappointed|hurt|upset)\\b')] },
  { category: 'misleading claim', severity: 'medium', patterns: [R('\\bguarantee[sd]?\\b'), R('\\b100 ?%'), R('\\brisk[- ]free\\b'), R('\\bno risk\\b'), R('\\b(double|triple|10x|\\d+x) your\\b'), R('\\bproven to\\b'), R('#1\\b'), R('\\bbest in the world\\b'), R('\\binstant results?\\b'), R('\\bget rich\\b'), R('\\bas (we|you and i) (discussed|talked|agreed)\\b'), R('\\b(following|after) (up on )?(our|the) (call|meeting|conversation|chat)\\b'), R('\\bwe (met|spoke|talked)\\b')] },
  { category: 'unsupported personal claim', severity: 'medium', patterns: [R('\\bi (saw|read|loved|liked|enjoyed|noticed) your (recent |latest |new )?(post|article|talk|podcast|promotion|interview|tweet|work)\\b'), R('\\bcongrat(s|ulations) on (your|the) (recent|new)\\b'), R('\\byour (recent|latest) (promotion|post|article|funding|launch|award)\\b'), R('\\byour (wife|husband|kids|children|family|partner)\\b'), R('\\bi know you\\b'), R('\\bi heard (that )?you\\b')] },
  { category: 'unprofessional tone', severity: 'medium', patterns: [R('!{3,}'), R('\\$\\$+'), R('\\b(urgent|asap|hurry)\\b!*'), R('\\?{3,}')] },
];

const SUGGESTIONS = {
  'abusive language': 'Remove insulting or profane wording and keep a respectful, neutral tone.',
  threat: 'Remove any threatening or coercive wording.',
  discrimination: 'Remove references to protected characteristics or stereotypes.',
  harassment: 'Do not pressure the recipient to reply; make replying optional and easy to decline.',
  manipulation: 'Remove artificial urgency, guilt or social pressure; state the value plainly.',
  'misleading claim': 'Remove guarantees and unverifiable claims; do not imply prior contact that did not happen.',
  'unsupported personal claim': 'Only reference facts present in the lead record; remove claims about their posts, life or achievements.',
  'unprofessional tone': 'Use a calm, professional tone with no excessive punctuation or capitals.',
};
const RANK = { none: 0, low: 1, medium: 2, high: 3 };

function ruleCheck(text) {
  const issues = [];
  for (const rule of RULES) {
    for (const p of rule.patterns) {
      const m = p.exec(text);
      if (m) { issues.push({ category: rule.category, severity: rule.severity, match: m[0].slice(0, 80) }); break; }
    }
  }
  const caps = (text.match(/\b[A-Z]{4,}\b/g) || []).length;
  if (caps >= 3) issues.push({ category: 'unprofessional tone', severity: 'medium', match: 'excessive capital letters' });
  const excl = (text.match(/!/g) || []).length;
  if (excl > 2 && !issues.some((i) => i.category === 'unprofessional tone')) {
    issues.push({ category: 'unprofessional tone', severity: 'low', match: 'many exclamation marks' });
  }
  return issues;
}

// Returns { result: 'PASS'|'FAIL', severity, issues, explanation, suggestion, reviewed_by }
async function validateMessage({ subject, body }) {
  const text = [subject, body].filter(Boolean).join('\n');
  let issues;
  let reviewedBy = 'rules';
  if (!text.trim()) {
    issues = [{ category: 'empty message', severity: 'high', match: '' }];
  } else {
    issues = ruleCheck(text);
    if (llm.isAvailable()) {
      try {
        // The unfilled sender-name slot is not a tone problem (sending is blocked separately until it is filled).
        const extra = await llm.reviewSafety(fillPlaceholders(text, { sender_name: 'Alex' }));
        issues = issues.concat(extra);
        reviewedBy = 'rules+llm';
      } catch (e) {
        console.warn('LLM safety review unavailable, rules only:', e.message);
      }
    }
  }
  let severity = 'none';
  for (const i of issues) if (RANK[i.severity] > RANK[severity]) severity = i.severity;
  const result = RANK[severity] >= RANK.medium ? 'FAIL' : 'PASS';
  const cats = [...new Set(issues.map((i) => i.category))];
  const explanation = issues.length
    ? `${result === 'FAIL' ? 'Blocked' : 'Warning'}: found ${cats.join(', ')}.`
    : 'No safety issues found by the automated checks (a human review is still required).';
  const suggestion = cats.length ? cats.map((c) => SUGGESTIONS[c] || 'Rewrite this part in a neutral, factual tone.').join(' ') : '';
  return { result, severity, issues, explanation, suggestion, reviewed_by: reviewedBy };
}

module.exports = { validateMessage, ruleCheck };
