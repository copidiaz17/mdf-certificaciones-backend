// routes/subcontratos.js
//
// CIRCUITO DEL SUBCONTRATISTA — aparte del de la obra.
//
//   GET    /obras/:obraId/subcontratos                         lista con estadísticas
//   GET    /obras/:obraId/subcontratos-pliego                  pliego para armar la OC
//   POST   /obras/:obraId/subcontratos                         crea la OC con sus ítems
//   GET    /obras/:obraId/subcontratos/:subId                  detalle + estadísticas
//   PUT    /obras/:obraId/subcontratos/:subId                  edita la OC y sus ítems
//   DELETE /obras/:obraId/subcontratos/:subId                  borra (si no tiene certificados)
//   GET    /obras/:obraId/subcontratos/:subId/certificados/nuevo       planilla en blanco
//   GET    /obras/:obraId/subcontratos/:subId/certificados/:certId     planilla de un certificado
//   POST   /obras/:obraId/subcontratos/:subId/certificados             certifica un período
//   PUT    /obras/:obraId/subcontratos/:subId/certificados/:certId     corrige cualquiera
//   DELETE /obras/:obraId/subcontratos/:subId/certificados/:certId     elimina el ÚLTIMO (su número queda libre)
//   POST   /obras/:obraId/subcontratos/:subId/actualizaciones          actualización de precios
//   PUT    /obras/:obraId/subcontratos/:subId/actualizaciones/:actId   la corrige (si no se usó)
//   DELETE /obras/:obraId/subcontratos/:subId/actualizaciones/:actId   la borra (si no se usó)
//   POST   /obras/:obraId/subcontratos/:subId/pagos                    pago de un certificado, o anticipo
//   PUT    /obras/:obraId/subcontratos/:subId/pagos/:pagoId            lo corrige
//   DELETE /obras/:obraId/subcontratos/:subId/pagos/:pagoId            lo borra
//
// El subcontratista NO tiene plan de trabajo: el avance se registra
// directamente contra la orden de compra, como en la planilla de Excel.
//
// Los trabajos extra se registran como ADICIONAL al certificar, sin cargarlos
// antes: si en un rubro se certifica más de lo contratado, o se agrega un
// rubro que no existía, el servidor pide confirmación y recién ahí lo
// registra, diciendo de qué clase es ("cargado de más" o "ítem nuevo").
import express from "express";
import { sequelize } from "../database.js";

import Obra from "../models/Obra.js";
import PliegoItem from "../models/PliegoItem.js";
import Subcontrato from "../models/Subcontrato.js";
import Usuario from "../models/Usuario.js";
import SubcontratoItem from "../models/SubcontratoItem.js";
import {
  SubcontratoCertificado, SubcontratoCertificadoItem, SubcontratoDescuento,
} from "../models/SubcontratoCertificado.js";
import {
  SubcontratoActualizacion, SubcontratoActualizacionItem,
} from "../models/SubcontratoActualizacion.js";
import SubcontratoPago from "../models/SubcontratoPago.js";

import { authMiddleware } from "./auth.js";
import { hasRole, ROLES } from "../middlewares/authorization.js";
import {
  planillaDe, resumenSubcontrato, sugerirPeriodo, esFecha, norm, r2, r4, sumarDias,
  armarActualizaciones, actualizacionEn, precioEn, historiaDePrecios, conPreciosA, anticiposDe,
} from "../utils/subcontratos.js";

const router = express.Router();

const LEER = hasRole([ROLES.ADMIN, ROLES.OPERATOR, ROLES.VIEWER]);
const ESCRIBIR = hasRole([ROLES.ADMIN, ROLES.OPERATOR]);

const ESTADOS = ["vigente", "finalizado", "anulado"];
const PERIODICIDADES = ["quincenal", "semanal"];
const TIPOS_ADICIONAL = ["de_mas", "nuevo"];
const TIPOS_DESCUENTO = ["adelanto", "herramientas", "otro"];
const FORMAS_PAGO = ["transferencia", "cheque", "echeq", "efectivo", "otro"];
const TOLERANCIA = 0.0001;

// Las fechas de los mensajes las lee una persona, no un programador.
const fechaTexto = (f) => {
  const [a, m, d] = norm(f).split("-");
  return a && m && d ? `${d}/${m}/${a}` : norm(f);
};

const pesos = (n) => "$ " + Number(n || 0).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const hoyISO = () => {
  const h = new Date();
  return `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, "0")}-${String(h.getDate()).padStart(2, "0")}`;
};

const agrupar = (filas, clave) => {
  const out = {};
  for (const f of filas) (out[f[clave]] ||= []).push(f);
  return out;
};

const porOrden = (a, b) =>
  (a.origen === b.origen ? 0 : a.origen === "adicional" ? 1 : -1)
  || (a.orden - b.orden)
  || String(a.numero || "").localeCompare(String(b.numero || ""), "es", { numeric: true })
  || (a.id - b.id);

/** Todo lo de un subcontrato, en filas planas. */
async function cargar(obraId, subId, t) {
  const sub = await Subcontrato.findOne({
    where: { id: subId, obra_id: obraId }, transaction: t, ...(t ? { lock: t.LOCK.UPDATE } : {}),
  });
  if (!sub) return null;

  const items = (await SubcontratoItem.findAll({ where: { subcontrato_id: sub.id }, raw: true, transaction: t })).sort(porOrden);
  const todos = await SubcontratoCertificado.findAll({
    where: { subcontrato_id: sub.id }, order: [["numero", "ASC"]], raw: true, transaction: t,
  });
  const certIds = todos.map((c) => c.id);
  const certItems = certIds.length
    ? await SubcontratoCertificadoItem.findAll({ where: { certificado_id: certIds }, raw: true, transaction: t })
    : [];
  const descuentos = certIds.length
    ? await SubcontratoDescuento.findAll({ where: { certificado_id: certIds }, raw: true, transaction: t })
    : [];
  const actualizaciones = await SubcontratoActualizacion.findAll({ where: { subcontrato_id: sub.id }, raw: true, transaction: t });
  const renglones = actualizaciones.length
    ? await SubcontratoActualizacionItem.findAll({ where: { actualizacion_id: actualizaciones.map((a) => a.id) }, raw: true, transaction: t })
    : [];
  const pagos = await SubcontratoPago.findAll({
    where: { subcontrato_id: sub.id }, order: [["fecha", "ASC"], ["id", "ASC"]], raw: true, transaction: t,
  });

  const vigentes = todos.filter((c) => !c.anulado);
  return {
    sub,
    items,
    todos,
    vigentes,
    pagos,
    pagosPorCert: agrupar(pagos.filter((p) => p.certificado_id), "certificado_id"),
    certItemsPorCert: agrupar(certItems, "certificado_id"),
    descuentosPorCert: agrupar(descuentos, "certificado_id"),
    actualizaciones: armarActualizaciones(actualizaciones, renglones),
    // Hasta dónde llega lo certificado: una actualización tiene que regir después.
    ultimoHasta: vigentes.length ? norm(vigentes[vigentes.length - 1].hasta) : null,
  };
}

/** Los ítems con los precios que rigen a una fecha (sin fecha, los últimos acordados). */
const itemsA = (d, fecha) => conPreciosA(d.items, fecha, d.actualizaciones);

/** El certificado vigente más viejo que ya usa los precios de una actualización. */
const certificadoQueUsa = (d, act) => d.vigentes.find((c) => norm(c.hasta) >= act.fecha_vigencia) || null;

