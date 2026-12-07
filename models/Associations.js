// models/associations.js

import Usuario from "./Usuario.js";
import Obra from "./Obra.js";
import PliegoItem from "./PliegoItem.js";
import ItemGeneral from "./ItemGeneral.js";
import Certificacion from "./Certificacion.js";
import CertificacionItem from "./CertificacionItem.js";
// ⚠️ Si tu archivo del modelo se llama planificacion.js en minúscula:
import Planificacion from "./planificacion.js";
import PlanificacionItem from "./planificacionItem.js";
import AvanceObra from "./AvanceObra.js";
import AvanceObraItem from "./AvanceObraItem.js";
import Subcontrato from "./Subcontrato.js";
import SubcontratoItem from "./SubcontratoItem.js";
import { SubcontratoCertificado, SubcontratoCertificadoItem, SubcontratoDescuento } from "./SubcontratoCertificado.js";
import { SubcontratoActualizacion, SubcontratoActualizacionItem } from "./SubcontratoActualizacion.js";
import SubcontratoPago from "./SubcontratoPago.js";
import InformeAvance from "./InformeAvance.js";
import FotoInforme from "./FotoInforme.js";

/* ======================================================
   🔹 OBRAS Y PLIEGO
====================================================== */

Obra.hasMany(PliegoItem, {
  foreignKey: "obraId",      // atributo del modelo PliegoItem
  as: "pliegoItems",
});

PliegoItem.belongsTo(Obra, {
  foreignKey: "obraId",
  as: "obra",
});

ItemGeneral.hasMany(PliegoItem, {
  foreignKey: "ItemGeneralId",
  as: "pliegoItems",
});

PliegoItem.belongsTo(ItemGeneral, {
  foreignKey: "ItemGeneralId",
  as: "itemGeneral",
});

/* ======================================================
   🔹 CERTIFICACIONES
====================================================== */

Obra.hasMany(Certificacion, {
  foreignKey: "obra_id",      // atributo JS del modelo Certificacion
  as: "certificaciones",
});

Certificacion.belongsTo(Obra, {
  foreignKey: "obra_id",
  as: "obra",
});

// 🔹 Auditoría: creador y último editor de la certificación
Certificacion.belongsTo(Usuario, {
  foreignKey: "creado_por_id",
  as: "creador",
});
Certificacion.belongsTo(Usuario, {
  foreignKey: "editado_por_id",
  as: "editor",
});
Certificacion.belongsTo(Usuario, {
  foreignKey: "anulada_por_id",
  as: "anulador",
});

Certificacion.hasMany(CertificacionItem, {
  foreignKey: "CertificacionId",  // atributo del modelo CertificacionItem
  as: "items",
});

CertificacionItem.belongsTo(Certificacion, {
  foreignKey: "CertificacionId",
  as: "items",
});

PliegoItem.hasMany(CertificacionItem, {
  foreignKey: "PliegoItemId",
  as: "certificaciones",
});

CertificacionItem.belongsTo(PliegoItem, {
  foreignKey: "PliegoItemId",
  as: "pliegoItem",
});

/* ======================================================
   🔹 PLANIFICACIONES
====================================================== */

Obra.hasMany(Planificacion, {
  foreignKey: "obraId",     // atributo del modelo Planificacion
  as: "planificaciones",
});

Planificacion.belongsTo(Obra, {
  foreignKey: "obraId",
  as: "obra",
});

Planificacion.hasMany(PlanificacionItem, {
  foreignKey: "planificacion_id",   // atributo del modelo PlanificacionItem
  as: "items",                      // 🔴 ESTE ALIAS ES EL QUE USAMOS EN include
});

PlanificacionItem.belongsTo(Planificacion, {
  foreignKey: "planificacion_id",
  as: "planificacion",
});

PliegoItem.hasMany(PlanificacionItem, {
  foreignKey: "pliego_item_id",
  as: "planificaciones",
});

PlanificacionItem.belongsTo(PliegoItem, {
  foreignKey: "pliego_item_id",
  as: "pliegoItem",
});

/* ======================================================
   🔹 AVANCES DE OBRA
====================================================== */

// AvanceObra: modelo corregido con atributo obraId (field: "obra_id")
Obra.hasMany(AvanceObra, {
  foreignKey: "obra_id",
  as: "avances",
});

AvanceObra.belongsTo(Obra, {
  foreignKey: "obra_id",
  as: "obra",
});

// AvanceObraItem: atributos snake_case (avance_obra_id, pliego_item_id)
AvanceObra.hasMany(AvanceObraItem, {
  foreignKey: "avance_obra_id",
  as: "items",
});

AvanceObraItem.belongsTo(AvanceObra, {
  foreignKey: "avance_obra_id",
  as: "avance",
});

