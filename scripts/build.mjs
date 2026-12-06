import {build} from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
const out="web-dist";
await fs.rm(out,{recursive:true,force:true});
await fs.mkdir(out,{recursive:true});
await fs.cp("frontend/public",out,{recursive:true});
await fs.rm(path.join(out,"assets"),{recursive:true,force:true});
await build({entryPoints:{studio:"frontend/src/main.jsx"},outdir:out+"/assets",bundle:true,format:"esm",splitting:true,entryNames:"[name]",chunkNames:"chunk-[hash]",minify:true,target:["es2022"],jsx:"automatic",external:["/media/*"],legalComments:"eof",define:{"process.env.NODE_ENV":'"production"'}});
if(!process.argv.includes("--web")){
 const types={".js":"text/javascript; charset=utf-8",".mjs":"text/javascript",".css":"text/css; charset=utf-8",".html":"text/html; charset=utf-8",".webp":"image/webp",".woff2":"font/woff2",".txt":"text/plain",".svg":"image/svg+xml"};
 const assets={};async function walk(folder){for(const e of await fs.readdir(folder,{withFileTypes:true})){const full=path.join(folder,e.name),name="/"+path.relative(out,full).split(path.sep).join("/");if(name.startsWith("/vision/vendor"))continue;if(e.isDirectory())await walk(full);else assets[name]=[types[path.extname(name)]||"application/octet-stream",(await fs.readFile(full)).toString("base64")];}}
 await walk(out);await fs.writeFile("hosted/assets.generated.mjs","export default "+JSON.stringify(assets)+";");
 await fs.mkdir("dist/server",{recursive:true});await build({entryPoints:["hosted/worker.mjs"],outfile:"dist/server/index.js",bundle:true,format:"esm",platform:"browser",target:"es2022",minify:true,legalComments:"none"});
 await fs.mkdir("dist/client/vision",{recursive:true});await fs.cp(out+"/vision/vendor","dist/client/vision/vendor",{recursive:true});
}
console.log("Cuepoint build ready.");