function resumenDe(d) {
  const descuentos = d.vigentes.flatMap((c) => d.descuentosPorCert[c.id] || []);
  const r = resumenSubcontrato({
    // Lo que falta se valoriza a los últimos precios acordados.
    items: itemsA(d, null),
    certificados: d.vigentes,
    certItemsPorCert: d.certItemsPorCert,
    descuentos,
  });
  // Lo que se le pagó de verdad (no lo certificado menos descuentos) y los
  // anticipos que todavía no se descontaron.
  const anticipos = anticiposDe(d.pagos, descuentos);
  const pagado = r2(d.vigentes.reduce((s, c) => s + pagadoDe(d, c), 0));
  return {
    ...r,
    totales: {
      ...r.totales,
      pagado,
      falta_pagar: r2(Math.max(0, r.totales.neto_pagado - pagado)),
      anticipos: anticipos.total,
      anticipos_sin_descontar: anticipos.sin_descontar,
    },
  };
}

/** Lo pagado de un certificado. */
const pagadoDe = (d, cert) => r2((d.pagosPorCert[cert.id] || []).reduce((s, p) => s + Number(p.importe), 0));

/** Un pago como lo muestran la pantalla y el PDF. */
function pagoPlano(p, d) {
  const cert = p.certificado_id ? d.todos.find((c) => c.id === p.certificado_id) : null;
  return {
    id: p.id, tipo: p.tipo, certificado_id: p.certificado_id || null, certificado_numero: cert ? cert.numero : null,
    fecha: norm(p.fecha), importe: Number(p.importe), forma: p.forma, banco: p.banco || null, numero: p.numero || null,
    vencimiento: p.vencimiento ? norm(p.vencimiento) : null, cuenta_destino: p.cuenta_destino || null,
    recibio: p.recibio || null, observaciones: p.observaciones || null,
  };
}

function datosCabecera(s) {
  return {
    id: s.id, obra_id: s.obra_id, subcontratista: s.subcontratista, cuit: s.cuit,
    numero_oc: s.numero_oc, fecha_contrato: s.fecha_contrato, fecha_inicio: s.fecha_inicio,
    periodicidad: s.periodicidad, estado: s.estado, observaciones: s.observaciones,
  };
}

const itemsPlanos = (items) => items.map((it) => ({
  ...it, cantidad: Number(it.cantidad), precio_unitario: Number(it.precio_unitario),
}));

/** Las actualizaciones como las muestra la pantalla: qué ítem pasa de qué precio a cuál. */
function actualizacionesDe(d) {
  return d.actualizaciones.map((a) => {
    const usa = certificadoQueUsa(d, a);
    const antes = d.actualizaciones.filter((x) => x.id !== a.id);
    const diaAnterior = sumarDias(a.fecha_vigencia, -1);
    return {
      id: a.id, numero: a.numero, fecha_vigencia: a.fecha_vigencia, motivo: a.motivo,
      // Una vez que un certificado usó estos precios, ya no se tocan.
      editable: !usa,
      usada_por_certificado: usa ? usa.numero : null,
      items: d.items
        .filter((it) => a.precios[it.id] !== undefined)
        .map((it) => ({
          subcontrato_item_id: it.id, numero: it.numero, descripcion: it.descripcion, unidad: it.unidad,
          precio_anterior: precioEn(it, diaAnterior, antes),
          precio: r2(a.precios[it.id]),
        })),
    };
  });
}

/**
 * Valida la cabecera y los ítems de una OC. Devuelve { error } o los datos listos.
 * `existentes` son los ids de ítems que ya tiene el subcontrato: un adicional
 * "de más" tiene que agrandar uno de ellos.
 */
async function validarOC({ obraId, body, existentes = new Set(), t }) {
  const subcontratista = String(body.subcontratista || "").trim();
  if (!subcontratista) return { error: "Falta el nombre del subcontratista." };
  const periodicidad = body.periodicidad || "quincenal";
  if (!PERIODICIDADES.includes(periodicidad)) return { error: "La periodicidad tiene que ser quincenal o semanal." };
  if (body.fecha_contrato && !esFecha(norm(body.fecha_contrato))) return { error: "La fecha de contrato no es válida." };
  if (body.fecha_inicio && !esFecha(norm(body.fecha_inicio))) return { error: "La fecha de inicio no es válida." };
  if (body.estado && !ESTADOS.includes(body.estado)) return { error: "Estado inválido." };

  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return { error: "La orden de compra tiene que tener al menos un ítem." };

  const pliego = await PliegoItem.findAll({ where: { obraId }, raw: true, transaction: t });
  const pliegoPorId = new Map(pliego.map((p) => [p.id, p]));
  const vistos = new Set();
  const limpios = [];

  for (const [i, it] of items.entries()) {
    const pliegoId = it.pliego_item_id ? Number(it.pliego_item_id) : null;
    const del = pliegoId ? pliegoPorId.get(pliegoId) : null;
    if (pliegoId && !del) return { error: "Hay ítems que no pertenecen al pliego de esta obra." };
    if (pliegoId && vistos.has(pliegoId)) return { error: `El ítem ${del.numeroItem} del pliego está repetido en la OC.` };
    if (pliegoId) vistos.add(pliegoId);

    const descripcion = String(it.descripcion || del?.descripcionItem || "").trim();
    if (!descripcion) return { error: "Un ítem propio necesita descripción." };
    const cantidad = Number(it.cantidad);
    const precio = Number(it.precio_unitario);
    if (!Number.isFinite(cantidad) || cantidad <= 0) return { error: `El ítem "${descripcion}" necesita una cantidad mayor a 0.` };
    if (!Number.isFinite(precio) || precio < 0) return { error: `El ítem "${descripcion}" tiene un precio inválido.` };

    const esAdicional = it.origen === "adicional";
    let tipo = null, itemOrigen = null;
    if (esAdicional) {
      tipo = it.tipo_adicional;
      if (!TIPOS_ADICIONAL.includes(tipo)) {
        return { error: `El adicional "${descripcion}" tiene que decir si es por mayor cantidad de un rubro o un ítem nuevo.` };
      }
      if (tipo === "de_mas") {
        itemOrigen = it.item_origen_id ? Number(it.item_origen_id) : null;
        if (!itemOrigen || !existentes.has(itemOrigen)) {
          return { error: `El adicional "${descripcion}" es por mayor cantidad: indicá qué rubro de la OC amplía.` };
        }
      }
    }

    limpios.push({
      id: it.id ? Number(it.id) : null,
      pliego_item_id: pliegoId,
      numero: String(it.numero || del?.numeroItem || "").trim() || null,
      descripcion: descripcion.slice(0, 600),
      unidad: String(it.unidad || del?.unidadMedida || "").trim().slice(0, 30) || null,
      cantidad: r4(cantidad),
      precio_unitario: r2(precio),
      origen: esAdicional ? "adicional" : "contrato",
      tipo_adicional: tipo,
      item_origen_id: itemOrigen,
      orden: i,
    });
  }

  return {
    cabecera: {
      subcontratista,
      cuit: String(body.cuit || "").trim() || null,
      numero_oc: String(body.numero_oc || "").trim() || null,
      fecha_contrato: body.fecha_contrato ? norm(body.fecha_contrato) : null,
      fecha_inicio: body.fecha_inicio ? norm(body.fecha_inicio) : null,
      periodicidad,
      observaciones: body.observaciones || null,
      ...(body.estado ? { estado: body.estado } : {}),
    },
    items: limpios,
  };
}

/* ======================================================
   LISTAR los subcontratos de una obra, con sus números
====================================================== */
router.get("/:obraId/subcontratos", authMiddleware, LEER, async (req, res) => {
  try {
    const { obraId } = req.params;
    const subs = await Subcontrato.findAll({ where: { obra_id: obraId }, order: [["createdAt", "ASC"]] });
    const lista = [];
    for (const s of subs) {
      const d = await cargar(obraId, s.id);
      lista.push({ ...datosCabecera(s), items: d.items.length, totales: resumenDe(d).totales });
    }
    return res.json(lista);
  } catch (error) {
    console.error("Error listando subcontratos:", error);
    return res.status(500).json({ message: "Error al listar los subcontratos" });
  }
});

