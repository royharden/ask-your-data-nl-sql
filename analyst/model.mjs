// Small exemplar-based semantic parser. Each nearest neighbour votes for
// one SQL fragment. No question text is interpolated into the generated SQL.
const measures = [
  ['revenue sales income receipts', 'SUM(cents) AS total'],
  ['total value sum worth', 'SUM(cents) AS total'],
  ['count number many quantity', 'COUNT(*) AS total'],
  ['largest maximum highest biggest', 'MAX(cents) AS total'],
  ['list amounts values', 'cents'],
];
const filters = [
  ['paid revenue sales income receipts', " WHERE status = 'paid'"],
  ['pending outstanding', " WHERE status = 'pending'"],
  ['cancelled void', " WHERE status = 'cancelled'"],
];

function predict(words, examples) {
  let score = 0, best = null;
  for (const [text, fragment] of examples) {
    const sample = new Set(text.split(' '));
    const shared = [...sample].filter(w => words.has(w)).length;
    const cosine = shared / Math.sqrt(sample.size * words.size);
    if (cosine > score) {
      best = fragment;
      score = cosine;
    }
  }
  return best;
}

const vocabulary = new Set([
  ...measures, ...filters,
  ['what is our the are there of all by region break down show orders order how please give me for'],
].flatMap(([text]) => text.split(' ')));

function matches(words, examples) {
  return examples.filter(([text]) => text.split(' ').some(w => words.has(w))).length;
}

export function generate(question) {
  const text = question.toLowerCase().trim();
  if (!/^[a-z ]+\??$/.test(text)) return null;
  const words = new Set(text.match(/[a-z]+/g));
  if ([...words].some(w => !vocabulary.has(w)) ||
      ![...words].some(w => /^(orders?|sales|revenue|income|receipts)$/.test(w)) ||
      matches(words, filters) > 1) return null;
  const group = words.has('region');
  if (group !== /\bby +region\b/.test(text) || (words.has('by') && !group)) return null;

  // Revenue implies paid. It can also be the object of a sum request.
  // "order value" describes the field when asking for a maximum.
  const intent = new Set(words);
  if (/\btotal +number +of\b/.test(text)) intent.delete('total');
  if (matches(words, [measures[3]]) && words.has('order')) intent.delete('value');
  if (matches(intent, [measures[0]]) && matches(intent, [measures[1]]))
    for (const term of measures[1][0].split(' ')) intent.delete(term);
  if (matches(intent, measures) !== 1) return null;
  const measure = predict(intent, measures);
  const where = predict(words, filters) ?? '';
  if (group && measure === 'cents') return null;
  const order = group ? ' GROUP BY region ORDER BY region' :
      measure === 'cents' ? ' ORDER BY cents' : '';
  return 'SELECT ' + (group ? 'region, ' : '') + measure + ' FROM orders' + where + order + ' LIMIT 10';
}
