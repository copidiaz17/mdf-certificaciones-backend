

// routes/usuarios.js
import { Router } from "express";
import bcrypt from "bcryptjs";

import Usuario from "../models/Usuario.js";
import { authMiddleware } from "../routes/auth.js";



const router = Router();

/**
 * POST /api/usuarios
 * Crea un nuevo usuario. Solo puede hacerlo el usuario con id = 1 (isSuperAdmin).
 */
router.post(
  "/",
  authMiddleware,
  async (req, res) => {
    // Solo el superadmin (id = 1) puede crear usuarios
    if (req.user.id !== 1) {
      return res.status(403).json({
        ok: false,
        error: "No tenés permisos para crear usuarios",
      });
    }

    try {
      const { nombre, email, password, rol } = req.body;

      if (!nombre || !email || !password || !rol) {
        return res.status(400).json({
          ok: false,
          error: "Nombre, email, contraseña y rol son obligatorios",
        });
      }

      const rolesPermitidos = ["administrador", "usuario"];
      if (!rolesPermitidos.includes(rol)) {
        return res.status(400).json({
          ok: false,
          error: "El rol debe ser 'administrador' o 'usuario'",
        });
      }

      // Verificar que no exista el email
      const existente = await Usuario.findOne({ where: { email } });
      if (existente) {
        return res.status(400).json({
          ok: false,
          error: "Ya existe un usuario con ese email",
        });
      }

      // Encriptar contraseña
      const hashed = await bcrypt.hash(password, 10);

      // Crear usuario
      const nuevo = await Usuario.create({
        nombre,
        email,
        password: hashed,
        rol, // "administrador" o "usuario"
      });

      return res.status(201).json({
        ok: true,
        usuario: {
          id: nuevo.id,
          nombre: nuevo.nombre,
          email: nuevo.email,
          rol: nuevo.rol,
        },
      });
    } catch (error) {
      console.error("Error creando usuario:", error);
      return res.status(500).json({
        ok: false,
        error: "Error inesperado al crear usuario",
      });
    }
  }
);

/**
 * PUT /api/usuarios/mi-password  { actual, nueva }
 *
 * Cada uno cambia LA SUYA (pedido de José, 07/12/2026). Antes no había forma:
 * la contraseña era la que se puso al crear el usuario, y para cambiarla había
 * que tocar la base. Igual que en el sistema de costos, el administrador no
 * puede ponerle una a otro desde acá: si la elige él, la conoce.
 *
 * Pide la actual aunque la sesión ya esté iniciada: si no, cualquiera que
 * encuentre una sesión abierta se queda con la cuenta.
 */
router.put("/mi-password", authMiddleware, async (req, res) => {
  try {
    const { actual, nueva } = req.body || {};
    if (!actual || !nueva) {
      return res.status(400).json({ message: "Hacen falta la contraseña actual y la nueva." });
    }
    if (String(nueva).length < 8) {
      return res.status(400).json({ message: "La contraseña nueva tiene que tener al menos 8 caracteres." });
    }
    if (String(nueva) === String(actual)) {
      return res.status(400).json({ message: "La contraseña nueva es igual a la actual." });
    }

    const usuario = await Usuario.findByPk(req.user.id);
    if (!usuario) return res.status(404).json({ message: "El usuario no existe." });

    const coincide = await bcrypt.compare(String(actual), usuario.password);
    if (!coincide) return res.status(400).json({ message: "La contraseña actual no es correcta." });

    await usuario.update({ password: await bcrypt.hash(String(nueva), 10) });
    return res.json({ ok: true, message: "Contraseña cambiada. La próxima vez entrá con la nueva." });
  } catch (error) {
    console.error("Error cambiando la contraseña:", error);
    return res.status(500).json({ message: "Error al cambiar la contraseña." });
  }
});

export default router;