/* ======================================================
   PLIEGO de la obra, para armar la OC.
   Marca en qué otros subcontratos está cada ítem.
====================================================== */
router.get("/:obraId/subcontratos-pliego", authMiddleware, LEER, async (req, res) => {
  try {
    const { obraId } = req.params;
    const pliego = (await PliegoItem.findAll({ where: { obraId }, raw: true }))
      .sort((a, b) => String(a.numeroItem).localeCompare(String(b.numeroItem), "es", { numeric: true }));
    const subs = await Subcontrato.findAll({ where: { obra_id: obraId, estado: ["vigente", "finalizado"] }, raw: true });
    const usos = subs.length
      ? await SubcontratoItem.findAll({ where: { subcontrato_id: subs.map((s) => s.id) }, raw: true })
      : [];
    const nombre = Object.fromEntries(subs.map((s) => [s.id, s.subcontratista]));
    const enSubs = {};
    for (const u of usos) {
      if (!u.pliego_item_id) continue;
      (enSubs[u.pliego_item_id] ||= []).push({ subcontrato_id: u.subcontrato_id, subcontratista: nombre[u.subcontrato_id] });
    }
    return res.json(pliego.map((p) => ({
      id: p.id, numeroItem: p.numeroItem, descripcionItem: p.descripcionItem, unidadMedida: p.unidadMedida,
      cantidad: Number(p.cantidad || 0), origen: p.origen, en_subcontratos: enSubs[p.id] || [],
    })));
  } catch (error) {
    console.error("Error pliego para subcontrato:", error);
    return res.status(500).json({ message: "Error al cargar el pliego" });
  }
});

/* ======================================================
   CREAR la orden de compra
====================================================== */
router.post("/:obraId/subcontratos", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId } = req.params;
    const obra = await Obra.findByPk(obraId, { transaction: t });
    if (!obra) { await t.rollback(); return res.status(404).json({ message: "Obra no encontrada" }); }

    const datos = await validarOC({ obraId, body: req.body, t });
    if (datos.error) { await t.rollback(); return res.status(400).json({ message: datos.error }); }

    const sub = await Subcontrato.create({ obra_id: Number(obraId), ...datos.cabecera }, { transaction: t });
    await SubcontratoItem.bulkCreate(
      datos.items.map(({ id, ...it }) => ({ ...it, subcontrato_id: sub.id })),
      { transaction: t }
    );
    await t.commit();
    return res.status(201).json({ ok: true, id: sub.id, message: "Subcontrato creado" });
  } catch (error) {
    await t.rollback();
    console.error("Error creando subcontrato:", error);
    return res.status(500).json({ message: "Error al crear el subcontrato" });
  }
});

/* ======================================================
   DETALLE: OC, estadísticas y certificados
====================================================== */
router.get("/:obraId/subcontratos/:subId", authMiddleware, LEER, async (req, res) => {
  try {
    const { obraId, subId } = req.params;
    const d = await cargar(obraId, subId);
    if (!d) return res.status(404).json({ message: "Subcontrato no encontrado" });

    const certificados = d.todos.map((c) => {
      if (c.anulado) return { ...c, importe: null, descuentos: null, a_pagar: null, pagado: null, avance_acumulado: null };
      const p = planillaDe({
        items: itemsA(d, c.hasta), certificados: d.vigentes, certItemsPorCert: d.certItemsPorCert,
        descuentos: d.descuentosPorCert[c.id] || [], certificado: c,
      });
      return {
        ...c,
        importe: p.totales.importe.actual,
        descuentos: p.totales.descuentos,
        a_pagar: p.totales.a_pagar,
        pagado: pagadoDe(d, c),
        avance_acumulado: p.totales.avance.acumulado,
      };
    });

    return res.json({
      subcontrato: datosCabecera(d.sub),
      items: itemsPlanos(d.items).map((it) => ({
        ...it,
        precio_vigente: precioEn(it, null, d.actualizaciones),
        precios: historiaDePrecios(it, d.actualizaciones),
      })),
      resumen: resumenDe(d),
      certificados,
      // Todos los pagos y anticipos, del más nuevo al más viejo.
      pagos: [...d.pagos].reverse().map((p) => pagoPlano(p, d)),
      actualizaciones: actualizacionesDe(d),
      // Desde cuándo puede regir una actualización nueva: después del último certificado.
      actualizacion_desde_minima: d.ultimoHasta ? sumarDias(d.ultimoHasta, 1) : null,
      ultimo_certificado_id: d.vigentes[d.vigentes.length - 1]?.id || null,
    });
  } catch (error) {
    console.error("Error detalle subcontrato:", error);
    return res.status(500).json({ message: "Error al cargar el subcontrato" });
  }
});

/* ======================================================
   EDITAR la OC y sus ítems
   · Un ítem que ya tiene certificados no se puede sacar.
   · Cambiar el precio vale para los certificados que vengan: lo ya
     certificado conserva el precio con el que se certificó.
====================================================== */
router.put("/:obraId/subcontratos/:subId", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }

    const existentes = new Set(d.items.map((i) => i.id));
    const datos = await validarOC({ obraId, body: req.body, existentes, t });
    if (datos.error) { await t.rollback(); return res.status(400).json({ message: datos.error }); }

    if (datos.items.some((i) => i.id && !existentes.has(i.id))) {
      await t.rollback();
      return res.status(400).json({ message: "Hay ítems que no son de este subcontrato." });
    }

    const conCertificado = new Set();
    for (const c of d.todos) for (const ci of d.certItemsPorCert[c.id] || []) conCertificado.add(ci.subcontrato_item_id);

    const quedan = new Set(datos.items.filter((i) => i.id).map((i) => i.id));
    const aBorrar = d.items.filter((i) => !quedan.has(i.id));
    const trabado = aBorrar.find((i) => conCertificado.has(i.id));
    if (trabado) {
      await t.rollback();
      return res.status(400).json({ message: `No se puede sacar el ítem "${trabado.descripcion}": ya tiene cantidades certificadas.` });
    }
    const huerfano = datos.items.find((i) => i.item_origen_id && aBorrar.some((b) => b.id === i.item_origen_id));
    if (huerfano) {
      await t.rollback();
      return res.status(400).json({ message: `El adicional "${huerfano.descripcion}" agranda un rubro que estás sacando.` });
    }

    await d.sub.update(datos.cabecera, { transaction: t });
    if (aBorrar.length) {
      await SubcontratoActualizacionItem.destroy({ where: { subcontrato_item_id: aBorrar.map((i) => i.id) }, transaction: t });
      await SubcontratoItem.destroy({ where: { id: aBorrar.map((i) => i.id) }, transaction: t });
    }
    for (const it of datos.items) {
      const { id, ...campos } = it;
      if (id) await SubcontratoItem.update(campos, { where: { id }, transaction: t });
      else await SubcontratoItem.create({ ...campos, subcontrato_id: d.sub.id }, { transaction: t });
    }

    await t.commit();
    return res.json({ ok: true, message: "Subcontrato actualizado" });
  } catch (error) {
    await t.rollback();
    console.error("Error editando subcontrato:", error);
    return res.status(500).json({ message: "Error al editar el subcontrato" });
  }
});

