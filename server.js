const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const DB_FILE = path.join(DATA_DIR, 'medigrid.json');
const sessions = new Map();
const publicDir = path.join(__dirname, 'public');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [salt, expected] = String(stored || '').split(':');
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const target = Buffer.from(expected, 'hex');
  return target.length === actual.length && crypto.timingSafeEqual(actual, target);
}
function seed() {
  const adminPassword = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
  const accounts = [
    ['citygeneral', 'h1', 'HOSPITAL_CITYGENERAL_PASSWORD'],
    ['sunrise', 'h2', 'HOSPITAL_SUNRISE_PASSWORD'],
    ['lifecare', 'h3', 'HOSPITAL_LIFECARE_PASSWORD'],
    ['greencross', 'h4', 'HOSPITAL_GREENCROSS_PASSWORD']
  ];
  if (process.env.NODE_ENV === 'production' && (!process.env.ADMIN_PASSWORD || accounts.some(([, , key]) => !process.env[key]))) {
    throw new Error('Production startup requires ADMIN_PASSWORD and a unique password for each seeded hospital account.');
  }
  return {
    hospitals: [
      { id: 'h1', name: 'City General Hospital', address: 'Central district', latitude: 17.988, longitude: 79.535, generalBeds: 42, icuBeds: 6, emergencyBeds: 4, phone: '+1 555 0101' },
      { id: 'h2', name: 'Sunrise Multispeciality', address: 'East district', latitude: 17.965, longitude: 79.542, generalBeds: 18, icuBeds: 3, emergencyBeds: 2, phone: '+1 555 0102' },
      { id: 'h3', name: 'LifeCare Trauma Centre', address: 'North district', latitude: 18.005, longitude: 79.510, generalBeds: 27, icuBeds: 9, emergencyBeds: 5, phone: '+1 555 0103' },
      { id: 'h4', name: 'Green Cross Hospital', address: 'West district', latitude: 17.945, longitude: 79.495, generalBeds: 11, icuBeds: 0, emergencyBeds: 0, phone: '+1 555 0104' }
    ],
    cases: [
      { id: 'c1', patientName: 'Ravi K.', emergency: 'Cardiac emergency', bedType: 'icu', status: 'Waiting', createdAt: new Date().toISOString(), hospitalId: null },
      { id: 'c2', patientName: 'Anita S.', emergency: 'Road accident', bedType: 'icu', status: 'Waiting', createdAt: new Date().toISOString(), hospitalId: null },
      { id: 'c3', patientName: 'Imran M.', emergency: 'Fracture', bedType: 'general', status: 'Waiting', createdAt: new Date().toISOString(), hospitalId: null }
    ],
    users: [
      { id: 'u1', username: process.env.ADMIN_USER || 'admin', passwordHash: hashPassword(adminPassword), role: 'admin' },
      ...accounts.map(([username, hospitalId, key], index) => ({ id: `u${index + 2}`, username, passwordHash: hashPassword(process.env[key] || 'Hospital123!'), role: 'hospital', hospitalId }))
    ]
  };
}
fs.mkdirSync(DATA_DIR, { recursive: true });
let db;
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
catch { db = seed(); save(); }
for (const h of db.hospitals) if (h.emergencyBeds === undefined) h.emergencyBeds = 0;
if (!db.users.some(u => u.role === 'hospital')) {
  const accounts=[['citygeneral','h1','HOSPITAL_CITYGENERAL_PASSWORD'],['sunrise','h2','HOSPITAL_SUNRISE_PASSWORD'],['lifecare','h3','HOSPITAL_LIFECARE_PASSWORD'],['greencross','h4','HOSPITAL_GREENCROSS_PASSWORD']];
  if (process.env.NODE_ENV === 'production' && accounts.some(([, , key]) => !process.env[key])) throw new Error('Production startup requires a unique password for each seeded hospital account.');
  for (const [username,hospitalId,key] of accounts) db.users.push({ id: crypto.randomUUID(), username, passwordHash: hashPassword(process.env[key] || 'Hospital123!'), role: 'hospital', hospitalId });
  save();
}
function save() { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), { mode: 0o600 }); }
function json(res, status, value, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(value));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''; req.on('data', chunk => { raw += chunk; if (raw.length > 100_000) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('Invalid JSON body')); } });
    req.on('error', reject);
  });
}
function sessionUser(req) {
  const token = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('mg_session='))?.slice(11);
  const userId = sessions.get(token); return db.users.find(u => u.id === userId);
}
function safeUser(user) { return { id: user.id, username: user.username, role: user.role }; }
function requireAuth(req, res) { const user = sessionUser(req); if (!user) { json(res, 401, { error: 'Please log in.' }); return null; } return user; }
function clean(value, max = 160) { return String(value ?? '').trim().slice(0, max); }
function distKm(a, b) { const rad = Math.PI / 180; const dLat=(a.latitude-b.latitude)*rad, dLon=(a.longitude-b.longitude)*rad; const x=Math.sin(dLat/2)**2+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin(dLon/2)**2; return 6371*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x)); }

