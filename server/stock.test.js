// Cuentas de stock de préstamos y movimientos, y lectura de planillas.
// Corre contra una base temporal: npm test
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = mkdtempSync(join(tmpdir(), 'logistica-test-'))
process.env.DATA_DIR = dir
process.env.ADMIN_PASSWORD = 'test'

// Después de fijar DATA_DIR: paths.js lo lee al cargarse.
const { default: express } = await import('express')
const { getDB } = await import('./database.js')
const { default: prestamos } = await import('./routes/prestamos.js')
const { default: movimientos } = await import('./routes/movimientos.js')
const { numero, leerPlanilla } = await import('./planillas.js')
const { partirApellidoNombre } = await import('./routes/alumnos.js')
const { default: ExcelJS } = await import('exceljs')

let server, base, db
before(async () => {
  db = await getDB()
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => { req.user = { id: 1, permisos: ['prestamos_editar', 'movimientos_editar'] }; next() })
  app.use('/prestamos', prestamos)
  app.use('/movimientos', movimientos)
  server = app.listen(0)
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }) })

const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const stock = async (tabla, id) => (await db.get(`SELECT stock_actual FROM ${tabla} WHERE id = ?`, [id])).stock_actual
const prestar = (tipo_item, item_id, cantidad) => post('/prestamos', { persona_tipo: 'docente', persona_id: 1, tipo_item, item_id, cantidad })

test('insumo: prestar descuenta, devolver repone, consumido no repone', async () => {
  const { lastID: id } = await db.run("INSERT INTO insumos (nombre, stock_actual) VALUES ('Cable', 10)")
  const p1 = await (await prestar('insumo', id, 3)).json()
  assert.equal(await stock('insumos', id), 7)
  await post(`/prestamos/${p1.id}/devolver`, {})
  assert.equal(await stock('insumos', id), 10)

  const p2 = await (await prestar('insumo', id, 2)).json()
  await post(`/prestamos/${p2.id}/devolver`, { consumido: true })
  assert.equal(await stock('insumos', id), 8)

  assert.equal((await prestar('insumo', id, 9)).status, 400)
  assert.equal((await prestar('insumo', id, -50)).status, 400)
  assert.equal(await stock('insumos', id), 8)
})

test('herramienta: la última unidad no se presta dos veces y la devolución respeta "en reparación"', async () => {
  const { lastID: id } = await db.run("INSERT INTO herramientas (nombre, stock_actual) VALUES ('Taladro', 1)")
  const [a, b] = await Promise.all([prestar('herramienta', id, 1), prestar('herramienta', id, 1)])
  assert.deepEqual([a.status, b.status].sort(), [201, 400])
  const ok = await (a.status === 201 ? a : b).json()

  await db.run("UPDATE herramientas SET estado = 'en_reparacion' WHERE id = ?", [id])
  await post(`/prestamos/${ok.id}/devolver`, {})
  assert.equal((await db.get('SELECT estado FROM herramientas WHERE id = ?', [id])).estado, 'en_reparacion')
})

test('movimientos: no acepta cantidades negativas ni tipos inventados', async () => {
  const { lastID: id } = await db.run("INSERT INTO insumos (nombre, stock_actual) VALUES ('Cinta', 5)")
  const mov = b => post('/movimientos', { tipo_item: 'insumo', item_id: id, ...b })
  assert.equal((await mov({ tipo: 'entrada', cantidad: -5 })).status, 400)
  assert.equal((await mov({ tipo: 'otro', cantidad: 1 })).status, 400)
  assert.equal((await mov({ tipo: 'salida', cantidad: 2 })).status, 201)
  assert.equal(await stock('insumos', id), 3)
})

test('números y nombres de planilla', () => {
  assert.equal(numero({ stock: '1.234,5' }, ['stock']), 1234.5)
  assert.equal(numero({ stock: '1.5' }, ['stock']), 1.5)
  assert.equal(numero({ stock: 'abc' }, ['stock'], 0), 0)
  assert.deepEqual(partirApellidoNombre('Perez, Maria, Luz'), { apellido: 'Perez', nombre: 'Maria, Luz' })
})

test('leerPlanilla encuentra los encabezados debajo de un título', async () => {
  const libro = new ExcelJS.Workbook()
  const hoja = libro.addWorksheet('A')
  hoja.addRow(['Escuela Técnica N°4'])
  hoja.addRow(['Código', 'Nombre', 'Stock Mínimo'])
  hoja.addRow(['H-1', 'Martillo', 2])
  hoja.addRow([null, { formula: '"Pin"&"za"', result: 'Pinza' }, 3])
  const ruta = join(dir, 'h.xlsx')
  await libro.xlsx.writeFile(ruta)

  const filas = await leerPlanilla(ruta, ['codigo', 'nombre', 'stock minimo'])
  assert.deepEqual(filas.map(f => [f.codigo, f.nombre, f.stockminimo]), [['H-1', 'Martillo', '2'], ['', 'Pinza', '3']])
})
