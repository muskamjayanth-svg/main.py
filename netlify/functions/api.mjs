import crypto from "node:crypto";
import postgres from "postgres";

const DATABASE_URL = process.env.NETLIFY_DB_URL;
let sql;
let initialized;

function passwordHash(password, salt = crypto.randomBytes(16).toString("hex")) {
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}
function verifyPassword(password, stored) {
  const [salt, expected] = String(stored || "").split(":");
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const target = Buffer.from(expected, "hex");
  return target.length === actual.length && crypto.timingSafeEqual(actual, target);
}
function seededData() {
  const accounts = [
    ["citygeneral", "h1", "HOSPITAL_CITYGENERAL_PASSWORD"],
    ["sunrise", "h2", "HOSPITAL_SUNRISE_PASSWORD"],
    ["lifecare", "h3", "HOSPITAL_LIFECARE_PASSWORD"],
    ["greencross", "h4", "HOSPITAL_GREENCROSS_PASSWORD"]
  ];
  if (!process.env.ADMIN_PASSWORD || accounts.some(([, , key]) => !process.env[key])) {
    throw new Error("Missing MediGrid deployment passwords.");
  }
  return {
    hospitals: [
      { id: "h1", name: "City General Hospital", address: "Central district", latitude: 17.988, longitude: 79.535, generalBeds: 42, icuBeds: 6, emergencyBeds: 4, phone: "+1 555 0101" },
      { id: "h2", name: "Sunrise Multispeciality", address: "East district", latitude: 17.965, longitude: 79.542, generalBeds: 18, icuBeds: 3, emergencyBeds: 2, phone: "+1 555 0102" },
      { id: "h3", name: "LifeCare Trauma Centre", address: "North district", latitude: 18.005, longitude: 79.510, generalBeds: 27, icuBeds: 9, emergencyBeds: 5, phone: "+1 555 0103" },
      { id: "h4", name: "Green Cross Hospital", address: "West district", latitude: 17.945, longitude: 79.495, generalBeds: 11, icuBeds: 0, emergencyBeds: 0, phone: "+1 555 0104" }
    ],
    cases: [
      { id: "c1", patientName: "Ravi K.", emergency: "Cardiac emergency", bedType: "icu", status: "Waiting", createdAt: new Date().toISOString(), hospitalId: null },
      { id: "c2", patientName: "Anita S.", emergency: "Road accident", bedType: "icu", status: "Waiting", createdAt: new Date().toISOString(), hospitalId: null },
      { id: "c3", patientName: "Imran M.", emergency: "Fracture", bedType: "general", status: "Waiting", createdAt: new Date().toISOString(), hospitalId: null }
    ],
    users: [
      { id: "u1", username: process.env.ADMIN_USER || "admin", passwordHash: passwordHash(process.env.ADMIN_PASSWORD), role: "admin" },
      ...accounts.map(([username, hospitalId, key], i) => ({ id: `u${i + 2}`, username, passwordHash: passwordHash(process.env[key]), role: "hospital", hospitalId }))
    ]
  };
}
function db() {
  if (!DATABASE_URL) throw new Error("Netlify Database is not configured.");
  if (!sql) sql = postgres(DATABASE_URL, { max: 1, idle_timeout: 20, connect_timeout: 10 });
  if (!initialized) initialized = (async () => {
    await sql`CREATE TABLE IF NOT EXISTS medigrid_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload JSONB NOT NULL)`;
    await sql`CREATE TABLE IF NOT EXISTS medigrid_sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`;
    const initial = seededData();
    await sql`INSERT INTO medigrid_state (id, payload) VALUES (1, ${sql.json(initial)}) ON CONFLICT (id) DO NOTHING`;
  })();
  return initialized.then(() => sql);
}
const response = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
const clean = (value, max = 160) => String(value ?? "").trim().slice(0, max);
const safeUser = (user) => ({ id: user.id, username: user.username, role: user.role, hospitalId: user.hospitalId || null });
function distanceKm(a, b) {
  const rad = Math.PI / 180, dLat = (a.latitude - b.latitude) * rad, dLon = (a.longitude - b.longitude) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
function sessionToken(request) {
  return (request.headers.get("cookie") || "").split(";").map(v => v.trim()).find(v => v.startsWith("mg_session="))?.slice(11);
}
async function getUser(request, database) {
  const token = sessionToken(request);
  if (!token) return null;
  const rows = await database`SELECT user_id FROM medigrid_sessions WHERE token = ${token} AND expires_at > NOW()`;
  if (!rows.length) return null;
  const [{ payload }] = await database`SELECT payload FROM medigrid_state WHERE id = 1`;
  return payload.users.find(user => user.id === rows[0].user_id) || null;
}
async function readState(database) {
  const rows = await database`SELECT payload FROM medigrid_state WHERE id = 1`;
  return rows[0]?.payload;
}
async function mutate(database, callback) {
  return database.begin(async tx => {
    const rows = await tx`SELECT payload FROM medigrid_state WHERE id = 1 FOR UPDATE`;
    const state = rows[0].payload;
    const result = callback(state);
    await tx`UPDATE medigrid_state SET payload = ${tx.json(state)} WHERE id = 1`;
    return result;
  });
}

export default async function handler(request) {
  const url = new URL(request.url), route = url.pathname, method = request.method;
  if (route === "/api/health" && method === "GET") return response(200, { ok: true });
  try {
    const database = await db();
    if (route === "/api/login" && method === "POST") {
      const body = await request.json(), username = clean(body.username, 80), state = await readState(database);
      const user = state.users.find(item => item.username.toLowerCase() === username.toLowerCase());
      if (!user || !verifyPassword(String(body.password || ""), user.passwordHash)) return response(401, { error: "Username or password is incorrect." });
      if ((body.portal === "admin" && user.role !== "admin") || (body.portal === "hospital" && user.role !== "hospital")) return response(403, { error: "Use the correct portal for this account." });
      const token = crypto.randomBytes(32).toString("hex");
      await database`INSERT INTO medigrid_sessions (token,user_id,expires_at) VALUES (${token},${user.id},NOW() + INTERVAL '8 hours')`;
      return response(200, { user: safeUser(user) }, { "Set-Cookie": `mg_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=28800` });
    }
    if (route === "/api/logout" && method === "POST") {
      const token = sessionToken(request);
      if (token) await database`DELETE FROM medigrid_sessions WHERE token = ${token}`;
      return response(200, { ok: true }, { "Set-Cookie": "mg_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0" });
    }
    if (route === "/api/me" && method === "GET") {
      const user = await getUser(request, database);
      return user ? response(200, { user: safeUser(user) }) : response(401, { error: "Please log in." });
    }
    if (route === "/api/hospitals" && method === "GET") {
      const state = await readState(database);
      return response(200, { hospitals: state.hospitals.map(({ passwordHash, ...h }) => h) });
    }
    if (route === "/api/locations" && method === "GET") {
      const state = await readState(database), lat = Number(url.searchParams.get("lat")), lng = Number(url.searchParams.get("lng"));
      const origin = Number.isFinite(lat) && Number.isFinite(lng) ? { latitude: lat, longitude: lng } : { latitude: 17.98, longitude: 79.53 };
      const hospitals = state.hospitals.map(({ id, name, address, latitude, longitude, generalBeds, icuBeds, emergencyBeds, phone }) => ({ id, name, address, latitude, longitude, generalBeds, icuBeds, emergencyBeds, phone, distanceKm: distanceKm(origin, { latitude, longitude }) })).sort((a, b) => a.distanceKm - b.distanceKm);
      return response(200, { hospitals });
    }
    const user = await getUser(request, database);
    if (!user) return response(401, { error: "Please log in." });
    if (route === "/api/hospital/me" && method === "GET") {
      if (user.role !== "hospital") return response(403, { error: "Hospital portal access required." });
      const state = await readState(database), hospital = state.hospitals.find(h => h.id === user.hospitalId);
      return hospital ? response(200, { hospital }) : response(404, { error: "Hospital not found." });
    }
    if (route === "/api/hospital/me/beds" && method === "PATCH") {
      if (user.role !== "hospital") return response(403, { error: "Hospital portal access required." });
      const body = await request.json();
      const hospital = await mutate(database, state => {
        const h = state.hospitals.find(item => item.id === user.hospitalId);
        if (!h) return null;
        for (const key of ["generalBeds", "icuBeds", "emergencyBeds"]) if (body[key] !== undefined) h[key] = Math.max(0, Math.floor(Number(body[key]) || 0));
        h.updatedAt = new Date().toISOString();
        return h;
      });
      return hospital ? response(200, { hospital }) : response(404, { error: "Hospital not found." });
    }
    if (user.role !== "admin") return response(403, { error: "Administrator access required." });
    if (route === "/api/dashboard" && method === "GET") {
      const state = await readState(database);
      return response(200, { hospitals: state.hospitals.length, generalBeds: state.hospitals.reduce((n,h)=>n+h.generalBeds,0), icuBeds: state.hospitals.reduce((n,h)=>n+h.icuBeds,0), emergencyBeds: state.hospitals.reduce((n,h)=>n+h.emergencyBeds,0), waiting: state.cases.filter(c=>c.status==="Waiting").length, cases: state.cases, hospitalList: state.hospitals });
    }
    if (route === "/api/hospitals" && method === "POST") {
      const body = await request.json(), name = clean(body.name), username = clean(body.username, 80).toLowerCase(), password = String(body.password || "");
      if (!name || !username || password.length < 8) return response(400, { error: "Hospital name, username, and an 8-character password are required." });
      const hospital = await mutate(database, state => {
        if (state.users.some(item => item.username.toLowerCase() === username)) return null;
        const id = crypto.randomUUID(), h = { id, name, address: clean(body.address), phone: clean(body.phone, 60), latitude: Number(body.latitude) || 0, longitude: Number(body.longitude) || 0, generalBeds: Math.max(0, Number(body.generalBeds) || 0), icuBeds: Math.max(0, Number(body.icuBeds) || 0), emergencyBeds: Math.max(0, Number(body.emergencyBeds) || 0) };
        state.hospitals.push(h); state.users.push({ id: crypto.randomUUID(), username, passwordHash: passwordHash(password), role: "hospital", hospitalId: id });
        return h;
      });
      return hospital ? response(201, { hospital, username }) : response(409, { error: "Choose a unique portal username." });
    }
    const hospitalMatch = route.match(/^\/api\/hospitals\/([^/]+)$/);
    if (hospitalMatch && method === "PATCH") {
      const body = await request.json();
      const hospital = await mutate(database, state => {
        const h = state.hospitals.find(item => item.id === hospitalMatch[1]); if (!h) return null;
        for (const key of ["name", "address", "phone"]) if (body[key] !== undefined) h[key] = clean(body[key], key === "name" ? 160 : 200);
        for (const key of ["latitude", "longitude", "generalBeds", "icuBeds", "emergencyBeds"]) if (body[key] !== undefined) h[key] = Math.max(0, Number(body[key]) || 0);
        return h;
      });
      return hospital ? response(200, { hospital }) : response(404, { error: "Hospital not found." });
    }
    if (hospitalMatch && method === "DELETE") {
      const removed = await mutate(database, state => {
        if (state.cases.some(c => c.hospitalId === hospitalMatch[1])) return false;
        state.hospitals = state.hospitals.filter(h => h.id !== hospitalMatch[1]);
        state.users = state.users.filter(item => item.hospitalId !== hospitalMatch[1]);
        return true;
      });
      return removed ? response(200, { ok: true }) : response(409, { error: "Hospital not found or linked to patient cases." });
    }
    if (route === "/api/cases" && method === "GET") return response(200, { cases: (await readState(database)).cases });
    if (route === "/api/cases" && method === "POST") {
      const body = await request.json(), patientName = clean(body.patientName), emergency = clean(body.emergency);
      if (!patientName || !emergency) return response(400, { error: "Patient name and emergency are required." });
      const created = await mutate(database, state => { const item = { id: crypto.randomUUID(), patientName, emergency, bedType: body.bedType === "icu" ? "icu" : "general", status: "Waiting", createdAt: new Date().toISOString(), hospitalId: null }; state.cases.unshift(item); return item; });
      return response(201, { case: created });
    }
    if (route === "/api/transfers" && method === "POST") {
      const body = await request.json();
      const result = await mutate(database, state => {
        const item = state.cases.find(c => c.id === body.caseId), hospital = state.hospitals.find(h => h.id === body.hospitalId);
        if (!item) return { status: 404, error: "Patient case not found." };
        if (item.status !== "Waiting") return { status: 409, error: "This patient has already been transferred." };
        if (!hospital) return { status: 404, error: "Hospital not found." };
        const field = item.bedType === "icu" ? "icuBeds" : "generalBeds";
        if (hospital[field] < 1) return { status: 409, error: "That hospital no longer has a free bed." };
        hospital[field]--; item.status = `Transferred to ${hospital.name}`; item.hospitalId = hospital.id; item.transferredAt = new Date().toISOString();
        return { status: 200, case: item, hospital };
      });
      return response(result.status, result.status === 200 ? { case: result.case, hospital: result.hospital } : { error: result.error });
    }
    return response(404, { error: "API endpoint not found." });
  } catch (error) {
    console.error("MediGrid API error:", error);
    return response(500, { error: "Service unavailable. Check the database connection and deployment variables." });
  }
}

export const config = { path: "/api/*" };
