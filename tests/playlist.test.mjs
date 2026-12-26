import {test} from "node:test";
import assert from "node:assert/strict";
import {parsePlaylist,annotateEntries,mergeSelected,fetchGistPlaylist,GIST_RAW,fetchGithubPlaylist,GITHUB_RAW} from "../playlist.mjs";
const fixture='\uFEFF#EXTM3U\r\n#EXTINF:-1 group-title="🇻🇳| VTV"tvg-logo="https://example.org/a.png",VTV1\r\nhttps://example.org/vtv1.m3u8\r\n#EXTINF:-1 group-title="🇻🇳| HTV",HTV7\r\n# A missing URL\r\n#EXTINF:-1 group-title="HTV",HTV9\r\nhttps://example.org/htv9.m3u8\r\n#EXTINF:-1 group-title="Local",A,B\r\nhttps://example.org/local.php?id=1\r\n#EXTINF:-1 group-title="HTV",HTVC Ca Nhạc\r\nhttps://example.org/music.m3u8\r\n#EXTINF:-1 group-title="VTV",VTV1\r\nhttps://example.org/duplicate.m3u8\r\n#EXTINF:-1 group-title="VTV",Unsupported\r\nrtmp://example.org/live\r\n';
test("Gist syntax, BOM/CRLF, missing URL, music, duplicate, non-HTTP",()=>{
  const r=parsePlaylist(fixture,{gist:true});assert.equal(r.total,7);assert.equal(r.entries.length,3);assert.equal(r.entries[0].group,"VTV");assert.equal(r.entries[2].name,"A,B");
  assert.deepEqual(r.skipped,{missingUrl:1,unsupported:1,duplicate:1,music:1,drm:0});
});
test("reject HLS media/master manifest and invalid file",()=>{
  assert.throws(()=>parsePlaylist("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nsegment.ts"),/manifest/);
  assert.throws(()=>parsePlaylist("<html>"),/EXTM3U/);
});
test("merge fills only empty channels, preserves existing configured sources",()=>{
  const r=parsePlaylist(fixture,{gist:true});const old=[{id:"one",name:"VTV1",source:"",kind:"url"},{id:"two",name:"HTV9",source:"https://example.net/my-authorized-source.m3u8",kind:"url"}];
  assert.deepEqual(annotateEntries(r.entries,old).map(e=>e.action),["fill","skip","add"]);
  const merged=mergeSelected(old,r.entries,r.entries.map(e=>e.id),(p,existing)=>({id:existing.id||"new",...p}),{origin:"fixture"});
  assert.equal(merged.filled,1);assert.equal(merged.added,1);assert.equal(merged.skipped,1);
  assert.equal(merged.channels[0].id,"one");assert.equal(merged.channels[1].source,old[1].source);
});
test("fixed Gist fetch follows allowed raw redirect without fetching media",async()=>{
  let calls=[];
  const out=await fetchGistPlaylist(async(url,opts)=>{
    calls.push(url);assert.equal(opts.redirect,"manual");
    if(calls.length===1)return new Response(null,{status:302,headers:{Location:"https://gist.githubusercontent.com/quanghuyhh/3caf2d5809d12fe932f7ca30db51d6f8/raw/test/tv.m3u8"}});
    return new Response(fixture,{status:200});
  });
  assert.equal(out.replace(/^\uFEFF/,""),fixture.replace(/^\uFEFF/,""));assert.equal(calls[0],GIST_RAW);assert.equal(calls.length,2);
  await assert.rejects(()=>fetchGistPlaylist(async()=>new Response(null,{status:302,headers:{Location:"https://example.org/media.m3u8"}})),/redirect/);
});

test("new public source skips DRM-labelled URLs and music-only channels",()=>{
  const raw="#EXTM3U\n#EXTINF:-1 group-title=\"News\",TV One\nhttps://example.org/news.m3u8\n#EXTINF:-1,TV Two\nhttps://drm.example.org/news.m3u8\n#EXTINF:-1 group-title=\"Music\",Music One\nhttps://example.org/music.m3u8";
  const r=parsePlaylist(raw,{publicSource:true});assert.equal(r.total,3);assert.equal(r.entries.length,1);assert.equal(r.skipped.drm,1);assert.equal(r.skipped.music,1);
});
test("GitHub refresh fetches fixed text resource only",async()=>{
  let calls=0;const text=await fetchGithubPlaylist(async(url,opts)=>{calls++;assert.equal(url,GITHUB_RAW);assert.equal(opts.redirect,"error");return new Response("#EXTM3U",{status:200});});assert.equal(calls,1);assert.equal(text,"#EXTM3U");
});
test("opt-in replace updates imported URL but leaves manually configured channel alone",()=>{
  const entries=[{id:"1",name:"VTV1",group:"VTV",source:"https://example.org/new.m3u8"},{id:"2",name:"VTV2",group:"VTV",source:"https://example.org/new2.m3u8"}];
  const old=[{id:"a",name:"VTV1",kind:"url",source:"https://example.org/old.m3u8",importedFrom:"m3u"},{id:"b",name:"VTV2",kind:"url",source:"https://example.org/manual.m3u8"}];
  assert.deepEqual(annotateEntries(entries,old).map(e=>e.action),["skip","skip"]);
  assert.deepEqual(annotateEntries(entries,old,{replaceImported:true}).map(e=>e.action),["update","skip"]);
  const m=mergeSelected(old,entries,["1","2"],(p,e)=>({id:e.id,...p}),{replaceImported:true,origin:"new"});assert.equal(m.updated,1);assert.equal(m.skipped,1);assert.equal(m.channels[0].id,"a");assert.equal(m.channels[0].source,entries[0].source);assert.equal(m.channels[1].source,old[1].source);
});


test("user-provided URLs with a DRM label are retained as metadata, not fetched",()=>{
  const raw="#EXTM3U\n#EXTINF:-1 group-title=\"VTV\",Example\nhttps://drm.example.test/live.m3u8";
  const r=parsePlaylist(raw);assert.equal(r.entries.length,1);assert.equal(r.entries[0].drmSuspected,true);
  assert.equal(r.entries[0].source,"https://drm.example.test/live.m3u8");
});
