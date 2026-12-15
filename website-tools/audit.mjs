// Product website regression audit. No network requests; Node standard library only.
import {readFileSync,readdirSync} from "node:fs";
import {createHash} from "node:crypto";
import {Script} from "node:vm";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
function scan(html){
 const scriptRx=/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
 const scripts=[...html.matchAll(scriptRx)].map(m=>({attrs:m[1],body:m[2],source:m[1].match(/\bdata-gkl-source="([^"]+)"/)?.[1]||null}));
 const markup=html.replace(scriptRx,"").replace(/<!--[\s\S]*?-->/g,"");
 const tags=[...markup.matchAll(/<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)].map(m=>{
 const attrs={}; for(const a of m[2].matchAll(/(?:^|\s)([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))attrs[a[1].toLowerCase()]=a[2]??a[3]??a[4]??"";
 return {name:m[1].toLowerCase(),attrs};
 });
 const ids=tags.map(t=>t.attrs.id).filter(Boolean);
 const refs=[];for(const t of tags)for(const attr of ["href","src","poster","data-src","data-image","data-poster","action"]){if(t.attrs[attr])refs.push({tag:t.name,attr,url:t.attrs[attr]});}
 for(const s of scripts){const src=s.attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];if(src)refs.push({tag:"script",attr:"src",url:src});}
 const unique=a=>[...new Set(a)].sort();
 const studio=/^https:\/\/greenkappalabs\.art(?:\/|$)/;
 const isExternal=u=>/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(u);
 return {scripts,ids,sections:tags.filter(t=>t.name==="section").length,refs,duplicates:unique(ids.filter((id,i)=>ids.indexOf(id)!==i)),canonical:tags.find(t=>t.name==="link"&&t.attrs.rel==="canonical")?.attrs.href||null,studioMarkupUrls:unique(refs.map(r=>r.url).filter(v=>studio.test(v))),studioLiteralCandidates:unique(scripts.flatMap(s=>[...s.body.matchAll(/https:\/\/greenkappalabs\.art\/[A-Za-z0-9_./-]+/g)].map(m=>m[0]))),externalStyles:unique(tags.filter(t=>t.name==="link"&&t.attrs.rel==="stylesheet"&&isExternal(t.attrs.href||"")).map(t=>t.attrs.href)),scriptSources:unique(scripts.map(s=>s.source).filter(Boolean)),localRefs:unique(refs.map(r=>r.url).filter(v=>!isExternal(v)&&!v.startsWith("#"))),externalHosts:unique(refs.map(r=>r.url.match(/^https?:\/\/([^/]+)/i)?.[1]).filter(Boolean))};
}

function audit(pages,files,config,parseScript){
 const errors=[], reports={};
 for(const [path,html] of Object.entries(pages)){
 const s=scan(html);reports[path]={sections:s.sections,scripts:s.scripts.length,ids:s.ids.length,refs:s.refs.length};
 if(s.duplicates.length)errors.push(path+": duplicate ids "+s.duplicates.join(", "));
 if(!/<html\b[^>]*\blang=["'][^"']+["']/i.test(html)||!/<title>[^<]+<\/title>/i.test(html))errors.push(path+": missing language or title");
 if(path==="index.html"){
 if(s.canonical!=="https://"+config.domain+"/")errors.push(path+": canonical mismatch");
 if(s.sections!==config.sections||s.scripts.length!==config.scripts)errors.push(path+": section/script baseline mismatch");
 if(!s.scriptSources.includes("assets/motion/arrival/arrival.js"))errors.push(path+": arrival controller missing");
 }
 if(path==="start/index.html"&&s.canonical!=="https://"+config.domain+"/start/")errors.push(path+": canonical mismatch");
 if(path==="404.html"&&!/<meta\s+name="robots"\s+content="noindex"/i.test(html))errors.push(path+": noindex missing");
 for(const script of s.scripts)try{parseScript(script);}catch(e){errors.push(path+": script syntax "+(script.source||"inline")+": "+String(e));}
 for(const r of s.refs){
 const value=r.url;if(/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value))continue;
 const cut=value.indexOf("#"),frag=cut<0?"":value.slice(cut+1),urlPath=(cut<0?value:value.slice(0,cut)).split("?")[0];let target=path;
 if(urlPath){const parts=urlPath.startsWith("/")?[]:path.split("/").slice(0,-1);let bad=false;for(const bit of urlPath.split("/")){if(!bit||bit===".")continue;if(bit===".."){if(!parts.length){bad=true;break;}parts.pop();}else parts.push(bit);}if(bad){errors.push(path+": out-of-root link "+value);continue;}target=parts.join("/");if(!target||urlPath.endsWith("/"))target+=(target?"/":"")+"index.html";}
 if(!files.has(target)){errors.push(path+": unresolved local target "+value+" -> "+target);continue;}
 if(frag&&pages[target]){let id;try{id=decodeURIComponent(frag);}catch{errors.push(path+": malformed fragment "+value);continue;}if(!scan(pages[target]).ids.includes(id))errors.push(path+": unresolved fragment "+value);}
 }
 }
 return {errors:[...new Set(errors)],reports};
}


function inspectCss(css){
 const clean=css.replace(/\/\*[\s\S]*?\*\//g,"");
 return [...clean.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi)].map(m=>(m.slice(1).find(x=>x!==undefined)||"").trim()).filter(x=>x&&!/^(?:data:|#)/i.test(x));
}
// Deliberately lexical resolver for literal repository references, not an HTTP client.
function resolveRef(raw,path,domain){
 let value=raw.trim(),same=value.match(/^(?:https:)?\/\/([^/?#]+)([\s\S]*)$/i);
 if(same){if(same[1].toLowerCase()!==domain.toLowerCase())return {external:value};value=same[2]||"/";}
 else if(/^[a-z][a-z0-9+.-]*:/i.test(value))return {external:value};
 let split=value.indexOf("#"),fragment=split<0?"":value.slice(split+1);
 let urlPath=(split<0?value:value.slice(0,split)).split("?")[0];
 try{fragment=decodeURIComponent(fragment);urlPath=decodeURIComponent(urlPath);}catch{return {invalid:true};}
 if(!urlPath)return {file:path,fragment};
 const parts=urlPath.startsWith("/")?[]:path.split("/").slice(0,-1);
 for(const part of urlPath.split("/")){if(!part||part===".")continue;if(part===".."){if(!parts.length)return {invalid:true};parts.pop();}else parts.push(part);}
 let file=parts.join("/");
 if(!file||urlPath.endsWith("/"))file+=(file?"/":"")+"index.html";
 return {file,fragment};
}
function expandedAudit(pages,styles,files,config,required,parseScript){
 const result=audit(pages,files,config,parseScript);
 const add=x=>result.errors.push(x);
 const deps={};
 for(const p of required)if(!files.has(p))add("Missing required page: "+p);
 const scans=Object.fromEntries(Object.entries(pages).map(([p,h])=>[p,scan(h)]));
 for(const [p,s] of Object.entries(scans)){
 if(p.endsWith("/index.html")&&s.canonical!=="https://"+config.domain+"/"+p.slice(0,-10))add(p+": canonical mismatch");
 for(const r of s.refs){
 if(!/^(?:https:)?\/\//i.test(r.url))continue;
 const dest=resolveRef(r.url,p,config.domain);
 if(dest.invalid){add(p+": invalid same-origin URL "+r.url);continue;}
 if(dest.file&&!files.has(dest.file))add(p+": unresolved absolute same-origin target "+dest.file);
 if(dest.file&&dest.fragment&&scans[dest.file]&&!scans[dest.file].ids.includes(dest.fragment))add(p+": unresolved same-origin fragment "+r.url);
 }
 const studio=r=>/^https:\/\/greenkappalabs\.art(?:\/|$)/.test(r.url);
 deps[p]={studioNavigation:[...new Set(s.refs.filter(r=>r.tag==="a"&&r.attr==="href"&&studio(r)).map(r=>r.url))].sort(),studioResources:[...new Set(s.refs.filter(r=>!(r.tag==="a"&&r.attr==="href")&&studio(r)).map(r=>r.url))].sort(),externalStyles:s.externalStyles,inlineScriptLiteralCandidates:s.studioLiteralCandidates};
 }
 const cssDeps={},cssSources={...styles};
 for(const [p,html] of Object.entries(pages)){
 const inline=[...html.replace(/<script\b[\s\S]*?<\/script>/gi,"").matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(m=>m[1]).join("\n");
 if(inline)cssSources[p]=inline;
 }
 for(const [p,css] of Object.entries(cssSources)){
 cssDeps[p]=[];
 for(const raw of [...new Set(inspectCss(css))].sort()){
 const dest=resolveRef(raw,p,config.domain);
 if(dest.invalid){add(p+": invalid CSS URL "+raw);continue;}
 if(dest.file&&!files.has(dest.file))add(p+": missing CSS resource "+raw+" -> "+dest.file);
 cssDeps[p].push({reference:raw,...dest});
 }
 }
 result.errors=[...new Set(result.errors)];
 return {...result,dependencies:{pages:deps,css:cssDeps}};
}
function fixtureAudit(expanded,parseScript){
 const cfg={domain:"fixture.invalid",sections:1,scripts:1};
 const pages={"index.html":'<html lang="en"><title>Fixture</title><link rel="canonical" href="https://fixture.invalid/"><section id="target"></section><script data-gkl-source="assets/motion/arrival/arrival.js"></script><a href="https://fixture.invalid/#target">Good</a></html>'};
 const files=new Set(["index.html","style.css","image.png"]);
 const ok=expanded(pages,{"style.css":"a{background:url(image.png)}"},files,cfg,["index.html"],parseScript);
 if(ok.errors.length)throw Error("Positive fixture failed "+JSON.stringify(ok.errors));
 const bad=expanded({"index.html":pages["index.html"].replace("#target","/missing/")},{"style.css":"a{background:url(missing.png)}"},files,cfg,["index.html","missing/index.html"],parseScript);
 for(const expected of ["unresolved absolute same-origin target","missing CSS resource","Missing required page"])if(!bad.errors.some(x=>x.includes(expected)))throw Error("Negative fixture failed: "+expected);
 return {positive:true,negative:3};
}

const root=fileURLToPath(new URL("../docs/",import.meta.url));
const baseline=JSON.parse(readFileSync(new URL("./baseline.json",import.meta.url),"utf8"));
function walk(dir,prefix=""){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name),prefix+e.name+"/"):e.isFile()?[prefix+e.name]:[]);}
const files=new Set(walk(root));
const required=JSON.parse(readFileSync(new URL("./dependencies.json",import.meta.url),"utf8")).requiredPages;
const paths=[...files].filter(p=>p.endsWith(".html")).sort();
const styles=Object.fromEntries([...files].filter(p=>p.endsWith(".css")).map(p=>[p,readFileSync(resolve(root,p),"utf8")]));
const pages=Object.fromEntries(paths.map(p=>[p,readFileSync(resolve(root,p),"utf8")]));
const bytes=readFileSync(resolve(root,"index.html"));
const blob=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
const report=expandedAudit(pages,styles,files,baseline,required,s=>{if(/application\/ld\+json/.test(s.attrs))JSON.parse(s.body);else if(!/\bsrc\s*=/.test(s.attrs))new Script(s.body);});
if(blob!==baseline.homepageBlob)report.errors.push("Homepage changed: expected "+baseline.homepageBlob+"; actual "+blob+". Review the change and explicitly update the baseline only if authorized.");
const actual=scan(pages["index.html"]);
for(const field of ["studioMarkupUrls","studioLiteralCandidates","externalStyles","scriptSources","localRefs"]){if(JSON.stringify(actual[field])!==JSON.stringify(baseline.inventory[field]))report.errors.push("Inventory drift: "+field);}
for(const [p,h] of Object.entries(pages)){if(!h.includes('class="gkl-studio-home" href="https://greenkappalabs.art/"')||!h.includes('rel="icon" href="/favicon.svg"'))report.errors.push(p+": missing studio endorsement or product favicon");}
const fixtures=fixtureAudit(expandedAudit,s=>new Script(s.body));
console.log(JSON.stringify({homepageBlob:blob,fixtures,...report},null,2));
if(report.errors.length)process.exitCode=1;