PliegoItem.hasMany(AvanceObraItem, {
  foreignKey: "pliego_item_id",
  as: "avances",
});

AvanceObraItem.belongsTo(PliegoItem, {
  foreignKey: "pliego_item_id",
  as: "pliegoItem",
});

/* ======================================================
   🔹 SUBCONTRATOS
====================================================== */

Obra.hasMany(Subcontrato, { foreignKey: "obra_id", as: "subcontratos" });
Subcontrato.belongsTo(Obra, { foreignKey: "obra_id", as: "obra" });

Subcontrato.hasMany(SubcontratoItem, { foreignKey: "subcontrato_id", as: "items" });
SubcontratoItem.belongsTo(Subcontrato, { foreignKey: "subcontrato_id", as: "subcontrato" });

PliegoItem.hasMany(SubcontratoItem, { foreignKey: "pliego_item_id", as: "subcontratoItems" });
SubcontratoItem.belongsTo(PliegoItem, { foreignKey: "pliego_item_id", as: "pliegoItem" });

// El subcontratista no tiene plan de trabajo: su avance se mide directamente
// contra la orden de compra.

// Certificados del subcontratista, con sus ítems y descuentos.
Subcontrato.hasMany(SubcontratoCertificado, { foreignKey: "subcontrato_id", as: "certificados" });
SubcontratoCertificado.belongsTo(Subcontrato, { foreignKey: "subcontrato_id", as: "subcontrato" });
SubcontratoCertificado.hasMany(SubcontratoCertificadoItem, { foreignKey: "certificado_id", as: "items" });
SubcontratoCertificadoItem.belongsTo(SubcontratoCertificado, { foreignKey: "certificado_id", as: "certificado" });
SubcontratoCertificadoItem.belongsTo(SubcontratoItem, { foreignKey: "subcontrato_item_id", as: "item" });
SubcontratoCertificado.hasMany(SubcontratoDescuento, { foreignKey: "certificado_id", as: "descuentos" });
SubcontratoDescuento.belongsTo(SubcontratoCertificado, { foreignKey: "certificado_id", as: "certificado" });

// Actualizaciones de precio del contrato. Los renglones se borran a mano antes
// que su actualización o que el ítem de la OC (routes/subcontratos.js), así que
// no hace falta que la base los arrastre.
Subcontrato.hasMany(SubcontratoActualizacion, { foreignKey: "subcontrato_id", as: "actualizaciones" });
SubcontratoActualizacion.belongsTo(Subcontrato, { foreignKey: "subcontrato_id", as: "subcontrato" });
SubcontratoActualizacion.hasMany(SubcontratoActualizacionItem, { foreignKey: "actualizacion_id", as: "items" });
SubcontratoActualizacionItem.belongsTo(SubcontratoActualizacion, { foreignKey: "actualizacion_id", as: "actualizacion" });
SubcontratoActualizacionItem.belongsTo(SubcontratoItem, { foreignKey: "subcontrato_item_id", as: "item", constraints: false });

// Pagos y anticipos. Sin restricción en la base: un certificado con pagos no
// se elimina y un subcontrato con pagos no se borra (routes/subcontratos.js).
// Con la restricción de siempre, borrar el certificado dejaba el pago suelto,
// como si fuera un anticipo.
Subcontrato.hasMany(SubcontratoPago, { foreignKey: "subcontrato_id", as: "pagos", constraints: false });
SubcontratoPago.belongsTo(Subcontrato, { foreignKey: "subcontrato_id", as: "subcontrato", constraints: false });
SubcontratoCertificado.hasMany(SubcontratoPago, { foreignKey: "certificado_id", as: "pagos", constraints: false });
SubcontratoPago.belongsTo(SubcontratoCertificado, { foreignKey: "certificado_id", as: "certificado", constraints: false });

/* ======================================================
   🔹 INFORMES DE AVANCE
====================================================== */

Obra.hasMany(InformeAvance, { foreignKey: "obra_id", as: "informesAvance" });
InformeAvance.belongsTo(Obra, { foreignKey: "obra_id", as: "obra" });

// Quién lo firmó. En un informe de obra importa más que en cualquier otra
// pantalla: es el que se le entrega al comitente.
InformeAvance.belongsTo(Usuario, { foreignKey: "creado_por_id", as: "autor" });

// Las fotos que respaldan el informe.
InformeAvance.hasMany(FotoInforme, { foreignKey: "informe_id", as: "fotos" });
FotoInforme.belongsTo(InformeAvance, { foreignKey: "informe_id", as: "informe" });
FotoInforme.belongsTo(Usuario, { foreignKey: "subido_por_id", as: "subidaPor" });

console.log("✅ Asociaciones Sequelize definidas correctamente");
