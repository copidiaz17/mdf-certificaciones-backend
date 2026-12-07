// CAMBIAR MI CONTRASEÑA (PUT /api/usuarios/mi-password).
//
// Antes no había forma de cambiarla desde la pantalla: Pablo Bentancor se
// quedó afuera y hubo que tocar la base. Cada uno cambia la suya, poniendo la
// actual; el administrador no puede elegírsela a otro.
//
// Corre SOLO contra una base local de prueba. Ver pruebas/LEEME.md.
import { sequelize } from "../database.js";
import bcrypt from "bcryptjs";

const host = String(process.env.DB_HOST || "").toLowerCase();
if (!["localhost", "127.0.0.1"].includes(host) || !/prueba/i.test(process.env.DB_NAME || "")) {
  console.error("⛔ Solo contra una base LOCAL cuyo nombre diga 'prueba'.");
  process.exit(1);
}

const API = process.env.API_BASE || "http://localhost:3080/api";
let ok = 0, fail = 0;
const check = (n, c, d = "") => { if (c) { console.log(`  ✅ ${n}`); ok++; } else { console.log(`  ❌ ${n} ${d}`); fail++; } };
const req = async (m, ruta, body, tk) => {
  const r = await fetch(API + ruta, {
    method: m, headers: { ...(tk ? { Authorization: `Bearer ${tk}` } : {}), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
};
const sql = async (q, replacements) => { const [r] = await sequelize.query(q, { replacements }); return r; };

const SUF = "MP" + Date.now().toString().slice(-6);
const EMAIL = `pablo.${SUF}@prueba.com`;

try {
  console.log("=== Un usuario con la contraseña con que lo crearon ===");
  await sql(`INSERT INTO usuarios (nombre, email, password, rol, createdAt, updatedAt) VALUES (?, ?, ?, 'usuario', NOW(), NOW())`,
    [`Pablo ${SUF}`, EMAIL, await bcrypt.hash("Vieja1234", 10)]);
  let r = await req("POST", "/auth/login", { email: EMAIL, password: "Vieja1234" });
  check("entra con la de siempre", !!r.data?.token, `→ ${r.status} ${r.data?.message}`);
  const tk = r.data?.token;

  console.log("\n=== Lo que no se acepta ===");
  r = await req("PUT", "/usuarios/mi-password", { actual: "Vieja1234", nueva: "OtraClave99" });
  check("sin sesión no", r.status === 401, `→ ${r.status}`);
  r = await req("PUT", "/usuarios/mi-password", { actual: "NoEsEsta1", nueva: "OtraClave99" }, tk);
  check("con la actual equivocada no", r.status === 400 && /actual no es correcta/.test(r.data?.message || ""), `→ ${r.status} ${r.data?.message}`);
  r = await req("PUT", "/usuarios/mi-password", { actual: "Vieja1234", nueva: "corta" }, tk);
  check("una de menos de 8 caracteres no", r.status === 400 && /8 caracteres/.test(r.data?.message || ""), `→ ${r.data?.message}`);
  r = await req("PUT", "/usuarios/mi-password", { actual: "Vieja1234", nueva: "Vieja1234" }, tk);
  check("la misma que la actual no", r.status === 400 && /igual a la actual/.test(r.data?.message || ""), `→ ${r.data?.message}`);
  r = await req("PUT", "/usuarios/mi-password", { nueva: "OtraClave99" }, tk);
  check("sin la actual no", r.status === 400, `→ ${r.status}`);

  console.log("\n=== La cambia ===");
  r = await req("PUT", "/usuarios/mi-password", { actual: "Vieja1234", nueva: "OtraClave99" }, tk);
  check("se cambia", r.status === 200 && r.data?.ok, `→ ${r.status} ${r.data?.message}`);
  r = await req("POST", "/auth/login", { email: EMAIL, password: "Vieja1234" });
  check("con la vieja ya no entra", r.status === 400 && !r.data?.token, `→ ${r.status}`);
  r = await req("POST", "/auth/login", { email: EMAIL, password: "OtraClave99" });
  check("con la nueva sí", !!r.data?.token, `→ ${r.status} ${r.data?.message}`);
  const [u] = await sql("SELECT password FROM usuarios WHERE email = ?", [EMAIL]);
  check("se guarda cifrada, nunca a la vista", u && u.password !== "OtraClave99" && u.password.startsWith("$2"));
} catch (e) {
  console.error("EXPLOTO:", e.message); fail++;
} finally {
  await sql("DELETE FROM usuarios WHERE email = ?", [EMAIL]);
  const [q] = await sql("SELECT COUNT(*) n FROM usuarios WHERE email = ?", [EMAIL]);
  check("no quedó basura de prueba", Number(q.n) === 0);
  console.log(`\n${"=".repeat(52)}\n${ok} pasaron, ${fail} fallaron`);
  await sequelize.close();
  process.exit(fail ? 1 : 0);
}
