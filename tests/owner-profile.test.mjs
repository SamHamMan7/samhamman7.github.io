import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/profile.js', import.meta.url), 'utf8');
const storage = initial => {
  const entries = new Map(Object.entries(initial ?? {}));
  return {getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key)};
};

function profile(kind, initial, session = {}) {
  const context = {
    SiteGate: {status: () => ({kind})},
    localStorage: storage(initial),
    sessionStorage: storage(session),
    document: {documentElement: {classList: {add() {}}, dataset: {}}, readyState: 'loading', addEventListener() {}, getElementById: () => null},
  };
  context.window = context;
  vm.runInNewContext(source, context);
  return context;
}

test('a verified owner in a new browser opens the original storage namespace without setup', () => {
  const browser = profile('owner');
  assert.equal(browser.Profile.locked, false);
  assert.equal(browser.Profile.isOwner, true);
  assert.equal(browser.Profile.key('dash-tasks'), 'dash-tasks');
  assert.equal(browser.localStorage.getItem('profiles'), null, 'a blank school browser must not look dirty to sync');
});

test('verified owner uses existing settings and data even without the second profile login', () => {
  const browser = profile('owner', {profiles: JSON.stringify([{id: '', name: 'Existing', accent: 'mint', classes: true}]),
    'dash-tasks': '[{"text":"Existing task"}]', 'profile-active': '"guest"'});
  assert.equal(browser.Profile.me.name, 'Existing');
  assert.equal(browser.localStorage.getItem(browser.Profile.key('dash-tasks')), '[{"text":"Existing task"}]');
});

test('an invite on a browser that already has owner settings cannot open the owner dashboard', () => {
  const browser = profile('invite', {profiles: JSON.stringify([{id: '', name: 'Existing', lock: {hash: 'old'}}]),
    'dash-tasks': '[{"text":"Private"}]'}, {'signed-in:': 'old'});
  assert.equal(browser.Profile.isOwner, false);
  assert.equal(browser.Profile.locked, true);
  assert.equal(browser.Profile.key('dash-tasks'), 'locked:dash-tasks');
});
