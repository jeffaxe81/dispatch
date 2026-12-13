import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAllDocuments } from 'yaml';
const read = name => readFileSync(new URL('../'+name, import.meta.url),'utf8');
const manifest = JSON.parse(read('package.json'));
const lock = parseAllDocuments(read('pnpm-lock.yaml')).at(-1).toJS();
function verify(p,l) {
  assert.equal(p.engines?.node, '>=24');
  assert.equal(String(l.lockfileVersion),'9.0'); assert.match(p.packageManager,/^pnpm@10\\.4\\.1(?:\\+|$)/); const root = l.importers['.'];
  for (const group of ['dependencies','devDependencies','optionalDependencies']) {
    const actual = Object.fromEntries(Object.entries(root[group] ?? {}).map(([name,entry])=>[name,entry.specifier]));
    assert.deepEqual(actual,p[group] ?? {},group);
  }
}
test('manifest matches root lockfile dependency declarations',()=>verify(manifest,lock));
test('rejects changed dependency range',()=>{
  const changed=structuredClone(manifest);
  const name=Object.keys(changed.dependencies)[0];
  changed.dependencies[name]='0.0.0';
  assert.throws(()=>verify(changed,lock));
});
test('rejects removed dependency',()=>{
  const changed=structuredClone(manifest);
  delete changed.dependencies[Object.keys(changed.dependencies)[0]];
  assert.throws(()=>verify(changed,lock));
});
test('rejects missing runtime requirement',()=>{
  const changed=structuredClone(manifest);
  delete changed.engines;
  assert.throws(()=>verify(changed,lock));
});
