import { Router } from 'express'
import { getDB, transaccion } from '../database.js'
import { requirePermiso } from '../middleware/auth.js'
import { checkStockAlertas } from '../alertas.js'

const router = Router()

router.get('/', async (req, res) => {
  const db = await getDB()
  const { tipo_item, item_id, tipo, desde, hasta, limit = 50 } = req.query
  let sql = `SELECT m.*, u.nombre as responsable_nombre,
    CASE m.tipo_item
      WHEN 'herramienta' THEN (SELECT nombre FROM herramientas WHERE id = m.item_id)
      WHEN 'insumo' THEN (SELECT nombre FROM insumos WHERE id = m.item_id)
    END as item_nombre
    FROM movimientos m JOIN usuarios u ON m.responsable_id = u.id WHERE 1=1`
  const params = []
  if (tipo_item) { sql += ' AND m.tipo_item = ?'; params.push(tipo_item) }
  if (item_id) { sql += ' AND m.item_id = ?'; params.push(item_id) }
  if (tipo) { sql += ' AND m.tipo = ?'; params.push(tipo) }
  if (desde) { sql += ' AND m.fecha >= ?'; params.push(desde) }
  if (hasta) { sql += ' AND m.fecha <= ?'; params.push(hasta) }
  sql += ' ORDER BY m.fecha DESC LIMIT ?'
  params.push(Number(limit))
  res.json(await db.all(sql, params))
})

// La cantidad de un movimiento es siempre positiva: el sentido lo da el tipo.
function validar(tipo, cantidad) {
  if (tipo !== 'entrada' && tipo !== 'salida') return 'El tipo tiene que ser entrada o salida'
  if (!(Number(cantidad) > 0)) return 'La cantidad tiene que ser mayor que cero'
}

router.post('/', requirePermiso('movimientos_editar'), async (req, res) => {
  const { tipo_item, item_id, tipo, cantidad, motivo, destinatario, observaciones } = req.body
  if (!tipo_item || !item_id || !tipo || !cantidad)
    return res.status(400).json({ error: 'Datos incompletos' })
  const invalido = validar(tipo, cantidad)
  if (invalido) return res.status(400).json({ error: invalido })

  const table = tipo_item === 'herramienta' ? 'herramientas' : 'insumos'
  const r = await transaccion(async tx => {
    const item = await tx.get(`SELECT * FROM ${table} WHERE id = ?`, [item_id])
    if (!item) return { status: 404, error: 'Item no encontrado' }

    const nuevoStock = tipo === 'entrada'
      ? item.stock_actual + Number(cantidad)
      : item.stock_actual - Number(cantidad)
    if (nuevoStock < 0) return { status: 400, error: 'Stock insuficiente' }

    await tx.run(`UPDATE ${table} SET stock_actual = ? WHERE id = ?`, [nuevoStock, item_id])
    const result = await tx.run(
      'INSERT INTO movimientos (tipo_item, item_id, tipo, cantidad, motivo, responsable_id, destinatario, observaciones) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [tipo_item, item_id, tipo, Number(cantidad), motivo || null, req.user.id, destinatario || null, observaciones || null]
    )
    await checkStockAlertas(tipo_item, item_id, tx)
    return { id: result.lastID }
  })
  if (r.error) return res.status(r.status).json({ error: r.error })
  res.status(201).json({ id: r.id })
})

router.delete('/:id', requirePermiso('movimientos_editar'), async (req, res) => {
  const r = await transaccion(async tx => {
    const movimiento = await tx.get('SELECT * FROM movimientos WHERE id = ?', [req.params.id])
    if (!movimiento) return { status: 404, error: 'Movimiento no encontrado' }

    const table = movimiento.tipo_item === 'herramienta' ? 'herramientas' : 'insumos'
    const item = await tx.get(`SELECT * FROM ${table} WHERE id = ?`, [movimiento.item_id])
    if (!item) return { status: 404, error: 'Item asociado no encontrado' }

    const nuevoStock = movimiento.tipo === 'entrada'
      ? item.stock_actual - movimiento.cantidad
      : item.stock_actual + movimiento.cantidad
    if (nuevoStock < 0) return { status: 400, error: `La eliminación dejaría el stock en negativo (${nuevoStock})` }

    await tx.run(`UPDATE ${table} SET stock_actual = ? WHERE id = ?`, [nuevoStock, item.id])
    await tx.run('DELETE FROM movimientos WHERE id = ?', [req.params.id])
    await checkStockAlertas(movimiento.tipo_item, item.id, tx)
    return {}
  })
  if (r.error) return res.status(r.status).json({ error: r.error })
  res.json({ success: true })
})

router.put('/:id', requirePermiso('movimientos_editar'), async (req, res) => {
  const { tipo, cantidad, motivo, destinatario, observaciones } = req.body
  if (!tipo || !cantidad) return res.status(400).json({ error: 'Datos incompletos' })
  const invalido = validar(tipo, cantidad)
  if (invalido) return res.status(400).json({ error: invalido })

  const r = await transaccion(async tx => {
    const movimiento = await tx.get('SELECT * FROM movimientos WHERE id = ?', [req.params.id])
    if (!movimiento) return { status: 404, error: 'Movimiento no encontrado' }

    const table = movimiento.tipo_item === 'herramienta' ? 'herramientas' : 'insumos'
    const item = await tx.get(`SELECT * FROM ${table} WHERE id = ?`, [movimiento.item_id])
    if (!item) return { status: 404, error: 'Item asociado no encontrado' }

    // Revertir el movimiento original y aplicar el nuevo
    const stockRevertido = movimiento.tipo === 'entrada'
      ? item.stock_actual - movimiento.cantidad
      : item.stock_actual + movimiento.cantidad
    const nuevoStock = tipo === 'entrada'
      ? stockRevertido + Number(cantidad)
      : stockRevertido - Number(cantidad)
    if (nuevoStock < 0) return { status: 400, error: `La modificación dejaría el stock en negativo (${nuevoStock})` }

    await tx.run(`UPDATE ${table} SET stock_actual = ? WHERE id = ?`, [nuevoStock, item.id])
    await tx.run(
      'UPDATE movimientos SET tipo = ?, cantidad = ?, motivo = ?, destinatario = ?, observaciones = ? WHERE id = ?',
      [tipo, Number(cantidad), motivo || null, destinatario || null, observaciones || null, req.params.id]
    )
    await checkStockAlertas(movimiento.tipo_item, item.id, tx)
    return {}
  })
  if (r.error) return res.status(r.status).json({ error: r.error })
  res.json({ success: true })
})

export default router
