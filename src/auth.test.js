import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenPathForAccount } from './auth.js';

test('tokenPathForAccount gives one token file per account', () => {
  assert.equal(tokenPathForAccount('personal'), 'token.personal.json');
  assert.equal(tokenPathForAccount('work'), 'token.work.json');
  assert.equal(tokenPathForAccount('Side_Project-2'), 'token.Side_Project-2.json');
});

test('tokenPathForAccount rejects names that are not a plain word', () => {
  for (const bad of ['', '../x', 'a b', 'a/b', '.hidden']) {
    assert.throws(() => tokenPathForAccount(bad), /Invalid account name/);
  }
});
