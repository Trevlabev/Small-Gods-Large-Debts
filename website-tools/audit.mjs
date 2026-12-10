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

const root=fileURLToPath(new URL("../docs/",import.meta.url));
const baseline=JSON.parse(readFileSync(new URL("./baseline.json",import.meta.url),"utf8"));
function walk(dir,prefix=""){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name),prefix+e.name+"/"):e.isFile()?[prefix+e.name]:[]);}
const files=new Set(walk(root));
const paths=["index.html","start/index.html","404.html"];
const pages=Object.fromEntries(paths.map(p=>[p,readFileSync(resolve(root,p),"utf8")]));
const bytes=readFileSync(resolve(root,"index.html"));
const blob=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
const report=audit(pages,files,baseline,s=>{if(/application\/ld\+json/.test(s.attrs))JSON.parse(s.body);else if(!/\bsrc\s*=/.test(s.attrs))new Script(s.body);});
if(blob!==baseline.homepageBlob)report.errors.push("Homepage changed: expected "+baseline.homepageBlob+"; actual "+blob+". Review the change and explicitly update the baseline only if authorized.");
const actual=scan(pages["index.html"]);
for(const field of ["studioMarkupUrls","studioLiteralCandidates","externalStyles","scriptSources","localRefs"]){if(JSON.stringify(actual[field])!==JSON.stringify(baseline.inventory[field]))report.errors.push("Inventory drift: "+field);}
console.log(JSON.stringify({homepageBlob:blob,...report},null,2));
if(report.errors.length)process.exitCode=1;
