/** Reglas de los check-ins semanales de un proyecto, sin acceso a la base. Todo en hora de Lima (UTC-5, no cambia en el año). */

export const MAXIMO_DE_CHECKINS_POR_PROYECTO = 3;
export const HORA_DEL_CHECKIN = 9;
export const DIAS_DE_LA_SEMANA = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'] as const;

const DESFASE_LIMA = 5 * 3600 * 1000;
const DIA = 24 * 3600 * 1000;

const aFecha = (tiempo: number) => new Date(tiempo).toISOString().slice(0, 10);

/**
 * La «ronda» de un check-in: la fecha (AAAA-MM-DD, Lima) en que se hizo la pregunta por última vez. Un check-in de los lunes a las
 * 9:00 tiene la misma ronda desde el lunes 9:00 hasta el lunes siguiente a las 8:59. Las respuestas pertenecen a una ronda.
 */
export function rondaDe(ahora: Date, dia: number, hora = HORA_DEL_CHECKIN): string {
    const lima = new Date(ahora.getTime() - DESFASE_LIMA);
    const hoy = Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate());
    const semana = lima.getUTCDay() || 7;
    let atras = (semana - dia + 7) % 7;
    if (atras === 0 && lima.getUTCHours() < hora) atras = 7;
    return aFecha(hoy - atras * DIA);
}

/** La ronda anterior a una dada: siete días antes. */
export const rondaAnterior = (ronda: string): string => aFecha(Date.parse(`${ronda}T00:00:00Z`) - 7 * DIA);

/** «cada lunes a las 9:00». */
export const cuandoSePregunta = (dia: number, hora = HORA_DEL_CHECKIN): string => `cada ${DIAS_DE_LA_SEMANA[dia] ?? 'semana'} a las ${hora}:00`;

export interface RespuestaCruda {
    id: string;
    round: string;
    body: string;
    authorId: string | null;
    authorName: string | null;
    side: 'synkro' | 'cliente';
    createdAt: Date;
}

/** Las respuestas de una ronda, en orden de llegada, con quién puede borrar o editar la suya. */
export function respuestasDeRonda(filas: readonly RespuestaCruda[], ronda: string, usuarioId: string) {
    return filas
        .filter((r) => r.round === ronda)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((r) => ({ id: r.id, body: r.body, authorName: r.authorName, side: r.side, createdAt: r.createdAt, mia: r.authorId === usuarioId }));
}
