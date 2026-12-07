// PAGOS Y ANTICIPOS del subcontratista.
//
// El certificado terminaba en "Total a pagar" y del pago no quedaba nada. Ahora
// cada pago lleva su forma y sus datos (cheque con número, banco y
// vencimiento; transferencia con operación y cuenta; efectivo con quién lo
// recibió), y un pago sin certificado es un ANTICIPO: se descuenta después
// como "adelanto", y mientras no se descuente la planilla lo avisa.
//
// OC de prueba: Revoque grueso, 100 m2 × $10.000 = $1.000.000.
//
// Corre SOLO contra una base local de prueba. Ver pruebas/LEEME.md.
import { sequelize } from "../database.js";
import jwt from "jsonwebtoken";
import fs from "fs";
import { fileURLToPath } from "url";
import * as _path from "path";

const _RAIZ = _path.join(_path.dirname(fileURLToPath(import.meta.url)), "..");

const host = String(process.env.DB_HOST || "").toLowerCase();
if (!["localhost", "127.0.0.1"].includes(host) || !/prueba/i.test(process.env.DB_NAME || "")) {
  console.error("⛔ Solo contra una base LOCAL cuyo nombre diga 'prueba'.");
  process.exit(1);
}

const API = process.env.API_BASE || "http://localhost:3080/api";
const SECRET = fs.readFileSync(_path.join(_RAIZ, ".env"), "utf8").match(/^JWT_SECRET=(.*)$/m)[1].trim();
const TK = jwt.sign({ id: 1, email: "t@t.com", nombre: "T", rol: "admin" }, SECRET, { expiresIn: "1h" });

let ok = 0, fail = 0;
const check = (n, c, d = "") => { if (c) { console.log(`  ✅ ${n}`); ok++; } else { console.log(`  ❌ ${n} ${d}`); fail++; } };
const cerca = (a, b, tol = 0.02) => a != null && Math.abs(Number(a) - Number(b)) < tol;

