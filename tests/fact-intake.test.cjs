const { test } = require('node:test');
const assert = require('node:assert/strict');
const compile = require('./compile.cjs');
const { parseFactText } = compile()('fact-intake');

// All fixtures are synthetic.
test('labelled lines become sourced facts with the right kind', () => {
  const result = parseFactText('Fact: graduation | May 2028 | chat\nDocument: cgpa | 8.5 | transcript.pdf\nForm: phone | 000 | portal form\nnote: ignored', '2026-12-04T00:00:00Z');
  assert.equal(result.ok, true);
  assert.deepEqual(result.facts.map((f) => [f.key, f.value, f.source.kind, f.source.reference]), [
    ['graduation', 'May 2028', 'user', 'chat'],
    ['cgpa', '8.5', 'document', 'transcript.pdf'],
    ['phone', '000', 'form', 'portal form'],
  ]);
  assert.equal(result.facts[0].source.at, '2026-12-04T00:00:00Z');
});

test('a missing key, value or source is an error and nothing is added', () => {
  const result = parseFactText('Fact: graduation | May 2028 | chat\nFact: | x | y\nFact: a |  | y\nFact: b | v\nFact: c | v | s | extra', 't');
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 4);
  assert.match(result.errors[0], /line 2: a fact entry needs a key/);
  assert.match(result.errors[1], /line 3: "a" needs a value/);
  assert.match(result.errors[2], /line 4: "b" needs a source reference/);
  assert.match(result.errors[3], /line 5: "c" has extra fields/);
});