/* ======================================================
   BORRAR — solo si no tiene certificados vigentes
====================================================== */
router.delete("/:obraId/subcontratos/:subId", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }
    if (d.vigentes.length) {
      await t.rollback();
      return res.status(400).json({ message: "El subcontrato tiene certificados. Para cerrarlo, cambiale el estado a finalizado o anulado." });
    }
    if (d.pagos.length) {
      await t.rollback();
      return res.status(400).json({ message: "El subcontrato tiene pagos o anticipos registrados. Para cerrarlo, cambiale el estado a finalizado o anulado." });
    }
    const certIds = d.todos.map((c) => c.id);
    if (certIds.length) {
      await SubcontratoDescuento.destroy({ where: { certificado_id: certIds }, transaction: t });
      await SubcontratoCertificadoItem.destroy({ where: { certificado_id: certIds }, transaction: t });
      await SubcontratoCertificado.destroy({ where: { id: certIds }, transaction: t });
    }
    if (d.actualizaciones.length) {
      const actIds = d.actualizaciones.map((a) => a.id);
      await SubcontratoActualizacionItem.destroy({ where: { actualizacion_id: actIds }, transaction: t });
      await SubcontratoActualizacion.destroy({ where: { id: actIds }, transaction: t });
    }
    await SubcontratoItem.destroy({ where: { subcontrato_id: d.sub.id }, transaction: t });
    await d.sub.destroy({ transaction: t });
    await t.commit();
    return res.json({ ok: true, message: "Subcontrato borrado" });
  } catch (error) {
    await t.rollback();
    console.error("Error borrando subcontrato:", error);
    return res.status(500).json({ message: "Error al borrar el subcontrato" });
  }
});

/* ======================================================
   CERTIFICADOS
====================================================== */

/** La planilla de un certificado, con cabecera y descuentos. */
function armarPlanilla(d, cert) {
  // Los precios que rigen al FIN del período.
  const p = planillaDe({
    items: itemsA(d, cert.hasta), certificados: d.vigentes, certItemsPorCert: d.certItemsPorCert,
    descuentos: d.descuentosPorCert[cert.id] || [], certificado: cert, actualizaciones: d.actualizaciones,
  });
  const rige = actualizacionEn(d.actualizaciones, cert.hasta);
  const ultimo = d.vigentes[d.vigentes.length - 1];
  // Los anticipos contra lo que descontaron LOS DEMÁS certificados: lo que
  // descuenta este se está editando en pantalla, y ella hace la cuenta.
  const anticipos = anticiposDe(
    d.pagos, d.vigentes.filter((c) => c.id !== cert.id).flatMap((c) => d.descuentosPorCert[c.id] || [])
  );
  return {
    subcontrato: datosCabecera(d.sub),
    certificado: {
      id: cert.id || null, numero: cert.numero, desde: norm(cert.desde), hasta: norm(cert.hasta),
      fecha: norm(cert.fecha) || null, anulado: !!cert.anulado, observaciones: cert.observaciones || null,
    },
    filas: p.filas,
    totales: p.totales,
    // Con qué precios va: los de la OC o los de una actualización.
    actualizacion: rige ? { numero: rige.numero, fecha_vigencia: rige.fecha_vigencia, motivo: rige.motivo } : null,
    actualizaciones: d.actualizaciones.map((a) => ({ numero: a.numero, fecha_vigencia: a.fecha_vigencia, motivo: a.motivo })),
    descuentos: (d.descuentosPorCert[cert.id] || []).map((x) => ({ tipo: x.tipo, concepto: x.concepto, importe: Number(x.importe) })),
    pagos: (cert.id ? d.pagosPorCert[cert.id] || [] : []).map((p) => pagoPlano(p, d)),
    anticipos: {
      total: anticipos.total,
      descontado_otros: anticipos.descontado,
      lista: anticipos.lista.map((p) => pagoPlano(p, d)),
    },
    // Se corrige cualquiera que no esté anulado: el "anterior" de los
    // siguientes se calcula, no se copia, así que se acomoda solo. Anular, en
    // cambio, solo el último.
    editable: !cert.id || !cert.anulado,
    es_ultimo: !cert.id || cert.id === ultimo?.id,
  };
}

/** Quién lo cargó y quién lo corrigió, con nombre. */
async function autoresDe(cert) {
  const ids = [cert.creado_por_id, cert.editado_por_id].filter(Boolean);
  const nombres = new Map(
    (ids.length ? await Usuario.findAll({ where: { id: ids }, attributes: ["id", "nombre"], raw: true }) : [])
      .map((u) => [u.id, u.nombre])
  );
  return {
    cargado_por: nombres.get(cert.creado_por_id) || null,
    corregido: cert.editado_por_id
      ? { por: nombres.get(cert.editado_por_id) || null, el: cert.updatedAt || null }
      : null,
  };
}

router.get("/:obraId/subcontratos/:subId/certificados/nuevo", authMiddleware, LEER, async (req, res) => {
  try {
    const { obraId, subId } = req.params;
    const d = await cargar(obraId, subId);
    if (!d) return res.status(404).json({ message: "Subcontrato no encontrado" });
    const ultimo = d.vigentes[d.vigentes.length - 1];
    const periodo = sugerirPeriodo({
      ultimoHasta: ultimo ? norm(ultimo.hasta) : null,
      inicio: d.sub.fecha_inicio || d.sub.fecha_contrato,
      periodicidad: d.sub.periodicidad,
    });
    // El siguiente al último vigente: el número de uno eliminado queda libre.
    const numero = d.vigentes.reduce((m, c) => Math.max(m, c.numero), 0) + 1;
    return res.json(armarPlanilla(d, { id: null, numero, desde: periodo.desde, hasta: periodo.hasta, fecha: hoyISO() }));
  } catch (error) {
    console.error("Error certificado nuevo:", error);
    return res.status(500).json({ message: "Error al preparar el certificado" });
  }
});

router.get("/:obraId/subcontratos/:subId/certificados/:certId", authMiddleware, LEER, async (req, res) => {
  try {
    const { obraId, subId, certId } = req.params;
    const d = await cargar(obraId, subId);
    if (!d) return res.status(404).json({ message: "Subcontrato no encontrado" });
    const cert = d.todos.find((c) => c.id === Number(certId));
    if (!cert) return res.status(404).json({ message: "Certificado no encontrado" });
    return res.json({ ...armarPlanilla(d, cert), ...(await autoresDe(cert)) });
  } catch (error) {
    console.error("Error planilla certificado:", error);
    return res.status(500).json({ message: "Error al cargar el certificado" });
  }
});

/**
 * Valida un certificado. `anteriorHasta` es el cierre del certificado previo y
 * `siguiente` el que viene después (al corregir uno del medio): los períodos
 * no se pueden pisar.
 *
 * `nuevos` son rubros que no estaban en la OC y se cargan directo en el
 * certificado: se registran como adicional "ítem nuevo".
 */
