// Local preview while working on the site: web/ over dist/, no build step, 127.0.0.1 only. It leaves out the
// lock screen and the offline service worker, so it is never used for publishing.
// The committed dist/ has an older battle page; put a built dist in .preview-dist to preview the current one.
//   node preview-local.mjs [port]
import http from 'node:http';import {readFile} from 'node:fs/promises';import path from 'node:path';
import {fileURLToPath} from 'node:url';
const site=path.dirname(fileURLToPath(import.meta.url)),port=+process.argv[2]||4176,roots=['web','.preview-dist','dist'].map(d=>path.resolve(site,d));
const T={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.gif':'image/gif','.svg':'image/svg+xml','.wasm':'application/wasm','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2'};
http.createServer(async(q,r)=>{let p=decodeURIComponent(new URL(q.url,'http://x').pathname);if(p==='/')p='/index.html';
 if(p==='/gate.js'){r.writeHead(200,{'Content-Type':T['.js'],'Cache-Control':'no-store'});return r.end('// lock screen skipped in the local preview: nobody is signed in, so the Home dashboard stays empty\nwindow.SiteGate={ready:Promise.resolve(),status:()=>null,hasSigner:()=>false,signer:()=>null,invitesMade:()=>[],check:()=>null};\n');}
 if(p==='/sw.js'){r.writeHead(404);return r.end();}
 for(const root of roots){const f=path.resolve(root,'.'+p);if(!f.startsWith(root+path.sep))continue;try{const d=await readFile(f);r.writeHead(200,{'Content-Type':T[path.extname(f)]||'application/octet-stream','Cache-Control':'no-store'});return r.end(d);}catch{}}
 r.writeHead(404,{'Content-Type':'text/plain'});r.end('Not found');}).listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port));
