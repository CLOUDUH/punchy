// Produce a standalone Dockerfile for Portainer's Upload or Web editor.
// Only explicit, public runtime sources are included. No volumes or secrets.
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {gzipSync,gunzipSync} from 'node:zlib'
import {strict as assert} from 'node:assert'
const root=new URL('../',import.meta.url)
const read=f=>readFileSync(new URL(f,root))
function inline(files){
  const contents=files.map(f=>[f,read(f).toString('utf8')])
  const blob=gzipSync(JSON.stringify(contents),{level:9}).toString('base64')
  const script="const fs=require('fs');const files=JSON.parse(require('zlib').gunzipSync(Buffer.from('"+blob+"','base64')));for(const [name,src] of files)fs.writeFileSync(name,Buffer.from(src,'utf8'))"
  for(const [name,src] of JSON.parse(gunzipSync(Buffer.from(blob,'base64')))) assert.deepEqual(read(name),Buffer.from(src,'utf8'))
  assert(script.length<60000,'exceeds single Dockerfile instruction budget')
  return 'RUN node -e "'+script+'"'
}
const output=read('Dockerfile').toString()
  .replace('COPY package.json package-lock.json ./',inline(['package.json','package-lock.json']))
  .replace('COPY *.mjs THIRD_PARTY_NOTICES ./\nCOPY public/ ./public/','RUN mkdir -p public\n'+inline([
    'server.mjs','lan.mjs','bark.mjs','digest.mjs','model.mjs','engine.mjs'
  ])+'\n'+inline([
    'sites.mjs','community.mjs','aliyun.mjs','iqiyi.mjs','dci.mjs','simulation.mjs','THIRD_PARTY_NOTICES'
  ])+'\n'+inline([
    'public/index.html','public/style.css',
    'public/app.js','public/icon.svg','public/hills.svg'
  ])+'\n'+inline([
    'public/demo.html','public/demo.js','public/demo.css'
  ]))
assert(!/^COPY /m.test(output))
const dir=new URL('dist/',root)
mkdirSync(dir,{recursive:true})
writeFileSync(new URL('Dockerfile',dir),'# Punchy single-file build for Portainer\n'+output)
writeFileSync(new URL('stack.yaml',dir),read('compose.portainer.yaml'))