async function api(req, res, url) {
  const method = req.method, route = url.pathname;
  if (route === '/api/health' && method === 'GET') return json(res, 200, { ok: true });
  if (route === '/api/login' && method === 'POST') {
    const body = await readBody(req); const username = clean(body.username, 80); const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase());
    if (!user || !verifyPassword(String(body.password || ''), user.passwordHash)) return json(res, 401, { error: 'Username or password is incorrect.' });
    if (body.portal === 'admin' && user.role !== 'admin') return json(res, 403, { error: 'Use the hospital portal for this account.' });
    if (body.portal === 'hospital' && user.role !== 'hospital') return json(res, 403, { error: 'Use the admin portal for this account.' });
    const token = crypto.randomBytes(32).toString('hex'); sessions.set(token, user.id);
    return json(res, 200, { user: { ...safeUser(user), hospitalId: user.hospitalId || null } }, { 'Set-Cookie': `mg_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800${process.env.NODE_ENV === 'production' ? '; Secure' : ''}` });
  }
  if (route === '/api/logout' && method === 'POST') { const user=sessionUser(req); const token=(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('mg_session='))?.slice(11); if(user) sessions.delete(token); return json(res, 200, { ok: true }, { 'Set-Cookie': 'mg_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }); }
  if (route === '/api/me' && method === 'GET') { const user=sessionUser(req); return user ? json(res,200,{user:{...safeUser(user),hospitalId:user.hospitalId||null}}) : json(res,401,{error:'Please log in.'}); }
  if (route === '/api/hospitals' && method === 'GET') return json(res, 200, { hospitals: db.hospitals.map(({id,name,address,latitude,longitude,generalBeds,icuBeds,emergencyBeds,phone})=>({id,name,address,latitude,longitude,generalBeds,icuBeds,emergencyBeds,phone})) });
  if (route === '/api/locations' && method === 'GET') { const lat=Number(url.searchParams.get('lat')),lng=Number(url.searchParams.get('lng')); const origin=Number.isFinite(lat)&&Number.isFinite(lng)?{latitude:lat,longitude:lng}:{latitude:17.98,longitude:79.53}; return json(res,200,{hospitals:[...db.hospitals].map(({id,name,address,latitude,longitude,generalBeds,icuBeds,emergencyBeds,phone})=>({id,name,address,latitude,longitude,generalBeds,icuBeds,emergencyBeds,phone,distanceKm:distKm(origin,{latitude,longitude})})).sort((a,b)=>a.distanceKm-b.distanceKm)}); }
  if (!route.startsWith('/api/')) return false;
  const user = requireAuth(req, res); if (!user) return undefined;
  const hospitalForUser = user.role === 'hospital' ? db.hospitals.find(h => h.id === user.hospitalId) : null;
  if (route === '/api/hospital/me' && method === 'GET') return user.role === 'hospital' && hospitalForUser ? json(res,200,{hospital:hospitalForUser}) : json(res,403,{error:'Hospital portal access required.'});
  if (route === '/api/hospital/me/beds' && method === 'PATCH') {
    if (user.role !== 'hospital' || !hospitalForUser) return json(res,403,{error:'Hospital portal access required.'});
    const b=await readBody(req); for(const key of ['generalBeds','icuBeds','emergencyBeds']) if(b[key]!==undefined) hospitalForUser[key]=Math.max(0,Math.floor(Number(b[key])||0)); hospitalForUser.updatedAt=new Date().toISOString();save();return json(res,200,{hospital:hospitalForUser});
  }
  if (user.role !== 'admin') return json(res,403,{error:'Administrator access required.'});
  if (route === '/api/dashboard' && method === 'GET') return json(res, 200, { hospitals: db.hospitals.length, generalBeds: db.hospitals.reduce((a,h)=>a+h.generalBeds,0), icuBeds: db.hospitals.reduce((a,h)=>a+h.icuBeds,0), emergencyBeds: db.hospitals.reduce((a,h)=>a+h.emergencyBeds,0), waiting: db.cases.filter(c=>c.status==='Waiting').length, cases: db.cases, hospitalList: db.hospitals });
  if (route === '/api/hospitals' && method === 'POST') {
    const b=await readBody(req), name=clean(b.name); if(!name) return json(res,400,{error:'Hospital name is required.'});
    const id=crypto.randomUUID(), username=clean(b.username,80).toLowerCase(); if(!username||db.users.some(u=>u.username.toLowerCase()===username))return json(res,400,{error:'Choose a unique portal username.'});
    const h={ id, name, address:clean(b.address), phone:clean(b.phone,60), latitude:Number(b.latitude)||0, longitude:Number(b.longitude)||0, generalBeds:Math.max(0,Number(b.generalBeds)||0), icuBeds:Math.max(0,Number(b.icuBeds)||0), emergencyBeds:Math.max(0,Number(b.emergencyBeds)||0) }; db.hospitals.push(h);db.users.push({id:crypto.randomUUID(),username,passwordHash:hashPassword(String(b.password||process.env.HOSPITAL_PASSWORD||'Hospital123!')),role:'hospital',hospitalId:id});save(); return json(res,201,{hospital:h,username});
  }
  let m=route.match(/^\/api\/hospitals\/([^/]+)$/);
  if(m && method==='PATCH') { const h=db.hospitals.find(x=>x.id===m[1]); if(!h)return json(res,404,{error:'Hospital not found.'}); const b=await readBody(req); for(const k of ['name','address','phone']) if(b[k]!==undefined)h[k]=clean(b[k],k==='name'?160:200); for(const k of ['latitude','longitude','generalBeds','icuBeds','emergencyBeds']) if(b[k]!==undefined)h[k]=Math.max(0,Number(b[k])||0); save(); return json(res,200,{hospital:h}); }
  if(m && method==='DELETE') { if(db.cases.some(c=>c.hospitalId===m[1]))return json(res,409,{error:'A hospital with linked patient cases cannot be removed.'}); db.users=db.users.filter(u=>u.hospitalId!==m[1]);db.hospitals=db.hospitals.filter(h=>h.id!==m[1]);save();return json(res,200,{ok:true}); }
  if(route==='/api/cases' && method==='GET') return json(res,200,{cases:db.cases});
  if(route==='/api/cases' && method==='POST') { const b=await readBody(req), patientName=clean(b.patientName), emergency=clean(b.emergency); if(!patientName||!emergency)return json(res,400,{error:'Patient name and emergency are required.'}); const bedType=b.bedType==='icu'?'icu':'general';const c={id:crypto.randomUUID(),patientName,emergency,bedType,status:'Waiting',createdAt:new Date().toISOString(),hospitalId:null};db.cases.unshift(c);save();return json(res,201,{case:c}); }
  if(route==='/api/transfers' && method==='POST') { const b=await readBody(req),c=db.cases.find(x=>x.id===b.caseId),h=db.hospitals.find(x=>x.id===b.hospitalId);if(!c)return json(res,404,{error:'Patient case not found.'});if(c.status!=='Waiting')return json(res,409,{error:'This patient has already been transferred.'});if(!h)return json(res,404,{error:'Hospital not found.'});const field=c.bedType==='icu'?'icuBeds':'generalBeds';if(h[field]<1)return json(res,409,{error:'That hospital no longer has a free bed.'});h[field]--;c.status=`Transferred to ${h.name}`;c.hospitalId=h.id;c.transferredAt=new Date().toISOString();save();return json(res,200,{case:c,hospital:h}); }
  if(route==='/api/locations' && method==='GET') { const lat=Number(url.searchParams.get('lat')),lng=Number(url.searchParams.get('lng')); const origin=Number.isFinite(lat)&&Number.isFinite(lng)?{latitude:lat,longitude:lng}:{latitude:17.98,longitude:79.53}; return json(res,200,{hospitals:[...db.hospitals].map(h=>({...h,distanceKm:distKm(origin,h)})).sort((a,b)=>a.distanceKm-b.distanceKm)}); }
  return json(res,404,{error:'API endpoint not found.'});
}
const server=http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
    if(url.pathname.startsWith('/api/')) { const result=await api(req,res,url); if(result===false)json(res,404,{error:'API endpoint not found.'}); return; }
    let file=path.join(publicDir,url.pathname==='/'?'index.html':decodeURIComponent(url.pathname));
    if(!file.startsWith(publicDir))return json(res,403,{error:'Forbidden'});
    fs.readFile(file,(err,body)=>{if(err){res.writeHead(404);res.end('Not found');return;}const ext=path.extname(file);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml'}[ext]||'application/octet-stream'),'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin'});res.end(body);});
  } catch(err) { console.error(err); if(!res.headersSent)json(res,500,{error:'Server error.'}); }
});
server.listen(PORT,HOST,()=>console.log(`MediGrid listening on http://${HOST}:${PORT}`));