const req = async (m, ruta, body) => {
  const r = await fetch(API + ruta, {
    method: m, headers: { Authorization: `Bearer ${TK}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
};
const sql = async (q) => { const [r] = await sequelize.query(q); return r; };

const dia = (n) => {
  const h = new Date(Date.now() + n * 864e5);
  return `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, "0")}-${String(h.getDate()).padStart(2, "0")}`;
};
const HOY = dia(0);

const SUF = "PG" + Date.now().toString().slice(-6);
let obraId = null;
const subs = [];

try {
  console.log("=== Preparando la obra y la OC ===");
  await sql(`INSERT INTO obras (nombre, solo_costo_total, createdAt, updatedAt) VALUES ('PAGOS SUB ${SUF}', 0, NOW(), NOW())`);
  obraId = (await sql("SELECT LAST_INSERT_ID() id"))[0].id;
  let r = await req("POST", `/obras/${obraId}/subcontratos`, {
    subcontratista: `Loza ${SUF}`, cuit: "20-12345678-9", numero_oc: "9", fecha_inicio: "2026-02-09", periodicidad: "quincenal",
    items: [{ descripcion: "Revoque grueso", unidad: "m2", cantidad: 100, precio_unitario: 10000 }],
  });
  check("la OC se crea", r.status === 201, `→ ${r.status} ${r.data?.message}`);
  const subId = r.data?.id;
  subs.push(subId);
  const base = `/obras/${obraId}/subcontratos/${subId}`;
  const itemId = (await req("GET", base)).data.items[0].id;

  // ─────────────────────────────────────────────────────────────────
  console.log("\n=== Un anticipo, antes de certificar ===");
  r = await req("POST", `${base}/pagos`, { fecha: dia(1), importe: 1000, forma: "efectivo" });
  check("con fecha futura no", r.status === 400 && /posterior a hoy/.test(r.data?.message || ""), `→ ${r.status} ${r.data?.message}`);
  r = await req("POST", `${base}/pagos`, { fecha: HOY, importe: 0, forma: "efectivo" });
  check("sin importe no", r.status === 400, `→ ${r.status}`);
  r = await req("POST", `${base}/pagos`, { fecha: HOY, importe: 1000, forma: "cheque", banco: "Nación" });
  check("un cheque sin número no", r.status === 400 && /número del cheque/.test(r.data?.message || ""), `→ ${r.data?.message}`);
  r = await req("POST", `${base}/pagos`, { fecha: HOY, importe: 1000, forma: "echeq", numero: "77" });
  check("un echeq sin banco no", r.status === 400 && /banco del echeq/.test(r.data?.message || ""), `→ ${r.data?.message}`);
  r = await req("POST", `${base}/pagos`, { fecha: HOY, importe: 1000, forma: "otro" });
  check("'otra forma' sin decir cuál no", r.status === 400 && /observaciones/.test(r.data?.message || ""), `→ ${r.data?.message}`);
  r = await req("POST", `${base}/pagos`, { fecha: HOY, importe: 1000, forma: "bitcoin" });
  check("una forma que no existe no", r.status === 400, `→ ${r.status}`);

  r = await req("POST", `${base}/pagos`, { fecha: dia(-10), importe: 200000, forma: "efectivo", recibio: "Carlos Loza" });
  check("el anticipo en efectivo se registra", r.status === 201 && /Anticipo de \$ 200\.000,00/.test(r.data?.message || ""), `→ ${r.status} ${r.data?.message}`);
  const anticipoId = r.data?.id;

  let det = (await req("GET", base)).data;
  check("el subcontrato muestra el anticipo sin descontar", cerca(det.resumen.totales.anticipos, 200000) && cerca(det.resumen.totales.anticipos_sin_descontar, 200000),
    `→ ${JSON.stringify(det.resumen.totales)}`);
  check("y lo lista entre los pagos, como anticipo y con quién lo recibió",
    det.pagos.length === 1 && det.pagos[0].tipo === "anticipo" && det.pagos[0].recibio === "Carlos Loza" && det.pagos[0].certificado_id === null);

  r = await req("GET", `${base}/certificados/nuevo`);
  check("la planilla nueva trae el anticipo para avisarlo", cerca(r.data.anticipos.total, 200000) && cerca(r.data.anticipos.descontado_otros, 0) && r.data.anticipos.lista.length === 1,
    `→ ${JSON.stringify(r.data.anticipos)}`);
  check("y todavía no tiene pagos", Array.isArray(r.data.pagos) && r.data.pagos.length === 0);

  // ─────────────────────────────────────────────────────────────────
  console.log("\n=== El certificado descuenta una parte del anticipo ===");
  // 40 m2 × 10.000 = 400.000, menos 150.000 de adelanto = 250.000 a pagar.
  r = await req("POST", `${base}/certificados`, {
    desde: "2026-02-09", hasta: "2026-02-22",
    items: [{ subcontrato_item_id: itemId, cantidad: 40 }],
    descuentos: [{ tipo: "adelanto", concepto: "Anticipo en efectivo", importe: 150000 }],
  });
  check("se emite el N° 1", r.status === 201, `→ ${r.status} ${r.data?.message}`);
  const cert1 = r.data?.id;

  det = (await req("GET", base)).data;
  check("quedan $ 50.000 de anticipo sin descontar", cerca(det.resumen.totales.anticipos_sin_descontar, 50000), `→ ${det.resumen.totales.anticipos_sin_descontar}`);
  r = await req("GET", `${base}/certificados/${cert1}`);
  check("su planilla cuenta lo descontado por los OTROS certificados (no el suyo, que está en pantalla)",
    cerca(r.data.anticipos.total, 200000) && cerca(r.data.anticipos.descontado_otros, 0), `→ ${JSON.stringify(r.data.anticipos)}`);
  check("a pagar $ 250.000", cerca(r.data.totales.a_pagar, 250000), `→ ${r.data.totales.a_pagar}`);

  // ─────────────────────────────────────────────────────────────────
  console.log("\n=== El pago del certificado, con sus datos ===");
  r = await req("POST", `${base}/pagos`, { certificado_id: cert1, fecha: HOY, importe: 300000, forma: "transferencia" });
  check("no puede pasar lo que el certificado manda pagar", r.status === 400 && /falta \$ 250\.000,00/.test(r.data?.message || "") && /anticipo/.test(r.data?.message || ""),
    `→ ${r.status} ${r.data?.message}`);
  r = await req("POST", `${base}/pagos`, { certificado_id: cert1, fecha: HOY, importe: 100000, forma: "cheque", numero: "123", banco: "Nación", vencimiento: dia(-1) });
  check("un cheque no vence antes de entregarse", r.status === 400 && /vencer antes/.test(r.data?.message || ""), `→ ${r.data?.message}`);
  r = await req("POST", `${base}/pagos`, {
    certificado_id: cert1, fecha: HOY, importe: 100000, forma: "cheque", numero: "123", banco: "Nación", vencimiento: dia(30), recibio: "Carlos Loza",
  });
  check("el cheque diferido se registra", r.status === 201 && /certificado N° 1/.test(r.data?.message || ""), `→ ${r.status} ${r.data?.message}`);
  const chequeId = r.data?.id;
  r = await req("POST", `${base}/pagos`, {
    certificado_id: cert1, fecha: HOY, importe: 150000, forma: "transferencia", numero: "OP-998", banco: "Galicia", cuenta_destino: "loza.revoques",
  });
  check("y la transferencia por el resto", r.status === 201, `→ ${r.status} ${r.data?.message}`);
  const transfId = r.data?.id;
  r = await req("POST", `${base}/pagos`, { certificado_id: cert1, fecha: HOY, importe: 1, forma: "efectivo" });
  check("pagado entero, no acepta un peso más", r.status === 400 && /ya está pagado/.test(r.data?.message || ""), `→ ${r.data?.message}`);

  r = await req("GET", `${base}/certificados/${cert1}`);
  const ch = r.data.pagos.find((p) => p.id === chequeId);
  const tr = r.data.pagos.find((p) => p.id === transfId);
  check("la planilla trae los dos pagos", r.data.pagos.length === 2, `→ ${r.data.pagos.length}`);
  check("el cheque con número, banco, vencimiento y quién lo retiró",
    ch?.forma === "cheque" && ch.numero === "123" && ch.banco === "Nación" && ch.vencimiento === dia(30) && ch.recibio === "Carlos Loza", `→ ${JSON.stringify(ch)}`);
  check("la transferencia con operación, banco y cuenta", tr?.numero === "OP-998" && tr.banco === "Galicia" && tr.cuenta_destino === "loza.revoques" && tr.vencimiento === null,
    `→ ${JSON.stringify(tr)}`);

  det = (await req("GET", base)).data;
  check("el subcontrato suma lo pagado y no falta nada", cerca(det.resumen.totales.pagado, 250000) && cerca(det.resumen.totales.falta_pagar, 0),
    `→ ${JSON.stringify(det.resumen.totales)}`);
  check("el certificado dice cuánto se le pagó", cerca(det.certificados.find((c) => c.id === cert1)?.pagado, 250000));
  check("el anticipo sigue siendo un anticipo (no se mezcla con los pagos)", cerca(det.resumen.totales.anticipos, 200000));

  // ─────────────────────────────────────────────────────────────────
  console.log("\n=== Lo pagado no se pierde ===");
  r = await req("PUT", `${base}/certificados/${cert1}`, {
    desde: "2026-02-09", hasta: "2026-02-22",
    items: [{ subcontrato_item_id: itemId, cantidad: 20 }],
    descuentos: [{ tipo: "adelanto", concepto: "Anticipo en efectivo", importe: 150000 }],
  });
  check("una corrección que lo deja por debajo de lo pagado se rechaza", r.status === 400 && /ya se le pagaron \$ 250\.000,00/.test(r.data?.message || ""), `→ ${r.status} ${r.data?.message}`);
  r = await req("GET", `${base}/certificados/${cert1}`);
  check("y el certificado quedó como estaba", cerca(r.data.totales.a_pagar, 250000), `→ ${r.data.totales.a_pagar}`);
  r = await req("DELETE", `${base}/certificados/${cert1}`);
  check("con pagos no se elimina", r.status === 400 && /tiene pagos registrados/.test(r.data?.message || ""), `→ ${r.status} ${r.data?.message}`);

  r = await req("PUT", `${base}/pagos/${transfId}`, {
    certificado_id: cert1, fecha: HOY, importe: 100000, forma: "transferencia", numero: "OP-998", banco: "Galicia", cuenta_destino: "loza.revoques",
  });
  check("el pago se corrige", r.status === 200, `→ ${r.status} ${r.data?.message}`);
  r = await req("DELETE", `${base}/pagos/${chequeId}`);
  check("y se borra", r.status === 200, `→ ${r.status} ${r.data?.message}`);
  det = (await req("GET", base)).data;
  check("queda pagado $ 100.000 y faltan $ 150.000", cerca(det.resumen.totales.pagado, 100000) && cerca(det.resumen.totales.falta_pagar, 150000),
    `→ ${JSON.stringify(det.resumen.totales)}`);

  r = await req("PUT", `${base}/pagos/${anticipoId}`, { fecha: dia(-10), importe: 150000, forma: "efectivo", recibio: "Carlos Loza" });
  check("el anticipo se corrige a lo descontado", r.status === 200, `→ ${r.status} ${r.data?.message}`);
  det = (await req("GET", base)).data;
  check("y ya no queda nada sin descontar", cerca(det.resumen.totales.anticipos_sin_descontar, 0), `→ ${det.resumen.totales.anticipos_sin_descontar}`);

  // ─────────────────────────────────────────────────────────────────
  console.log("\n=== Un subcontrato con un anticipo no se borra ===");
  r = await req("POST", `/obras/${obraId}/subcontratos`, {
    subcontratista: `Otro ${SUF}`, periodicidad: "quincenal",
    items: [{ descripcion: "Pintura", unidad: "m2", cantidad: 10, precio_unitario: 1000 }],
  });
  const otro = r.data?.id;
  subs.push(otro);
  r = await req("POST", `/obras/${obraId}/subcontratos/${otro}/pagos`, { fecha: HOY, importe: 5000, forma: "transferencia" });
  check("se le da un anticipo", r.status === 201, `→ ${r.status} ${r.data?.message}`);
  r = await req("DELETE", `/obras/${obraId}/subcontratos/${otro}`);
  check("y ya no se puede borrar", r.status === 400 && /anticipos/.test(r.data?.message || ""), `→ ${r.status} ${r.data?.message}`);
  r = await req("POST", `/obras/${obraId}/subcontratos/${subId}/pagos`, { certificado_id: 999999, fecha: HOY, importe: 10, forma: "efectivo" });
  check("un certificado ajeno no se puede pagar", r.status === 400 && /no es de este subcontratista/.test(r.data?.message || ""), `→ ${r.data?.message}`);
} catch (e) {
  console.error("EXPLOTO:", e.message, e.stack?.split("\n")[1]); fail++;
} finally {
  console.log("\nLimpiando...");
  for (const id of subs.filter(Boolean)) {
    await sql(`DELETE FROM subcontrato_pagos WHERE subcontrato_id = ${id}`);
    await sql(`DELETE FROM subcontrato_descuentos WHERE certificado_id IN (SELECT id FROM subcontrato_certificados WHERE subcontrato_id = ${id})`);
    await sql(`DELETE FROM subcontrato_certificado_items WHERE certificado_id IN (SELECT id FROM subcontrato_certificados WHERE subcontrato_id = ${id})`);
    await sql(`DELETE FROM subcontrato_certificados WHERE subcontrato_id = ${id}`);
    await sql(`DELETE FROM subcontrato_items WHERE subcontrato_id = ${id}`);
    await sql(`DELETE FROM subcontratos WHERE id = ${id}`);
  }
  if (obraId) await sql(`DELETE FROM obras WHERE id = ${obraId}`);
  const q = await sql(`SELECT COUNT(*) n FROM obras WHERE nombre LIKE '%${SUF}%'`);
  check("no quedó basura de prueba", Number(q[0].n) === 0, `→ ${q[0].n}`);
  console.log(`\n${"=".repeat(52)}\n${ok} pasaron, ${fail} fallaron`);
  await sequelize.close();
  process.exit(fail ? 1 : 0);
}
