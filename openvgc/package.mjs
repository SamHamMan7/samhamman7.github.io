// Build the self-contained practice pack from the three CPU exports.
// Each piece must fit the site's offline cache even on small hosts.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const src = process.argv[2];
const out = fileURLToPath(new URL('../web/openvgc/model/', import.meta.url));
const hash = v => createHash('sha256').update(v).digest('hex');
const expected = JSON.parse(fs.readFileSync(join(src,'openvgc-manifest.json')));
assert.equal(expected.checkpoint_sha256,'e7bea4a0ab1affea2b4f6ea2fb1961fbfc1f9ec4a1a1981184e9f9b2538d8af1');
assert.equal(expected.obs_version,6);
const manifest = {release:'0.3.1',obs:expected.obs_version,source:expected.checkpoint_sha256,graphs:{}};
fs.mkdirSync(out,{recursive:true});
for(const key of ['encode','slot1','bring-value']){
  const name = 'openvgc-'+key+'.onnx';
  const source = fs.readFileSync(join(src,name));
  const sha256 = hash(source);
  assert.equal(sha256,key==='bring-value'?'7dc889f51e8e9c26eb51e6657f31697fc7c31153370096b5fd4e793d0661a2c9':expected.files[name].sha256);
  const size = 16*1024*1024;
  const pieces = [];
  for(let start=0;start<source.length;start+=size){
    const file = key+'-'+sha256.slice(0,12)+'-'+pieces.length+'.bin';
    fs.writeFileSync(join(out,file),source.subarray(start,start+size));
    pieces.push(file);
  }
  manifest.graphs[key]={sha256,bytes:source.length,pieces};
}
fs.writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
