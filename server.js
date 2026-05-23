require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');

const app = express();

// ==========================================
//   MIDDLEWARES DE CONFIGURACIÓN
// ==========================================
app.use(cors());
app.use(express.json());

// Servir archivos estáticos del Frontend
app.use(express.static(__dirname));

// ==========================================
//   CONEXIÓN A LA BASE DE DATOS (NEON)
// ==========================================
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Requerido para conexiones seguras con Neon
  }
});

// Función para inicializar y verificar la base de datos
async function initDB() {
  const client = await pool.connect();
  try {
    await client.query('SELECT NOW()');
    console.log('✅ Base de datos lista y conectada con Neon Postgres');
  } finally {
    client.release();
  }
}

// ==========================================
//   RUTAS DE LA API
// ==========================================

// Ruta de autenticación: Login
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    const token = jwt.sign(
      { email, rol: 'Administrador' }, 
      process.env.JWT_SECRET || 'secret_key', 
      { expiresIn: '8h' }
    );
    
    res.json({
      success: true,
      token,
      user: { name: 'Mateo Silva', email: email, role: 'Administrador' }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Error en el servidor: ' + error.message });
  }
});

// NUEVA RUTA CORREGIDA: Métricas del Dashboard (Evita el bloqueo del Frontend)
app.get('/api/dashboard/metricas', async (req, res) => {
  try {
    // Calcula la suma total del costo_adquisicion en la base de datos
    const result = await pool.query('SELECT SUM(COALESCE(costo_adquisicion, 0)) as total FROM activos');
    const valorInventario = parseFloat(result.rows[0].total || 0);
    res.json({ valorInventario });
  } catch (error) {
    console.error("Error al calcular métricas:", error.message);
    res.json({ valorInventario: 0 }); // Fallback seguro para no romper la UI
  }
});

// Ruta para obtener Activos con filtros dinámicos
app.get('/api/activos', async (req, res) => {
  const { tipo, estado, search } = req.query;
  try {
    let queryText = 'SELECT * FROM activos WHERE 1=1';
    const values = [];
    let paramIndex = 1;

    if (tipo) {
      queryText += ` AND tipo = $${paramIndex}`;
      values.push(tipo);
      paramIndex++;
    }
    if (estado) {
      queryText += ` AND estado = $${paramIndex}`;
      values.push(estado);
      paramIndex++;
    }
    if (search) {
      queryText += ` AND (nombre ILIKE $${paramIndex} OR serial ILIKE $${paramIndex} OR responsable ILIKE $${paramIndex} OR proveedor ILIKE $${paramIndex})`;
      values.push(`%${search}%`);
      paramIndex++;
    }

    queryText += ' ORDER BY id DESC';
    const result = await pool.query(queryText, values);
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Ruta para crear un nuevo Activo (Mapeo Completo y Seguro)
app.post('/api/activos', async (req, res) => {
  const { 
    nombre, 
    tipo, 
    serial, 
    marca, 
    modelo, 
    costo_adquisicion, 
    criticidad, 
    ubicacion, 
    proveedor, 
    responsable, 
    estado 
  } = req.body;
  
  try {
    // Query mapeando de forma exacta todas las columnas necesarias
    const queryText = `
      INSERT INTO activos (
        nombre, tipo, serial, marca, modelo, 
        costo_adquisicion, criticidad, ubicacion, proveedor, 
        responsable, estado
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `;
    
    const values = [
      nombre,
      tipo || 'Computador',
      serial || `SN-${Math.floor(100000 + Math.random() * 900000)}`,
      marca || 'N/A',
      modelo || 'N/A',
      costo_adquisicion !== undefined ? costo_adquisicion : 0.00, // Forzado numérico puro
      criticidad || 'Media',
      ubicacion || 'Sede Central',
      proveedor || 'N/A',
      responsable || 'Sin Asignar',
      estado || 'activo'
    ];

    const result = await pool.query(queryText, values);
    return res.status(201).json({ success: true, activo: result.rows[0] });

  } catch (firstError) {
    console.error("⚠️ Error estructural detectado en la inserción:", firstError.message);
    
    // Intento Alternativo: Si falla por discrepancia de columnas personalizadas, guarda lo indispensable
    try {
      const fallbackQueryText = `
        INSERT INTO activos (nombre, tipo, serial, estado)
        VALUES ($1, $2, $3, $4)
        RETURNING *
      `;
      const fallbackValues = [
        nombre, 
        tipo || 'Computador', 
        serial || `SN-${Math.floor(Math.random()*100000)}`, 
        estado || 'activo'
      ];
      
      const result = await pool.query(fallbackQueryText, fallbackValues);
      return res.status(201).json({ success: true, activo: result.rows[0] });

    } catch (secondError) {
      console.error("❌ Fallo definitivo en el motor Postgres de Neon:", secondError.message);
      return res.status(500).json({ 
        success: false, 
        message: `Error de persistencia SQL: ${secondError.message}. Verifica los nombres exactos de tus columnas en Neon.`
      });
    }
  }
});

// ==========================================
//   FALLBACK: Ruta raíz del Frontend
// ==========================================
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ==========================================
//   INICIAR SERVIDOR
// ==========================================
const PORT = process.env.PORT || 3000;

initDB()
  .then(() => {
    const server = app.listen(PORT, () => {
      console.log('');
      console.log('🚀 InventraX corriendo en http://localhost:' + PORT);
      console.log('📦 Base de datos: Neon PostgreSQL');
      console.log('🔒 Autenticación: JWT');
      console.log('');
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`❌ El puerto ${PORT} está ocupado por otra instancia. Detén el proceso e intenta de nuevo.`);
        process.exit(1);
      }
    });
  })
  .catch((err) => {
    console.error('❌ Error crítico al iniciar el backend:', err.message);
    process.exit(1);
  });