function validarCertificado({ body, d, anteriorHasta, siguiente = null }) {
  const desde = norm(body.desde);
  const hasta = norm(body.hasta);
  if (!esFecha(desde) || !esFecha(hasta) || desde > hasta) return { error: "Indicá el período: desde y hasta." };
  if (anteriorHasta && desde <= anteriorHasta) {
    return { error: `El período se pisa con el certificado anterior, que llega hasta el ${fechaTexto(anteriorHasta)}.` };
  }
  if (siguiente && hasta >= norm(siguiente.desde)) {
    return { error: `El período se pisa con el certificado siguiente (N° ${siguiente.numero}), que empieza el ${fechaTexto(siguiente.desde)}.` };
  }
  if (body.fecha && !esFecha(norm(body.fecha))) return { error: "La fecha del certificado no es válida." };

  const itemsPorId = new Map(d.items.map((i) => [i.id, i]));
  const vistos = new Set();
  const items = [];
  for (const ci of Array.isArray(body.items) ? body.items : []) {
    const id = Number(ci.subcontrato_item_id);
    const cantidad = Number(ci.cantidad);
    if (!itemsPorId.has(id)) return { error: "Hay ítems que no son de este subcontrato." };
    if (!Number.isFinite(cantidad) || cantidad < 0) return { error: "Hay cantidades inválidas." };
    if (vistos.has(id)) return { error: "Un ítem aparece dos veces en el certificado." };
    vistos.add(id);
    items.push({ id, cantidad: r4(cantidad) });
  }

  const nuevos = [];
  const claves = new Set();
  for (const n of Array.isArray(body.nuevos) ? body.nuevos : []) {
    const descripcion = String(n.descripcion || "").trim();
    const cantidad = Number(n.cantidad);
    const precio = Number(n.precio_unitario);
    const clave = String(n.clave || descripcion);
    if (!descripcion) return { error: "Un ítem nuevo necesita descripción." };
    if (!Number.isFinite(cantidad) || cantidad <= 0) return { error: `El ítem nuevo "${descripcion}" necesita una cantidad mayor a 0.` };
    if (!Number.isFinite(precio) || precio < 0) return { error: `El ítem nuevo "${descripcion}" tiene un precio inválido.` };
    if (claves.has(clave)) return { error: `El ítem nuevo "${descripcion}" está repetido.` };
    claves.add(clave);
    nuevos.push({
      clave, descripcion: descripcion.slice(0, 600), unidad: String(n.unidad || "").trim().slice(0, 30) || null,
      numero: String(n.numero || "").trim() || null, cantidad: r4(cantidad), precio_unitario: r2(precio),
    });
  }

  const descuentos = [];
  for (const x of Array.isArray(body.descuentos) ? body.descuentos : []) {
    const importe = Number(x.importe);
    const tipo = TIPOS_DESCUENTO.includes(x.tipo) ? x.tipo : "otro";
    const concepto = String(x.concepto || "").trim();
    if (!Number.isFinite(importe) || importe <= 0) return { error: "Cada descuento necesita un importe mayor a 0." };
    if (tipo === "otro" && !concepto) return { error: "Un descuento de tipo 'otro' necesita que digas qué es." };
    descuentos.push({ tipo, concepto: concepto || null, importe: r2(importe) });
  }

  if (!items.some((i) => i.cantidad > 0) && !nuevos.length && !descuentos.length) {
    return { error: "El certificado está vacío: cargá cantidades, ítems nuevos o descuentos." };
  }
  return {
    desde, hasta, fecha: body.fecha ? norm(body.fecha) : null, observaciones: body.observaciones || null,
    items, nuevos, descuentos,
  };
}

/**
 * Lo que este certificado registraría como ADICIONAL: rubros que superan lo
 * contratado ("mayor cantidad") y rubros que no existían ("ítem nuevo").
 * Los ítems que nacieron en este mismo certificado no cuentan: su cantidad
 * acordada es justamente la que se certifica.
 */
function extrasDe(d, datos, cert) {
  const previo = {};
  for (const c of d.vigentes) {
    if (cert && c.id === cert.id) continue;
    for (const ci of d.certItemsPorCert[c.id] || []) {
      previo[ci.subcontrato_item_id] = (previo[ci.subcontrato_item_id] || 0) + Number(ci.cantidad);
    }
  }
  const extras = [];
  for (const ci of datos.items) {
    if (ci.cantidad <= 0) continue;
    const it = d.items.find((i) => i.id === ci.id);
    if (cert && it.creado_en_certificado_id === cert.id) continue;
    const exced = (previo[ci.id] || 0) + ci.cantidad - Number(it.cantidad);
    if (exced > TOLERANCIA) {
      extras.push({
        tipo: "de_mas",
        subcontrato_item_id: it.id,
        descripcion: it.descripcion,
        unidad: it.unidad,
        cantidad: r4(exced),
        mensaje: `"${it.descripcion}": se certifican ${r4(exced)} ${it.unidad || ""} más de lo contratado (${r4(it.cantidad)}). Se registra como adicional por mayor cantidad.`,
      });
    }
  }
  for (const n of datos.nuevos) {
    extras.push({
      tipo: "nuevo",
      descripcion: n.descripcion,
      unidad: n.unidad,
      cantidad: n.cantidad,
      mensaje: `"${n.descripcion}" no está en la orden de compra. Se registra como adicional: ítem nuevo (${n.cantidad} ${n.unidad || ""}).`,
    });
  }
  return extras;
}

/** Si hay extras sin confirmar, se frena y se le devuelve a la pantalla qué preguntar. */
function pedirConfirmacion(res, extras) {
  return res.status(409).json({
    requiere_confirmacion: true,
    extras,
    message: extras.length === 1
      ? "Hay un trabajo extra en este certificado. ¿Lo registramos como adicional?"
      : `Hay ${extras.length} trabajos extra en este certificado. ¿Los registramos como adicionales?`,
  });
}

/** Crea los ítems nuevos (adicional "ítem nuevo") nacidos en este certificado. */
async function crearNuevos({ d, datos, cert, t }) {
  const orden = d.items.reduce((m, i) => Math.max(m, i.orden), 0);
  const creados = [];
  for (const [k, n] of datos.nuevos.entries()) {
    const item = await SubcontratoItem.create({
      subcontrato_id: d.sub.id, pliego_item_id: null, numero: n.numero, descripcion: n.descripcion,
      unidad: n.unidad, cantidad: n.cantidad, precio_unitario: n.precio_unitario,
      origen: "adicional", tipo_adicional: "nuevo", creado_en_certificado_id: cert.id, orden: orden + k + 1,
    }, { transaction: t });
    creados.push({ id: item.id, cantidad: n.cantidad, precio_unitario: n.precio_unitario });
  }
  return creados;
}

async function guardarLineas({ cert, lineas, descuentos, t }) {
  const conCantidad = lineas.filter((l) => l.cantidad > 0);
  if (conCantidad.length) {
    await SubcontratoCertificadoItem.bulkCreate(
      conCantidad.map((l) => ({ certificado_id: cert.id, subcontrato_item_id: l.id, cantidad: l.cantidad, precio_unitario: l.precio_unitario })),
      { transaction: t }
    );
  }
  if (descuentos.length) {
    await SubcontratoDescuento.bulkCreate(descuentos.map((x) => ({ ...x, certificado_id: cert.id })), { transaction: t });
  }
}

router.post("/:obraId/subcontratos/:subId/certificados", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }
    if (d.sub.estado === "anulado") { await t.rollback(); return res.status(400).json({ message: "El subcontrato está anulado." }); }

    const ultimo = d.vigentes[d.vigentes.length - 1];
    const datos = validarCertificado({ body: req.body, d, anteriorHasta: ultimo ? norm(ultimo.hasta) : null });
    if (datos.error) { await t.rollback(); return res.status(400).json({ message: datos.error }); }

    const extras = extrasDe(d, datos, null);
    if (extras.length && req.body.confirmar_extras !== true) { await t.rollback(); return pedirConfirmacion(res, extras); }

    // El siguiente al último vigente: el número de uno eliminado queda libre.
    const numero = d.vigentes.reduce((m, c) => Math.max(m, c.numero), 0) + 1;
    const cert = await SubcontratoCertificado.create({
      subcontrato_id: d.sub.id, numero, desde: datos.desde, hasta: datos.hasta,
      fecha: datos.fecha || hoyISO(), observaciones: datos.observaciones, creado_por_id: req.user?.id || null,
    }, { transaction: t });

    const itemsPorId = new Map(d.items.map((i) => [i.id, i]));
    const nuevos = await crearNuevos({ d, datos, cert, t });
    await guardarLineas({
      cert, t, descuentos: datos.descuentos,
      lineas: [
        // Precio congelado: el que rige al fin del período (la OC o la última
        // actualización vigente ese día).
        ...datos.items.map((l) => ({ ...l, precio_unitario: precioEn(itemsPorId.get(l.id), datos.hasta, d.actualizaciones) })),
        ...nuevos,
      ],
    });

    await t.commit();
    return res.status(201).json({
      ok: true, id: cert.id, numero, adicionales_registrados: extras,
      message: `Certificado N° ${numero} guardado${extras.length ? ` con ${extras.length} adicional(es)` : ""}`,
    });
  } catch (error) {
    await t.rollback();
    console.error("Error creando certificado de subcontrato:", error);
    return res.status(500).json({ message: "Error al guardar el certificado" });
  }
});

