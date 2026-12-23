// Programmes Node exécutés SUR LA CIBLE (`node -e`). Ils n'émettent qu'une ligne JSON.
// `pm2 jlist` contient toutes les variables d'environnement : seuls les champs listés ici quittent la cible.
const LIB = `
const fs=require('fs'),path=require('path'),cp=require('child_process');
const jlist=()=>{const o=cp.execFileSync('pm2',['jlist'],{encoding:'utf8',maxBuffer:64*1024*1024,stdio:['ignore','pipe','ignore']});
const i=o.search(/^\\[(\\{|\\])/m);return i<0?[]:JSON.parse(o.slice(i));};
const read=(f)=>{try{return fs.readFileSync(f,'utf8')}catch{return null}};
const json=(f)=>{try{return JSON.parse(read(f))}catch{return null}};
`;

export const OVERVIEW = `${LIB}
const base=process.argv[1];
const out={node:process.version,pm2:null,processes:[],apps:[],error:null};
try{out.pm2=cp.execFileSync('pm2',['-v'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().split('\\n').pop();
out.processes=jlist().map((p)=>{const e=p.pm2_env||{},m=p.monit||{};const port=Number(e.PORT||(e.env&&e.env.PORT));
return{pmId:p.pm_id,name:p.name,pid:p.pid||null,status:e.status,mode:e.exec_mode==='cluster_mode'?'cluster':'fork',cpu:m.cpu||0,memory:m.memory||0,
uptime:e.pm_uptime||null,restarts:e.restart_time||0,unstableRestarts:e.unstable_restarts||0,nodeVersion:e.node_version||null,cwd:e.pm_cwd||null,
port:Number.isInteger(port)?port:null}});}catch(err){out.error='PM2_UNAVAILABLE'}
let dirs=[];try{dirs=fs.readdirSync(base,{withFileTypes:true}).filter((d)=>d.isDirectory()&&/^[a-z0-9][a-z0-9_-]{0,39}$/.test(d.name)).map((d)=>d.name)}catch{}
for(const name of dirs.slice(0,200)){const dir=path.join(base,name);const meta=json(path.join(dir,'app.json'));if(!meta)continue;
let current=null;try{current=path.basename(fs.readlinkSync(path.join(dir,'current')))}catch{}
let releases=[];try{releases=fs.readdirSync(path.join(dir,'releases')).filter((r)=>/^\\d{8}-\\d{6}-[a-f0-9]{4}$/.test(r)).sort().reverse()}catch{}
const pkg=current?json(path.join(dir,'current','package.json')):null;
out.apps.push({name,settings:meta.settings||null,current,releases,version:(pkg&&String(pkg.version||''))||null,
scripts:Object.entries((pkg&&pkg.scripts)||{}).slice(0,100).map(([n,c])=>({name:n,command:String(c).slice(0,500)}))});}
console.log(JSON.stringify(out));`;

/** argv : nom du processus, nombre de lignes. */
export const LOGS = `${LIB}
const [name,lines]=process.argv.slice(1);
const p=jlist().filter((x)=>x.name===name);
const tail=(files)=>[...new Set(files.filter(Boolean))].map((f)=>{try{const fd=fs.openSync(f,'r'),size=fs.fstatSync(fd).size,len=Math.min(size,256*1024),b=Buffer.alloc(len);
fs.readSync(fd,b,0,len,size-len);fs.closeSync(fd);return b.toString('utf8')}catch{return''}}).join('').split('\\n').filter(Boolean).slice(-Number(lines));
console.log(JSON.stringify({found:p.length>0,out:tail(p.map((x)=>x.pm2_env.pm_out_log_path)),err:tail(p.map((x)=>x.pm2_env.pm_err_log_path))}));`;
