// Carga el .env de la raíz si existe (en Docker no existe: las variables las
// pone docker compose). Las variables ya definidas no se pisan.
try { process.loadEnvFile(new URL('../.env', import.meta.url)) } catch (err) { if (err.code !== 'ENOENT') throw err }