router.put("/:obraId/subcontratos/:subId/certificados/:certId", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId, certId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }
    const cert = d.vigentes.find((c) => c.id === Number(certId));
    if (!cert) { await t.rollback(); return res.status(404).json({ message: "Certificado no encontrado" }); }
    // Se corrige cualquiera. Antes solo el último, para no cambiar el
    // "anterior" de los siguientes; pero el anterior se calcula siempre de los
    // certificados previos, así que corregir uno del medio solo mueve el
    // anterior y el acumulado de los que siguen: lo certificado en cada uno
    // (su cantidad por su precio congelado) no cambia.
    const pos = d.vigentes.findIndex((c) => c.id === cert.id);
    const previo = d.vigentes[pos - 1];
    const siguiente = d.vigentes[pos + 1] || null;
    const datos = validarCertificado({ body: req.body, d, anteriorHasta: previo ? norm(previo.hasta) : null, siguiente });
    if (datos.error) { await t.rollback(); return res.status(400).json({ message: datos.error }); }

    const extras = extrasDe(d, datos, cert);
    if (extras.length && req.body.confirmar_extras !== true) { await t.rollback(); return pedirConfirmacion(res, extras); }

    const preciosPrevios = Object.fromEntries(
      (d.certItemsPorCert[cert.id] || []).map((ci) => [ci.subcontrato_item_id, Number(ci.precio_unitario)])
    );
    // Un ítem nuevo que nació en este certificado y se lleva a cero se borra
    // de la OC; si un certificado posterior lo sigue certificando, no se puede.
    const cantidadNueva = new Map(datos.items.map((l) => [l.id, l.cantidad]));
    for (const it of d.items.filter((i) => i.creado_en_certificado_id === cert.id)) {
      if (cantidadNueva.get(it.id)) continue;
      const otro = d.vigentes.find((c) => c.id !== cert.id && (d.certItemsPorCert[c.id] || []).some((ci) => ci.subcontrato_item_id === it.id));
      if (otro) {
        await t.rollback();
        return res.status(400).json({
          message: `"${it.descripcion}" nació en este certificado y el N° ${otro.numero} también lo certifica: no se puede llevar a cero acá.`,
        });
      }
    }

    await SubcontratoCertificado.update(
      {
        desde: datos.desde, hasta: datos.hasta, fecha: datos.fecha || cert.fecha, observaciones: datos.observaciones,
        editado_por_id: req.user?.id || null,
      },
      { where: { id: cert.id }, transaction: t }
    );
    await SubcontratoCertificadoItem.destroy({ where: { certificado_id: cert.id }, transaction: t });
    await SubcontratoDescuento.destroy({ where: { certificado_id: cert.id }, transaction: t });

    // Los ítems nuevos que nacieron en este certificado acompañan la
    // corrección: su cantidad acordada es la certificada, y si se lleva a
    // cero, el ítem desaparece.
    const itemsPorId = new Map(d.items.map((i) => [i.id, i]));
    const cantidadPorId = new Map(datos.items.map((l) => [l.id, l.cantidad]));
    const nacidos = d.items.filter((i) => i.creado_en_certificado_id === cert.id);
    const aBorrar = [];
    for (const it of nacidos) {
      const q = cantidadPorId.get(it.id) || 0;
      if (q > 0) await SubcontratoItem.update({ cantidad: q }, { where: { id: it.id }, transaction: t });
      else aBorrar.push(it.id);
    }
    if (aBorrar.length) await SubcontratoItem.destroy({ where: { id: aBorrar }, transaction: t });

    const nuevos = await crearNuevos({ d, datos, cert, t });
    // Al corregir se conserva el precio congelado, salvo que el nuevo fin del
    // período caiga bajo otros precios (se corrió la fecha "hasta" más allá de
    // una actualización, o para antes): ahí manda el que rige ese día.
    const precioAl = (it, fecha) => precioEn(it, fecha, d.actualizaciones);
    await guardarLineas({
      cert, t, descuentos: datos.descuentos,
      lineas: [
        ...datos.items.filter((l) => !aBorrar.includes(l.id)).map((l) => {
          const it = itemsPorId.get(l.id);
          const cambia = precioAl(it, datos.hasta) !== precioAl(it, norm(cert.hasta));
          return { ...l, precio_unitario: cambia ? precioAl(it, datos.hasta) : (preciosPrevios[l.id] ?? precioAl(it, datos.hasta)) };
        }),
        ...nuevos,
      ],
    });

    // Lo ya pagado no puede quedar por encima de lo que el certificado manda
    // pagar: el pago quedaría de más sin que nadie lo vea.
    const pagado = pagadoDe(d, cert);
    if (pagado > 0) {
      const despues = await cargar(obraId, subId, t);
      const aPagar = armarPlanilla(despues, despues.vigentes.find((c) => c.id === cert.id)).totales.a_pagar;
      if (pagado > r2(aPagar) + 0.01) {
        await t.rollback();
        return res.status(400).json({
          message: `Al certificado N° ${cert.numero} ya se le pagaron ${pesos(pagado)} y con esta corrección quedaría en ${pesos(aPagar)} a pagar. `
            + "Corregí o borrá primero el pago (o pasá la diferencia a anticipo).",
        });
      }
    }

    await t.commit();
    return res.json({ ok: true, adicionales_registrados: extras, message: `Certificado N° ${cert.numero} corregido` });
  } catch (error) {
    await t.rollback();
    console.error("Error editando certificado de subcontrato:", error);
    return res.status(500).json({ message: "Error al corregir el certificado" });
  }
});

