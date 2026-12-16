import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const root=path.resolve('dist'),hash=b=>createHash('sha256').update(b).digest('hex');
const file=url=>{const p=path.resolve(root,'.'+url);assert(p.startsWith(root+path.sep),'Pack path escaped dist');return fs.readFileSync(p)};
const manifest=JSON.parse(file('/offline-manifest.json'));
const packs=manifest.packs.map(p=>{const bytes=file(p.url);assert.equal(bytes.length,p.bytes);assert.equal(hash(bytes),p.sha256);return bytes});
for(const [url,e]of Object.entries(manifest.files)){
 assert(Number.isInteger(e.pack)&&e.pack>=0&&e.pack<packs.length);assert(Number.isInteger(e.offset)&&e.offset>=0&&Number.isInteger(e.bytes)&&e.bytes>=0);assert(e.offset+e.bytes<=packs[e.pack].length);
 assert(file(url).equals(packs[e.pack].subarray(e.offset,e.offset+e.bytes)),url+': offline bytes differ');
}
const release=JSON.parse(fs.readFileSync('bot-updates/current.json'));
for(const [name,expected]of Object.entries(release.expectedWorkers))assert.equal(hash(file('/'+name)),expected);
assert.equal(hash(file('/champions.worker.js')),release.championsWorker.sha256);
const models=JSON.parse(file('/openvgc/model/manifest.json'));
assert.equal(models.source,release.botUpdate.championsCheckpoint);
for(const graph of Object.values(models.graphs)){
 const sha=createHash('sha256');
 for(const name of graph.pieces){
  const url='/openvgc/model/'+name;
  assert(manifest.files[url]);
  sha.update(file(url));
 }
 assert.equal(sha.digest('hex'),graph.sha256);
}
for(const name of ['engine/vgc_engine_bg.wasm','ort/ort-wasm-simd-threaded.wasm','ort/ort-wasm-simd-threaded.mjs','ort/ort.wasm.min.mjs','practice.js']){
 const {type}=manifest.files['/openvgc/'+name];
 assert(type.startsWith(name.endsWith('.wasm')?'application/wasm':'text/javascript'));
}
const aliases=JSON.parse(file('/static-sprite-aliases.json'));
for(const e of aliases.entries){assert(file(e.path).equals(file(e.source)));assert.equal(hash(file(e.path)),e.sha256)}
// Teambuilder data and sprites rebuilt for Reg M-D: bytes must match the recorded build.
const clientData=JSON.parse(fs.readFileSync('bot-updates/client-data.json'));
for(const [url,expected]of Object.entries(clientData.files)){assert(manifest.files[url],url+': missing from offline packs');assert.equal(hash(file(url)),expected,url+': client data differs from the recorded build')}
for(const e of clientData.sprites){assert(manifest.files[e.path],e.path+': missing from offline packs');assert.equal(hash(file(e.path)),e.sha256,e.path)}
console.log(JSON.stringify({version:manifest.version,verifiedFiles:Object.keys(manifest.files).length,packs:packs.length,bytes:manifest.totalBytes,workerFingerprints:4,neuralGraphs:Object.keys(models.graphs).length,staticSpriteAliases:aliases.entries.length,clientDataFiles:Object.keys(clientData.files).length,clientDataSprites:clientData.sprites.length}));
