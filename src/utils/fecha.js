// La base guarda las fechas en UTC sin indicar la zona ("2026-09-03 13:00:00").
// new Date() leería eso como hora local y la mostraría corrida 3 horas.
export const fecha = s => new Date(s.replace(' ', 'T') + 'Z')
