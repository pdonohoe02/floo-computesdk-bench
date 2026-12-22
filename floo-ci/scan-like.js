const {DatabaseSync}=require('node:sqlite');const fs=require('fs');
const P=process.env.DB||'/tmp/l.db';const fresh=!fs.existsSync(P);const db=new DatabaseSync(P);
db.exec('PRAGMA journal_mode=WAL');db.exec('PRAGMA synchronous=NORMAL');db.exec('PRAGMA cache_size=-'+(process.env.CACHE||8000));
if(process.env.MMAP)db.exec('PRAGMA mmap_size=1000000000');
if(fresh){db.exec(`CREATE TABLE bench (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,value REAL,data TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);db.exec('CREATE INDEX a ON bench(name)');db.exec('CREATE INDEX b ON bench(value)');
const s=db.prepare('INSERT INTO bench (name,value,data) VALUES (?,?,?)');let x=42;const r=()=>(x=(x*1664525+1013904223)>>>0)/2**32;const d=()=>{let o='';for(let i=0;i<50;i++)o+='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(r()*62)];return o};
db.exec('BEGIN');for(let i=0;i<50000;i++)s.run('item_'+i,r()*1000,d());for(let i=0;i<200000;i++)s.run('batch_'+i,r()*1000,d());db.exec('COMMIT');}
const q=db.prepare('SELECT * FROM bench WHERE name LIKE ? LIMIT 50');
for(let k=0;k<3;k++){const c=process.cpuUsage(),t=process.hrtime.bigint();for(let i=600;i<700;i++)q.all('item_'+i+'%');
const w=Number(process.hrtime.bigint()-t)/1e6,e=process.cpuUsage(c);console.log(process.env.L||'',`wall=${w|0} user=${e.user/1000|0} sys=${e.system/1000|0}`)}