/* ======================================================
   ELIMINAR el ÚLTIMO certificado
   Antes se anulaba: quedaba guardado y el próximo tomaba el número siguiente,
   así que la numeración quedaba con un hueco (en Loza, Paul Groussac, el
   N° 14). Ahora se borra con sus cantidades, sus descuentos y los ítems nuevos
   que creó, y su número queda libre para el próximo (lo pidió José).
   Solo el último: borrar uno del medio dejaría el hueco igual y cambiaría el
   "anterior" de los siguientes. Si uno del medio está mal, se corrige.
====================================================== */
async function eliminarUltimo(req, res) {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId, certId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }
    const cert = d.vigentes.find((c) => c.id === Number(certId));
    if (!cert) { await t.rollback(); return res.status(404).json({ message: "Certificado no encontrado" }); }
    if (cert.id !== d.vigentes[d.vigentes.length - 1].id) {
      await t.rollback();
      return res.status(400).json({
        message: "Solo se puede eliminar el último certificado: borrar uno del medio dejaría un hueco en la numeración. Si está mal, corregilo.",
      });
    }
    if ((d.pagosPorCert[cert.id] || []).length) {
      await t.rollback();
      return res.status(400).json({
        message: `El certificado N° ${cert.numero} tiene pagos registrados (${pesos(pagadoDe(d, cert))}). `
          + "Borralos primero: si no, el pago quedaría suelto, sin certificado.",
      });
    }

    // Los ítems nuevos que nacieron en este certificado se van con él: no
    // tienen nada certificado en otro lado.
    const nacidos = d.items.filter((i) => i.creado_en_certificado_id === cert.id).map((i) => i.id);
    if (nacidos.length) {
      await SubcontratoActualizacionItem.destroy({ where: { subcontrato_item_id: nacidos }, transaction: t });
      await SubcontratoCertificadoItem.destroy({ where: { subcontrato_item_id: nacidos }, transaction: t });
      await SubcontratoItem.destroy({ where: { id: nacidos }, transaction: t });
    }
    await SubcontratoDescuento.destroy({ where: { certificado_id: cert.id }, transaction: t });
    await SubcontratoCertificadoItem.destroy({ where: { certificado_id: cert.id }, transaction: t });
    await SubcontratoCertificado.destroy({ where: { id: cert.id }, transaction: t });
    await t.commit();
    return res.json({
      ok: true,
      message: `Certificado N° ${cert.numero} eliminado: el próximo vuelve a ser el N° ${cert.numero}.`,
      numero_libre: cert.numero,
      items_quitados: nacidos.length,
    });
  } catch (error) {
    await t.rollback();
    console.error("Error eliminando certificado de subcontrato:", error);
    return res.status(500).json({ message: "Error al eliminar el certificado" });
  }
}

router.delete("/:obraId/subcontratos/:subId/certificados/:certId", authMiddleware, ESCRIBIR, eliminarUltimo);
// La ruta de antes, para la pantalla que todavía no se desplegó: ahora elimina
// igual, así tampoco deja huecos en la numeración.
router.post("/:obraId/subcontratos/:subId/certificados/:certId/anular", authMiddleware, ESCRIBIR, eliminarUltimo);

/* ======================================================
   ACTUALIZACIONES DE PRECIO
   · Rige desde una fecha: los certificados cuyo período termina ese día o
     después van con los precios nuevos.
   · Solo puede regir después del último certificado. Lo ya certificado no se
     revalúa ni se ajusta después (lo definió José).
   · Una vez que un certificado la usó, no se corrige ni se borra.
====================================================== */

/**
 * Valida una actualización. `actual` es la que se corrige (null si es nueva).
 * Guarda solo los ítems cuyo precio cambia respecto del que regía el día antes.
 */
function validarActualizacion({ body, d, actual }) {
  const fecha = norm(body.fecha_vigencia);
  if (!esFecha(fecha)) return { error: "Indicá desde qué fecha rigen los precios nuevos." };
  if (d.ultimoHasta && fecha <= d.ultimoHasta) {
    return {
      error: `Los precios nuevos tienen que regir después del último certificado, que llega hasta el ${fechaTexto(d.ultimoHasta)}. `
        + "Lo ya certificado no se cambia: si la actualización llegó tarde, la diferencia se arregla aparte.",
    };
  }
  const otras = d.actualizaciones.filter((a) => !actual || a.id !== actual.id);
  if (otras.some((a) => a.fecha_vigencia === fecha)) {
    return { error: `Ya hay una actualización que rige desde el ${fechaTexto(fecha)}: corregí esa en vez de cargar otra.` };
  }

  const itemsPorId = new Map(d.items.map((i) => [i.id, i]));
  const diaAnterior = sumarDias(fecha, -1);
  const vistos = new Set();
  const precios = [];
  for (const r of Array.isArray(body.items) ? body.items : []) {
    const id = Number(r.subcontrato_item_id);
    const precio = Number(r.precio_unitario);
    const it = itemsPorId.get(id);
    if (!it) return { error: "Hay ítems que no son de este subcontrato." };
    if (vistos.has(id)) return { error: `El ítem "${it.descripcion}" aparece dos veces.` };
    vistos.add(id);
    if (!Number.isFinite(precio) || precio < 0) return { error: `El precio nuevo de "${it.descripcion}" no es válido.` };
    // Un ítem que queda igual no se guarda: si no, una actualización posterior
    // de otro ítem lo "tocaría" sin motivo.
    if (r2(precio) === precioEn(it, diaAnterior, otras)) continue;
    precios.push({ subcontrato_item_id: id, precio_unitario: r2(precio) });
  }
  if (!precios.length) return { error: "Ningún precio cambia: no hay nada que actualizar." };

  return { fecha, motivo: String(body.motivo || "").trim().slice(0, 300) || null, precios };
}

router.post("/:obraId/subcontratos/:subId/actualizaciones", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }
    if (d.sub.estado === "anulado") { await t.rollback(); return res.status(400).json({ message: "El subcontrato está anulado." }); }

    const datos = validarActualizacion({ body: req.body, d, actual: null });
    if (datos.error) { await t.rollback(); return res.status(400).json({ message: datos.error }); }

    const numero = d.actualizaciones.reduce((m, a) => Math.max(m, a.numero), 0) + 1;
    const act = await SubcontratoActualizacion.create({
      subcontrato_id: d.sub.id, numero, fecha_vigencia: datos.fecha, motivo: datos.motivo,
      creado_por_id: req.user?.id || null,
    }, { transaction: t });
    await SubcontratoActualizacionItem.bulkCreate(
      datos.precios.map((p) => ({ ...p, actualizacion_id: act.id })), { transaction: t }
    );
    await t.commit();
    return res.status(201).json({
      ok: true, id: act.id, numero,
      message: `Actualización N° ${numero}: ${datos.precios.length} precio(s) nuevo(s) desde el ${fechaTexto(datos.fecha)}`,
    });
  } catch (error) {
    await t.rollback();
    console.error("Error creando actualización de precios:", error);
    return res.status(500).json({ message: "Error al guardar la actualización" });
  }
});

/** Carga la actualización y frena si un certificado ya usó sus precios. */
async function actualizacionEditable(req, res, t) {
  const { obraId, subId, actId } = req.params;
  const d = await cargar(obraId, subId, t);
  if (!d) { res.status(404).json({ message: "Subcontrato no encontrado" }); return null; }
  const act = d.actualizaciones.find((a) => a.id === Number(actId));
  if (!act) { res.status(404).json({ message: "Actualización no encontrada" }); return null; }
  const usa = certificadoQueUsa(d, act);
  if (usa) {
    res.status(400).json({
      message: `El certificado N° ${usa.numero} ya se hizo con estos precios: la actualización no se puede cambiar. `
        + "Si hay que corregir un precio, cargá otra actualización.",
    });
    return null;
  }
  return { d, act };
}

router.put("/:obraId/subcontratos/:subId/actualizaciones/:actId", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const r = await actualizacionEditable(req, res, t);
    if (!r) { await t.rollback(); return; }
    const datos = validarActualizacion({ body: req.body, d: r.d, actual: r.act });
    if (datos.error) { await t.rollback(); return res.status(400).json({ message: datos.error }); }

    await SubcontratoActualizacion.update(
      { fecha_vigencia: datos.fecha, motivo: datos.motivo }, { where: { id: r.act.id }, transaction: t }
    );
    await SubcontratoActualizacionItem.destroy({ where: { actualizacion_id: r.act.id }, transaction: t });
    await SubcontratoActualizacionItem.bulkCreate(
      datos.precios.map((p) => ({ ...p, actualizacion_id: r.act.id })), { transaction: t }
    );
    await t.commit();
    return res.json({ ok: true, message: `Actualización N° ${r.act.numero} corregida` });
  } catch (error) {
    await t.rollback();
    console.error("Error corrigiendo actualización de precios:", error);
    return res.status(500).json({ message: "Error al corregir la actualización" });
  }
});

