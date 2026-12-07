import { DataTypes } from "sequelize";
import { sequelize } from "../database.js";

// Lo que se le pagó al subcontratista, con la forma y los datos del pago.
//
// Antes el certificado terminaba en "Total a pagar" y del pago no quedaba
// nada: ni cuándo, ni cómo, ni con qué cheque. Ahora cada pago es un renglón:
//   · con `certificado_id`, paga ese certificado (no puede pasar su total a pagar);
//   · sin certificado, es un ANTICIPO: plata que se le dio antes de certificar.
//     Se descuenta después en un certificado, con un descuento de tipo
//     "adelanto"; mientras no se descuente, el sistema lo avisa.
const SubcontratoPago = sequelize.define(
  "SubcontratoPago",
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    subcontrato_id: { type: DataTypes.INTEGER, allowNull: false },
    certificado_id: { type: DataTypes.INTEGER, allowNull: true },
    tipo: { type: DataTypes.ENUM("pago", "anticipo"), allowNull: false, defaultValue: "pago" },

    fecha: { type: DataTypes.DATEONLY, allowNull: false },
    importe: { type: DataTypes.DECIMAL(15, 2), allowNull: false },
    forma: {
      type: DataTypes.ENUM("transferencia", "cheque", "echeq", "efectivo", "otro"),
      allowNull: false,
      defaultValue: "transferencia",
    },
    // El banco del cheque, o de la cuenta desde la que se transfirió.
    banco: { type: DataTypes.STRING(120), allowNull: true },
    // Número de cheque o echeq, de operación de la transferencia o de recibo.
    numero: { type: DataTypes.STRING(80), allowNull: true },
    // Un cheque diferido: cuándo se puede cobrar.
    vencimiento: { type: DataTypes.DATEONLY, allowNull: true },
    // A qué cuenta del subcontratista se transfirió (CBU, alias o número).
    cuenta_destino: { type: DataTypes.STRING(120), allowNull: true },
    // Quién recibió el efectivo o retiró el cheque.
    recibio: { type: DataTypes.STRING(120), allowNull: true },
    observaciones: { type: DataTypes.TEXT, allowNull: true },

    creado_por_id: { type: DataTypes.INTEGER, allowNull: true },
    editado_por_id: { type: DataTypes.INTEGER, allowNull: true },
  },
  { tableName: "subcontrato_pagos", freezeTableName: true, timestamps: true }
);

export default SubcontratoPago;