router.delete("/:obraId/subcontratos/:subId/actualizaciones/:actId", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const r = await actualizacionEditable(req, res, t);
    if (!r) { await t.rollback(); return; }
    await SubcontratoActualizacionItem.destroy({ where: { actualizacion_id: r.act.id }, transaction: t });
    await SubcontratoActualizacion.destroy({ where: { id: r.act.id }, transaction: t });
    await t.commit();
    return res.json({ ok: true, message: `Actualización N° ${r.act.numero} borrada` });
  } catch (error) {
    await t.rollback();
    console.error("Error borrando actualización de precios:", error);
    return res.status(500).json({ message: "Error al borrar la actualización" });
  }
});

/* ======================================================
   PAGOS Y ANTICIPOS
   · Con certificado, paga ese certificado: entre todos sus pagos no pueden
     pasar su total a pagar. Lo que se le dé de más es un anticipo.
   · Sin certificado, es un ANTICIPO: se descuenta después en un certificado
     como "adelanto", y mientras no se descuente la planilla lo avisa.
   · Cada pago lleva su forma y sus datos: un cheque o un echeq, número y
     banco (y su vencimiento si es diferido); una transferencia, el número de
     operación y la cuenta a la que se mandó; el efectivo, quién lo recibió.
====================================================== */

const NOMBRE_FORMA = { transferencia: "transferencia", cheque: "cheque", echeq: "echeq", efectivo: "efectivo", otro: "otra forma" };

/** Valida un pago. `actual` es el que se corrige (null si es nuevo). */
function validarPago({ body, d, actual = null }) {
  const certId = body.certificado_id ? Number(body.certificado_id) : null;
  const cert = certId ? d.vigentes.find((c) => c.id === certId) : null;
  if (certId && !cert) return { error: "Ese certificado no es de este subcontratista." };

  const fecha = norm(body.fecha);
  if (!esFecha(fecha)) return { error: "Indicá la fecha del pago." };
  if (fecha > hoyISO()) {
    return {
      error: "La fecha del pago no puede ser posterior a hoy: se carga cuando se pagó. "
        + "Un cheque diferido va con la fecha en que se entregó, y su vencimiento aparte.",
    };
  }
  const importe = Number(body.importe);
  if (!Number.isFinite(importe) || importe <= 0) return { error: "El importe tiene que ser mayor a 0." };
  const forma = body.forma;
  if (!FORMAS_PAGO.includes(forma)) return { error: "Elegí la forma de pago: transferencia, cheque, echeq, efectivo u otra." };

  const texto = (v, largo) => String(v ?? "").trim().slice(0, largo) || null;
  const datos = {
    banco: texto(body.banco, 120), numero: texto(body.numero, 80), cuenta_destino: texto(body.cuenta_destino, 120),
    recibio: texto(body.recibio, 120), observaciones: texto(body.observaciones, 2000),
  };
  const esCheque = forma === "cheque" || forma === "echeq";
  const vencimiento = esCheque && body.vencimiento ? norm(body.vencimiento) : null;
  if (esCheque) {
    if (!datos.numero) return { error: `Falta el número del ${NOMBRE_FORMA[forma]}.` };
    if (!datos.banco) return { error: `Falta el banco del ${NOMBRE_FORMA[forma]}.` };
    if (vencimiento && !esFecha(vencimiento)) return { error: "La fecha de vencimiento no es válida." };
    if (vencimiento && vencimiento < fecha) return { error: "El cheque no puede vencer antes del día en que se entregó." };
  }
  if (forma === "otro" && !datos.observaciones) return { error: "Si se pagó de otra forma, contá cuál en las observaciones." };

  if (cert) {
    const aPagar = armarPlanilla(d, cert).totales.a_pagar;
    const otros = r2((d.pagosPorCert[cert.id] || [])
      .filter((p) => !actual || p.id !== actual.id)
      .reduce((s, p) => s + Number(p.importe), 0));
    if (r2(otros + importe) > r2(aPagar) + 0.01) {
      const falta = r2(Math.max(0, aPagar - otros));
      return {
        error: (falta > 0
          ? `El certificado N° ${cert.numero} tiene ${pesos(aPagar)} a pagar${otros ? ` y ya se pagaron ${pesos(otros)}` : ""}: falta ${pesos(falta)}. `
          : `El certificado N° ${cert.numero} ya está pagado (${pesos(aPagar)}). `)
          + "Si se le dio de más, cargá la diferencia como anticipo.",
      };
    }
  }

  return {
    certificado_id: cert ? cert.id : null, tipo: cert ? "pago" : "anticipo",
    fecha, importe: r2(importe), forma, vencimiento, ...datos,
  };
}

const dichoDelPago = (datos, cert) => (datos.tipo === "anticipo"
  ? `Anticipo de ${pesos(datos.importe)} registrado. Se descuenta en un certificado, como adelanto.`
  : `Pago de ${pesos(datos.importe)} registrado en el certificado N° ${cert.numero}.`);

router.post("/:obraId/subcontratos/:subId/pagos", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }
    if (d.sub.estado === "anulado") { await t.rollback(); return res.status(400).json({ message: "El subcontrato está anulado." }); }
    const datos = validarPago({ body: req.body, d });
    if (datos.error) { await t.rollback(); return res.status(400).json({ message: datos.error }); }
    const pago = await SubcontratoPago.create(
      { ...datos, subcontrato_id: d.sub.id, creado_por_id: req.user?.id || null }, { transaction: t }
    );
    await t.commit();
    const cert = d.vigentes.find((c) => c.id === datos.certificado_id);
    return res.status(201).json({ ok: true, id: pago.id, message: dichoDelPago(datos, cert) });
  } catch (error) {
    await t.rollback();
    console.error("Error registrando pago de subcontrato:", error);
    return res.status(500).json({ message: "Error al registrar el pago" });
  }
});

router.put("/:obraId/subcontratos/:subId/pagos/:pagoId", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId, pagoId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }
    const actual = d.pagos.find((p) => p.id === Number(pagoId));
    if (!actual) { await t.rollback(); return res.status(404).json({ message: "Pago no encontrado" }); }
    const datos = validarPago({ body: req.body, d, actual });
    if (datos.error) { await t.rollback(); return res.status(400).json({ message: datos.error }); }
    await SubcontratoPago.update({ ...datos, editado_por_id: req.user?.id || null }, { where: { id: actual.id }, transaction: t });
    await t.commit();
    return res.json({ ok: true, message: datos.tipo === "anticipo" ? "Anticipo corregido" : "Pago corregido" });
  } catch (error) {
    await t.rollback();
    console.error("Error corrigiendo pago de subcontrato:", error);
    return res.status(500).json({ message: "Error al corregir el pago" });
  }
});

router.delete("/:obraId/subcontratos/:subId/pagos/:pagoId", authMiddleware, ESCRIBIR, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const { obraId, subId, pagoId } = req.params;
    const d = await cargar(obraId, subId, t);
    if (!d) { await t.rollback(); return res.status(404).json({ message: "Subcontrato no encontrado" }); }
    const actual = d.pagos.find((p) => p.id === Number(pagoId));
    if (!actual) { await t.rollback(); return res.status(404).json({ message: "Pago no encontrado" }); }
    await SubcontratoPago.destroy({ where: { id: actual.id }, transaction: t });
    await t.commit();
    return res.json({ ok: true, message: actual.tipo === "anticipo" ? "Anticipo borrado" : "Pago borrado" });
  } catch (error) {
    await t.rollback();
    console.error("Error borrando pago de subcontrato:", error);
    return res.status(500).json({ message: "Error al borrar el pago" });
  }
});

export default router;
